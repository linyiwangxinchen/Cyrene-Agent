import { setTimeout as sleep } from "node:timers/promises";
import type { ChatResponse } from "./types";
import type { ModelRetryStatus } from "../../../shared/model-retry";
import { isModelFailureInfo, type ModelFailureInfo } from "../../../shared/model-error";
import { AgentRuntimeError } from "../agent-runtime-error";
import { TranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";
import { networkRetryDelay, waitForNetworkRetry } from "./network-recovery";
import { classifyModelFailure } from "./model-error-classifier";
import { MAX_RETRY_AFTER_MS, nextModelRetryDelayMs, readRetryAfterMs } from "./model-retry-policy";

/** Empty model output cannot complete a turn. Valid tool-only and image-only steps are not empty. */
export function requireUsableDraft(response: ChatResponse, provider: string, model: string, allowTools = true): ChatResponse {
  const refused = response.refusal !== undefined || response.finishReason === "content_filter";
  if (refused && (!response.text.trim() || response.toolCalls?.length)) {
    throw new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "模型未能提供本次内容。", {
      modelFailure: { provider, model, category: "CONTENT_POLICY", retryable: false },
    });
  }
  if (response.text.trim() || (allowTools && response.toolCalls?.length) || response.generatedImages?.length) return response;
  if (response.finishReason === "length") {
    throw new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "模型达到输出限制，未生成正文。", {
      modelFailure: { provider, model, category: "OUTPUT_LIMIT", retryable: false },
    });
  }
  throw new AgentRuntimeError("E_MODEL_RESPONSE_PARSE_FAILED", "模型未生成可用的回复。", {
    modelFailure: { provider, model, category: "RESPONSE_FORMAT",
      responseIssue: response.thinking ? "reasoning_only" : "invalid_response_schema", retryable: false },
  });
}

export interface ModelRetryAttemptInput {
  signal: AbortSignal;
  /** 收到响应数据或协议增量时重置空闲超时。 */
  onStreamActivity: () => void;
  /** 内容、推理或工具参数取得进展。单纯的 SSE 注释不属于进展。 */
  onProgress: () => void;
  /** 标记用户可见文本或推理，默认禁止重发。 */
  onVisibleDelta: () => void;
  /** 收到推理正文增量。推理阶段可能比普通流更久，单独延长空闲窗口。 */
  onReasoningDelta?: () => void;
  /** 收到可见正文增量。正文开始后恢复普通空闲窗口。 */
  onTextDelta?: () => void;
  /** 成图可能已计费。切换到成图空闲时间，任何错误均不得重放文本或图片。 */
  onImageStart: () => void;
  retryNumber: number;
}

export interface ModelRetryRunnerOptions {
  provider: string;
  model: string;
  maxRetries: number;
  idleTimeoutMs: number;
  signal?: AbortSignal;
  /** 支持在 waiting 时撤销这一轮的未提交草稿。 */
  recoverDraft?: boolean;
  /** 推理增量之间允许的最大空闲时间。未指定时为五分钟。 */
  reasoningIdleTimeoutMs?: number;
  /** RESPONSE_FORMAT/reasoning_only 的额外修复次数，默认为一次。 */
  maxRepairRetries?: number;
  /** 允许重试的响应协议问题。未指定时沿用完整重试策略。 */
  retryResponseIssues?: readonly NonNullable<ModelFailureInfo["responseIssue"]>[];
  getRemainingBudgetMs?: () => number;
  onStatus?: (status: ModelRetryStatus) => void;
}

type Failure = Pick<ModelFailureInfo, "category" | "status" | "retryable" | "responseIssue">;

function findModelFailure(error: unknown, options: ModelRetryRunnerOptions): Failure {
  let current = error;
  const visited = new Set<object>();
  let fallback: Failure | undefined;
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth += 1) {
    if (visited.has(current)) break;
    visited.add(current);
    const record = current as Record<string, unknown>;
    const failure = isModelFailureInfo(record.modelFailure) ? record.modelFailure
      : classifyModelFailure({ provider: options.provider, model: options.model, error: current });
    if (failure.category !== "UNKNOWN" || failure.status !== undefined || failure.retryable === false) return failure;
    fallback ??= failure;
    current = record.cause;
  }
  return fallback ?? { category: "UNKNOWN" };
}

function makeIdleTimeoutError(provider: string, model: string, cause: unknown): AgentRuntimeError {
  return new AgentRuntimeError("E_MODEL_REQUEST_TIMEOUT", "模型响应超时，请稍后重试。", {
    cause,
    modelFailure: { provider, model, category: "TIMEOUT", retryable: true },
  });
}

function makeBudgetTimeoutError(provider: string, model: string, cause: unknown): AgentRuntimeError {
  return new AgentRuntimeError("E_MODEL_REQUEST_TIMEOUT", "模型请求超过本轮剩余时间。", {
    cause,
    modelFailure: { provider, model, category: "TIMEOUT", retryable: true },
  });
}

/**
 * 仅保护一次模型生成。工具调度、写入与成图在重试边界之外。
 * 默认认为已显示的增量不可撤销，只有能丢弃草稿的调用方才可选择恢复半截流。
 */
async function runAttempt<T>(
  attempt: (input: ModelRetryAttemptInput) => Promise<T>,
  options: ModelRetryRunnerOptions,
  retryNumber: number,
  remaining: number,
  markVisible: (image: boolean) => void,
): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let generatingImage = false;
  const baseIdleMs = options.idleTimeoutMs;
  const configuredReasoningIdleMs = options.reasoningIdleTimeoutMs;
  const reasoningIdleMs = baseIdleMs > 0
    ? Math.max(baseIdleMs, Number.isFinite(configuredReasoningIdleMs) && configuredReasoningIdleMs! > 0
      ? Math.trunc(configuredReasoningIdleMs!) : 300_000)
    : baseIdleMs;
  let idleMs = baseIdleMs;
  let armedIdleMs: number | undefined;
  let settled = false;
  const onCallerAbort = () => controller.abort(options.signal?.reason);
  const onStreamActivity = () => {
    if (settled || signal.aborted || !Number.isFinite(idleMs) || idleMs <= 0) return;
    if (idleTimer?.refresh && armedIdleMs === idleMs) { idleTimer.refresh(); return; }
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(makeIdleTimeoutError(options.provider, options.model, undefined)), idleMs);
    armedIdleMs = idleMs;
  };
  const setIdleMs = (next: number) => {
    if (settled || signal.aborted || next === idleMs) {
      onStreamActivity();
      return;
    }
    idleMs = next;
    clearTimeout(idleTimer);
    idleTimer = undefined;
    armedIdleMs = undefined;
    onStreamActivity();
  };
  const onProgress = () => {
    if (settled || signal.aborted) return;
    onStreamActivity();
    if (generatingImage || !options.recoverDraft || !Number.isFinite(idleMs) || idleMs <= 0) return;
    if (progressTimer?.refresh) { progressTimer.refresh(); return; }
    clearTimeout(progressTimer);
    // 兼容网关可以定期发保活字节，但不能用它们无限延长一次无进展的请求。
    const limit = Math.max(300_000, idleMs * 3);
    if (limit <= 2_147_483_647) {
      progressTimer = setTimeout(() => controller.abort(makeIdleTimeoutError(options.provider, options.model, undefined)), limit);
    }
  };
  const onVisibleDelta = () => {
    if (settled || signal.aborted) return;
    onProgress();
    markVisible(false);
  };
  const onReasoningDelta = () => {
    if (settled || signal.aborted) return;
    setIdleMs(reasoningIdleMs);
    onProgress();
  };
  const onTextDelta = () => {
    if (settled || signal.aborted) return;
    setIdleMs(baseIdleMs);
    onProgress();
  };
  const onImageStart = () => {
    // 防止不遵守 AbortSignal 的旧请求在恢复之后启动计费调用。
    signal.throwIfAborted();
    if (settled) throw new DOMException("请求已结束", "AbortError");
    generatingImage = true;
    clearTimeout(progressTimer);
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (idleMs > 0) setIdleMs(Math.max(idleMs, 180_000));
    onStreamActivity();
    markVisible(true);
  };
  // 某些兼容端点的流在 abort 后不再发事件，也不结束迭代。外层必须能自行离开。
  options.signal?.addEventListener("abort", onCallerAbort, { once: true });
  if (remaining > 0 && remaining <= 2_147_483_647) {
    budgetTimer = setTimeout(() => controller.abort(makeBudgetTimeoutError(options.provider, options.model, undefined)), remaining);
  }
  onProgress();
  try {
    options.signal?.throwIfAborted();
    const pending = attempt({ signal, onStreamActivity, onProgress, onVisibleDelta,
      onReasoningDelta, onTextDelta, onImageStart, retryNumber });
    const interrupted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const result = await Promise.race([pending, interrupted]);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally {
    settled = true;
    clearTimeout(idleTimer);
    clearTimeout(budgetTimer);
    clearTimeout(progressTimer);
    options.signal?.removeEventListener("abort", onCallerAbort);
    // 清理旧流的监听器与仍在后台读取的 SDK，屏蔽迟到的增量。
    if (!signal.aborted) controller.abort();
  }
}

const PERMANENT = new Set<ModelFailureInfo["category"]>([
  "AUTH", "PERMISSION", "BILLING", "QUOTA", "INVALID_REQUEST", "NOT_FOUND",
  "CONTEXT_LIMIT", "PAYLOAD_TOO_LARGE", "CONTENT_POLICY", "CANCELLED", "OUTPUT_LIMIT",
]);
const TEMPORARY = new Set<ModelFailureInfo["category"]>([
  "NETWORK", "TIMEOUT", "RATE_LIMIT", "OVERLOADED", "UNAVAILABLE", "SERVER_ERROR",
]);

function retryKind(failure: Failure, canDiscard: boolean, visible: boolean): "transient" | "repair" | undefined {
  const { category, status, retryable, responseIssue } = failure;
  if (PERMANENT.has(category) || responseIssue === "invalid_tool_input") return;
  if (status !== undefined && status >= 400 && status < 500 && ![408, 409, 425, 429].includes(status)) return;
  if (visible && !canDiscard) return;
  // HTTP 200 仅表示收到了响应头。半截流仍可能被代理截断或以过载帧结束。
  // 已接收的响应帧损坏与缺失终态都可能源于中途断流，使用同一重试预算。
  // 正常结束但没有正文（含纯思考）仍只补试一次。
  if (canDiscard && category === "RESPONSE_FORMAT") {
    if (responseIssue === "missing_terminal"
      || (responseIssue === "invalid_response_schema" && status !== undefined && status >= 200 && status < 300)) return "transient";
    if (responseIssue === "reasoning_only" || responseIssue === "invalid_response_schema") return "repair";
  }
  // 已经收到半截输出时，模型运行时会将 retryable 标记为 false，表示这个草稿不能继续拼接。
  // Harness 能撤回草稿时仍应重发一次，避免 200/upstream_error、代理断流直接终止对话。
  if (canDiscard && (TEMPORARY.has(category) || category === "CONFLICT")) return "transient";
  if (retryable === false || category === "RESPONSE_FORMAT") return;
  if (TEMPORARY.has(category) || (!visible && (category === "UNKNOWN" || category === "CONFLICT"))) return "transient";
  return;
}

export async function runModelRequestWithRetry<T>(
  attempt: (input: ModelRetryAttemptInput) => Promise<T>,
  options: ModelRetryRunnerOptions,
): Promise<T> {
  const maxRetries = Number.isFinite(options.maxRetries)
    ? Math.max(0, Math.min(10, Math.trunc(options.maxRetries)))
    : 5;
  let activeRetryNumber = 0;
  let statusActive = false;
  let repairRetries = 0;
  const maxRepairRetries = Number.isFinite(options.maxRepairRetries)
    ? Math.max(0, Math.min(5, Math.trunc(options.maxRepairRetries!))) : 1;

  const emitStatus = (status: ModelRetryStatus): void => {
    statusActive = status.phase !== "cleared";
    options.onStatus?.(status);
  };
  const clearStatus = (): void => {
    if (statusActive) emitStatus({ phase: "cleared", retryNumber: activeRetryNumber, maxRetries });
  };

  try {
    for (let retryNumber = 0; retryNumber <= maxRetries; retryNumber += 1) {
      if (options.signal?.aborted) throw new Error("E_SOUL_ONLY_CANCELLED");
      const remaining = options.getRemainingBudgetMs?.() ?? Infinity;
      if (remaining <= 0) throw makeBudgetTimeoutError(options.provider, options.model, undefined);
      activeRetryNumber = retryNumber;
      if (retryNumber > 0) emitStatus({ phase: "attempting", retryNumber, maxRetries });
      let visible = false;
      let imageStarted = false;
      try {
        return await runAttempt(attempt, options, retryNumber, remaining, image => {
          visible = true;
          imageStarted ||= image;
          clearStatus();
        });
      } catch (error) {
        if (options.signal?.aborted || imageStarted || error instanceof TranscriptCompactionRequiredError
          || retryNumber >= maxRetries) throw error;
        const failure = findModelFailure(error, options);
        if (failure.category === "RESPONSE_FORMAT" && options.retryResponseIssues
          && (!failure.responseIssue || !options.retryResponseIssues.includes(failure.responseIssue))) throw error;
        const kind = retryKind(failure, !!options.recoverDraft, visible);
        if (!kind || (kind === "repair" && repairRetries >= maxRepairRetries)) throw error;
        if (kind === "repair") {
          repairRetries += 1;
        }

        const retryAfterMs = readRetryAfterMs(error);
        if (retryAfterMs !== undefined && retryAfterMs > MAX_RETRY_AFTER_MS) throw error;
        const backoff = nextModelRetryDelayMs(retryNumber + 1, retryAfterMs);
        if (backoff === undefined) throw error;
        const left = options.getRemainingBudgetMs?.();
        const networkWait = failure.category === "NETWORK" && retryAfterMs === undefined;
        const delayMs = networkWait ? networkRetryDelay(backoff, left) : backoff;
        if (left !== undefined && left <= delayMs) throw makeBudgetTimeoutError(options.provider, options.model, error);

        emitStatus({
          ...(delayMs > backoff ? { offline: true } : {}),
          phase: "waiting", retryNumber: retryNumber + 1, maxRetries, delayMs,
          category: failure.category, ...(visible ? { discardDraft: true } : {}),
        });
        try {
          if (networkWait) await waitForNetworkRetry(delayMs, options.signal);
          else await sleep(delayMs, undefined, { signal: options.signal });
        } catch (waitError) {
          if (options.signal?.aborted) throw new Error("E_SOUL_ONLY_CANCELLED", { cause: waitError });
          throw waitError;
        }
      }
    }
    throw new Error("模型重试执行器进入了不可达状态");
  } catch (error) {
    if (error instanceof AgentRuntimeError) error.recordRetryCount(activeRetryNumber);
    throw error;
  } finally {
    clearStatus();
  }
}
