import type { ModelErrorCategory } from "./model-error";

export const AMPHOREUS_AUTO_ATTEMPT_LIMIT = 3;
export const AMPHOREUS_REQUEST_TIMEOUT_MS = 180_000;
export type ResidentActivity = "work" | "study" | "meal" | "rest" | "sleep" | "travel" | "social" | "watch";
export type EventStatus = "planned" | "deferred" | "active" | "awaiting_resolution" | "completed" | "partial" | "failed" | "cancelled";
export interface CanonSource { id: string; title: string; url: string; kind: "official" | "transcript" | "community" }
export interface CanonMilestone { id: string; title: string; summary: string; sources: string[] }
export interface AmphoreusResident {
  id: string;
  name: string;
  kind: "golden_heir" | "npc" | "cyrene";
  identity: string;
  coreflame?: string;
  personality: string;
  home: string;
  activity: ResidentActivity;
  occupation: string;
  aspiration: string;
  relations: string;
  sources: string[];
  heirSeat?: string;
  voice?: string;
  values?: string[];
  preferences?: string[];
  dailyInterests?: string[];
  /** Continuation writing guidance; these are not new canon facts. */
  signatureDetails?: string[];
  relationshipHooks?: string[];
  avoidances?: string[];
}
export interface CanonFact { id: string; subject: string; statement: string; scope: "canon" | "continuation"; sources: string[]; revision: string }
export interface ResidentGoal {
  id: string; title: string; progress: number; status: "active" | "completed"; updatedAt: number; reason: string;
  stage?: string; nextStep?: string; lastActionId?: string; practiceMinutes?: number; practiceDate?: string; dailyProgress?: number; cycle?: number;
}
export interface ResidentMemory { id: string; eventId: string; at: number; kind: "experienced" | "heard" | "routine"; text: string; source: string; locationId: string; sourceVersion?: number; occurredAt?: number; conversationId?: string }
export interface PersonalAction {
  id: string; residentId: string; goalId: string; title: string; intent: string; activity: ResidentActivity;
  startsAt: number; endsAt: number; locationId: string; status: "planned" | "active" | "completed" | "interrupted";
  version: number; stage: string; outcome?: string; artifact?: string; reason?: string; resolvedAt?: number;
  /** Content fixed at completion in the simulated world. Legacy objects have no recoverable text. */
  artifactDetail?: string;
  revisited?: { actionId: string; version: number };
  origin?: "local" | "model" | "user_suggestion"; conversationId?: string;
}
/** A durable committed change, not an instruction to send a message. */
export interface WorldSemanticChange {
  id: string; eventId: string; version: number; residentId: string; kind: ResidentMemory["kind"];
  occurredAt: number; knownAt: number; text: string; source: string; locationId: string;
  conversationId?: string;
}
export interface PersonalWorldView {
  residentId: string; energy: number; mood: string; attention: string; currentActivity?: ResidentNow;
  goals: ResidentGoal[]; actions: PersonalAction[]; experiences: ResidentMemory[]; changes: WorldSemanticChange[];
}
export interface ResidentRelation { residentId: string; trust: number; reason: string; eventId?: string; updatedAt: number }
export interface ResidentState {
  id: string; energy: number; mood: string; attention: string; locationId: string;
  goals: ResidentGoal[]; memories: ResidentMemory[]; relations: ResidentRelation[]; heardEventIds: string[];
  lastMeaningfulAt: number; lastRoutineDate: string; updatedAt: number;
}
export interface PlaceState { id: string; access: "open" | "limited" | "closed"; condition: number; supplies: number; note: string; updatedAt: number; eventId?: string }
export interface WorldRoute { id: string; from: string; to: string; minutes: number }
export type EventCondition = { kind: "event"; eventId: string } | { kind: "place"; placeId: string; field: "condition" | "supplies"; minimum: number };
export type WorldEffect =
  | { kind: "place"; placeId: string; field: "condition" | "supplies"; delta: number; reason: string }
  | { kind: "access"; placeId: string; value: PlaceState["access"]; reason: string }
  | { kind: "goal"; residentId: string; goalId: string; delta: number; reason: string }
  | { kind: "relationship"; residentId: string; otherId: string; delta: number; reason: string };
export interface AmphoreusThread {
  id: string;
  title: string;
  summary: string;
  nextStep: string;
  participants: string[];
  status: "open" | "resolved";
  updatedAt: number;
  eventId?: string;
  stage?: string;
  evidenceEventIds?: string[];
  blockers?: string[];
}
export interface AmphoreusEvent {
  id: string;
  date: string;
  startsAt: number;
  endsAt: number;
  locationId: string;
  participants: string[];
  activity: ResidentActivity;
  severity: "routine" | "notable" | "major";
  title: string;
  summary: string;
  outcome?: string;
  developments: Omit<AmphoreusThread, "updatedAt">[];
  status?: EventStatus;
  version?: number;
  intent?: string;
  conditions?: EventCondition[];
  effects?: WorldEffect[];
  visibility?: "public" | "participants";
  resolutionSource?: "model" | "engine" | "legacy";
  resolutionCanonRevision?: string;
  reviewedFactIds?: string[];
  resolvedAt?: number;
  reason?: string;
  originalTimezone?: string;
  deferCount?: number;
}
export interface EventResolution { eventId: string; version: number; status: "completed" | "partial" | "failed"; outcome: string; effects: WorldEffect[]; developments: Omit<AmphoreusThread, "updatedAt">[] }
export interface AmphoreusDay {
  date: string;
  timezone: string;
  generatedAt: number;
  canonRevision?: string;
  events: AmphoreusEvent[];
}
export type NarrativeStatus = "pending" | "generating" | "success" | "failed" | "unconfigured" | "cancelled";
export type NarrativeError = "invalid_output" | "request_failed" | "interrupted";
export interface NarrativeRecovery {
  canRetry: boolean;
  automaticRetryAt?: number;
  blockedBy?: "disabled" | "generating" | "daily_budget" | "attempt_limit" | "cooldown";
}
export interface NarrativeAttempt {
  date: string;
  timezone: string;
  count: number;
  status: NarrativeStatus;
  attemptedAt: number;
  retryAt: number;
  error?: NarrativeError;
  failure?: { category: ModelErrorCategory; status?: number };
  key?: string;
  purpose?: "plan" | "resolve";
  eventIds?: string[];
}
export interface WorldGap { id: string; from: number; to: number; summary: string; source: "offline" }
export interface WorldEventChronology {
  generatedAt?: number;
  startsAt?: number;
  endsAt?: number;
  resolvedAt?: number;
  planCanonRevision?: string;
  resolutionCanonRevision?: string;
  resolutionSource?: AmphoreusEvent["resolutionSource"];
  reviewedFactIds?: string[];
}
export interface WorldHistoryEntry { id: string; at: number; kind: "event" | "memory" | "thread" | "gap"; title: string; text: string; residentIds: string[]; locationId?: string; eventId?: string; status?: EventStatus; details?: Pick<AmphoreusEvent, "intent" | "conditions" | "effects" | "reason"> & WorldEventChronology }
export interface WorldHistoryQuery { before?: number; beforeId?: string; since?: number; residentId?: string; locationId?: string; limit?: number }
export interface WorldHistoryPage { entries: WorldHistoryEntry[]; next?: { before: number; beforeId: string } }
export interface AmphoreusState {
  schema: 3;
  canonRevision: string;
  epoch: "post-irontomb-memory-continuation";
  createdAt: number;
  narrativeEnabled: boolean;
  days: AmphoreusDay[];
  attempts: NarrativeAttempt[];
  threads: AmphoreusThread[];
  appliedEventIds: string[];
  lastReconciledAt: number;
  residents: ResidentState[];
  places: PlaceState[];
  gaps: WorldGap[];
  lastLifeTick: number;
  timezone: string;
  revision: number;
  dailyModelBudget: number;
  eventFacts: Record<string, "completed" | "partial" | "failed" | "cancelled">;
  personalActions: PersonalAction[];
  changes: WorldSemanticChange[];
  personalLifeDate: string;
}
export interface AmphoreusClock {
  date: string;
  time: string;
  timezone: string;
  minute: number;
  phase: "dawn" | "morning" | "noon" | "afternoon" | "dusk" | "night";
}
export interface ResidentNow {
  residentId: string;
  activity: ResidentActivity;
  title: string;
  locationId: string;
  startsAt: number;
  endsAt: number;
  source: "routine" | "llm" | "personal";
  eventId: string;
}
export interface AmphoreusView {
  story?: import("./amphoreus-story").AmphoreusStory;
  name: "翁法罗斯";
  canonRevision: string;
  premise: string;
  clock: AmphoreusClock;
  narrativeEnabled: boolean;
  narrative: NarrativeAttempt | null;
  narrativeRecovery: NarrativeRecovery;
  lastSuccessfulDate: string | null;
  events: Array<Omit<AmphoreusEvent, "outcome" | "developments"> & { status: EventStatus; outcome?: string } & Pick<WorldEventChronology, "generatedAt" | "planCanonRevision">>;
  threads: AmphoreusThread[];
  residents: AmphoreusResident[];
  activities: ResidentNow[];
  sources: CanonSource[];
  history: CanonMilestone[];
  facts: CanonFact[];
  residentStates: Array<Omit<ResidentState, "heardEventIds">>;
  places: PlaceState[];
  routes: WorldRoute[];
  gaps: WorldGap[];
  revision: number;
  budget: { limit: number; used: number };
  personal?: PersonalWorldView;
  personalActions?: PersonalAction[];
}
