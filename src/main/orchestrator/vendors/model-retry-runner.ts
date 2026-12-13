import { setTimeout as sleep } from "node:timers/promises";
import type { ModelRetryStatus } from "../../../shared/model-retry";
import { isModelFailureInfo, type ModelFailureInfo } from "../../../shared/model-error";
import { AgentRuntimeError } from "../agent-runtime-error";
import { TranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";
import { nextModelRetryDelayMs, readRetryAfterMs } from "./model-retry-policy";

export interface ModelRetryAttemptInput {
  signal: AbortSignal;
  /** 收到响应数据或协议增量时重置空闲超时。 */
  onStreamActivity: () => void;
  /** 用户可见文本或推理开始输出后禁止重发。 */
  onVisibleDelta: () => void;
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
  getRemainingBudgetMs?: () => number;
  onStatus?: (status: ModelRetryStatus) => void;
}

function findModelFailure(error: unknown): Pick<ModelFailureInfo, "category" | "status" | "retryable"> | undefined {
  let current = error;
  const visited = new Set<object>();
  for (let depth = 0; depth < 8 && typeof current === "object" && current !== null; depth += 1) {
    if (visited.has(current)) return undefined;
    visited.add(current);
    const record = current as Record<string, unknown>;
    if (isModelFailureInfo(record.modelFailure)) return record.modelFailure;
    if (record.status === 413 || record.statusCode === 413) return { category: "PAYLOAD_TOO_LARGE", status: 413 };
    current = record.cause;
  }
  return undefined;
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

export async function runModelRequestWithRetry<T>(
  attempt: (input: ModelRetryAttemptInput) => Promise<T>,
  options: ModelRetryRunnerOptions,
): Promise<T> {
  const maxRetries = Number.isFinite(options.maxRetries)
    ? Math.max(0, Math.min(10, Math.trunc(options.maxRetries)))
    : 5;
  let activeRetryNumber = 0;
  let statusActive = false;
  let committed = false;

  const emitStatus = (status: ModelRetryStatus): void => {
    statusActive = status.phase !== "cleared";
    options.onStatus?.(status);
  };
  const clearStatus = (): void => {
    if (!statusActive) return;
    emitStatus({ phase: "cleared", retryNumber: activeRetryNumber, maxRetries });
  };
  const throwBudgetTimeout = (cause: unknown): never => {
    throw makeBudgetTimeoutError(options.provider, options.model, cause);
  };

  try {
    for (let retryNumber = 0; retryNumber <= maxRetries; retryNumber += 1) {
      activeRetryNumber = retryNumber;
      if (options.signal?.aborted) throw new Error("E_SOUL_ONLY_CANCELLED");
      if (retryNumber > 0) {
        const remaining = options.getRemainingBudgetMs?.();
        if (remaining !== undefined && remaining <= 0) throwBudgetTimeout(undefined);
        emitStatus({ phase: "attempting", retryNumber, maxRetries });
      }

      const controller = new AbortController();
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      let idleTimedOut = false;
      let idleTimeoutMs = options.idleTimeoutMs;
      const onCallerAbort = () => controller.abort();
      const resetIdleTimer = () => {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        if (idleTimeoutMs > 0) {
          idleTimer = setTimeout(() => {
            idleTimedOut = true;
            controller.abort();
          }, idleTimeoutMs);
        }
      };
      const onStreamActivity = () => resetIdleTimer();
      const onVisibleDelta = () => {
        committed = true;
        onStreamActivity();
        clearStatus();
      };
      const onImageStart = () => {
        // Images API can be silent until the complete PNG is ready. The caller's whole-turn deadline still applies.
        if (idleTimeoutMs > 0) idleTimeoutMs = Math.max(idleTimeoutMs, 180_000);
        onVisibleDelta();
      };
      options.signal?.addEventListener("abort", onCallerAbort, { once: true });
      if (options.signal?.aborted) onCallerAbort();
      resetIdleTimer();

      try {
        return await attempt({ signal: controller.signal, onStreamActivity, onVisibleDelta, onImageStart, retryNumber });
      } catch (originalError) {
        if (options.signal?.aborted) throw originalError;
        if (originalError instanceof TranscriptCompactionRequiredError) throw originalError;
        const error = idleTimedOut
          ? makeIdleTimeoutError(options.provider, options.model, originalError)
          : originalError;
        const failure = findModelFailure(error);
        // 重发相同的输入无法解除上下文或请求体大小限制。
        const acceptedProtocolFailure = failure?.retryable === false && failure.status !== undefined && failure.status >= 200 && failure.status < 300;
        if (committed || acceptedProtocolFailure || failure?.category === "CONTEXT_LIMIT" || failure?.category === "PAYLOAD_TOO_LARGE"
          || failure?.status === 413) throw error;

        if (retryNumber >= maxRetries) throw error;

        const retryAfterMs = readRetryAfterMs(error);
        const delayMs = nextModelRetryDelayMs(retryNumber + 1, retryAfterMs);
        if (delayMs === undefined) throw error;
        const remaining = options.getRemainingBudgetMs?.();
        if (remaining !== undefined && remaining <= delayMs) throwBudgetTimeout(error);

        emitStatus({
          phase: "waiting", retryNumber: retryNumber + 1, maxRetries, delayMs,
          category: failure?.category ?? "UNKNOWN",
        });
        try {
          await sleep(delayMs, undefined, { signal: options.signal });
        } catch (waitError) {
          if (options.signal?.aborted) throw new Error("E_SOUL_ONLY_CANCELLED", { cause: waitError });
          throw waitError;
        }
      } finally {
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        options.signal?.removeEventListener("abort", onCallerAbort);
      }
    }
    throw new Error("模型重试执行器进入了不可达状态");
  } finally {
    clearStatus();
  }
}
