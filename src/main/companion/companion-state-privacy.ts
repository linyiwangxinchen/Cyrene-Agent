import type { AffectState, RelationshipState } from "../../shared/companion";
import { RUNTIME_FEELINGS } from "../runtime-state";
import type { CompanionCommitmentRef, CompanionDesire, CompanionEpisode, CompanionStateEvent, CompanionStateSnapshot, CompanionThreadRef } from "./companion-state-types";

export function allowsCompanionHistory(rel: RelationshipState): boolean {
  return Boolean(rel.innerLifeEnabled && rel.recordHistory && !rel.paused && rel.conversationContinuity !== "off");
}

// Neither a run nor a proactive opportunity proves who may read its text later.
// Only the canonical transcript, run or delivery store can answer that question.
function episodeRef(item: CompanionEpisode): CompanionEpisode {
  const labels = { conversation: "对话", initiative: "主动联系", work: "任务", followup: "跟进", commitment: "承诺", repair: "修正" };
  return { ...item, summary: item.kind === "world" ? "世界活动" : labels[item.kind] };
}

function threadRef(item: CompanionThreadRef): CompanionThreadRef {
  const labels = { work: "任务", conversation: "对话", followup: "跟进", commitment: "承诺", repair: "修正", goal: "目标", memory: "记忆" };
  return { ...item, summary: labels[item.kind] };
}

function commitmentRef(item: CompanionCommitmentRef): CompanionCommitmentRef {
  return { ...item, summary: "承诺" };
}

function desireRef(item: CompanionDesire): CompanionDesire {
  if (item.id.startsWith("work:") || item.source.startsWith("work")) return { ...item, summary: "任务" };
  if (item.id.startsWith("initiative:") || item.source.startsWith("initiative")) return { ...item, summary: "主动联系" };
  if (item.source === "relationship-followup") return { ...item, summary: "跟进" };
  if (item.source === "relationship-commitment") return { ...item, summary: "承诺" };
  return { ...item, summary: "愿望" };
}

// User labels, boundaries, shared goals, diaries and event IDs are owned by
// the relationship store. A projection must not become a second copy.
function relationshipRef(rel: RelationshipState): RelationshipState {
  return {
    id: "default", stage: rel.stage, relationshipMode: rel.relationshipMode ?? "companion",
    trust: rel.trust, closeness: rel.closeness, warmth: rel.warmth,
    sharedGoals: [], milestones: [], boundaries: [], tasteNotes: [],
    repairCount: rel.repairCount, lastInteractionAt: rel.lastInteractionAt, updatedAt: rel.updatedAt, version: rel.version,
    paused: rel.paused, recordHistory: rel.recordHistory, style: rel.style, affection: rel.affection,
    innerLifeEnabled: rel.innerLifeEnabled, proactiveLifeEnabled: rel.proactiveLifeEnabled,
    conversationContinuity: rel.conversationContinuity ?? "conversation",
  };
}

function affectRef(affect: AffectState): AffectState {
  return {
    id: "default", valence: affect.valence, arousal: affect.arousal, warmth: affect.warmth, curiosity: affect.curiosity,
    concern: affect.concern, confidence: affect.confidence,
    renderedFeeling: RUNTIME_FEELINGS.includes(affect.renderedFeeling) ? affect.renderedFeeling : "平静",
    lastEventIds: [], lastTransitionAt: affect.lastTransitionAt, decayProfile: "gentle", version: affect.version,
  };
}

/** Also applied to v14 data. Dropping only the snapshot text would let replay restore it. */
export function companionEventRef(event: CompanionStateEvent): CompanionStateEvent {
  const clean = { ...event } as CompanionStateEvent & Record<string, unknown>;
  delete clean.summary;
  delete clean.reason;
  delete clean.goal;
  delete clean.nextAction;
  if (clean.kind === "episode_recorded") clean.episode = episodeRef(clean.episode);
  if (clean.kind === "desire_updated") clean.desire = desireRef(clean.desire);
  if (clean.kind === "thread_updated") clean.thread = threadRef(clean.thread);
  if (clean.kind === "commitment_updated") clean.commitment = commitmentRef(clean.commitment);
  if (clean.kind === "relationship_changed" || clean.kind === "relationship_reconciled") clean.relationship = relationshipRef(clean.relationship);
  if (clean.kind === "affect_changed" || clean.kind === "relationship_reconciled") clean.affect = affectRef(clean.affect);
  if (clean.kind === "desires_reconciled" || clean.kind === "relationship_reconciled")
    clean.desires = clean.desires.map(desireRef);
  if (clean.kind === "attention_reconciled" || clean.kind === "relationship_reconciled") {
    clean.unresolvedThreads = clean.unresolvedThreads.map(threadRef);
    clean.pendingCommitments = clean.pendingCommitments.map(commitmentRef);
  }
  return clean;
}

/** A legacy snapshot can exist without its event history (e.g. a partial restore). */
export function scrubLegacySnapshot(snapshot: CompanionStateSnapshot): CompanionStateSnapshot {
  snapshot.episodes = (snapshot.episodes ?? []).map(episodeRef);
  snapshot.desires = (snapshot.desires ?? []).map(desireRef);
  snapshot.relationship = relationshipRef(snapshot.relationship);
  snapshot.affect = affectRef(snapshot.affect);
  if (snapshot.attention) {
    snapshot.attention.unresolvedThreads = snapshot.attention.unresolvedThreads.map(threadRef);
    snapshot.attention.pendingCommitments = snapshot.attention.pendingCommitments.map(commitmentRef);
  }
  return snapshot;
}
