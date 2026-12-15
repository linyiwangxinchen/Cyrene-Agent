import map from "./model-error-map.json";
import { redactDiagnostic } from "./provider-message";
import { networkFailure } from "../transport-failure";
import type { ModelErrorCategory, ModelFailureInfo, ModelRuntimeCode } from "../../../shared/model-error";

type Entry = { category: ModelErrorCategory; retryable?: boolean | "conditional" };
type ProviderMap = {
  http?: Record<string, Entry>;
  business_codes?: Record<string, Entry>;
  codes?: Record<string, Entry>;
  types?: Record<string, Entry>;
  structured_codes?: Record<string, ModelErrorCategory>;
  http_fallback?: Record<string, ModelErrorCategory>;
  message_overrides?: Array<{ code?: string; contains: string[]; category: ModelErrorCategory; retryable?: boolean | "conditional" }>;
  docsUrl?: string;
};

const providers = (map as { providers: Record<string, ProviderMap> }).providers;
const providerAliases: Record<string, string> = { openai: "chatgpt", anthropic: "claude", doubao_seed: "doubao", xai_grok: "grok" };
const RUNTIME_CODES = new Set(["E_MODEL_REQUEST_FAILED", "E_MODEL_REQUEST_TIMEOUT", "E_MODEL_HTTP_ERROR", "E_MODEL_RESPONSE_PARSE_FAILED"]);
const HTTP_CATEGORIES: Record<number, ModelErrorCategory> = {
  400: "INVALID_REQUEST", 401: "AUTH", 402: "BILLING", 403: "PERMISSION", 404: "NOT_FOUND",
  408: "TIMEOUT", 409: "CONFLICT", 413: "PAYLOAD_TOO_LARGE", 422: "INVALID_REQUEST", 429: "RATE_LIMIT",
  502: "UNAVAILABLE", 503: "UNAVAILABLE", 504: "TIMEOUT", 529: "OVERLOADED",
};

// OpenAI 兼容中转可以在正常的 HTTP 响应内发送错误帧。只读取结构化标识，
// 不用服务商原文推断是否重发，也不接受 SDK 为解析失败补写的 HTTP 状态。
const FRAME_CATEGORIES = new Map<string, ModelErrorCategory>([
  ["invalid_api_key", "AUTH"], ["authentication_error", "AUTH"], ["unauthorized", "AUTH"],
  ["permission_denied", "PERMISSION"], ["permission_error", "PERMISSION"], ["forbidden_error", "PERMISSION"],
  ["invalid_request", "INVALID_REQUEST"], ["invalid_request_error", "INVALID_REQUEST"], ["bad_request", "INVALID_REQUEST"],
  ["model_not_found", "NOT_FOUND"], ["not_found_error", "NOT_FOUND"], ["billing_error", "BILLING"],
  ["content_policy_violation", "CONTENT_POLICY"], ["content_filter", "CONTENT_POLICY"], ["safety_violation", "CONTENT_POLICY"],
  ["max_output_tokens", "OUTPUT_LIMIT"], ["cancelled", "CANCELLED"], ["canceled", "CANCELLED"],
  ["rate_limit_exceeded", "RATE_LIMIT"], ["rate_limit_error", "RATE_LIMIT"], ["rate_limit", "RATE_LIMIT"],
  ["overloaded", "OVERLOADED"], ["overloaded_error", "OVERLOADED"], ["server_is_overloaded", "OVERLOADED"],
  ["server_error", "SERVER_ERROR"], ["internal_server_error", "SERVER_ERROR"], ["internal_error", "SERVER_ERROR"],
  ["upstream_error", "SERVER_ERROR"], ["upstream_timeout", "TIMEOUT"], ["upstream_unavailable", "UNAVAILABLE"],
  ["api_error", "SERVER_ERROR"], ["temporarily_unavailable", "UNAVAILABLE"], ["service_unavailable", "UNAVAILABLE"],
  ["timeout", "TIMEOUT"], ["timeout_error", "TIMEOUT"], ["request_timeout", "TIMEOUT"],
  ["stream_incomplete", "NETWORK"], ["stream_disconnected", "NETWORK"],
]);

function frameCategory(code?: string): ModelErrorCategory | undefined {
  if (!code) return;
  if (/^[45]\d\d$/.test(code)) return HTTP_CATEGORIES[Number(code)] ?? (code === "425" ? "UNAVAILABLE"
    : code.startsWith("5") ? "SERVER_ERROR" : "INVALID_REQUEST");
  return FRAME_CATEGORIES.get(code.toLowerCase());
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function safeString(value: unknown): string | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const result = String(value).trim();
  return result && result.length <= 160 && !/[\r\n]/.test(result) ? result : undefined;
}

export function classifyModelFailure(input: {
  provider: string; model: string; status?: number; error?: unknown; secrets?: (string | undefined)[];
}): ModelFailureInfo {
  const publicField = (value: unknown): string | undefined => {
    const field = safeString(value);
    return field && redactDiagnostic(field, ...(input.secrets ?? [])) === field ? field : undefined;
  };
  const provider = providerAliases[input.provider.toLowerCase()] ?? input.provider.toLowerCase();
  const table = providers[provider];
  const root = record(input.error);
  const protocolDetails = record(root?.providerDetails);
  const network = networkFailure(input.error);
  const response = record(root?.response);
  const responseData = record(response?.data);
  let sdkBody: Record<string, unknown> | undefined;
  if (typeof root?.responseBody === "string") {
    try { sdkBody = record(JSON.parse(root.responseBody)); } catch { /* 非 JSON 错误体没有可提取的字段 */ }
  }
  const bodyError = record(root?.error) ?? record(response?.error) ?? record(responseData?.error)
    ?? record(sdkBody?.error) ?? record(record(sdkBody?.response)?.error);
  const status = input.status ?? (typeof root?.status === "number" ? root.status : undefined)
    ?? (typeof protocolDetails?.status === "number" ? protocolDetails.status : undefined)
    ?? (typeof root?.statusCode === "number" ? root.statusCode : undefined)
    ?? (typeof response?.status === "number" ? response.status : undefined);
  const runtimeCode = typeof root?.code === "string" && RUNTIME_CODES.has(root.code) ? root.code as ModelRuntimeCode : undefined;
  const vendorCode = publicField(bodyError?.code ?? protocolDetails?.vendorCode ?? root?.vendorCode
    ?? (runtimeCode ? undefined : root?.code) ?? root?.error_code ?? root?.errorCode) ?? network?.code;
  const vendorType = publicField(bodyError?.type ?? bodyError?.status ?? protocolDetails?.vendorType ?? root?.vendorType ?? root?.type ?? root?.error_type);
  const sdkHeaders = record(root?.responseHeaders);
  const requestId = publicField(root?.request_id ?? root?.requestId ?? root?.["x-request-id"] ?? protocolDetails?.requestId ?? root?.id
    ?? sdkHeaders?.["x-request-id"] ?? sdkHeaders?.["request-id"]);
  let entry: Entry | undefined = vendorCode
    ? table?.business_codes?.[vendorCode] ?? table?.codes?.[vendorCode]
    : undefined;
  const providerMessage = safeString(bodyError?.message ?? root?.message)?.toLowerCase();
  const messageOverride = table?.message_overrides?.find((override) =>
    (!override.code || override.code === vendorCode)
    && providerMessage
    && override.contains.some((needle) => providerMessage.includes(needle.toLowerCase())));
  if (messageOverride) entry = { category: messageOverride.category, retryable: messageOverride.retryable };
  if (!entry && vendorCode && table?.structured_codes?.[vendorCode]) {
    entry = { category: table.structured_codes[vendorCode] };
  }
  // 兼容协议的端点可能只传标准错误码，并未配置成原厂 provider。
  if (!entry && [vendorCode, vendorType].some(code => code === "context_length_exceeded" || code === "model_context_window_exceeded")) {
    entry = { category: "CONTEXT_LIMIT", retryable: false };
  }
  if (!entry && (status === 413 || [vendorCode, vendorType].includes("request_too_large"))) {
    entry = { category: "PAYLOAD_TOO_LARGE", retryable: false };
  }
  if (!entry && [vendorCode, vendorType].some(code =>
    code === "insufficient_quota" || code === "organization_usage_limit_exceeded" || code === "billing_hard_limit_reached")) {
    entry = { category: "QUOTA", retryable: false };
  }
  if (!entry && vendorType) entry = table?.types?.[vendorType];
  if (!entry && status !== undefined && status >= 200 && status < 300) {
    const category = frameCategory(vendorCode) ?? frameCategory(vendorType);
    if (category) entry = { category };
  }
  if (!entry && status) entry = table?.http?.[String(status)];
  if (!entry && status) {
    const category = table?.http_fallback?.[String(status)];
    if (category) entry = { category, retryable: status === 429 || status >= 500 };
  }
  // Message heuristics are intentionally disabled: provider text is not a stable code surface.
  const category = entry?.category
    ?? (status !== undefined ? HTTP_CATEGORIES[status] ?? (status >= 500 ? "SERVER_ERROR" : undefined) : undefined)
    ?? network?.category ?? networkFailure({ code: vendorCode })?.category
    ?? (runtimeCode === "E_MODEL_RESPONSE_PARSE_FAILED" ? "RESPONSE_FORMAT" : "UNKNOWN");
  return {
    provider, model: input.model, category,
    ...(Number.isInteger(status) ? { status } : {}),
    ...(vendorCode ? { vendorCode } : {}), ...(vendorType ? { vendorType } : {}),
    ...(runtimeCode ? { runtimeCode } : {}),
    ...(requestId ? { requestId } : {}), ...(table?.docsUrl ? { docsUrl: table.docsUrl } : {}),
    ...(entry?.retryable !== undefined ? { retryable: entry.retryable } : {}),
  };
}
