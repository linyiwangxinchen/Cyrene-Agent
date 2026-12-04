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
  { compaction = false }: { compaction?: boolean } = {},
): Generate {
  // DeepSeek Messages 中转的非流式 thinking 可能没有签名，流式可以直接收集摘要正文。
  let streaming = transport === "responses" || (compaction && transport === "anthropic");
  return async input => {
    let receivedDelta = false;
    const send = () => (streaming ? stream : generate)({ ...input, request: { ...input.request, stream: streaming },
      onDelta(delta) { receivedDelta = true; input.onDelta?.(delta); } });
    try {
      return await send();
    } catch (error) {
      const incompatible = streaming ? isExplicitStreamUnsupported(error, { requireHttpStatus: true }) : isExplicitStreamRequired(error);
      if (receivedDelta || input.signal?.aborted || !incompatible) throw error;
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
