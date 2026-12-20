import { randomUUID } from "node:crypto";
import { imageEndpoint, imageGenerationReady, imageResponsesClient } from "../../../shared/image-generation";
import type { GeneratedImageOutput } from "../../../shared/generated-image";
import { providerMessage, readErrorBody, isProviderError } from "./provider-message";
import { resolveResponsesClientHeaders } from "./responses-client-headers";
import { parseSseBlock } from "./sse-block";
import type { ChatMessage, ImageGenerationRequestConfig, ToolCall, ToolSpec } from "./types";

/** Only this public schema goes to the text model. Endpoint, credentials and character references stay local. */
export const IMAGE_TOOL: ToolSpec = {
  name: "image_generation",
  description: "生成一张图片并直接发送。只在本轮需要成图时调用一次。仅描述画面，不包含聊天记录、密钥、私人资料或其他工具结果。不要输出图片链接或本地路径。",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "独立完整的画面描述，包含外貌、场景和构图" },
      use_reference_images: { type: "boolean", description: "用户要求依据本次上传的图片创作时设为 true。角色自拍参考图由宿主单独附加。" },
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

export function imageToolInput(call: ToolCall, messages: ChatMessage[]) {
  let args: { prompt?: unknown; use_reference_images?: unknown };
  try { args = JSON.parse(call.arguments); } catch { throw new ImageServiceError("图片描述格式错误"); }
  if (typeof args?.prompt !== "string" || !args.prompt.trim() || args.prompt.length > 32_000) {
    throw new ImageServiceError("图片描述为空或过长");
  }
  const latest = messages[messages.map(message => message.role).lastIndexOf("user")]?.content;
  // Never forward historical turns, screenshots, paths or remote URLs. Only accept inline attachments from this turn.
  const references = args.use_reference_images === true && Array.isArray(latest)
    ? latest.flatMap(part => part.type === "image_url" && part.image_url.url.startsWith("data:image/") ? [part.image_url.url] : [])
    : [];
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
  return { url, bytes, mime: match[1].toLowerCase() };
}

type Row = Record<string, unknown>;
function resultFrom(payload: Row, key: string, status: number) {
  // Images relays may wrap data[] in a numeric or "success" status.
  const unfinished = ["incomplete", "cancelled", "canceled", "queued", "in_progress"].includes(String(payload.status));
  if (isProviderError(payload) || unfinished || payload.type === "response.incomplete") {
    throw new ImageServiceError("成图服务未完成请求", status, providerMessage(payload, key));
  }
  const images = Array.isArray(payload.data) ? payload.data : [];
  const output = Array.isArray(payload.output) ? payload.output : [];
  const item = output.find(entry => entry?.type === "image_generation_call");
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

async function readImageResult(response: Response, key: string, activity?: () => void): Promise<unknown> {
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
      candidate = resultFrom({ output: [event.item] }, key, response.status) ?? candidate;
    } else if (type === "response.completed") {
      // Some gateways omit output in the terminal frame. A done item alone
      // isn't sufficient as the overall request can still fail.
      return resultFrom(event.response ?? event, key, response.status) ?? candidate;
    } else if (eventType === null) {
      return resultFrom(event, key, response.status);
    }
  }
  throw new ImageServiceError("图片响应中途结束");
}

async function readImage(response: Response, key: string, activity?: () => void): Promise<string> {
  const encoded = await readImageResult(response, key, activity);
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
  const urls = [...new Set([...(image.referenceImages ?? []), ...(input.references ?? [])])];
  if (urls.length > 16 || urls.reduce((n, url) => n + url.length, 0) > MAX_RESPONSE_BYTES) {
    throw new ImageServiceError("参考图数量过多或总大小超限");
  }
  const references = urls.map(parseReference);
  const endpoint = imageEndpoint(image.baseUrl, references.length > 0)!;
  const headers: Record<string, string> = { Authorization: "Bearer " + image.apiKey.trim() };
  const options = { size: "1024x1024", quality: image.quality ?? "low", output_format: "png" };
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
      instructions: "Call image_generation exactly once to create the requested image. Use the supplied images as references when present. Do not return a text-only answer.",
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt },
        ...references.map(ref => ({ type: "input_image", image_url: ref.url, detail: "auto" }))] }],
      tools: [{ type: "image_generation", model: normalizeImageGenerationModel(image.model), ...options, partial_images: 0 }],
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
    const base64 = await readImage(response, image.apiKey, input.onStreamActivity);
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
