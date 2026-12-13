import { recordUsage, recordRequest } from "../token-usage-store";
import { requestText } from "../orchestrator/vendors/text-request";
import { getModelRequestDiagnostics } from "../../shared/model-request-diagnostics";
import { TranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error";
import {
  getAdapterForConfig,
  type ChatMessage,
  type VendorConfig,
} from "../orchestrator/vendors";
import { parseComposedMessage, parseProactiveDecision, type ProactiveModelDecision } from "./proactive-prompt";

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

  try {
    const parsedResponse = await requestText({
      adapter: getAdapterForConfig(input.settings), config: input.settings,
      request: { messages: input.messages }, timeoutMs: input.timeoutMs, fetchFn: input.fetchFn,
    });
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
    const { category, httpStatus } = getModelRequestDiagnostics(error);
    if (category === "TIMEOUT" || category === "CANCELLED") return { kind: "error", reason: "timeout" };
    if (category === "OUTPUT_LIMIT") return { kind: "invalid", reason: "output_token_limit" };
    if (httpStatus && httpStatus >= 400) return { kind: "error", reason: "http_" + httpStatus };
    if (category === "RESPONSE_FORMAT" || httpStatus === 200) return { kind: "invalid", reason: "invalid_provider_response" };
    return { kind: "error", reason: "network_error" };
  }
}
