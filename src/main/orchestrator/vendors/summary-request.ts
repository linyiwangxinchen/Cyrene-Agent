import type { ModelRunInput } from "./model-runtime";
import type { ChatResponse, Transport } from "./types";
import { isExplicitStreamRequired, isExplicitStreamUnsupported } from "./stream-support";
import { createTranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";

type Generate = (input: ModelRunInput) => Promise<ChatResponse>;

/** 一次压缩的所有分片和最终合并复用已协商的协议模式。 */
export function createSummaryRequester(
  transport: Transport,
  generate: Generate,
  stream: Generate,
  { compaction = false, preferStreaming = false }: { compaction?: boolean; preferStreaming?: boolean } = {},
): Generate {
  // DeepSeek Messages 中转的非流式 thinking 可能没有签名，流式可以直接收集摘要正文。
  let streaming = preferStreaming || transport === "responses" || (compaction && transport === "anthropic");
  return async input => {
    const started = Date.now();
    let receivedDelta = false;
    let buffered: Response | undefined;
    const remaining = () => input.timeoutMs > 0 ? Math.max(1, input.timeoutMs - (Date.now() - started)) : input.timeoutMs;
    const fetchFn: typeof fetch = async (url, init) => {
      const response = await (input.fetchFn ?? fetch)(url, init);
      // Some relays accept stream=true but answer JSON. Save that one accepted reply for the SDK's JSON decoder.
      if (response.ok && /^application\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get("content-type") ?? "")) {
        // Keep the original signal and idle deadline attached while reading a slow JSON body.
        const data = await response.arrayBuffer();
        buffered = new Response(data, { status: response.status, headers: response.headers });
        throw new Error("BUFFERED_MODEL_RESPONSE");
      }
      return response;
    };
    const send = () => (streaming ? stream : generate)({ ...input, timeoutMs: remaining(),
      ...(preferStreaming && streaming ? { fetchFn } : {}),
      request: { ...input.request, stream: streaming },
      onDelta(delta) { receivedDelta = true; input.onDelta?.(delta); } });
    try {
      return await send();
    } catch (error) {
      if (receivedDelta || input.signal?.aborted || (input.timeoutMs > 0 && Date.now() - started >= input.timeoutMs)) throw error;
      if (buffered) {
        const reply = buffered;
        streaming = false;
        return generate({ ...input, request: { ...input.request, stream: false }, timeoutMs: remaining(),
          fetchFn: async () => reply });
      }
      const incompatible = streaming ? isExplicitStreamUnsupported(error, { requireHttpStatus: true }) : isExplicitStreamRequired(error);
      if (!incompatible) throw error;
      streaming = !streaming;
      return send();
    }
  };
}

export function completedSummary(response: ChatResponse): string {
  const text = response.text.trim();
  if (!text || response.refusal || response.toolCalls?.length ||
    ["length", "max_tokens", "content_filter", "tool_calls"].includes(response.finishReason)) {
    throw createTranscriptCompactionRequiredError(undefined, "invalid_summary");
  }
  return text;
}
