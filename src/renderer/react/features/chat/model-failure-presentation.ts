import type { ModelFailureInfo } from "../../../../shared/model-error";

const CATEGORY_KEYS: Record<ModelFailureInfo["category"], string> = {
  AUTH: "auth", PERMISSION: "permission", BILLING: "billing", QUOTA: "quota",
  RATE_LIMIT: "rateLimit", INVALID_REQUEST: "invalidRequest", NOT_FOUND: "notFound",
  CONTEXT_LIMIT: "contextLimit", PAYLOAD_TOO_LARGE: "payloadTooLarge", CONTENT_POLICY: "contentPolicy",
  CONFLICT: "conflict", TIMEOUT: "timeout", NETWORK: "network", OVERLOADED: "overloaded",
  SERVER_ERROR: "serverError", UNAVAILABLE: "unavailable", CANCELLED: "cancelled",
  RESPONSE_FORMAT: "responseFormat", OUTPUT_LIMIT: "outputLimit", UNKNOWN: "unknown",
};

/** 兼容旧记录把本地解析码保存在 vendorCode 的情况。 */
export function modelFailureRuntimeCode(failure: ModelFailureInfo): string | undefined {
  return failure.runtimeCode ?? (failure.vendorCode === "E_MODEL_RESPONSE_PARSE_FAILED" ? failure.vendorCode : undefined);
}

export function modelFailureCategoryKey(failure: ModelFailureInfo): string {
  if (failure.category === "UNKNOWN" && modelFailureRuntimeCode(failure) === "E_MODEL_RESPONSE_PARSE_FAILED") return "responseFormat";
  return CATEGORY_KEYS[failure.category] ?? "unknown";
}
