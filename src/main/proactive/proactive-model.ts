import { recordUsage, recordRequest } from "../token-usage-store";
import { fitModelRequestToWindow } from "../orchestrator/harness/request-budget";
import { TranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error";
import {
  getAdapterForConfig,
  type ChatMessage,
  type VendorConfig,
} from "../orchestrator/vendors";
import { parseComposedMessage, parseProactiveDecision, type ProactiveModelDecision } from "./proactive-prompt";
import { resolveConfiguredReasoningCapability } from "../../shared/manual-reasoning";
import { isExplicitStreamRequired } from "../orchestrator/vendors/stream-support";

export type ProactiveModelResult =
  | ProactiveModelDecision
  | { kind: "error"; reason: string };

export interface RunProactiveModelInput {
  settings: VendorConfig;
  messages: ChatMessage[];
  timeoutMs: number;
  fetchFn?: typeof fetch;
  /** decision: the JSON send/hold/drop step; message: the plain-text compose step. */
  parse?: "decision" | "message";
}

function containsToolContent(messages: ChatMessage[]): boolean {
  return messages.some((message) => (
    message.role === "tool" ||
    Boolean(message.toolCallId) ||
    Boolean(message.toolCalls?.length)
  ));
}

export async function runProactiveModel(input: RunProactiveModelInput): Promise<ProactiveModelResult> {
  if (containsToolContent(input.messages)) {
    return { kind: "error", reason: "tool_content_forbidden" };
  }

  const adapter = getAdapterForConfig(input.settings);
  const reasoning = resolveConfiguredReasoningCapability(adapter.capability.id, input.settings.model, input.settings.manualReasoning);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, input.timeoutMs));
  try {
    const bounded = fitModelRequestToWindow(adapter, input.settings, {
      model: input.settings.model, messages: input.messages, stream: false,
      // 推理和正文共享输出额度，预留与主请求相同的 8192 基础预算，再按窗口约束缩小。
      maxTokens: reasoning.control !== "none" && input.settings.reasoning?.mode !== "off" ? 8192 : 600,
    });
    const request = adapter.buildRequest(bounded, input.settings);
    const response = await (input.fetchFn ?? fetch)(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
    });
    let parsedResponse;
    if (!response.ok) {
      // Same explicit refusal rule as chat. Never retry a generation, a partial
      // response, a network error or a caller-supplied HTTP transport elsewhere.
      if (input.fetchFn || ![400, 422].includes(response.status) || !isExplicitStreamRequired({
        status:response.status, responseBody:(await response.text()).slice(0,8192),
      })) return { kind: "error", reason: `http_${response.status}` };
      controller.signal.throwIfAborted();
      const { streamChatWithAiSdk } = await import("../orchestrator/vendors/model-runtime.js");
      parsedResponse = await streamChatWithAiSdk({ adapter, config:input.settings,
        request:{...bounded,stream:true}, timeoutMs:input.timeoutMs, signal:controller.signal });
    } else {
      try {
        parsedResponse = adapter.parseResponse(await response.json());
      } catch {
        if (controller.signal.aborted) return { kind:"error", reason:"timeout" };
        return { kind: "invalid", reason: "invalid_provider_response" };
      }
    }
    controller.signal.throwIfAborted();
    recordRequest(input.settings.model);
    if (parsedResponse.usage) {
      recordUsage(parsedResponse.usage.input, parsedResponse.usage.output, 1, parsedResponse.usage.cachedInput, input.settings.model, parsedResponse.usage.cacheCreation);
    }
    if (parsedResponse.finishReason === "length") return { kind: "invalid", reason: "output_token_limit" };
    if (parsedResponse.toolCalls?.length || parsedResponse.finishReason === "tool_calls") return { kind: "invalid", reason: "unexpected_tool_call" };
    return input.parse === "message"
      ? parseComposedMessage(parsedResponse.text ?? "")
      : parseProactiveDecision(parsedResponse.text ?? "");
  } catch (error) {
    if (error instanceof TranscriptCompactionRequiredError) return { kind: "error", reason: error.reason };
    const name = error instanceof Error ? error.name : "";
    return { kind: "error", reason: controller.signal.aborted || name === "AbortError" ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timer);
  }
}
