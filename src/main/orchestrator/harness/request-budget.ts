import { imageGenerationReady } from "../../../shared/image-generation";
import { IMAGE_TOOL } from "../vendors/image-service";
import { composePromptLayers, type PromptLayers } from "../prompt-layers";
import { getAdapterForConfig } from "../vendors";
import { modelMessageOrigin, projectModelHistory } from "../vendors/model-history";
import { DEFAULT_IMAGE_TOKEN_ESTIMATE, estimateTokens } from "../context-manager";
import type { ChatMessage, ChatRequest, ChatVendorAdapter, ToolSpec, Transport, VendorConfig } from "../vendors/types";
import { computeTokenBudget, resolveReservedOutputTokens, type TokenBudget } from "./compaction";
import { DEFAULT_HARNESS_CONFIG, type HarnessConfig } from "./types";
import { createTranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";
import { getVendorRuntimeSettings } from "../vendors/runtime-settings";
import { modelOutputBounds, needsExplicitTotalLimit, resolveModelContextWindow } from "../vendors/model-output-bounds";
import { requestedOutputLimit } from "../vendors/output-token-limit";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "../model-config";

export type HarnessBudgetConfig = Pick<HarnessConfig,
  "contextWindowTokens" | "reservedOutputTokens" | "safetyMarginTokens" | "compactionThreshold">;

/** 共享 Work、日常会话和辅助模型的最终请求检查，保留调用方原有的较小输出上限。 */
export function fitModelRequestToWindow(
  adapter: ChatVendorAdapter, vendorConfig: VendorConfig, request: ChatRequest,
  contextWindowTokens = vendorConfig.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS,
): ChatRequest {
  const requested = requestedOutputLimit(request.maxTokens, request.extraBody);
  const actualConfig = { ...vendorConfig, model: request.model, imageGeneration: request.imageGeneration };
  const window = resolveModelContextWindow(actualConfig, adapter.transport, contextWindowTokens);
  const reserved = resolveReservedOutputTokens(window);
  const config = { ...DEFAULT_HARNESS_CONFIG, contextWindowTokens: window,
    reservedOutputTokens: requested === undefined ? reserved : Math.min(reserved, requested) };
  const tools = request.tools ?? [];
  const budget = computeComposedRequestBudget(adapter, actualConfig, request.messages, tools, config);
  // 结构化输出的 JSON Schema 随请求进入模型上下文。重试附加的修复说明已经在 messages 中。
  const format = request.structuredOutput?.mode === "json_schema" ? JSON.stringify(request.structuredOutput) : "";
  budget.estimatedInput += estimateTokens(format);
  const limits = resolveRequestOutputLimits(actualConfig, adapter.transport, config, budget,
    () => estimateComposedInputForOutput(adapter, actualConfig, request.messages, tools) + Buffer.byteLength(format),
    requested, adapter.transport === "anthropic" ? 4096 : undefined);
  return { ...request, ...limits };
}

export function resolveRequestOutputLimits(
  vendor: VendorConfig, transport: Transport, config: HarnessBudgetConfig, budget: TokenBudget, inputForOutput: () => number,
  requested?: number, anthropicDefault = 32_768,
): Pick<ChatRequest, "maxTokens" | "requireTotalOutputLimit"> {
  const bounds = modelOutputBounds(vendor, transport);
  const window = Math.min(config.contextWindowTokens, bounds?.contextMaximum ?? Infinity);
  const room = Math.floor(window - config.safetyMarginTokens - budget.estimatedInput);
  if (!Number.isFinite(room) || room < Math.max(1, config.reservedOutputTokens) || budget.estimatedInput > budget.usableInputBudget) {
    throw createTranscriptCompactionRequiredError(undefined, "post_compaction_over_budget");
  }
  const reserved = Math.max(1, config.reservedOutputTokens);
  const byteRoom = Math.floor(window - config.safetyMarginTokens - inputForOutput());
  const output = Math.min(room, Math.max(reserved, byteRoom));
  const disabled = getVendorRuntimeSettings(vendor).disableMaxToken;
  const defaultUpper = transport === "anthropic" ? anthropicDefault : bounds?.defaultUpper;
  const requireTotal = needsExplicitTotalLimit(bounds, config.contextWindowTokens, output, requested, defaultUpper);
  const needsLimit = requireTotal || output < (bounds?.defaultVisible ?? defaultUpper ?? 0);
  const requestedExceedsRoom = requested !== undefined && output < requested;
  if (disabled && (needsLimit || requestedExceedsRoom) && (budget.needsCompaction || byteRoom <= reserved || requestedExceedsRoom)) {
    throw createTranscriptCompactionRequiredError(undefined, "output_limit_disabled");
  }
  // 未声明上限的老中转可能仅接受 4096。已知服务有足够空间时沿用厂商默认。
  // 推理模型的上限还包括思考内容。已开启推理的 GPT 中转与主对话共享预算，保留显式的小上限。
  const gptReasoning = transport !== "anthropic" && /^gpt-[56](?:[.-]|$)/i.test(vendor.model.trim()) && vendor.reasoning?.mode === "on";
  const automaticLimit = bounds?.automaticLimit ?? bounds?.fieldMaximum ?? (gptReasoning ? 32_768 : 4096);
  const desired = requested ?? (transport === "anthropic" ? anthropicDefault : needsLimit ? automaticLimit : undefined);
  const maxTokens = desired !== undefined ? Math.min(desired, output, bounds?.fieldMaximum ?? Infinity) : undefined;
  return { ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(requireTotal && !disabled ? { requireTotalOutputLimit: true } : {}) };
}

/** 使用实际的分层提示、运行时消息包装和本模型的私有重放估算请求。 */
export function computeHarnessRequestBudget(
  vendorConfig: VendorConfig, promptLayers: PromptLayers, messages: ChatMessage[], tools: ToolSpec[],
  config: HarnessBudgetConfig,
): TokenBudget {
  return computeComposedRequestBudget(getAdapterForConfig(vendorConfig), vendorConfig,
    composePromptLayers(promptLayers, messages).messages, tools, config);
}

export function computeComposedRequestBudget(
  adapter: ChatVendorAdapter, vendorConfig: VendorConfig, messages: ChatMessage[], tools: ToolSpec[],
  config: HarnessBudgetConfig,
): TokenBudget {
  const schemas = requestToolSchemas(adapter, vendorConfig, tools);
  const toolText = schemas.length ? JSON.stringify({ tools: schemas }) : "";
  const window = resolveModelContextWindow(vendorConfig, adapter.transport, config.contextWindowTokens);
  const inputMaximum = modelOutputBounds(vendorConfig, adapter.transport)?.inputMaximum ?? window;
  // 输出很短也不能把厂商单独限制的输入空间借回来。
  const reserved = Math.max(config.reservedOutputTokens, window - inputMaximum);
  return computeTokenBudget(toolText, [], messages, window, reserved,
    config.safetyMarginTokens, config.compactionThreshold, modelMessageOrigin(adapter, vendorConfig));
}

function requestToolSchemas(adapter: ChatVendorAdapter, vendorConfig: VendorConfig, tools: ToolSpec[]): object[] {
  const specs = imageGenerationReady(vendorConfig.imageGeneration) ? [...tools, IMAGE_TOOL] : tools;
  return specs.map(({ name, description, parameters }) => {
    if (adapter.transport === "anthropic") return { name, description, input_schema: parameters };
    const fn = { name, description, parameters, strict: false };
    return adapter.transport === "responses" ? { type: "function", ...fn } : { type: "function", function: fn };
  });
}

/** 输出需要借用预留以外的空间时，用实际消息投影的文本字节数及图片成本保守估算。 */
export function estimateComposedInputForOutput(
  adapter: ChatVendorAdapter, config: VendorConfig, messages: ChatMessage[], tools: ToolSpec[],
): number {
  const visible = projectModelHistory(messages, modelMessageOrigin(adapter, config), undefined,
    image => ({ mediaType: image.mediaType, data: "" }));
  let imageCost = 0;
  const projected = visible.map(message => {
    if (typeof message.content === "string") return message;
    const content = message.content.map(part => {
      if (part.type === "image" || part.type === "file" || part.type === "reasoning-file") {
        imageCost += DEFAULT_IMAGE_TOKEN_ESTIMATE;
        return { type: part.type, providerOptions: part.providerOptions };
      }
      if (part.type === "tool-result" && part.output.type === "content") {
        const value = part.output.value.map(block => {
          if (block.type === "text" || block.type === "custom") return block;
          imageCost += DEFAULT_IMAGE_TOKEN_ESTIMATE;
          return { type: block.type };
        });
        return { ...part, output: { ...part.output, value } };
      }
      return part;
    });
    return { ...message, content };
  });
  const schemas = requestToolSchemas(adapter, config, tools);
  return imageCost + Buffer.byteLength(JSON.stringify({ model: config.model, messages: projected,
    ...(schemas.length ? { tools: schemas } : {}) }), "utf8");
}
