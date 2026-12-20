import { modelMessageOrigin } from "./vendors/model-history";
import { createHash } from "node:crypto";
import type { ConversationTranscriptStore } from "./conversation-transcript-store";
import { ConversationTranscriptArchive } from "./conversation-transcript-archive";
import {
  buildCompactionSourceView,
  buildCompactionRecoveryState,
  buildModelContextFromCompactedView,
  selectCompactionImageReference,
  type TranscriptRunReader,
} from "./conversation-transcript-projection";
import type { TranscriptAppendInput, TranscriptEntry } from "./conversation-transcript-types";
import type { ChatMessage as CanonicalChatMessage } from "./vendors/types";
import { callSummarizeModel, estimateMessageTokens } from "./context-manager";
import { recoverLegacyCompactionState } from "./compaction-recovery";
import { getAdapterForConfig } from "./vendors";
import { resolveModelContextWindow } from "./vendors/model-output-bounds";
import { buildCompactionContextUsageSnapshot } from "./context-usage";
import type { ContextUsageSnapshot } from "../../shared/context-usage";
import { DEFAULT_TRANSCRIPT_COMPACTION_TIMEOUT_MS } from "../../shared/timeout-types";
import { createTranscriptCompactionRequiredError, getTranscriptCompactionDiagnostics } from "../../shared/transcript-compaction-error";
export { TRANSCRIPT_COMPACTION_REQUIRED, createTranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error";
import {
  compressForAgentLoop,
  findSafeCutPointForRetainedTokens,
  resolveCompactionRetainTokens,
} from "./harness/compaction";

export { DEFAULT_TRANSCRIPT_COMPACTION_TIMEOUT_MS };

export interface ConversationCompactionRequest {
  conversationId: string;
  trigger: "automatic" | "manual";
  retainTokens?: number;
  /** 调用方已解析的会话当前模型；只在本次摘要请求中使用，不写入会话记录。 */
  modelSettings?: TranscriptCompactionModelSettings;
  transientMessages?: CanonicalChatMessage[];
  signal?: AbortSignal;
}

export interface ConversationCompactionResult {
  checkpointEntryId: string;
  sourceThroughSeq: number;
  compactedMessages: CanonicalChatMessage[];
}

export interface ConversationTranscriptCompactorOptions {
  store: ConversationTranscriptStore;
  summarize: (
    history: CanonicalChatMessage[],
    modelSettings?: TranscriptCompactionModelSettings,
    signal?: AbortSignal,
  ) => Promise<string>;
  runReader?: TranscriptRunReader;
  archive?: ConversationTranscriptArchive;
  now?: () => number;
  /** Includes all summary chunks and retries; below the Web invocation deadline. */
  timeoutMs?: number;
  /** 压缩阶段观察者：摘要请求前 running、检查点提交后 finished（失败也发）。
   *  统一推送运行前和运行中压缩的阶段及占用，驱动窗口提示。 */
  onPhase?: (phase: "running" | "finished", conversationId: string, usage?: ContextUsageSnapshot) => void;
}

export interface TranscriptCompactionModelSettings {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  explicitTransport?: "openai" | "anthropic" | "responses" | "auto";
  responsesNative?: boolean; responsesClient?: import("../../shared/responses-client").ResponsesClientConfig;
  reasoning?: import("../../shared/reasoning").ReasoningPreference;
  manualReasoning?: import("../../shared/manual-reasoning").ManualReasoningConfig;
  contextWindowTokens?: number;
}

/** Composition-root factory: the existing context-manager summarizer is the only provider path. */
export function createModelBackedConversationTranscriptCompactor(input: {
  store: ConversationTranscriptStore;
  getTimezone?: () => string | undefined;
  runReader?: TranscriptRunReader;
  onPhase?: ConversationTranscriptCompactorOptions["onPhase"];
}): ConversationTranscriptCompactor {
  return new ConversationTranscriptCompactor({
    store: input.store,
    runReader: input.runReader,
    onPhase: input.onPhase,
    summarize: async (history, settings, signal) => {
      // 本地兼容服务允许空 API Key；认证有效性仍交给实际 provider 校验。
      if (!settings || !settings.baseUrl || !settings.model) {
        throw createTranscriptCompactionRequiredError(undefined, "model_unconfigured");
      }
      return callSummarizeModel(
        history,
        getAdapterForConfig({
          provider: settings.provider,
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.apiKey,
          explicitTransport: settings.explicitTransport,
          responsesNative: settings.responsesNative,
          responsesClient: settings.responsesClient,
          reasoning: settings.reasoning,
          manualReasoning: settings.manualReasoning,
        }),
        { ...settings, contextWindowTokens: settings.contextWindowTokens ?? 256_000 },
        signal,
        { timezone: input.getTimezone?.(), recoverDraft: true },
      );
    },
  });
}

/** 会话级压缩协调器：摘要成功并写入 checkpoint 前，canonical 轨迹永不改写。 */
export class ConversationTranscriptCompactor {
  private readonly store: ConversationTranscriptStore;
  private readonly summarize: ConversationTranscriptCompactorOptions["summarize"];
  private readonly runReader: TranscriptRunReader;
  private readonly archive: ConversationTranscriptArchive;
  private readonly now: () => number;
  private readonly onPhase: ConversationTranscriptCompactorOptions["onPhase"];
  private readonly timeoutMs: number;
  private readonly active = new Map<string, Promise<ConversationCompactionResult>>();

  constructor(options: ConversationTranscriptCompactorOptions) {
    this.store = options.store;
    this.summarize = options.summarize;
    this.runReader = options.runReader ?? { get: () => null };
    this.archive = options.archive ?? new ConversationTranscriptArchive(options.store);
    this.now = options.now ?? (() => Date.now());
    this.onPhase = options.onPhase;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TRANSCRIPT_COMPACTION_TIMEOUT_MS;
  }

  async compact(request: ConversationCompactionRequest): Promise<ConversationCompactionResult> {
    request.signal?.throwIfAborted();
    const existing = this.active.get(request.conversationId);
    if (existing) return waitForAbort(existing, request.signal);
    const pending = this.compactWithDeadline(request);
    this.active.set(request.conversationId, pending);
    const clear = () => { if (this.active.get(request.conversationId) === pending) this.active.delete(request.conversationId); };
    void pending.then(clear, clear);
    return pending;
  }

  private async compactWithDeadline(request: ConversationCompactionRequest): Promise<ConversationCompactionResult> {
    const deadline = new AbortController();
    const signal = request.signal ? AbortSignal.any([request.signal, deadline.signal]) : deadline.signal;
    const timer = setTimeout(() => deadline.abort(createTranscriptCompactionRequiredError(
      new DOMException("Compaction deadline exceeded", "TimeoutError"), "timeout",
    )), this.timeoutMs);
    try { return await this.compactOnce({ ...request, signal }); }
    finally { clearTimeout(timer); }
  }

  private async compactOnce(request: ConversationCompactionRequest): Promise<ConversationCompactionResult> {
    request.signal?.throwIfAborted();
    await this.runReader.refresh?.();
    let retainTokens = request.retainTokens ?? 1;
    const before = await this.store.read(request.conversationId);
    // 已有有效检查点时输入为"旧摘要 + 后缀"，二次压缩不会丢弃第一次摘要；
    // previousReplacement 用于识别压缩器未产出新摘要的失败路径。
    const legacyRecovery = await recoverLegacyCompactionState(this.store, request.conversationId, before.entries, this.runReader);
    const full = buildCompactionSourceView(before.entries, this.runReader, legacyRecovery);
    const settings = request.modelSettings;
    const adapter = settings ? getAdapterForConfig(settings) : undefined;
    const messageOrigin = settings && adapter ? modelMessageOrigin(adapter, settings) : undefined;
    const contextWindowTokens = settings && adapter ? resolveModelContextWindow(settings, adapter.transport) : undefined;
    let cutIndex = findSafeCutPointForRetainedTokens(full.messages, retainTokens, messageOrigin);
    if (cutIndex <= 0 && request.trigger === "automatic" && estimateMessageTokens(full.messages, messageOrigin) > retainTokens) {
      // A very large first turn plus a short recent suffix can make the requested
      // tail include the whole history. Retain the largest safe suffix instead.
      try {
        retainTokens = resolveCompactionRetainTokens({ messages: full.messages, defaultRetainTokens: retainTokens,
          usableInputBudget: contextWindowTokens ?? Number.MAX_SAFE_INTEGER,
          fixedInputTokens: 0, transientTokens: 0, messageOrigin });
        cutIndex = findSafeCutPointForRetainedTokens(full.messages, retainTokens, messageOrigin);
      } catch { /* Preserve the existing explicit no-safe-boundary failure below. */ }
    }
    console.info("[ConversationTranscriptCompactor] source", {
      conversation: request.conversationId.slice(0, 8), messages: full.messages.length,
      retainTokens, cutIndex, contextWindowTokens,
    });
    if (cutIndex <= 0) throw createTranscriptCompactionRequiredError(undefined, "no_safe_boundary");

    const sourceThroughSeq = Math.max(...full.sourceSeqs.slice(0, cutIndex), 0);
    if (sourceThroughSeq <= 0) throw createTranscriptCompactionRequiredError(undefined, "no_safe_boundary");
    const sourceEntries = before.entries.filter((entry) => entry.seq <= sourceThroughSeq);
    const sourceDigest = digest(sourceEntries);
    const previousUsage = before.entries.reduce<ContextUsageSnapshot | undefined>((latest, entry) => {
      const usage = entry.kind === "presentation_patch" ? entry.payload.patch.contextUsage : undefined;
      return usage && (!latest || usage.updatedAt > latest.updatedAt) ? usage : latest;
    }, undefined);
    const buildUsage = (messages: CanonicalChatMessage[], phase: ContextUsageSnapshot["phase"]) => contextWindowTokens !== undefined
      ? buildCompactionContextUsageSnapshot({
        phase,
        contextWindowTokens,
        messages: [...messages, ...(request.transientMessages ?? [])],
        previous: previousUsage,
        messageOrigin,
      })
      : undefined;
    let phaseUsage = buildUsage(full.messages, "preCompaction");
    let summaryError: unknown;
    let summaryNotSmaller = false;
    let compacted: CanonicalChatMessage[];
    // 呼吸提示覆盖整个压缩流程（含重试），只发一对 running/finished 避免闪烁。
    this.onPhase?.("running", request.conversationId, phaseUsage);
    try {
      compacted = await compressForAgentLoop({
        messages: full.messages,
        messageOrigin,
        retainTokens,
        onSummaryNotSmaller: () => { summaryNotSmaller = true; },
        summarize: async (history) => {
          try {
            request.signal?.throwIfAborted();
            return await waitForAbort(this.summarize(history, request.modelSettings, request.signal), request.signal);
          } catch (error) {
            summaryError = error;
            throw error;
          }
        },
      });
      request.signal?.throwIfAborted();
      if (summaryError) {
        const failure = createTranscriptCompactionRequiredError(summaryError, "model_request_failed");
        console.error("[ConversationTranscriptCompactor] summary failed", {
          reason: failure.reason,
          detail: failure.displayMessage,
          ...getTranscriptCompactionDiagnostics(failure),
        });
        throw failure;
      }
      const replacement = compacted[0];
      if (summaryNotSmaller) {
        throw createTranscriptCompactionRequiredError(undefined, "summary_not_smaller");
      }
      if (!replacement || replacement.role !== "system" || !isCompactionReplacement(replacement)
        // 无法产出更小摘要时首条可能是旧摘要，不能提交新检查点吞掉后缀历史。
        || replacement === full.previousReplacement) {
        throw createTranscriptCompactionRequiredError(undefined, "invalid_summary");
      }

      // 撤回或其它检查点会使摘要来源失效；新追加的消息则留作后缀。
      const afterSummary = await this.store.read(request.conversationId);
      const currentPrefix = afterSummary.entries.filter((entry) => entry.seq <= sourceThroughSeq);
      if (digest(currentPrefix) !== sourceDigest || afterSummary.entries.some((entry) => (
        entry.seq > before.throughSeq
        && (entry.kind === "compaction_checkpoint" || entry.kind === "turn_rewind" || entry.kind === "turn_tombstone" || entry.kind === "background_event_retired")
      ))) {
        throw createTranscriptCompactionRequiredError(undefined, "history_changed");
      }

      const recentUserImages = selectCompactionImageReference(afterSummary.entries, sourceThroughSeq);
      const recovery = buildCompactionRecoveryState(afterSummary.entries, this.runReader, sourceThroughSeq, legacyRecovery);
      const retirementSeq = before.entries.filter(entry => entry.kind === "background_event_retired").at(-1)?.seq;
      const checkpointInput: TranscriptAppendInput = {
        id: `compaction:${sourceThroughSeq}:${sourceDigest}${retirementSeq ? `:retired:${retirementSeq}` : ""}`,
        at: this.now(),
        kind: "compaction_checkpoint",
        payload: {
          baseThroughSeq: before.throughSeq,
          sourceThroughSeq,
          sourceDigest,
          replacement,
          recoveryState: recovery,
          recoveryThroughSeq: afterSummary.throughSeq,
          ...(recentUserImages ? { recentUserImages } : {}),
          trigger: request.trigger,
        },
      };
      request.signal?.throwIfAborted();
      let checkpoint: TranscriptEntry;
      try {
        checkpoint = await this.store.appendCompactionCheckpoint(request.conversationId, checkpointInput);
      } catch (error) {
        // 数据库 CAS 使用同一机器码拒绝失效前缀，不能将冲突误报为磁盘故障。
        const historyChanged = error instanceof Error && error.message === "TRANSCRIPT_COMPACTION_REQUIRED";
        throw createTranscriptCompactionRequiredError(error, historyChanged ? "history_changed" : "checkpoint_write_failed");
      }
      // 先提交检查点再归档；归档失败不会撤销已持久化的摘要。
      try {
        await this.archive.archiveThrough(request.conversationId, sourceThroughSeq);
      } catch (error) {
        console.error("[ConversationTranscriptCompactor] archive failed", error);
      }
      const finalSnapshot = await this.store.read(request.conversationId);
      const finalContext = buildModelContextFromCompactedView(finalSnapshot.entries, this.runReader);
      phaseUsage = buildUsage(finalContext.messages, "preRequest");
      return {
        checkpointEntryId: checkpoint.id,
        sourceThroughSeq,
        compactedMessages: finalContext.messages,
      };
    } finally {
      this.onPhase?.("finished", request.conversationId, phaseUsage);
    }
  }
}

/** Release the conversation even when a provider/adapter ignores cancellation.
 * A late summary has no path back to checkpoint persistence. */
function waitForAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason ?? new DOMException("Compaction cancelled", "AbortError"));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    pending.then(value => { signal.removeEventListener("abort", abort); resolve(value); }, error => {
      signal.removeEventListener("abort", abort); reject(error);
    });
  });
}

function isCompactionReplacement(message: CanonicalChatMessage): boolean {
  return message.role === "system" && typeof message.content === "string"
    && message.content.includes("<cyrene_compaction_checkpoint>");
}

function digest(entries: TranscriptEntry[]): string {
  return createHash("sha256").update(JSON.stringify(entries), "utf8").digest("hex");
}
