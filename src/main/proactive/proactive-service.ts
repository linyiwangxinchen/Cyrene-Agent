import { isDeepStrictEqual } from "node:util";
import type { ChatMessage } from "../orchestrator/vendors/types";
import {
  canCommitProactiveMessage,
  canStartProactiveGeneration,
  markNormalConversationEnded,
  markNormalConversationStarted,
  markProactiveCommitted,
  markUserActivity,
} from "./proactive-policy";
import type { ProactiveModelResult } from "./proactive-model";
import { normalizeDurableCandidate, type ProactiveBlockReason, type ProactiveCandidate, type ProactiveCommitIntent, type ProactiveDeliveryContext, type ProactiveRuntimeSnapshot, type ProactiveState } from "./proactive-types";
import type { ProactiveDeliveryTarget } from "../../shared/preferences";

export interface ProactiveFallback {
  text: string;
  payload?: unknown;
}

export interface ProactiveCommitInput {
  /** Durable delivery identity shared by local and channel adapters. */
  intentId?: string;
  candidate: ProactiveCandidate;
  text: string;
  /** 主动自拍：随文字一起发出的已落盘图片。 */
  attachments?: import("../../shared/generated-image").GeneratedImageAttachment[];
  source: "model" | "fallback";
  fallbackPayload?: unknown;
  generationEpoch: number;
  /** Stable intent timestamp captured before model generation. */
  intentAt?: number;
  /** Frozen delivery route selected at evaluation start. */
  deliveryTarget?: ProactiveDeliveryTarget;
  deliveryContext?: import("./proactive-types").ProactiveDeliveryContext;
}

export type ProactiveCommitResult =
  | { kind: "committed"; deliveryStatus?: "failed" | "unknown" | "cancelled"; reason?: string }
  | { kind: "cancelled"; reason: string; deliveryStatus?: "failed" | "unknown" | "cancelled" };

export interface ProactiveChatServiceDeps {
  loadState: () => ProactiveState;
  saveState: (state: ProactiveState) => void | boolean;
  getSnapshot: () => ProactiveRuntimeSnapshot;
  buildMessages: (candidate: ProactiveCandidate, state: ProactiveState) => Promise<ChatMessage[]>;
  runModel: (messages: ChatMessage[], deliveryTarget?: ProactiveDeliveryTarget) => Promise<ProactiveModelResult>;
  getFallback: (candidate: ProactiveCandidate) => Promise<ProactiveFallback | null>;
  commitMessage: (input: ProactiveCommitInput) => Promise<ProactiveCommitResult>;
  recoverCommittedIntent?: (intent: ProactiveCommitIntent) => Promise<ProactiveCommitResult | undefined>;
  /** Local journal commits require a durable intent; legacy external channels do not. */
  requiresDurableIntent?: () => boolean;
  /** Read once per evaluation so a settings change cannot reroute its commit. */
  getDeliveryTarget?: () => ProactiveDeliveryTarget;
  getDeliveryContext?: () => ProactiveDeliveryContext | undefined;
  isDraftTimeCurrent?: (context: ProactiveDeliveryContext, snapshot: ProactiveRuntimeSnapshot) => boolean;
  onDraftTimeChanged?: (candidate: ProactiveCandidate, now: number) => void;
  canStartDelivery?: () => boolean;
  validateCandidate?: (candidate: ProactiveCandidate) => string | undefined;
  beforeModel?: (candidate: ProactiveCandidate) => boolean;
  onOpportunityDecision?: (candidate: ProactiveCandidate, decision: "send" | "hold" | "drop" | "delivery_partial" | "delivery_unknown", input: { now: number; resumeOn?: "user_message" | "evidence_change" }) => void;
  onGenerationFailed?: (candidate: ProactiveCandidate, now: number, reason: string) => void;
  log?: (event: string, detail?: unknown) => void;
}

export interface ProactiveChatService {
  evaluateCandidate(candidate: ProactiveCandidate): Promise<void>;
  invalidateForUserMessage(): void;
  normalConversationStarted(): void;
  normalConversationEnded(now?: number): void;
  invalidate(): void;
  isGenerating(): boolean;
}

export function createProactiveChatService(deps: ProactiveChatServiceDeps): ProactiveChatService {
  let generating = false;
  const deferGenerationFailure = (candidate: ProactiveCandidate, reason: string): void => {
    const now = deps.getSnapshot().now;
    if (deps.onGenerationFailed) deps.onGenerationFailed(candidate, now, reason);
    else deps.onOpportunityDecision?.(candidate, "hold", { now, resumeOn: "evidence_change" });
  };

  const cloneState = (state: ProactiveState): ProactiveState => ({
    ...state,
    affinity: { ...state.affinity },
    lastFiredAt: { ...state.lastFiredAt },
    ...(state.recentProactiveAt ? { recentProactiveAt: [...state.recentProactiveAt] } : {}),
    ...(state.pendingCommitIntent ? {
      pendingCommitIntent: {
        ...state.pendingCommitIntent,
        candidate: { ...state.pendingCommitIntent.candidate },
      },
    } : {}),
  });

  const stateHasIntent = (state: ProactiveState, intent: ProactiveCommitIntent): boolean => (
    state.proactiveCommitSequence === intent.sequence
    && state.pendingCommitIntent !== undefined
    // Compare the JSON payload after parsing, so property order is immaterial.
    && isDeepStrictEqual(JSON.parse(JSON.stringify(state.pendingCommitIntent)), JSON.parse(JSON.stringify(intent)))
  );

  const persistPendingIntent = (state: ProactiveState, intent: ProactiveCommitIntent): void => {
    const result = deps.saveState(state);
    if (result === false || !stateHasIntent(deps.loadState(), intent)) {
      throw new Error("PROACTIVE_PENDING_INTENT_NOT_PERSISTED");
    }
  };

  const persistMutation = (mutate: (state: ProactiveState) => void): void => {
    const state = cloneState(deps.loadState());
    mutate(state);
    deps.saveState(state);
  };

  const clearPendingIntent = (state: ProactiveState, intentId: string): void => {
    if (state.pendingCommitIntent?.intentId === intentId) delete state.pendingCommitIntent;
  };

  const pendingCommitDecision = (
    snapshot: ProactiveRuntimeSnapshot,
    state: ProactiveState,
    intent: ProactiveCommitIntent,
  ): { allowed: boolean; reason: ProactiveBlockReason } => {
    const decision = canCommitProactiveMessage(snapshot, state, intent.candidate, intent.generationEpoch);
    // A durable local intent is already an accepted business decision. Once the
    // epoch is still valid, cooldown/unanswered gates must not strand it after a
    // legacy external delivery happened while the local target was unavailable.
    if (["global_cooldown", "scene_cooldown", "followup_cooldown", "followup_same_scene", "followup_score_too_low", "unanswered_limit"].includes(decision.reason)) {
      return { allowed: true, reason: "allowed" };
    }
    return decision;
  };

  const finalizeDelivery = (
    result: ProactiveCommitResult,
    candidate: ProactiveCandidate,
    source: "model" | "fallback",
    generationEpoch: number,
    intentAt: number,
    localDate?: string,
    intentId?: string,
  ): ProactiveCommitResult => {
    if (result.kind === "cancelled") {
      const now = deps.getSnapshot().now;
      if (result.reason === "draft_time_changed" && !result.deliveryStatus) deps.onDraftTimeChanged?.(candidate, now);
      else deps.onOpportunityDecision?.(candidate, result.deliveryStatus === "unknown" ? "delivery_unknown" : "hold", { now, resumeOn: "evidence_change" });
      const cancelledState = cloneState(deps.loadState());
      if (intentId) clearPendingIntent(cancelledState, intentId);
      deps.saveState(cancelledState);
      deps.log?.("commit_cancelled", {
        scene: candidate.sceneId,
        reason: result.reason,
        source,
      });
      return result;
    }

    // A failed opportunity acknowledgement leaves the durable intent intact.
    // Its exact text and operation identity can then be safely recovered.
    deps.onOpportunityDecision?.(candidate, result.deliveryStatus === "unknown" ? "delivery_unknown" : result.deliveryStatus ? "delivery_partial" : "send", { now: deps.getSnapshot().now });
    const latestState = cloneState(deps.loadState());
    if (intentId) clearPendingIntent(latestState, intentId);
    if (latestState.proactiveEpoch === generationEpoch) {
      markProactiveCommitted(latestState, candidate, intentAt, localDate);
    } else {
      // 文本已经成功写入，但用户可能在后续 TTS 等待期间发来消息。
      // 保留更新后的 Epoch/unansweredCount，只补记这次真实发送的硬冷却时间。
      const unanswered = latestState.unansweredCount;
      markProactiveCommitted(latestState, candidate, intentAt, localDate);
      latestState.unansweredCount = unanswered;
    }
    deps.saveState(latestState);
    deps.log?.(result.deliveryStatus ? "message_delivery_incomplete" : "message_committed", {
      scene: candidate.sceneId, source, ...(intentId ? { intentId } : {}),
      ...(result.reason ? { reason: result.reason } : {}),
    });
    return result;
  };

  const deliverIntent = async (intent: ProactiveCommitIntent, deliveryTarget: ProactiveDeliveryTarget = "local"): Promise<ProactiveCommitResult> => {
    const result = await deps.commitMessage({
      intentId: intent.intentId,
      candidate: intent.candidate,
      text: intent.text,
      ...(intent.attachments?.length ? { attachments: intent.attachments } : {}),
      source: intent.source,
      ...(intent.fallbackPayload !== undefined ? { fallbackPayload: intent.fallbackPayload } : {}),
      generationEpoch: intent.generationEpoch,
      intentAt: intent.intentAt,
      deliveryTarget,
      ...(intent.deliveryContext ? { deliveryContext: intent.deliveryContext } : {}),
    });
    return finalizeDelivery(result, intent.candidate, intent.source, intent.generationEpoch, intent.intentAt, intent.localDate, intent.intentId);
  };

  return {
    async evaluateCandidate(candidate): Promise<void> {
      const initialState = deps.loadState();
      const rawInitialSnapshot = deps.getSnapshot();
      const initialSnapshot = { ...rawInitialSnapshot, generationBusy: rawInitialSnapshot.generationBusy || generating };

      const frozenDeliveryTarget = deps.getDeliveryTarget?.();
      const requiresDurableIntent = deps.requiresDurableIntent?.() ?? (!frozenDeliveryTarget || frozenDeliveryTarget === "local");
      const pendingIntent = requiresDurableIntent ? initialState.pendingCommitIntent : undefined;
      if (pendingIntent) {
        if (generating) return;
        if (deps.recoverCommittedIntent) {
          generating = true;
          try {
            const receipt = await deps.recoverCommittedIntent(pendingIntent);
            if (receipt) {
              finalizeDelivery(receipt, pendingIntent.candidate, pendingIntent.source, pendingIntent.generationEpoch, pendingIntent.intentAt, pendingIntent.localDate, pendingIntent.intentId);
              return;
            }
          } finally {
            generating = false;
          }
        }
        const currentState = deps.loadState();
        if (currentState.pendingCommitIntent?.intentId !== pendingIntent.intentId) return;
        const pendingDecision = pendingCommitDecision(deps.getSnapshot(), currentState, pendingIntent);
        if (!pendingDecision.allowed) {
          if (pendingDecision.reason === "stale_epoch") {
            deps.onOpportunityDecision?.(pendingIntent.candidate, "drop", { now: initialSnapshot.now });
            const staleState = deps.loadState();
            clearPendingIntent(staleState, pendingIntent.intentId);
            deps.saveState(staleState);
          }
          deps.log?.("pending_commit_blocked", { scene: pendingIntent.candidate.sceneId, reason: pendingDecision.reason, intentId: pendingIntent.intentId });
          return;
        }
        if (deps.canStartDelivery && !deps.canStartDelivery()) {
          deps.log?.("pending_commit_blocked", { scene: pendingIntent.candidate.sceneId, reason: "delivery_unavailable", intentId: pendingIntent.intentId });
          return;
        }
        const invalidPending = deps.validateCandidate?.(pendingIntent.candidate);
        if (invalidPending) {
          deps.onOpportunityDecision?.(pendingIntent.candidate, "drop", { now: initialSnapshot.now });
          const state = cloneState(deps.loadState());
          clearPendingIntent(state, pendingIntent.intentId);
          deps.saveState(state);
          deps.log?.("pending_commit_blocked", { scene: pendingIntent.candidate.sceneId, reason: invalidPending });
          return;
        }
        generating = true;
        try {
          await deliverIntent(pendingIntent, pendingIntent.deliveryTarget ?? "local");
        } finally {
          generating = false;
        }
        return;
      }

      const startDecision = canStartProactiveGeneration(initialSnapshot, initialState, candidate);
      if (!startDecision.allowed) {
        deps.onOpportunityDecision?.(candidate, "hold", { now: initialSnapshot.now, resumeOn: "user_message" });
        deps.log?.("candidate_blocked", { scene: candidate.sceneId, reason: startDecision.reason });
        return;
      }
      if (deps.canStartDelivery && !deps.canStartDelivery()) {
        deps.onOpportunityDecision?.(candidate, "hold", { now: initialSnapshot.now, resumeOn: "evidence_change" });
        deps.log?.("candidate_blocked", { scene: candidate.sceneId, reason: "delivery_unavailable" });
        return;
      }
      const invalidCandidate = deps.validateCandidate?.(candidate);
      if (invalidCandidate) {
        deps.onOpportunityDecision?.(candidate, "drop", { now: initialSnapshot.now });
        deps.log?.("candidate_blocked", { scene: candidate.sceneId, reason: invalidCandidate });
        return;
      }

      generating = true;
      const generationEpoch = initialState.proactiveEpoch;
      try {
        const messages = await deps.buildMessages(candidate, initialState);
        if (deps.loadState().proactiveEpoch !== generationEpoch || deps.beforeModel?.(candidate) === false) {
          deps.onOpportunityDecision?.(candidate, "hold", { now: deps.getSnapshot().now, resumeOn: "user_message" });
          return;
        }
        const result = await deps.runModel(messages, frozenDeliveryTarget);
        const stateAfterModel = deps.loadState();
        if (stateAfterModel.proactiveEpoch !== generationEpoch) {
          deps.onOpportunityDecision?.(candidate, "hold", { now: deps.getSnapshot().now, resumeOn: "evidence_change" });
          deps.log?.("generation_discarded", { scene: candidate.sceneId, reason: "stale_epoch" });
          return;
        }

        const deliveryContext = deps.getDeliveryContext?.();
        const draftSnapshot = deps.getSnapshot();
        if (deliveryContext && deps.isDraftTimeCurrent?.(deliveryContext, draftSnapshot) === false) {
          deps.onDraftTimeChanged?.(candidate, draftSnapshot.now);
          deps.log?.("generation_discarded", { scene: candidate.sceneId, reason: "draft_time_changed" });
          return;
        }

        let text: string;
        let attachments: ProactiveCommitInput["attachments"];
        let source: "model" | "fallback";
        let fallbackPayload: unknown;
        if (result.kind === "silent" || result.kind === "hold" || result.kind === "drop") {
          deps.onOpportunityDecision?.(candidate, result.kind === "drop" ? "drop" : "hold", {
            now: deps.getSnapshot().now,
            resumeOn: result.kind === "hold" ? result.resumeOn : "evidence_change",
          });
          const silentState = deps.loadState();
          if (silentState.proactiveEpoch === generationEpoch) {
            silentState.globalDesire = 0;
            deps.saveState(silentState);
          }
          const suppressionReason = result.kind === "silent" ? undefined : result.reason;
          deps.log?.(suppressionReason ? "generation_suppressed" : "model_silent", {
            scene: candidate.sceneId,
            reason: suppressionReason ?? (result.kind === "hold" ? `held_${result.resumeOn}` : result.kind === "drop" ? "model_drop" : "model_silent"),
          });
          return;
        }
        if (result.kind === "send") {
          text = result.text;
          attachments = result.attachments?.length ? result.attachments : undefined;
          source = "model";
        } else {
          // 技术失败或无效输出才允许寻找旧预设；Epoch 失效已在上方提前拦截。
          const fallback = await deps.getFallback(candidate);
          if (!fallback?.text.trim()) {
            deferGenerationFailure(candidate, result.reason);
            deps.log?.("fallback_unavailable", { scene: candidate.sceneId, result: result.kind, reason: result.reason });
            return;
          }
          text = fallback.text.trim();
          fallbackPayload = fallback.payload;
          source = "fallback";
        }

        const commitState = deps.loadState();
        const commitSnapshot = deps.getSnapshot();
        const commitDecision = canCommitProactiveMessage(
          commitSnapshot,
          commitState,
          candidate,
          generationEpoch,
        );
        if (!commitDecision.allowed) {
          deps.onOpportunityDecision?.(candidate, "hold", { now: commitSnapshot.now, resumeOn: "user_message" });
          deps.log?.("commit_blocked", { scene: candidate.sceneId, reason: commitDecision.reason, source });
          return;
        }
        const invalidAtCommit = deps.validateCandidate?.(candidate);
        if (invalidAtCommit) {
          deps.onOpportunityDecision?.(candidate, "drop", { now: commitSnapshot.now });
          deps.log?.("commit_blocked", { scene: candidate.sceneId, reason: invalidAtCommit });
          return;
        }

        if (!requiresDurableIntent) {
          const directResult = await deps.commitMessage({
            candidate,
            text,
            ...(attachments ? { attachments } : {}),
            source,
            ...(fallbackPayload !== undefined ? { fallbackPayload } : {}),
            generationEpoch,
            intentAt: commitSnapshot.now,
            ...(frozenDeliveryTarget ? { deliveryTarget: frozenDeliveryTarget } : {}),
          });
          finalizeDelivery(directResult, candidate, source, generationEpoch, commitSnapshot.now, commitSnapshot.localDate);
          return;
        }

        const commitStateBeforeIntent = cloneState(deps.loadState());
        const sequence = (commitStateBeforeIntent.proactiveCommitSequence ?? 0) + 1;
        const durableCandidate = normalizeDurableCandidate(candidate);
        if (!durableCandidate) throw new Error("PROACTIVE_INVALID_CANDIDATE");
        const intent: ProactiveCommitIntent = {
          intentId: `proactive-intent-${sequence}`,
          sequence,
          candidate: durableCandidate,
          generationEpoch,
          intentAt: commitSnapshot.now,
          ...(commitSnapshot.localDate ? { localDate: commitSnapshot.localDate } : {}),
          text,
          ...(attachments ? { attachments } : {}),
          source,
          ...(fallbackPayload !== undefined ? { fallbackPayload } : {}),
          ...(frozenDeliveryTarget ? { deliveryTarget: frozenDeliveryTarget } : {}),
          ...(deliveryContext ? { deliveryContext } : {}),
        };
        commitStateBeforeIntent.proactiveCommitSequence = sequence;
        commitStateBeforeIntent.pendingCommitIntent = intent;
        // Persist the exact business intent before crossing into any delivery adapter.
        persistPendingIntent(commitStateBeforeIntent, intent);
        await deliverIntent(intent, frozenDeliveryTarget ?? "local");
      } catch (error) {
        if (!deps.loadState().pendingCommitIntent) {
          deferGenerationFailure(candidate, "generation_error");
        }
        deps.log?.("evaluation_failed", { scene: candidate.sceneId, reason: "generation_error" });
        throw error;
      } finally {
        generating = false;
      }
    },

    invalidateForUserMessage(): void {
      persistMutation(markUserActivity);
    },

    normalConversationStarted(): void {
      persistMutation(markNormalConversationStarted);
    },

    normalConversationEnded(now = Date.now()): void {
      persistMutation((state) => markNormalConversationEnded(state, now));
    },

    invalidate(): void {
      persistMutation((state) => { state.proactiveEpoch += 1; });
    },

    isGenerating(): boolean {
      return generating;
    },
  };
}
