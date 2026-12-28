import { setTimeout as wait } from "node:timers/promises";
import { parseSseBlock } from "../orchestrator/vendors/sse-block";
import { resolveResponsesClientHeaders } from "../orchestrator/vendors/responses-client-headers";
import type { Endpoint } from "../freefall/freefall-runtime";

class VisionError extends Error {
  constructor(
    message: string,
    readonly retryable = false,
    readonly delay = 650,
  ) {
    super(message);
  }
}

function output(data: { output?: { type: string; content?: { type: string; text: string }[] }[] }) {
  return (
    data?.output
      ?.filter((item) => item.type === "message")
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === "output_text")
      .map((part) => part.text)
      .join("") ?? ""
  );
}

async function readReply(response: Response, responses: boolean, signal: AbortSignal, progress: () => void) {
  signal.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) throw new VisionError("视觉模型没有返回内容", true);
  const stop = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", stop, { once: true });
  const streaming = response.headers.get("content-type")?.includes("text/event-stream");
  const decoder = new TextDecoder();
  let pending = "",
    text = "",
    bytes = 0;
  const incomplete = () => new VisionError("视觉模型的回复不完整，未执行这一步", true);
  const consume = (block: string) => {
    const event = parseSseBlock(block);
    if (!event) return false;
    if (event.data.trim() === "[DONE]") throw incomplete();
    const e = JSON.parse(event.data);
    const type = e.type ?? event.eventType;
    if (e.error || type === "error" || type === "response.failed" || type === "response.incomplete")
      throw new VisionError("视觉模型没有完成回复，请检查模型或输出限制");
    if (responses) {
      if (type === "response.output_text.delta" && typeof e.delta === "string") text += e.delta;
      if (type === "response.completed") {
        if (e.response?.error || (e.response?.status && e.response.status !== "completed"))
          throw incomplete();
        text = output(e.response) || text;
        return true;
      }
    } else {
      const choice = e.choices?.[0];
      if (typeof choice?.delta?.content === "string") text += choice.delta.content;
      if (choice?.finish_reason) {
        if (choice.finish_reason !== "stop") throw new VisionError("视觉模型的回复被截断，未执行这一步");
        return true;
      }
    }
    return false;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      bytes += value?.length ?? 0;
      if (bytes > 1024 * 1024) throw new VisionError("视觉模型回复过长，未执行这一步");
      pending += decoder.decode(value, { stream: !done });
      if (value?.length && !streaming) progress();
      if (streaming) {
        // A gateway may keep the socket alive well after the model has finished.
        // Only a complete protocol event, never a brace or a partial delta, can end a turn.
        const blocks = pending.split(/\r?\n\r?\n/);
        pending = done ? "" : blocks.pop()!;
        for (const block of blocks) {
          if (/^data:\s*\S/m.test(block)) progress();
          if (consume(block)) {
            if (!text.trim()) throw incomplete();
            return text;
          }
        }
      }
      if (!done) continue;
      if (streaming) throw incomplete();
      const data = JSON.parse(pending);
      if (data.error || (data.status && data.status !== "completed" && responses))
        throw new VisionError("视觉模型没有完成回复，请检查模型或输出限制");
      const choice = data.choices?.[0];
      if (!responses && choice?.finish_reason && choice.finish_reason !== "stop")
        throw new VisionError("视觉模型的回复被截断，未执行这一步");
      const result = responses ? output(data) : choice?.message?.content;
      if (typeof result !== "string" || !result.trim()) throw incomplete();
      return result;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    reader.releaseLock();
  }
}

// Only retry the stateless model request. Native input, approvals and ink are never replayed.
export async function requestVision(
  endpoint: Endpoint,
  url: string,
  headers: Record<string, string>,
  body: object,
  responses: boolean,
  signal: AbortSignal,
) {
  const seconds = Number.isFinite(endpoint.chatRequestTimeoutSec)
    ? Math.min(1800, Math.max(30, endpoint.chatRequestTimeoutSec!))
    : 300;
  let payload = JSON.stringify({ ...body, model: endpoint.model });
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const timeout = new AbortController();
    const combined = AbortSignal.any([signal, timeout.signal]);
    let timer: ReturnType<typeof setTimeout>;
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => timeout.abort(), seconds * 1000);
    };
    touch();
    const notice = setTimeout(() => {
      if (!combined.aborted) endpoint.onVisionWait?.("正在等待视觉模型回复" + (attempt ? " · 已重试" : ""));
    }, 15000);
    let retry: VisionError;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: responses
          ? { ...headers, ...(await resolveResponsesClientHeaders(endpoint, combined)) }
          : headers,
        body: payload,
        redirect: "error",
        credentials: "omit",
        signal: combined,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        const code = response.status;
        const tryJson = !responses && [400, 422].includes(code) && "stream" in body && body.stream === true;
        if (tryJson) payload = JSON.stringify({ ...body, stream: false, model: endpoint.model });
        const transient = [408, 429, 500, 502, 503, 504, 524].includes(code);
        const delay = Number(response.headers.get("retry-after") ?? 0);
        const why =
          code === 429
            ? "请求过于频繁"
            : transient
              ? "服务暂时不可用或网关超时"
              : [401, 403].includes(code)
                ? "请检查模型档案的访问权限"
                : "请检查模型档案和图片支持";
        throw new VisionError(
          "视觉模型请求失败（" + code + "），" + why,
          tryJson || (transient && delay <= 10),
          tryJson ? 0 : Math.max(650, delay * 1000),
        );
      }
      touch();
      return await readReply(response, responses, combined, touch);
    } catch (error) {
      signal.throwIfAborted();
      retry = timeout.signal.aborted
        ? new VisionError("视觉模型连续 " + seconds + " 秒未响应，已超时", true)
        : error instanceof VisionError
          ? error
          : new VisionError(
              error instanceof SyntaxError
                ? "视觉模型的回复不完整，未执行这一步"
                : "视觉模型连接中断，请检查网络与模型地址",
              true,
            );
      if (!retry.retryable || attempt) throw retry;
    } finally {
      clearTimeout(timer!);
      clearTimeout(notice);
    }
    endpoint.onVisionWait?.("视觉请求未完成，正在重试");
    await wait(retry.delay, undefined, { signal });
  }
}
