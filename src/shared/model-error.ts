export type ModelErrorCategory =
  | "AUTH" | "PERMISSION" | "BILLING" | "QUOTA" | "RATE_LIMIT" | "INVALID_REQUEST"
  | "NOT_FOUND" | "CONTEXT_LIMIT" | "PAYLOAD_TOO_LARGE" | "CONTENT_POLICY" | "CONFLICT"
  | "TIMEOUT" | "NETWORK" | "OVERLOADED" | "SERVER_ERROR" | "UNAVAILABLE" | "CANCELLED" | "RESPONSE_FORMAT" | "OUTPUT_LIMIT" | "UNKNOWN";

export type ModelRuntimeCode = "E_MODEL_REQUEST_FAILED" | "E_MODEL_REQUEST_TIMEOUT" | "E_MODEL_HTTP_ERROR" | "E_MODEL_RESPONSE_PARSE_FAILED";
const MODEL_RUNTIME_CODES: readonly string[] = ["E_MODEL_REQUEST_FAILED", "E_MODEL_REQUEST_TIMEOUT", "E_MODEL_HTTP_ERROR", "E_MODEL_RESPONSE_PARSE_FAILED"];
export type ModelResponseIssue = "missing_terminal" | "reasoning_only" | "invalid_tool_input" | "invalid_response_schema";
const MODEL_RESPONSE_ISSUES: readonly string[] = ["missing_terminal", "reasoning_only", "invalid_tool_input", "invalid_response_schema"];

export const MAX_PROVIDER_MESSAGE = 4096;

export interface ModelFailureInfo {
  /** Display-only, bounded and redacted. Never append to the conversation or prompt. */
  providerMessage?: string;
  provider: string;
  model: string;
  category: ModelErrorCategory;
  status?: number;
  vendorCode?: string;
  /** 应用自身诊断码，与服务端返回的 vendorCode 分开显示。 */
  runtimeCode?: ModelRuntimeCode;
  /** 固定诊断原因，不包含响应正文、工具参数或异常原文。 */
  responseIssue?: ModelResponseIssue;
  vendorType?: string;
  requestId?: string;
  docsUrl?: string;
  retryable?: boolean | "conditional";
  /** 本次模型请求已实际发起的自动重试次数，不含首次请求。 */
  retryCount?: number;
}

export function isModelFailureInfo(value: unknown): value is ModelFailureInfo {
  if (typeof value !== "object" || value === null) return false;
  const info = value as Record<string, unknown>;
  return typeof info.provider === "string" && typeof info.model === "string"
    && typeof info.category === "string" && ["AUTH", "PERMISSION", "BILLING", "QUOTA", "RATE_LIMIT", "INVALID_REQUEST", "NOT_FOUND", "CONTEXT_LIMIT", "PAYLOAD_TOO_LARGE", "CONTENT_POLICY", "CONFLICT", "TIMEOUT", "NETWORK", "OVERLOADED", "SERVER_ERROR", "UNAVAILABLE", "CANCELLED", "RESPONSE_FORMAT", "OUTPUT_LIMIT", "UNKNOWN"].includes(info.category)
    && (info.providerMessage === undefined || (typeof info.providerMessage === "string" && info.providerMessage.length <= MAX_PROVIDER_MESSAGE))
    && (info.runtimeCode === undefined || (typeof info.runtimeCode === "string" && MODEL_RUNTIME_CODES.includes(info.runtimeCode)))
    && (info.responseIssue === undefined || (typeof info.responseIssue === "string" && MODEL_RESPONSE_ISSUES.includes(info.responseIssue)))
    && (info.retryCount === undefined || (typeof info.retryCount === "number" && Number.isSafeInteger(info.retryCount) && info.retryCount >= 0))
    && (info.status === undefined || (typeof info.status === "number" && Number.isInteger(info.status)))
    && ["vendorCode", "vendorType", "requestId", "docsUrl"].every((key) => info[key] === undefined || typeof info[key] === "string");
}
