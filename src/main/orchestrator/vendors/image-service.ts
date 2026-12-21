import { randomUUID } from "node:crypto";
import { imageEndpoint, imageGenerationReady, imageResponsesClient } from "../../../shared/image-generation";
import type { GeneratedImageOutput } from "../../../shared/generated-image";
import { providerMessage, readErrorBody, isProviderError } from "./provider-message";
import { resolveResponsesClientHeaders } from "./responses-client-headers";
import { parseSseBlock } from "./sse-block";
import { planUserImages } from "./image-references";
import type { ChatMessage, ImageGenerationRequestConfig, ToolCall, ToolSpec } from "./types";

/** Only this public schema goes to the text model. Endpoint, credentials and character references stay local. */
export const IMAGE_TOOL: ToolSpec = {
  name: "image_generation",
  description: "生成一张新图，或基于用户上传的一张或多张原图编辑并发送。每轮只调用一次。用户先发图后发要求也属于改图。原图缺失或目标不明确时先请用户补图或确认，不凭描述重画。禁止传入聊天记录、密钥、私人资料、链接、路径或其他工具结果。",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "新图写画面描述。改图时说明具体改动和应保留的细节，多图时用图号说明每张图的作用。" },
      use_reference_images: { type: "boolean", description: "编辑、合成或参考用户上传的图片时设为 true，包括分条发送的图片。普通新图和角色自拍设为 false。" },
      reference_image_indices: {
        type: "array", items: { type: "integer", minimum: 1 }, minItems: 1, maxItems: 16, uniqueItems: true,
        description: "只在需要选择或重排用户原图时使用。按上传顺序从 1 编号，首个为底图，省略则按原顺序使用这一组。",
      },
    },
    required: ["prompt"], additionalProperties: false,
  },
};

export function normalizeImageGenerationModel(model: string): string {
  const value = model.trim();
  return /^gpt-image-2$/i.test(value) ? "gpt-image-2.5-flare" : value;
}

export class ImageServiceError extends Error {
  readonly #providerMessage?: string;
  constructor(message: string, public readonly status?: number, detail?: string) {
    super(message);
    this.#providerMessage = detail;
  }
  get providerMessage() { return this.#providerMessage; }
}

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 3 * MAX_IMAGE_BYTES; // Responses can repeat a base64 image in the item and terminal events.
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function imageToolInput(call: ToolCall, messages: ChatMessage[], image?: ImageGenerationRequestConfig) {
  let args: { prompt?: unknown; use_reference_images?: unknown; reference_image_indices?: unknown };
  try { args = JSON.parse(call.arguments); } catch { throw new ImageServiceError("图片描述格式错误"); }
  if (typeof args?.prompt !== "string" || !args.prompt.trim() || args.prompt.length > 32_000) {
    throw new ImageServiceError("图片描述为空或过长");
  }
  if (args.use_reference_images != null && typeof args.use_reference_images !== "boolean") {
    throw new ImageServiceError("参考图参数格式错误，未发起成图请求。");
  }
  const plan = image?.userImages ?? planUserImages(messages);
  const selection = args.reference_image_indices;
  const references: string[] = [];
  const requested = plan.mode === "edit" || selection != null
    || (args.use_reference_images === true && (!image?.referenceImages?.length || plan.count > 0));
  if (requested && plan.mode !== "exclude") {
    if (!plan.count || plan.count < plan.minimum) {
      throw new ImageServiceError("没有收到这次编辑需要的全部原图，请重新上传原图并说明要修改的地方。");
    }
    if (plan.count > 16) throw new ImageServiceError("这组原图超过 16 张，请分批重新上传。");
    const indexes = plan.onlyIndex != null ? [plan.onlyIndex] : selection ?? Array.from({ length: plan.count }, (_, i) => i + 1);
    if (!Array.isArray(indexes) || indexes.length < plan.minimum || indexes.length > 16
        || new Set(indexes).size !== indexes.length
        || indexes.some(index => !Number.isInteger(index) || index < 1 || index > plan.count)) {
      throw new ImageServiceError("选取的参考图编号或数量不正确，请确认要使用哪些原图。");
    }
    let total = 0;
    for (const index of indexes) {
      const url = plan.read(index - 1);
      if (!url) throw new ImageServiceError("无法读取要编辑的原图，请重新上传 PNG、JPEG 或 WebP 图片。");
      if ((total += url.length) > MAX_RESPONSE_BYTES) throw new ImageServiceError("参考图总大小超限");
      references.push(url);
    }
  }
  return { prompt: args.prompt.trim(), references, toolCallId: call.id };
}

function parseReference(url: string) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(url);
  if (!match || url.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) throw new ImageServiceError("参考图格式或大小不符合要求");
  const encoded = url.slice(match[0].length);
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== encoded) {
    throw new ImageServiceError("参考图编码无效");
  }
  const mime = match[1].toLowerCase();
  const valid = mime === "image/png" ? bytes.subarray(0, 8).equals(PNG)
    : mime === "image/jpeg" ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!valid) throw new ImageServiceError("参考图内容与图片格式不符，请重新上传 PNG、JPEG 或 WebP 原图。");
  return { url, bytes, mime };
}

type Row = Record<string, unknown>;
function resultFrom(payload: Row, key: string, status: number, editing: boolean) {
  // Images relays may wrap data[] in a numeric or "success" status.
  const unfinished = ["incomplete", "cancelled", "canceled", "queued", "in_progress"].includes(String(payload.status));
  if (isProviderError(payload) || unfinished || payload.type === "response.incomplete") {
    throw new ImageServiceError("成图服务未完成请求", status, providerMessage(payload, key));
  }
  const images = Array.isArray(payload.data) ? payload.data : [];
  const output = Array.isArray(payload.output) ? payload.output : [];
  const item = output.find(entry => entry?.type === "image_generation_call");
  if (editing && item?.action === "generate") {
    throw new ImageServiceError("成图服务返回了新生成的图片，未按要求编辑原图。请确认该服务支持改图。", status);
  }
  if (item?.status && item.status !== "completed") {
    throw new ImageServiceError("成图服务未完成请求", status, providerMessage(item, key));
  }
  return images[0]?.b64_json ?? item?.result;
}

/** A proxy may return a JSON body even when asked for SSE. Detect the wire format
 * from the first non-whitespace character. Keep fragments of long base64 lines
 * separate until the event boundary so each chunk is only scanned once. */
async function* imageFrames(response: Response, activity?: () => void) {
  if (!response.body) throw new ImageServiceError("成图服务未返回内容");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let json: boolean | undefined;
  let fragments: string[] = [];
  const lines: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (!done) {
        activity?.();
        size += value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new ImageServiceError("成图服务返回内容过大");
      }
      const text = decoder.decode(value, { stream: !done });
      if (json === undefined && text.trimStart()) json = text.trimStart().startsWith("{");
      if (json) {
        fragments.push(text);
        if (done) {
          yield { eventType: null, data: fragments.join("") };
          return;
        }
        continue;
      }
      let start = 0;
      for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
        fragments.push(text.slice(start, end));
        const line = fragments.join("").replace(/\r$/, "");
        fragments = [];
        start = end + 1;
        if (line) lines.push(line);
        else if (lines.length) {
          const frame = parseSseBlock(lines.join("\n"));
          lines.length = 0;
          if (frame) yield frame;
        }
      }
      if (start < text.length) fragments.push(text.slice(start));
      if (done) {
        lines.push(fragments.join(""));
        const frame = parseSseBlock(lines.join("\n"));
        if (frame) yield frame;
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readImageResult(response: Response, key: string, editing: boolean, activity?: () => void): Promise<unknown> {
  let candidate: unknown;
  for await (const { eventType, data } of imageFrames(response, activity)) {
    if (!data.trim()) continue;
    if (data.trim() === "[DONE]") break;
    const event = JSON.parse(data);
    // A typed SSE frame cannot also declare a different Responses event in its data.
    if (eventType?.startsWith("response.") && event.type && event.type !== eventType) {
      throw new ImageServiceError("成图服务返回了不一致的事件", response.status);
    }
    const type = event.type ?? eventType;
    if (isProviderError(event) || eventType === "error" || type === "response.failed" || type === "error"
      || type === "response.incomplete" || type === "response.cancelled") {
      throw new ImageServiceError("成图服务未完成请求", response.status, providerMessage(event, key));
    }
    if (type === "response.output_item.done") {
      candidate = resultFrom({ output: [event.item] }, key, response.status, editing) ?? candidate;
    } else if (type === "response.completed") {
      // Some gateways omit output in the terminal frame. A done item alone
      // isn't sufficient as the overall request can still fail.
      return resultFrom(event.response ?? event, key, response.status, editing) ?? candidate;
    } else if (eventType === null) {
      return resultFrom(event, key, response.status, editing);
    }
  }
  throw new ImageServiceError("图片响应中途结束");
}

async function readImage(response: Response, key: string, editing: boolean, activity?: () => void): Promise<string> {
  const encoded = await readImageResult(response, key, editing, activity);
  if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    throw new ImageServiceError("未收到有效图片，请检查成图协议和模型 ID");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > MAX_IMAGE_BYTES || !bytes.subarray(0, PNG.length).equals(PNG) || bytes.toString("base64") !== encoded) {
    throw new ImageServiceError("生成的图片不是有效的 PNG");
  }
  return encoded;
}

export interface ImageServiceInput {
  image: ImageGenerationRequestConfig;
  prompt: string;
  references?: readonly string[];
  signal: AbortSignal;
  toolCallId?: string;
  onStreamActivity?: () => void;
}

/** A single, non-retried generation. No main-model settings, tools, headers or chat history cross this boundary. */
export async function generateImage(input: ImageServiceInput): Promise<GeneratedImageOutput> {
  const { image, signal, prompt } = input;
  signal.throwIfAborted();
  if (!imageGenerationReady(image)) throw new ImageServiceError("请先配置独立的 GPT Image 成图服务");
  const editing = Boolean(input.references?.length);
  const urls = [...new Set([...(input.references ?? []), ...(image.referenceImages ?? [])])];
  if (urls.length > 16 || urls.reduce((n, url) => n + url.length, 0) > MAX_RESPONSE_BYTES) {
    throw new ImageServiceError("参考图数量过多或总大小超限");
  }
  const references = urls.map(parseReference);
  const endpoint = imageEndpoint(image.baseUrl, references.length > 0)!;
  const headers: Record<string, string> = { Authorization: "Bearer " + image.apiKey.trim() };
  const options = { size: editing ? "auto" : "1024x1024", quality: image.quality ?? "low", output_format: "png" };
  let body: FormData | string;
  if (endpoint.kind === "responses") {
    Object.assign(headers, await resolveResponsesClientHeaders({
      baseUrl: endpoint.url, responsesClient: imageResponsesClient(image.responsesClient),
    }, signal));
    headers.Accept = "text/event-stream";
    body = JSON.stringify({
      // 路由字段放在可能很大的参考图之前，便于流式网关尽早选择后端。
      model: image.responsesModel!.trim(),
      stream: true,
      instructions: editing
        ? "Call image_generation exactly once to edit the supplied original. Use the first image as the base and any further images as requested. Preserve the subject, framing, aspect ratio and all details the user did not ask to change."
        : "Call image_generation exactly once to create the requested image. Use the supplied images as references when present. Do not return a text-only answer.",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt },
        ...references.map(ref => ({ type: "input_image", image_url: ref.url, detail: "auto" }))] }],
      tools: [{ type: "image_generation", model: normalizeImageGenerationModel(image.model),
        ...(editing ? { action: "edit" } : {}), ...options, partial_images: 0 }],
      // Codex uses a string tool choice. Only expose the image tool, with no parallel calls.
      tool_choice: "auto",
      parallel_tool_calls: false,
      store: false,
      include: ["reasoning.encrypted_content"],
    });
  } else if (references.length) {
    body = new FormData();
    for (const [name, value] of Object.entries({ model: image.model.trim(), prompt, ...options })) body.append(name, value);
    for (const [index, ref] of references.entries()) {
      body.append(references.length === 1 ? "image" : "image[]", new Blob([new Uint8Array(ref.bytes)], { type: ref.mime }),
        "reference-" + index + "." + ref.mime.slice(6));
    }
  } else {
    body = JSON.stringify({ model: image.model.trim(), prompt, n: 1, ...options });
  }
  if (typeof body === "string") headers["Content-Type"] = "application/json";
  try {
    const response = await fetch(endpoint.url, { method: "POST", headers, body, signal, redirect: "error" });
    if (!response.ok) {
      const detail = providerMessage(await readErrorBody(response), image.apiKey);
      throw new ImageServiceError("GPT Image 成图请求失败，HTTP " + response.status, response.status, detail);
    }
    const base64 = await readImage(response, image.apiKey, editing, input.onStreamActivity);
    signal.throwIfAborted();
    const id = "image-" + randomUUID();
    return { id, toolCallId: input.toolCallId ?? id, base64, mime: "image/png" };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ImageServiceError) throw error;
    // Provider bodies and transport errors can echo the Authorization header or multipart data.
    throw new ImageServiceError("GPT Image 成图服务连接失败或响应格式错误");
  }
}
