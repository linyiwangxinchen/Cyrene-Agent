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
    const request = adapter.buildRequest(fitModelRequestToWindow(adapter, input.settings, {
      model: input.settings.model, messages: input.messages, stream: false,
      // 推理和正文共享输出额度，预留与主请求相同的 8192 基础预算，再按窗口约束缩小。
      maxTokens: reasoning.control !== "none" && input.settings.reasoning?.mode !== "off" ? 8192 : 600,
    }), input.settings);
    const response = await (input.fetchFn ?? fetch)(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal: controller.signal,
    });
    if (!response.ok) return { kind: "error", reason: `http_${response.status}` };

    const raw = await response.json();
    let parsedResponse;
    try {
      parsedResponse = adapter.parseResponse(raw);
    } catch {
      return { kind: "invalid", reason: "invalid_provider_response" };
    }
    recordRequest(input.settings.model);
    if (parsedResponse.usage) {
      recordUsage(parsedResponse.usage.input, parsedResponse.usage.output, 1, parsedResponse.usage.cachedInput, input.settings.model, parsedResponse.usage.cacheCreation);
    }
    if (parsedResponse.finishReason === "length") return { kind: "invalid", reason: "output_token_limit" };
    return input.parse === "message"
      ? parseComposedMessage(parsedResponse.text ?? "")
      : parseProactiveDecision(parsedResponse.text ?? "");
  } catch (error) {
    if (error instanceof TranscriptCompactionRequiredError) return { kind: "error", reason: error.reason };
    const name = error instanceof Error ? error.name : "";
    return { kind: "error", reason: name === "AbortError" ? "timeout" : "network_error" };
  } finally {
    clearTimeout(timer);
  }
}
