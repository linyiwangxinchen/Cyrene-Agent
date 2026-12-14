import { networkFailure } from "../../transport-failure";
import { readRetryAfterMs } from "../../vendors/model-retry-policy";
import type { ToolErrorCategory } from "./tool-execution-error";

/** Transport failures can be ambiguous after a write. Explicit HTTP failures take precedence over nested socket codes. */
export function toolTransportFailure(error: unknown): { category: ToolErrorCategory; code: string; retryAfterMs?: number } | undefined {
  const http = error as { status?: number; statusCode?: number; response?: { status?: number } } | null;
  const status = http?.status ?? http?.statusCode ?? http?.response?.status;
  const failure = !status ? networkFailure(error) : undefined;
  const category = status === 429 ? "rate_limited"
    : status === 408 || status === 504 ? "timeout"
      : status && [500, 502, 503, 529].includes(status) ? "transient"
        : failure ? failure.category === "TIMEOUT" ? "timeout" : "transient" : undefined;
  return category ? {
    category, code: status ? `HTTP_${status}` : failure?.code ?? "E_TOOL_NETWORK", retryAfterMs: readRetryAfterMs(error),
  } : undefined;
}
