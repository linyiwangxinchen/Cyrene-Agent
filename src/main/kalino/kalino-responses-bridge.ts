import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolveApiEndpoint } from "../../shared/api-endpoint";
import { authHeaderFor } from "../orchestrator/vendors/auth";
import { getCapabilityOrOpenAI } from "../orchestrator/vendors/capabilities";
import { buildResponsesClientHeaders } from "../orchestrator/vendors/responses-client-headers";
import { parseSseBlock } from "../orchestrator/vendors/sse-block";
import { validateEndpoint, type Endpoint } from "./kalino-runtime";
import { KalinoChatCompletion, toResponsesRequest } from "./kalino-responses-wire";

const maxBytes = 20 * 1024 * 1024;
const tooLarge = Symbol("tooLarge");
export interface KalinoResponsesBridge {
  baseUrl: string;
  token: string;
  close(): void;
}

async function readChat(req: IncomingMessage) {
  if (Number(req.headers["content-length"]) > maxBytes) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
}

function fail(res: ServerResponse, status: number, message: string) {
  if (res.destroyed || res.writableEnded) return;
  // Never forward vendor error messages, headers, request bodies or stack traces.
  const error = JSON.stringify({
    error: { message, type: status < 500 ? "invalid_request_error" : "api_error", code: status },
  });
  if (res.headersSent) {
    res.end("data: " + error + "\n\ndata: [DONE]\n\n");
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json" }).end(error);
}

async function readEvents(body: ReadableStream<Uint8Array>, reply: KalinoChatCompletion) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const blocks = pending.split(/\r?\n\r?\n/);
      pending = done ? "" : blocks.pop()!;
      if (pending.length > maxBytes) throw Error("响应过长");
      for (const block of blocks) {
        const frame = parseSseBlock(block);
        if (!frame) continue;
        if (frame.data.trim() === "[DONE]") return;
        const event = JSON.parse(frame.data);
        event.type ??= frame.eventType;
        reply.event(event);
        if (event.type === "response.completed" || event.type === "response.incomplete") return;
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function translate(
  upstream: Response,
  res: ServerResponse,
  model: string,
  stream: boolean,
  includeUsage: boolean,
) {
  const meta = { id: "chatcmpl-" + randomUUID(), created: Math.floor(Date.now() / 1000), model };
  const send = (choices: unknown[], usage?: unknown) => {
    res.write(
      "data: " + JSON.stringify({ ...meta, object: "chat.completion.chunk", choices, usage }) + "\n\n",
    );
  };
  function delta(value: object, finish_reason: string | null = null) {
    if (!res.headersSent) {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store" });
      send([{ index: 0, delta: { role: "assistant" }, finish_reason: null }]);
    }
    send([{ index: 0, delta: value, finish_reason }]);
  }
  const reply = new KalinoChatCompletion(stream ? delta : undefined);
  if (upstream.headers.get("content-type")?.includes("text/event-stream") && upstream.body) {
    await readEvents(upstream.body, reply);
  } else {
    const response = (await upstream.json()) as { status?: string };
    reply.event({
      type: response.status === "incomplete" ? "response.incomplete" : "response.completed",
      response,
    });
  }
  const { message, finish_reason, usage } = reply.finish();
  if (stream) {
    delta({}, finish_reason);
    if (includeUsage && usage) send([], usage);
    res.end("data: [DONE]\n\n");
  } else {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        ...meta,
        object: "chat.completion",
        choices: [{ index: 0, message, finish_reason }],
        usage,
      }),
    );
  }
}

/** One fixed upstream and one random credential per native process. */
export async function startKalinoResponsesBridge(endpoint: Endpoint): Promise<KalinoResponsesBridge> {
  const { url } = resolveApiEndpoint(validateEndpoint(endpoint).baseUrl, "responses");
  const token = randomBytes(32).toString("hex");
  const expected = Buffer.from("Bearer " + token);
  const lifetime = new AbortController();
  const { model } = endpoint;
  const headers = {
    "Content-Type": "application/json",
    ...buildResponsesClientHeaders(endpoint),
    ...authHeaderFor(getCapabilityOrOpenAI(endpoint.provider ?? ""), endpoint.apiKey, "responses"),
  };
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") return fail(res, 404, "无此接口");
    const provided = Buffer.from(req.headers.authorization ?? "");
    if (
      req.headersDistinct.authorization?.length !== 1 ||
      provided.length !== expected.length ||
      !timingSafeEqual(provided, expected)
    )
      return fail(res, 401, "本机验证失败");
    const client = new AbortController();
    res.once("close", () => client.abort());
    let chat;
    try {
      chat = toResponsesRequest(await readChat(req), model);
    } catch (error) {
      if (error === tooLarge) {
        // Discard unread bytes without buffering them. Closing during a large
        // upload can otherwise turn the 413 into a Windows connection reset.
        req.resume();
        return fail(res, 413, "桌面截图或对话过大");
      }
      return fail(res, 400, "无法读取桌面请求");
    }
    const signal = AbortSignal.any([lifetime.signal, client.signal, AbortSignal.timeout(180_000)]);
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(chat.body),
      signal,
      redirect: "error",
      credentials: "omit",
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return fail(
        res,
        response.status >= 400 ? response.status : 502,
        "上游模型请求失败，请检查模型配置和额度",
      );
    }
    await translate(response, res, model, chat.stream, chat.includeUsage);
  }
  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    void handle(req, res).catch(() => fail(res, 502, "上游模型连接中断或返回了无效响应"));
  });
  const close = () => {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    server.close();
    server.closeAllConnections();
  };
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      server.off("error", reject);
      server.on("error", close);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    close();
    throw Error("本机转接启动失败");
  }
  return { baseUrl: "http://127.0.0.1:" + address.port + "/v1", token, close };
}
