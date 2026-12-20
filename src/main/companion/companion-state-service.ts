import type { AffectState, RelationshipState, CompanionSnapshot, CompanionFollowup } from "../../shared/companion";
import { allowsCompanionHistory, companionEventRef, scrubLegacySnapshot } from "./companion-state-privacy";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { createInitialCompanionState, reduceCompanionState } from "./companion-state-reducer";
import type { CompanionLifeReadings, CompanionStateEventBase, CompanionDesire, CompanionDesireKind, CompanionDesireStatus, CompanionEpisode, CompanionEpisodeKind, CompanionEpisodeStatus, CompanionPresenceStatus, CompanionPresenceSurface, CompanionStateEvent, CompanionStateRepository, CompanionStateSnapshot, CompanionThreadRef, CompanionCommitmentRef } from "./companion-state-types";

const DEFAULT_SCOPE = "local-user";

type EventData<T extends CompanionStateEvent = CompanionStateEvent> = T extends CompanionStateEvent ? Omit<T, keyof CompanionStateEventBase> : never;

export class CompanionStateService {
  private readonly repository: CompanionStateRepository;
  private readonly timezone: string;
  private writeChain: Promise<void> = Promise.resolve();
  constructor(repository: CompanionStateRepository, timezone = "Asia/Shanghai") {
    this.repository = repository;
    this.timezone = timezone;
  }

  async getSnapshot(scopeId = DEFAULT_SCOPE): Promise<CompanionStateSnapshot> {
    const snapshot = await this.repository.load(scopeId);
    if (!snapshot) return createInitialCompanionState(scopeId, Date.now(), this.timezone);
    snapshot.episodes ??= [];
    snapshot.desires ??= [];
    snapshot.attention ??= { unresolvedThreads: [], pendingCommitments: [] };
    snapshot.initiative ??= { enabled: false, unansweredCount: 0, dailyMessageCount: 0, dailyQuestionCount: 0, pendingMomentIds: [], recentSceneIds: [] };
    snapshot.world ??= { activeIdeaIds: [] };
    snapshot.workPhaseRevisions ??= {};
    snapshot.sourceRevisions ??= {};
    return snapshot;
  }

  /** No identifiers, free-form text or data from other conversations cross the IPC boundary. */
  async getPublicSnapshot() {
    const state = await this.getSnapshot();
    const { revision } = state;
    if (!allowsCompanionHistory(state.relationship)) return { revision };
    const { energy, curiosity, boredom } = state.life;
    return { revision, life: { energy, curiosity, boredom } };
  }

  async getPromptContext(scopeId = DEFAULT_SCOPE, maxChars = 4096): Promise<string> {
    if (scopeId !== DEFAULT_SCOPE) return "";
    const state = await this.getSnapshot(scopeId);
    if (!allowsCompanionHistory(state.relationship)) return "";
    const { energy, curiosity, boredom } = state.life;
    const mood = energy < 0.3 ? "有些疲倦" : energy > 0.65 ? "精力充沛" : "状态平稳";
    const interest = curiosity > 0.7 ? "，对新鲜事有些好奇" : boredom > 0.7 ? "，有点无聊" : "";
    return `此刻${mood}${interest}。`.slice(0, Math.max(0, maxChars));
  }

  async recordConversationTurn(input: { scopeId?: string; conversationId: string; runId: string; outcome: "success" | "cancelled" | "timeout" | "error"; mode?: string; summary?: string; correlationId?: string; episodeId?: string }): Promise<CompanionStateSnapshot> {
    return this.append({
      kind: "interaction",
      conversationId: input.conversationId,
      runId: input.runId,
      outcome: input.outcome,
      ...(input.mode ? { mode: input.mode } : {}),
      episodeId: input.episodeId ?? `conversation:${input.runId}`,
    }, input.scopeId, input.correlationId ?? input.runId);
  }

  async recordInteraction(input: { scopeId?: string; conversationId: string; runId: string; outcome: "success" | "cancelled" | "timeout" | "error"; correlationId?: string }): Promise<CompanionStateSnapshot> {
    return this.recordConversationTurn(input);
  }

  async recordPresence(input: { scopeId?: string; surface: CompanionPresenceSurface; status: CompanionPresenceStatus; conversationId?: string; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "presence_changed", surface: input.surface, status: input.status, ...(input.conversationId ? { conversationId: input.conversationId } : {}) }, input.scopeId, input.correlationId);
  }

  async recordRelationship(input: { scopeId?: string; relationship: RelationshipState; sourceRevision: number; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "relationship_changed", relationship: input.relationship, sourceRevision: input.sourceRevision }, input.scopeId, input.correlationId);
  }

  async recordAffect(input: { scopeId?: string; affect: AffectState; sourceRevision: number; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "affect_changed", affect: input.affect, sourceRevision: input.sourceRevision }, input.scopeId, input.correlationId);
  }

  async recordInitiativeDecision(input: { scopeId?: string; opportunityId?: string; decision: "allow" | "skip" | "defer" | "blocked"; reason: string; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "initiative_evaluated", ...(input.opportunityId ? { opportunityId: input.opportunityId } : {}), decision: input.decision }, input.scopeId, input.correlationId);
  }

  async recordMoment(input: { scopeId?: string; momentId: string; status: "pending" | "consumed" | "dismissed" | "delivery_partial" | "delivery_unknown"; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "moment_updated", momentId: input.momentId, status: input.status }, input.scopeId, input.correlationId);
  }

  async recordEpisode(input: { scopeId?: string; id: string; kind: CompanionEpisodeKind; status?: CompanionEpisodeStatus; summary: string; salience?: number; source?: string; occurredAt?: number; conversationId?: string; runId?: string; threadIds?: string[]; desireIds?: string[]; correlationId: string }): Promise<CompanionStateSnapshot> {
    const episode: CompanionEpisode = {
      id: input.id,
      kind: input.kind,
      status: input.status ?? "observed",
      occurredAt: input.occurredAt ?? Date.now(),
      summary: input.summary.slice(0, 600),
      salience: Math.max(0, Math.min(1, input.salience ?? 0.5)),
      source: input.source ?? "companion-state-service",
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.threadIds?.length ? { threadIds: [...new Set(input.threadIds)].slice(0, 16) } : {}),
      ...(input.desireIds?.length ? { desireIds: [...new Set(input.desireIds)].slice(0, 16) } : {}),
    };
    return this.append({ kind: "episode_recorded", episode }, input.scopeId, input.correlationId);
  }

  async recordDesire(input: { scopeId?: string; id: string; kind: CompanionDesireKind; summary: string; strength?: number; status?: CompanionDesireStatus; source?: string; createdAt?: number; dueAt?: number; relatedThreadId?: string; correlationId: string }): Promise<CompanionStateSnapshot> {
    const now = Date.now();
    return this.append(current => {
      const prior = current.desires.find(item => item.id === input.id);
      const dueAt = input.dueAt ?? prior?.dueAt;
      const relatedThreadId = input.relatedThreadId ?? prior?.relatedThreadId;
      return {
        kind: "desire_updated",
        desire: {
          id: input.id, kind: input.kind, summary: input.summary.slice(0, 400),
          strength: Math.max(0, Math.min(1, input.strength ?? prior?.strength ?? 0.5)),
          status: input.status ?? prior?.status ?? "active",
          createdAt: input.createdAt ?? prior?.createdAt ?? now, updatedAt: now,
          source: input.source ?? prior?.source ?? "companion-state-service",
          ...(dueAt !== undefined ? { dueAt } : {}),
          ...(relatedThreadId ? { relatedThreadId } : {}),
        },
      };
    }, input.scopeId, input.correlationId, now);
  }

  async recordThread(input: { scopeId?: string; thread: CompanionThreadRef; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "thread_updated", thread: { ...input.thread, summary: input.thread.summary.slice(0, 400) } }, input.scopeId, input.correlationId);
  }

  async recordCommitment(input: { scopeId?: string; commitment: CompanionCommitmentRef; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "commitment_updated", commitment: { ...input.commitment, summary: input.commitment.summary.slice(0, 400) } }, input.scopeId, input.correlationId);
  }

  async recordFollowup(input: { scopeId?: string; followup: Pick<CompanionFollowup, "id" | "topic" | "status" | "updatedAt" | "conversationId">; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.recordThread({
      scopeId: input.scopeId,
      correlationId: input.correlationId,
      thread: { id: input.followup.id, kind: "followup", summary: input.followup.topic, status: input.followup.status, lastTouchedAt: input.followup.updatedAt, source: "relationship" },
    });
  }

  async recordWorld(input: { scopeId?: string; sourceRevision: number; currentActivity?: string; timeBlock?: string; activeIdeaIds?: string[]; correlationId: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "world_changed", sourceRevision: input.sourceRevision, ...(input.currentActivity !== undefined ? { currentActivity: input.currentActivity } : {}), ...(input.timeBlock !== undefined ? { timeBlock: input.timeBlock } : {}), ...(input.activeIdeaIds ? { activeIdeaIds: input.activeIdeaIds } : {}) }, input.scopeId, input.correlationId);
  }

  async advance(input: { scopeId?: string; now?: number; currentActivity?: string; reason?: string; correlationId?: string; life?: CompanionLifeReadings }): Promise<CompanionStateSnapshot> {
    const now = input.now ?? Date.now();
    if (!Number.isFinite(now)) throw new RangeError("Invalid companion clock");
    let life: CompanionLifeReadings | undefined;
    if (input.life) {
      const { energy, curiosity, boredom, revision } = input.life;
      if (![energy, curiosity, boredom].every(n => Number.isFinite(n) && n >= 0 && n <= 100))
        throw new RangeError("Invalid companion life readings");
      life = { energy, curiosity, boredom, ...(Number.isSafeInteger(revision) ? { revision } : {}) };
    }
    const tick = input.correlationId ?? `clock:${Math.floor(now / 300_000)}`;
    const correlationId = `${tick}:${input.currentActivity ?? "quiet"}${life ? `:life:${life.revision ?? now}` : ""}`;
    return this.append(current => {
      // generatedAt also advances on unrelated world/presence updates.
      const clock = Number(current.sourceRevisions.clock ?? current.generatedAt);
      if (life?.revision !== undefined && life.revision < Number(current.sourceRevisions.lifeRevision ?? -1)) return;
      // The first proactive tick can share a queue with a world write stamped a few ms later.
      if (now < clock && (!life || current.sourceRevisions.life !== undefined)) return;
      if (current.revision && now === clock && !input.currentActivity && !life) return;
      return {
        kind: "time_advanced", elapsedMs: Math.max(0, now - clock),
        ...(life ? { life } : {}),
        ...(input.currentActivity !== undefined ? { currentActivity: input.currentActivity } : {}),
      };
    }, input.scopeId, correlationId, now);
  }

  async recordWorkOutcome(input: { scopeId?: string; runId: string; goal?: string; status: "completed" | "failed" | "cancelled" | "waiting_user"; summary?: string; contractId?: string; criterionIds?: string[]; correlationId?: string }): Promise<CompanionStateSnapshot> {
    const correlationId = input.correlationId ?? `work:${input.runId}:${input.status}`;
    return this.append({
      kind: "work_completed", runId: input.runId, status: input.status,
      ...(input.contractId ? { contractId: input.contractId } : {}),
      ...(input.criterionIds?.length ? { criterionIds: input.criterionIds.slice(0, 32) } : {}),
    }, input.scopeId, correlationId);
  }

  async recordWorkPhase(input: { scopeId?: string; runId: string; phase: string; revision: number; reason?: string; nextAction?: string; blockerCount?: number; correlationId?: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "work_phase_changed", runId: input.runId, phase: input.phase, phaseRevision: input.revision, blockerCount: input.blockerCount ?? 0 }, input.scopeId, input.correlationId ?? `work:${input.runId}:phase:${input.revision}`);
  }

  async recordWorkEvidence(input: { scopeId?: string; runId: string; evidenceId: string; status: "passed" | "failed" | "incomplete" | "unknown" | "stale"; summary?: string; criterionIds?: string[]; correlationId?: string }): Promise<CompanionStateSnapshot> {
    return this.append({ kind: "work_evidence_recorded", runId: input.runId, evidenceId: input.evidenceId, status: input.status, criterionIds: input.criterionIds ?? [] }, input.scopeId, input.correlationId ?? `work:${input.runId}:evidence:${input.evidenceId}`);
  }

  async reconcileRelationshipSnapshot(snapshot: CompanionSnapshot, correlationId = `relationship:${snapshot.revision}`): Promise<CompanionStateSnapshot> {
    const enabled = snapshot.relationship.recordHistory && !snapshot.relationship.paused && snapshot.relationship.conversationContinuity !== "off";
    const followups = enabled ? (snapshot.followups ?? []).filter(item => item.status === "active" || item.status === "awaiting_reply") : [];
    const pending = enabled ? (snapshot.commitments ?? []).filter(item => item.status === "open" || item.status === "overdue") : [];
    const desires: CompanionDesire[] = [];
    if (enabled && snapshot.desireState) {
      const desire = snapshot.desireState;
      desires.push({
        id: "relationship:desire",
        kind: "connection",
        summary: "愿望",
        strength: Math.max(0, Math.min(1, (desire.value - 18) / 82)),
        status: desire.frozen ? "deferred" : "active",
        createdAt: desire.updatedAt,
        updatedAt: desire.updatedAt,
        source: "relationship-desire",
      });
    }
    const threads: CompanionThreadRef[] = followups.map(item => ({ id: item.id, kind: "followup", summary: "跟进", status: item.status, lastTouchedAt: item.updatedAt, source: "relationship" }));
    const commitments: CompanionCommitmentRef[] = pending.map(item => ({ id: item.id, summary: "承诺", status: item.status, ...(item.dueAt !== undefined ? { dueAt: item.dueAt } : {}) }));
    for (const followup of followups) {
      desires.push({ id: `followup:${followup.id}`, kind: "care", status: "active", summary: "跟进", strength: 0.62, createdAt: followup.createdAt, updatedAt: followup.updatedAt, source: "relationship-followup", relatedThreadId: followup.id });
    }
    for (const commitment of pending) {
      desires.push({ id: `commitment:${commitment.id}`, kind: "completion", status: "active", summary: "承诺", strength: commitment.status === "overdue" ? 0.9 : 0.7, createdAt: commitment.createdAt, updatedAt: commitment.updatedAt, source: "relationship-commitment", ...(commitment.dueAt !== undefined ? { dueAt: commitment.dueAt } : {}), relatedThreadId: commitment.id });
    }
    return this.append({
      kind: "relationship_reconciled", sourceRevision: snapshot.revision,
      relationship: snapshot.relationship, affect: snapshot.affect,
      unresolvedThreads: threads, pendingCommitments: commitments, desires,
    }, DEFAULT_SCOPE, correlationId);
  }

  async reset(scopeId = DEFAULT_SCOPE): Promise<void> {
    return this.enqueue(() => this.repository.reset(scopeId));
  }

  async rebuild(scopeId = DEFAULT_SCOPE): Promise<CompanionStateSnapshot> {
    const events = await this.repository.events(scopeId);
    if (!events.length) return this.getSnapshot(scopeId);
    const first = events[0];
    let state = createInitialCompanionState(scopeId, first.occurredAt, first.initialTimezone ?? this.timezone);
    for (const event of events) state = reduceCompanionState(state, companionEventRef(event));
    return state;
  }

  private enqueue<T>(write: () => Promise<T>): Promise<T> {
    const operation = this.writeChain.then(write);
    this.writeChain = operation.then(() => undefined, () => undefined);
    return operation;
  }

  private append(
    payload: EventData | ((current: CompanionStateSnapshot) => EventData | undefined),
    scopeId = DEFAULT_SCOPE, correlationId: string, occurredAt = Date.now(),
  ): Promise<CompanionStateSnapshot> {
    return this.enqueue(async () => {
      for (let attempt = 0; ; attempt++) {
        const current = await this.repository.load(scopeId) ?? createInitialCompanionState(scopeId, occurredAt, this.timezone);
        const data = typeof payload === "function" ? payload(current) : payload;
        if (!data) return current;
        const event = companionEventRef({
          ...data, eventId: `${correlationId}:${data.kind}`,
          scopeId, occurredAt, source: "companion-state-service", correlationId,
          ...(current.revision === 0 ? { initialTimezone: current.timezone } : {}),
        });
        const snapshot = reduceCompanionState(current, event);
        try {
          return (await this.repository.append({ event, snapshot, expectedRevision: current.revision })).snapshot;
        } catch (error) {
          // Only a CAS miss is safe to repeat. Recompute the event and the projection together.
          if (attempt >= 7 || !(error instanceof Error) || error.message !== "COMPANION_STATE_REVISION_CONFLICT") throw error;
        }
      }
    });
  }
}

export function createCompanionStateService(userDataRoot: string, timezone?: string): CompanionStateService {
  return new CompanionStateService(new SqliteCompanionStateRepository(userDataRoot), timezone);
}

class SqliteCompanionStateRepository implements CompanionStateRepository {
  private readonly database;
  constructor(private readonly root: string) { this.database = getConversationDatabase(root); }
  async load(scopeId: string): Promise<CompanionStateSnapshot | undefined> {
    return this.database.call("companion.load", scopeId);
  }
  async events(scopeId: string): Promise<CompanionStateEvent[]> {
    return this.database.call("companion.events", scopeId);
  }
  async append(input: { event: CompanionStateEvent; snapshot: CompanionStateSnapshot; expectedRevision: number }): Promise<{ snapshot: CompanionStateSnapshot; duplicate: boolean }> {
    return this.database.call("companion.append", input);
  }
  async reset(scopeId: string): Promise<void> { await this.database.call("companion.reset", scopeId); }
}

export function createInMemoryCompanionStateService(initial?: CompanionStateSnapshot): CompanionStateService {
  const repository = new InMemoryCompanionStateRepository(initial);
  return new CompanionStateService(repository);
}

class InMemoryCompanionStateRepository implements CompanionStateRepository {
  private readonly scopes = new Map<string, { snapshot: CompanionStateSnapshot; events: Map<string, CompanionStateEvent> }>();
  constructor(initial?: CompanionStateSnapshot) {
    if (initial) this.scopes.set(initial.scopeId, { snapshot: scrubLegacySnapshot(structuredClone(initial)), events: new Map() });
  }
  async load(scopeId: string): Promise<CompanionStateSnapshot | undefined> {
    return structuredClone(this.scopes.get(scopeId)?.snapshot);
  }
  async events(scopeId: string): Promise<CompanionStateEvent[]> {
    return structuredClone(Array.from(this.scopes.get(scopeId)?.events.values() ?? []));
  }
  async append(input: { event: CompanionStateEvent; snapshot: CompanionStateSnapshot; expectedRevision: number }): Promise<{ snapshot: CompanionStateSnapshot; duplicate: boolean }> {
    const { event, snapshot, expectedRevision } = input;
    const previous = this.scopes.get(event.scopeId);
    if (previous?.events.has(event.eventId)) return { snapshot: structuredClone(previous.snapshot), duplicate: true };
    if ((previous?.snapshot.revision ?? 0) !== expectedRevision) throw new Error("COMPANION_STATE_REVISION_CONFLICT");
    const events = previous?.events ?? new Map();
    events.set(event.eventId, structuredClone(event));
    this.scopes.set(event.scopeId, { snapshot: structuredClone(snapshot), events });
    return { snapshot, duplicate: false };
  }
  async reset(scopeId: string): Promise<void> { this.scopes.delete(scopeId); }
}
