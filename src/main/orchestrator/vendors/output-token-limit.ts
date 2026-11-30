import { createTranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";
import { getVendorRuntimeSettings } from "./runtime-settings";
import { isArkSeed2, isDashScopeEndpoint } from "./model-output-bounds";
import type { ChatRequest, Transport, VendorConfig } from "./types";

const OUTPUT_FIELDS = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;

export function requestedOutputLimit(requested: number | undefined, fields?: Record<string, unknown>): number | undefined {
  let limit = requested;
  for (const key of OUTPUT_FIELDS) {
    const value = fields?.[key];
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      limit = limit === undefined ? value : Math.min(limit, value);
    }
  }
  return limit;
}

// 百炼 Chat 的 max_completion_tokens 同时限制推理和正文；旧 Max/Plus 等别名并非都支持。
// https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions
function dashScopeHasCompletionLimit(model: string): boolean {
  return /^(?:qwen3\.[78]-max|qwen4-max|qwen3\.[5-8]-(?:plus|flash)|kimi-k(?:2\.[567]|3(?:\.1)?)|minimax-m(?:2\.[57]|3(?:\.1)?)|deepseek-v4(?:\.1)?-(?:flash|pro))(?:-|$)/i.test(model)
    || /^(?:glm-5(?:\.[123])?|glm-5\.2-fast-preview|zhipu\/glm-5(?:\.[123])?(?:-flashx?)?)$/i.test(model);
}

// 这些百炼 Responses 型号的 max_output_tokens 只限制正文。
// https://www.alibabacloud.com/help/en/model-studio/qwen-api-via-openai-responses
function dashScopeCountsAnswerOnly(model: string): boolean {
  return /^(?:qwen3\.[567]-|qwen3-max(?:-|$)|deepseek-v4[.-]|glm-5\.[23](?:-|$)|kimi-k3(?:[.-]|$))/i.test(model);
}

/** 按将要发送的控制字段验证；生图策略等后置转换也可能移除关闭思考所需的字段。 */
export function checkResponsesTotalOutputLimit(body: Record<string, unknown>, request: ChatRequest, url: string): void {
  if (!request.requireTotalOutputLimit) return;
  // https://docs.x.ai/developers/model-capabilities/text/best-practices
  if (["api.x.ai", "us.api.x.ai"].includes(new URL(url).hostname) && request.model === "grok-4.7") {
    throw createTranscriptCompactionRequiredError(undefined, "provider_reasoning_limit");
  }
  if (!isDashScopeEndpoint(url) || !dashScopeCountsAnswerOnly(request.model)) return;
  const effort = (body.reasoning as { effort?: unknown } | undefined)?.effort;
  if (effort === "none" || (effort === undefined && body.enable_thinking === false)) return;
  throw createTranscriptCompactionRequiredError(undefined, "provider_reasoning_limit");
}

/** 正文额度与手动思考额度共用 Messages 的 max_tokens。只调整明确采用预算的配置。 */
export function fitAnthropicThinking(body: Record<string, unknown>, limit: number, config: VendorConfig): void {
  const thinking = body.thinking as { type?: unknown; budget_tokens?: unknown } | undefined;
  if (thinking?.type !== "enabled" || typeof thinking.budget_tokens !== "number") return;
  const minimum = /claude-/i.test(config.model) ? 1024 : 1;
  if (limit <= minimum) {
    throw createTranscriptCompactionRequiredError(undefined, "thinking_output_too_small");
  }
  body.thinking = { ...thinking, budget_tokens: Math.min(thinking.budget_tokens, limit - 1) };
}

/** 在扩展参数和手动推理片段合并后，只发送本协议认可的一种输出上限。 */
export function applyOutputTokenLimit(body: Record<string, unknown>, request: ChatRequest,
  config: VendorConfig, transport: Transport, url: string, defaultLimit?: number): void {
  const completionField = body.max_completion_tokens !== undefined;
  let limit = requestedOutputLimit(request.maxTokens, body);
  for (const field of OUTPUT_FIELDS) {
    delete body[field];
  }
  if (getVendorRuntimeSettings(config).disableMaxToken) {
    if (request.requireTotalOutputLimit) {
      throw createTranscriptCompactionRequiredError(undefined, "output_limit_disabled");
    }
    return;
  }
  limit ??= defaultLimit;
  if (limit === undefined) return;
  const dashScope = transport === "openai" && isDashScopeEndpoint(url);
  const openAIReasoner = new URL(url).hostname === "api.openai.com"
    && /^(?:o\d+(?:-|$)|gpt-[56](?:\.\d+)?(?:-|$))/i.test(request.model);
  if (transport === "responses") {
    checkResponsesTotalOutputLimit(body, request, url);
    body.max_output_tokens = limit;
  } else if (transport === "openai" && (completionField || openAIReasoner || (dashScope && dashScopeHasCompletionLimit(request.model))
    || (request.requireTotalOutputLimit && isArkSeed2(url, request.model)))) {
    body.max_completion_tokens = limit;
  } else {
    if (transport === "anthropic") {
      // 记忆提取直接调用本适配器，旧 Haiku 的物理上限低于该入口的 5000-token 预算。
      if (/^claude-3-haiku(?:-|$)/i.test(request.model)) limit = Math.min(limit, 4096);
      fitAnthropicThinking(body, limit, config);
    }
    body.max_tokens = limit;
    // 旧千问混合模型的 Chat 接口分别限制思考和正文，仅在必须守住总额时拆分。
    if (transport === "openai" && dashScope && request.requireTotalOutputLimit && body.enable_thinking !== false
      && /^(?:qwen-(?:plus|flash)(?:-|$)|qwen3(?:[.-]|$))/i.test(request.model)) {
      if (limit < 2 || body.reasoning_effort !== undefined) {
        throw createTranscriptCompactionRequiredError(undefined, "provider_reasoning_limit");
      }
      const existing = body.thinking_budget;
      const thinking = typeof existing === "number" && Number.isSafeInteger(existing) && existing >= 0
        ? Math.min(existing, limit - 1) : Math.floor(limit / 2);
      body.thinking_budget = thinking;
      body.max_tokens = limit - thinking;
    }
  }
}
