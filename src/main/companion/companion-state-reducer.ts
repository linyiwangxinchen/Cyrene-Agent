import { advanceAffectForEvent, advanceRelationshipForEvent, createDefaultAffectState, createDefaultRelationshipState, decayAffectState } from "../persona/persona-spec";
import type { CompanionStateEvent, CompanionStateSnapshot, CompanionEpisode, CompanionDesire, CompanionThreadRef } from "./companion-state-types";

function clamp(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function createInitialCompanionState(scopeId: string, now = Date.now(), timezone = "Asia/Shanghai"): CompanionStateSnapshot {
  return {
    schemaVersion: 1,
    scopeId,
    revision: 0,
    generatedAt: now,
    timezone,
    presence: { surface: "desktop", status: "offline", lastSeenAt: now },
    life: {
      energy: 0.75,
      curiosity: 0.5,
      boredom: 0.1,
      lastInteractionAt: null,
      lastMomentAt: null,
    },
    affect: createDefaultAffectState(now),
    relationship: createDefaultRelationshipState(now),
    attention: { unresolvedThreads: [], pendingCommitments: [] },
    initiative: {
      enabled: false,
      unansweredCount: 0,
      dailyMessageCount: 0,
      dailyQuestionCount: 0,
      pendingMomentIds: [],
      recentSceneIds: [],
    },
    world: { activeIdeaIds: [] },
    workPhaseRevisions: {},
    episodes: [],
    desires: [],
    sourceRevisions: { clock: now },
  };
}

function fromRelationship(item: CompanionDesire | CompanionThreadRef): boolean {
  return item.source === "relationship" || item.source.startsWith("relationship-");
}

// Legacy desire events contain a copy of the other producers' rows too. Never
// let such a copy replace a newer Work or delivery result.
function replaceRelationship<T extends CompanionDesire | CompanionThreadRef>(current: T[], updated: T[]): T[] {
  const other = current.filter(item => !fromRelationship(item));
  const incoming = updated.filter(fromRelationship);
  return [...other, ...structuredClone(incoming.slice(Math.max(0, incoming.length + other.length - 64)))];
}

function updateOverdue(next: CompanionStateSnapshot, now: number): void {
  const overdue = new Set<string>();
  for (const item of next.attention.pendingCommitments) {
    if (item.status === "open" && item.dueAt !== undefined && item.dueAt <= now) item.status = "overdue";
    if (item.status === "overdue") overdue.add(item.id);
  }
  if (!overdue.size) return;
  for (const desire of next.desires) {
    if (desire.status !== "active" || !desire.id.startsWith("commitment:") || !overdue.has(desire.id.slice("commitment:".length))) continue;
    desire.strength = Math.max(desire.strength, 0.9);
    desire.updatedAt = now;
  }
}

export function reduceCompanionState(previous: CompanionStateSnapshot, event: CompanionStateEvent): CompanionStateSnapshot {
  if (event.scopeId !== previous.scopeId) throw new Error("COMPANION_STATE_SCOPE_MISMATCH");
  const now = Math.max(previous.generatedAt, event.occurredAt);
  const next: CompanionStateSnapshot = structuredClone(previous);
  // Snapshots written before the episode/desire projection existed remain readable.
  next.episodes ??= [];
  next.desires ??= [];
  next.attention ??= { unresolvedThreads: [], pendingCommitments: [] };
  next.workPhaseRevisions ??= {};
  next.sourceRevisions ??= {};
  next.revision += 1;
  next.generatedAt = now;

  if (event.kind === "interaction") {
    next.life.lastInteractionAt = now;
    if (next.sourceRevisions.life === undefined) {
      next.life.energy = clamp(next.life.energy + (event.outcome === "success" ? 0.02 : -0.01));
      next.life.boredom = clamp(next.life.boredom - 0.08);
    }
    const turn = { kind: "turn_completed" as const };
    if (next.sourceRevisions.affect === undefined) next.affect = advanceAffectForEvent(next.affect, turn, now);
    if (next.sourceRevisions.relationship === undefined) next.relationship = advanceRelationshipForEvent(next.relationship, turn, now);
    next.attention.lastContactAt = now;
    next.initiative.unansweredCount = 0;
    if (event.episodeId) {
      const episode: CompanionEpisode = {
        id: event.episodeId,
        kind: "conversation",
        status: event.outcome === "success" ? "observed" : "open",
        occurredAt: now,
        summary: "对话",
        salience: event.outcome === "success" ? 0.45 : 0.65,
        source: event.source,
        conversationId: event.conversationId,
        runId: event.runId,
      };
      next.episodes = [...next.episodes.filter(item => item.id !== episode.id), episode].slice(-128);
    }
  }
  else if (event.kind === "presence_changed") {
    next.presence = {
      surface: event.surface,
      status: event.status,
      ...(event.conversationId ? { activeConversationId: event.conversationId } : {}),
      lastSeenAt: now,
    };
  }
  else if (event.kind === "relationship_changed") {
    if (event.sourceRevision < Number(next.sourceRevisions.relationship ?? -1)) return next;
    next.relationship = structuredClone(event.relationship);
    next.sourceRevisions.relationship = event.sourceRevision;
  }
  else if (event.kind === "affect_changed") {
    if (event.sourceRevision < Number(next.sourceRevisions.affect ?? -1)) return next;
    next.affect = structuredClone(event.affect);
    next.sourceRevisions.affect = event.sourceRevision;
  }
  else if (event.kind === "relationship_reconciled") {
    if (event.sourceRevision < Math.max(Number(next.sourceRevisions.relationship ?? -1), Number(next.sourceRevisions.affect ?? -1))) return next;
    next.relationship = structuredClone(event.relationship);
    next.affect = structuredClone(event.affect);
    next.sourceRevisions.relationship = next.sourceRevisions.affect = event.sourceRevision;
    next.desires = replaceRelationship(next.desires, event.desires);
    next.attention.unresolvedThreads = replaceRelationship(next.attention.unresolvedThreads, event.unresolvedThreads);
    next.attention.pendingCommitments = structuredClone(event.pendingCommitments).slice(0, 64);
    updateOverdue(next, now);
  }
  else if (event.kind === "initiative_evaluated") {
    next.sourceRevisions.proactive = now;
    if (event.opportunityId && event.decision === "allow") {
      next.initiative.recentSceneIds = [...new Set([...next.initiative.recentSceneIds, event.opportunityId])].slice(-32);
    }
  }
  else if (event.kind === "moment_updated") {
    const pending = new Set(next.initiative.pendingMomentIds);
    if (event.status === "pending" || event.status === "delivery_partial" || event.status === "delivery_unknown") pending.add(event.momentId);
    else pending.delete(event.momentId);
    next.initiative.pendingMomentIds = [...pending].slice(-64);
    next.life.lastMomentAt = now;
  }
  else if (event.kind === "world_changed") {
    if (event.sourceRevision < Number(next.sourceRevisions.world ?? -1)) return next;
    next.world = {
      ...next.world,
      ...(event.currentActivity !== undefined ? { currentActivity: event.currentActivity } : {}),
      ...(event.timeBlock !== undefined ? { timeBlock: event.timeBlock } : {}),
      ...(event.activeIdeaIds ? { activeIdeaIds: [...event.activeIdeaIds] } : {}),
    };
    next.sourceRevisions.world = event.sourceRevision;
  }
  else if (event.kind === "time_advanced") {
    const elapsedMs = Math.max(0, Math.min(event.elapsedMs, 7 * 86_400_000));
    if (event.life) {
      next.life.energy = clamp(event.life.energy / 100);
      next.life.curiosity = clamp(event.life.curiosity / 100);
      next.life.boredom = clamp(event.life.boredom / 100);
      next.sourceRevisions.life = event.occurredAt;
      if (event.life.revision !== undefined) next.sourceRevisions.lifeRevision = event.life.revision;
    } else if (next.sourceRevisions.life === undefined) {
      // Standalone simulations have no CompanionLifeStore. Once linked to one,
      // a later clock-only event must never integrate those readings a second time.
      const hours = elapsedMs / 3_600_000;
      const interactionGap = next.life.lastInteractionAt === null ? Number.POSITIVE_INFINITY : Math.max(0, now - next.life.lastInteractionAt);
      const quietFactor = interactionGap >= 6 * 3_600_000 ? 1 : 0.45;
      next.life.energy = clamp(next.life.energy - Math.min(0.18, hours * 0.012));
      next.life.curiosity = clamp(next.life.curiosity + Math.min(0.12, hours * 0.006));
      next.life.boredom = clamp(next.life.boredom + Math.min(0.28, hours * 0.018 * quietFactor));
    }
    if (event.currentActivity !== undefined) {
      const previousActivity = next.life.activity;
      next.life.activity = event.currentActivity;
      if (previousActivity !== event.currentActivity) next.life.activitySince = now;
      else next.life.activitySince ??= now - elapsedMs;
    }
    next.affect = { ...decayAffectState(next.affect, now), lastTransitionAt: now };
    updateOverdue(next, now);
    next.sourceRevisions.clock = Math.max(Number(next.sourceRevisions.clock ?? 0), event.occurredAt);
  }
  else if (event.kind === "thread_updated") {
    const rest = next.attention.unresolvedThreads.filter(item => item.id !== event.thread.id);
    if (event.thread.status !== "completed" && event.thread.status !== "cancelled") rest.push(event.thread);
    next.attention.unresolvedThreads = rest.slice(-64);
  }
  else if (event.kind === "commitment_updated") {
    const rest = next.attention.pendingCommitments.filter(item => item.id !== event.commitment.id);
    if (event.commitment.status === "open" || event.commitment.status === "overdue") rest.push(event.commitment);
    next.attention.pendingCommitments = rest.slice(-64);
  }
  else if (event.kind === "attention_reconciled") {
    next.attention.unresolvedThreads = replaceRelationship(next.attention.unresolvedThreads, event.unresolvedThreads);
    next.attention.pendingCommitments = structuredClone(event.pendingCommitments).slice(-64);
  }
  else if (event.kind === "episode_recorded") {
    const episode = structuredClone(event.episode);
    const rest = next.episodes.filter(item => item.id !== episode.id);
    next.episodes = [...rest, episode].slice(-128);
    if (episode.kind === "initiative") next.sourceRevisions.proactive = now;
  }
  else if (event.kind === "desire_updated") {
    const desire = structuredClone(event.desire);
    const rest = next.desires.filter(item => item.id !== desire.id);
    next.desires = [...rest, desire].slice(-64);
  }
  else if (event.kind === "desires_reconciled") {
    next.desires = replaceRelationship(next.desires, event.desires);
  }
  else if (event.kind === "work_completed") {
    const episode: CompanionEpisode = {
      id: `work:${event.runId}`,
      kind: "work",
      status: event.status === "completed" ? "resolved" : event.status === "waiting_user" ? "open" : "observed",
      occurredAt: now,
      summary: event.status === "completed" ? "完成" : "任务",
      salience: event.status === "completed" ? 0.6 : 0.8,
      source: event.source,
      runId: event.runId,
    };
    next.episodes = [...next.episodes.filter(item => item.id !== episode.id), episode].slice(-128);
    const prior = next.desires.find(item => item.id === episode.id);
    const terminal = event.status === "completed" || event.status === "cancelled";
    if (terminal) next.attention.unresolvedThreads = next.attention.unresolvedThreads.filter(item => item.id !== episode.id);
    const desire: CompanionDesire = {
      id: episode.id, kind: "completion", source: "work-contract", summary: "任务",
      strength: terminal ? 0 : 0.8, createdAt: prior?.createdAt ?? now, updatedAt: now,
      status: event.status === "completed" ? "satisfied" : event.status === "cancelled" ? "cancelled" : "active",
    };
    next.desires = [...next.desires.filter(item => item.id !== desire.id), desire].slice(-64);
    next.sourceRevisions.work = now;
    if (next.sourceRevisions.life === undefined) {
      next.life.energy = clamp(next.life.energy + (event.status === "completed" ? -0.03 : -0.01));
      next.life.boredom = clamp(next.life.boredom - 0.03);
    }
  }
  else if (event.kind === "work_phase_changed") {
    const latestRevision = next.workPhaseRevisions[event.runId] ?? -1;
    if (event.phaseRevision <= latestRevision) return next;
    next.workPhaseRevisions[event.runId] = event.phaseRevision;
    const terminal = event.phase === "completed" || event.phase === "cancelled";
    const episode: CompanionEpisode = {
      id: `work:${event.runId}`,
      kind: "work",
      status: event.phase === "waiting_user" ? "open" : terminal ? "resolved" : "observed",
      occurredAt: now,
      summary: event.phase === "completed" ? "完成" : "任务",
      salience: event.blockerCount > 0 ? 0.85 : 0.55,
      source: event.source,
      runId: event.runId,
    };
    next.episodes = [...next.episodes.filter(item => item.id !== episode.id), episode].slice(-128);
    const rest = next.attention.unresolvedThreads.filter(item => item.id !== `work:${event.runId}`);
    if (!terminal) rest.push({ id: `work:${event.runId}`, kind: "work", summary: episode.summary, status: event.phase, lastTouchedAt: now, source: "work-harness" });
    next.attention.unresolvedThreads = rest.slice(-64);
    next.sourceRevisions.work = now;
  }
  else if (event.kind === "work_evidence_recorded") {
    const episode: CompanionEpisode = {
      id: `work:${event.runId}:evidence:${event.evidenceId}`,
      kind: "work",
      status: event.status === "passed" ? "resolved" : "observed",
      occurredAt: now,
      summary: "任务验收",
      salience: event.status === "failed" || event.status === "unknown" ? 0.8 : 0.45,
      source: event.source,
      runId: event.runId,
    };
    next.episodes = [...next.episodes.filter(item => item.id !== episode.id), episode].slice(-128);
    next.sourceRevisions.work = now;
  }

  return next;
}
