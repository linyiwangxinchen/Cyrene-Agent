/**
 * Harness LLM 调用层
 *
 * 职责：怎么跟模型供应商对话——流式优先、非流式兜底、用量记账、压缩摘要请求。
 * 全部为显式参数的纯函数，不依赖 HarnessRun 运行上下文。
 *
 * 调用方：
 * - cyrene-harness.ts 的 callRoundLLM（主循环每轮请求）
 * - cyrene-harness.ts 的 runCompaction（mid-loop 压缩摘要）
 */

import { getAdapterForConfig, streamChatWithSdk, generateChatWithAiSdk } from "../vendors";
import { AgentRuntimeError } from "../agent-runtime-error";
import { recordUsage, recordRequest } from "../../token-usage-store";
import type {
  ChatMessage,
  ChatRequest,
  ChatResponse,
  ToolSpec,
  VendorConfig,
} from "../vendors/types";
import { DEFAULT_HARNESS_CONFIG, type HarnessConfig } from "./types";
import { computeComposedRequestBudget, estimateComposedInputForOutput, resolveRequestOutputLimits, type HarnessBudgetConfig } from "./request-budget";
import { callSummarizeModel } from "../context-manager";
import { AGENT_COMPACTION_PROMPT } from "./compaction";
import { isExplicitStreamUnsupported } from "../vendors/stream-support";
import { completedSummary, createSummaryRequester } from "../vendors/summary-request";
import { requireUsableDraft, runModelRequestWithRetry, type ModelRetryAttemptInput } from "../vendors/model-retry-runner";
import { reviewToneResponse, toneReviewUserText } from "../tone-review-runtime";
import type { ModelRetryStatus } from "../../../shared/model-retry";
import {
  composePromptLayers,
  normalizeToolSpecsForCache,
  type PromptLayers,
} from "../prompt-layers";

/**
 * 单次 LLM 调用（流式优先）。
 * 仅在零增量且明确不支持流式时降级。已显示草稿的恢复由外层重试策略统一处理。
 */
export async function callLLM(
  vendorConfig: VendorConfig,
  promptLayers: PromptLayers,
  messages: ChatMessage[],
  tools: ToolSpec[],
  config: HarnessConfig,
  signal?: AbortSignal,
  onReasoningDelta?: (delta: string) => void,
  onTextDelta?: (delta: string) => void,
  onRetryStatus?: (status: ModelRetryStatus) => void,
  firstRoundToolId?: string,
  resolveToolImage?: ChatRequest["resolveToolImage"],
  remainingExecutionMs?: () => number,
  protectImage?: () => void,
): Promise<ChatResponse> {
  const adapter = getAdapterForConfig(vendorConfig);
  const reviewEnabled = config.chatToneReviewEnabled === true && (promptLayers.mode === "chat" || config.privateChannelChat === true);
  const startedAt = Date.now();
  const remainingBudget = remainingExecutionMs ?? (() => config.totalTimeoutMs > 0
    ? config.totalTimeoutMs - (Date.now() - startedAt) : Infinity);
  const composed = composePromptLayers(promptLayers, messages);
  const budget = computeComposedRequestBudget(adapter, vendorConfig, composed.messages, tools, config);
  const outputLimits = resolveRequestOutputLimits(vendorConfig, adapter.transport, config, budget,
    () => estimateComposedInputForOutput(adapter, vendorConfig, composed.messages, tools));
  const baseRequest: ChatRequest = {
    model: vendorConfig.model,
    messages: composed.messages,
    tools: normalizeToolSpecsForCache(tools),
    ...(firstRoundToolId ? { toolChoiceIntent: { mode: "must_call", toolName: firstRoundToolId } as const } : {}),
    stream: true,
    ...outputLimits,
    promptLayers: composed.metadata,
    ...(vendorConfig.imageGeneration?.enabled ? { imageGeneration: vendorConfig.imageGeneration } : {}),
    ...(resolveToolImage ? { resolveToolImage } : {}),
  };
  // 缓存路由 hints（Kimi prompt_cache_key 等）：此前只有 ChatLoop / 压缩摘要链路注入，
  // Harness 工具循环整条链漏发；在这里统一补上，下方流式与非流式兜底共用同一份 hints。
  const chatRequest = adapter.applyCacheHints?.(baseRequest, vendorConfig) ?? baseRequest;

  const recordResponseUsage = (response: ChatResponse): ChatResponse => {
    recordRequest(vendorConfig.model);
    if (!response.usage) return response;
    recordUsage(
      response.usage.input,
      response.usage.output,
      1,
      response.usage.cachedInput,
      vendorConfig.model,
      response.usage.cacheCreation,
    );
    return response;
  };
  const fallbackRequest: ChatRequest = { ...chatRequest, stream: false };
  const markImageStart = (attempt: ModelRetryAttemptInput) => () => {
    attempt.onImageStart();
    protectImage?.();
  };
  const requestNonStreaming = (attempt: ModelRetryAttemptInput): Promise<ChatResponse> => generateChatWithAiSdk({
    adapter, request: fallbackRequest, config: vendorConfig, timeoutMs: remainingBudget(), signal: attempt.signal,
    onImageStart: markImageStart(attempt), onStreamActivity: attempt.onStreamActivity,
  });

  let forceNonStreaming = false;
  const generate = async (attempt: ModelRetryAttemptInput) => {
    if (forceNonStreaming) return requestNonStreaming(attempt);
    let receivedStreamDelta = false;
    try {
      return await streamChatWithSdk({
        adapter,
        request: chatRequest,
        config: vendorConfig,
        timeoutMs: remainingBudget(),
        signal: attempt.signal,
        onStreamActivity: attempt.onStreamActivity,
        onImageStart: markImageStart(attempt),
        onDelta: (delta) => {
          if (attempt.signal.aborted) return;
          receivedStreamDelta = true;
          if (!((delta.type === "reasoning_delta" || delta.type === "text_delta") && delta.delta)) {
            attempt.onProgress();
            return;
          }
          // 语气检查只延迟展示，隐藏的推理和正文仍决定流的空闲期限。
          if (delta.type === "reasoning_delta") attempt.onReasoningDelta?.();
          else attempt.onTextDelta?.();
          if (reviewEnabled) return;
          attempt.onVisibleDelta();
          if (delta.type === "reasoning_delta") onReasoningDelta?.(delta.delta);
          else onTextDelta?.(delta.delta);
        },
      });
    } catch (error) {
      if (attempt.signal.aborted || receivedStreamDelta || !isExplicitStreamUnsupported(error)) throw error;
      forceNonStreaming = true;
      return requestNonStreaming(attempt);
    }
  };
  const response = await runModelRequestWithRetry(async attempt => {
    const draft = await generate(attempt);
    return requireUsableDraft(draft, adapter.id, vendorConfig.model);
  }, {
    provider: adapter.id,
    model: vendorConfig.model,
    maxRetries: config.modelRequestMaxRetries ?? 5,
    idleTimeoutMs: config.modelRequestIdleTimeoutMs ?? 60_000,
    signal,
    onStatus: onRetryStatus,
    recoverDraft: !!onRetryStatus,
    maxRepairRetries: /^deepseek(?:[-_]|$)/i.test(vendorConfig.model) || adapter.id === "deepseek" ? 2 : 1,
    getRemainingBudgetMs: remainingBudget,
  });
  recordResponseUsage(response);
  if (!reviewEnabled) return response;
  signal?.throwIfAborted();
  const remaining = remainingBudget();
  const checked = remaining > 0 ? await reviewToneResponse({
    request: chatRequest, response, adapter, config: vendorConfig, signal,
    currentUserText: toneReviewUserText(messages),
    timeoutMs: Math.min(60_000, remaining), streamChat: streamChatWithSdk, generateChat: generateChatWithAiSdk,
    onUsage: usage => {
      recordRequest(vendorConfig.model);
      if (usage) recordUsage(usage.input, usage.output, 1, usage.cachedInput, vendorConfig.model, usage.cacheCreation);
    },
  }) : response;
  signal?.throwIfAborted();
  if (checked.text) onTextDelta?.(checked.text);
  return checked;
}

/** 历史摘要（用于 mid-loop compaction）。 */
export async function summarizeHistory(
  vendorConfig: VendorConfig,
  systemPrompt: string,
  history: ChatMessage[],
  tools: ToolSpec[],
  signal?: AbortSignal,
  retryOptions: {
    budgetConfig?: HarnessBudgetConfig;
    getRemainingBudgetMs?: () => number;
    maxRetries?: number;
    idleTimeoutMs?: number;
    onStatus?: (status: ModelRetryStatus) => void;
  } = {},
): Promise<string> {
  const adapter = getAdapterForConfig(vendorConfig);

  const budgetConfig = retryOptions.budgetConfig ?? DEFAULT_HARNESS_CONFIG;
  const promptLayers = { stablePrefix: systemPrompt };
  const messages: ChatMessage[] = [...history, { role: "user", content: AGENT_COMPACTION_PROMPT }];
  const summaryMessages = composePromptLayers(promptLayers, messages).messages;
  const budget = computeComposedRequestBudget(adapter, vendorConfig, summaryMessages, tools, budgetConfig);
  const nativeTools = normalizeToolSpecsForCache(tools);
  let summaryBytes: number;
  try {
    summaryBytes = estimateComposedInputForOutput(adapter, vendorConfig, summaryMessages, tools);
  } catch (error) {
    // 旧记录可能缺少配对的声明或工具参数损坏。只把可移植文本送入有界摘要。
    if (!(error instanceof AgentRuntimeError) || error.code !== "E_MODEL_RESPONSE_PARSE_FAILED") throw error;
    summaryBytes = Infinity;
  }
  const safeBudget = { ...budget, estimatedInput: Math.max(budget.estimatedInput, summaryBytes) };
  if (safeBudget.estimatedInput > budget.usableInputBudget) {
    // 无轨迹子任务的历史也可能超过窗口。复用分片、合并和输出有效性检查。
    return callSummarizeModel(history, adapter, {
      ...vendorConfig, contextWindowTokens: budgetConfig.contextWindowTokens,
    }, signal, { additionalSafetyMarginTokens: budgetConfig.safetyMarginTokens });
  }
  const outputLimits = resolveRequestOutputLimits(vendorConfig, adapter.transport, budgetConfig, safeBudget, () => safeBudget.estimatedInput);
  const chatRequest: ChatRequest = {
    model: vendorConfig.model,
    messages: summaryMessages,
    tools: nativeTools,
    stream: false,
    ...outputLimits,
  };

  const requestSummary = createSummaryRequester(adapter.transport, generateChatWithAiSdk, streamChatWithSdk, { compaction: true });
  return runModelRequestWithRetry(async attempt => {
    const response = await requestSummary({ adapter, request: chatRequest, config: vendorConfig,
      timeoutMs: 0, signal: attempt.signal, onStreamActivity: attempt.onStreamActivity,
      onDelta: delta => {
        attempt.onProgress();
        if (delta.type === "reasoning_delta" && delta.delta) attempt.onReasoningDelta?.();
        if (delta.type === "text_delta" && delta.delta) attempt.onTextDelta?.();
      } });
    return completedSummary(response);
  }, {
    provider: adapter.id,
    model: vendorConfig.model,
    maxRetries: retryOptions.maxRetries ?? 5,
    idleTimeoutMs: retryOptions.idleTimeoutMs ?? 60_000,
    signal,
    onStatus: retryOptions.onStatus,
    // 只有能通知 Harness 撤回半截摘要时才重放，独立 headless 调用保持旧流不被重复消费。
    recoverDraft: !!retryOptions.onStatus,
    maxRepairRetries: /^deepseek(?:[-_]|$)/i.test(vendorConfig.model) || adapter.id === "deepseek" ? 2 : 1,
    getRemainingBudgetMs: retryOptions.getRemainingBudgetMs,
  });
}
