import { runToneReview } from "./tone-review";
import { fitModelRequestToWindow } from "./harness/request-budget";
import { streamChatWithSdk } from "./vendors/sdk-stream/runtime";
import { generateChatWithAiSdk } from "./vendors/model-runtime";
import { isExplicitStreamUnsupported } from "./vendors/stream-support";
import type { ChatMessage, ChatRequest, ChatResponse, ChatVendorAdapter, VendorConfig } from "./vendors/types";

/** Read before projection removes internal-message metadata. */
export function toneReviewUserText(messages: readonly ChatMessage[]): string {
  const message = messages.filter(item => item.role === "user" && item.visibility !== "internal").at(-1);
  return typeof message?.content === "string" ? message.content
    : (message?.content ?? []).filter(block => block.type === "text").map(block => block.text).join("\n");
}

/** Auxiliary calls use the same model and scoped context, with no tools or side effects. */
export async function reviewToneResponse(input: {
  request: ChatRequest;
  currentUserText?: string;
  response: ChatResponse;
  adapter: ChatVendorAdapter;
  config: VendorConfig;
  signal?: AbortSignal;
  timeoutMs?: number;
  streamChat?: typeof streamChatWithSdk;
  generateChat?: typeof generateChatWithAiSdk;
  onUsage?: (usage: ChatResponse["usage"]) => void;
}): Promise<ChatResponse> {
  const config = { ...input.config, imageGeneration: undefined };
  const review = await runToneReview({
    request: input.request, draft: input.response, signal: input.signal, timeoutMs: input.timeoutMs,
    currentUserText: input.currentUserText,
    onCall: call => input.onUsage?.(call.usage),
    generate: async (request, context) => {
      const bounded = fitModelRequestToWindow(input.adapter, config, { ...request, stream: true });
      const args = { adapter: input.adapter, config, request: bounded,
        signal: context.signal, timeoutMs: context.timeoutMs };
      let receivedDelta = false;
      try {
        return await (input.streamChat ?? streamChatWithSdk)({ ...args,
          onDelta: () => { receivedDelta = true; } });
      } catch (error) {
        if (receivedDelta || context.signal.aborted || !isExplicitStreamUnsupported(error)) throw error;
        return (input.generateChat ?? generateChatWithAiSdk)({ ...args, request: { ...bounded, stream: false } });
      }
    },
  });
  input.signal?.throwIfAborted();
  let usage = input.response.usage && { ...input.response.usage };
  for (const call of review.calls) {
    if (!call.usage) continue;
    usage = {
      input: (usage?.input ?? 0) + call.usage.input,
      output: (usage?.output ?? 0) + call.usage.output,
      cachedInput: (usage?.cachedInput ?? 0) + (call.usage.cachedInput ?? 0),
      cacheCreation: (usage?.cacheCreation ?? 0) + (call.usage.cacheCreation ?? 0),
    };
  }
  if (review.status !== "rewritten") return { ...input.response, usage };
  // Old provider replay blocks contain the draft. Only the checked text may enter history.
  return { ...input.response, text: review.text, usage, thinking: undefined, raw: undefined,
    structuredValue: undefined,
    assistantMessage: { role: "assistant", content: review.text,
      ...(input.response.assistantMessage.attachments ? { attachments: input.response.assistantMessage.attachments } : {}) },
  };
}
