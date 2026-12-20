import type { AffectState, RelationshipState } from "../../shared/companion";

export type CompanionPresenceSurface = "desktop" | "web" | "channel" | "away";
export type CompanionPresenceStatus = "available" | "busy" | "waiting" | "quiet" | "offline";

/** CompanionLifeStore expresses its readings as percentages, not fractions. */
export interface CompanionLifeReadings {
  energy: number;
  curiosity: number;
  boredom: number;
  revision?: number;
}

export interface CompanionThreadRef {
  id: string;
  kind: "followup" | "commitment" | "repair" | "goal" | "conversation" | "work" | "memory";
  summary: string;
  status: string;
  lastTouchedAt: number;
  source: string;
}

export type CompanionEpisodeKind = "conversation" | "world" | "initiative" | "work" | "followup" | "commitment" | "repair";
export type CompanionEpisodeStatus = "open" | "resolved" | "observed";

/** A compact, replayable life fragment. Raw transcripts stay in their canonical stores. */
export interface CompanionEpisode {
  id: string;
  kind: CompanionEpisodeKind;
  status: CompanionEpisodeStatus;
  occurredAt: number;
  summary: string;
  salience: number;
  source: string;
  conversationId?: string;
  runId?: string;
  threadIds?: string[];
  desireIds?: string[];
}

export type CompanionDesireKind = "connection" | "care" | "curiosity" | "completion" | "rest" | "expression" | "world";
export type CompanionDesireStatus = "active" | "satisfied" | "deferred" | "cancelled";

export interface CompanionDesire {
  id: string;
  kind: CompanionDesireKind;
  status: CompanionDesireStatus;
  summary: string;
  strength: number;
  createdAt: number;
  updatedAt: number;
  source: string;
  dueAt?: number;
  relatedThreadId?: string;
}

export interface CompanionCommitmentRef {
  id: string;
  summary: string;
  status: "open" | "fulfilled" | "cancelled" | "overdue";
  dueAt?: number;
}

export interface CompanionStateSnapshot {
  schemaVersion: 1;
  scopeId: string;
  revision: number;
  generatedAt: number;
  timezone: string;
  presence: {
    surface: CompanionPresenceSurface;
    status: CompanionPresenceStatus;
    activeConversationId?: string;
    lastSeenAt: number;
  };
  life: {
    energy: number;
    curiosity: number;
    boredom: number;
    activity?: string;
    activitySince?: number;
    lastInteractionAt: number | null;
    lastMomentAt: number | null;
  };
  affect: AffectState;
  relationship: RelationshipState;
  attention: {
    unresolvedThreads: CompanionThreadRef[];
    pendingCommitments: CompanionCommitmentRef[];
    quietUntil?: number;
    lastContactAt?: number;
  };
  initiative: {
    enabled: boolean;
    unansweredCount: number;
    dailyMessageCount: number;
    dailyQuestionCount: number;
    pendingMomentIds: string[];
    recentSceneIds: string[];
  };
  world: {
    currentActivity?: string;
    timeBlock?: string;
    activeIdeaIds: string[];
    timelineRevision?: number;
  };
  /** Per-run Work phase revisions used to discard late callbacks safely. */
  workPhaseRevisions?: Record<string, number>;
  episodes: CompanionEpisode[];
  desires: CompanionDesire[];
  sourceRevisions: Record<string, number | string | undefined>;
}

export interface CompanionStateEventBase {
  eventId: string;
  scopeId: string;
  occurredAt: number;
  source: string;
  correlationId: string;
  /** The first event fixes the clock origin and timezone for all future replays. */
  initialTimezone?: string;
}

export type CompanionStateEvent =
  | (CompanionStateEventBase & {
    kind: "interaction";
    conversationId: string;
    runId: string;
    outcome: "success" | "cancelled" | "timeout" | "error";
    mode?: string;
    episodeId?: string;
  })
  | (CompanionStateEventBase & {
    kind: "presence_changed";
    status: CompanionPresenceStatus;
    surface: CompanionPresenceSurface;
    conversationId?: string;
  })
  | (CompanionStateEventBase & {
    kind: "relationship_changed";
    sourceRevision: number;
    relationship: RelationshipState;
  })
  | (CompanionStateEventBase & {
    kind: "affect_changed";
    sourceRevision: number;
    affect: AffectState;
  })
  | (CompanionStateEventBase & {
    kind: "relationship_reconciled";
    sourceRevision: number;
    relationship: RelationshipState;
    affect: AffectState;
    unresolvedThreads: CompanionThreadRef[];
    pendingCommitments: CompanionCommitmentRef[];
    desires: CompanionDesire[];
  })
  | (CompanionStateEventBase & {
    kind: "initiative_evaluated";
    opportunityId?: string;
    decision: "allow" | "skip" | "defer" | "blocked";
  })
  | (CompanionStateEventBase & {
    kind: "moment_updated";
    momentId: string;
    status: "pending" | "consumed" | "dismissed" | "delivery_partial" | "delivery_unknown";
  })
  | (CompanionStateEventBase & {
    kind: "world_changed";
    sourceRevision: number;
    currentActivity?: string;
    timeBlock?: string;
    activeIdeaIds?: string[];
  })
  | (CompanionStateEventBase & {
    kind: "time_advanced";
    elapsedMs: number;
    life?: CompanionLifeReadings;
    currentActivity?: string;
  })
  | (CompanionStateEventBase & {
    kind: "thread_updated";
    thread: CompanionThreadRef;
  })
  | (CompanionStateEventBase & {
    kind: "commitment_updated";
    commitment: CompanionCommitmentRef;
  })
  | (CompanionStateEventBase & {
    kind: "attention_reconciled";
    unresolvedThreads: CompanionThreadRef[];
    pendingCommitments: CompanionCommitmentRef[];
  })
  | (CompanionStateEventBase & {
    kind: "episode_recorded";
    episode: CompanionEpisode;
  })
  | (CompanionStateEventBase & {
    kind: "desire_updated";
    desire: CompanionDesire;
  })
  | (CompanionStateEventBase & {
    kind: "desires_reconciled";
    desires: CompanionDesire[];
  })
  | (CompanionStateEventBase & {
    kind: "work_completed";
    runId: string;
    status: "completed" | "failed" | "cancelled" | "waiting_user";
    contractId?: string;
    criterionIds?: string[];
  })
  | (CompanionStateEventBase & {
    kind: "work_phase_changed";
    runId: string;
    phase: string;
    phaseRevision: number;
    blockerCount: number;
  })
  | (CompanionStateEventBase & {
    kind: "work_evidence_recorded";
    runId: string;
    evidenceId: string;
    status: "passed" | "failed" | "incomplete" | "unknown" | "stale";
    criterionIds: string[];
  });

export interface CompanionStateRepository {
  load(scopeId: string): Promise<CompanionStateSnapshot | undefined>;
  events(scopeId: string): Promise<CompanionStateEvent[]>;
  append(input: {
    event: CompanionStateEvent;
    snapshot: CompanionStateSnapshot;
    expectedRevision: number;
  }): Promise<{ snapshot: CompanionStateSnapshot; duplicate: boolean }>;
  reset(scopeId: string): Promise<void>;
}
