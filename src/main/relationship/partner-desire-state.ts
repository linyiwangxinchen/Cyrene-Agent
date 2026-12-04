import type { CompanionDesireState, DesireSample, RelationshipState } from "../../shared/companion";

const HOUR = 3600000;
/** Only elapsed-time growth is checkpointed. Source-backed contributions never enter this anchor. */
export interface PersistedDesireState {
  version: 1;
  mode: "auto" | "locked";
  anchorValue: number;
  anchorAt: number;
  growthPerHour: number;
  ceiling: number;
  running: boolean;
  epoch: number;
  updatedAt: number;
}

export function desireFrozenReason(rel: RelationshipState): CompanionDesireState["frozenReason"] {
  if (rel.paused) return "paused";
  if (!rel.desireEnabled) return "disabled";
  if (rel.relationshipMode !== "partner") return "relationship";
  if (!rel.affection) return "affection";
}

export function createDesireState(rel: RelationshipState, now: number): PersistedDesireState {
  return { version: 1, mode: "auto", anchorValue: 18, anchorAt: now, growthPerHour: 2,
    ceiling: 60, running: !desireFrozenReason(rel), epoch: 0, updatedAt: now };
}

export function validDesireState(value: unknown): value is PersistedDesireState {
  const s = value as PersistedDesireState | undefined;
  return !!s && s.version === 1 && ["auto", "locked"].includes(s.mode)
    && Number.isFinite(s.anchorValue) && s.anchorValue >= 0 && s.anchorValue <= 100
    && Number.isFinite(s.anchorAt) && Number.isFinite(s.updatedAt)
    && Number.isFinite(s.growthPerHour) && s.growthPerHour >= 0 && s.growthPerHour <= 20
    && Number.isInteger(s.ceiling) && s.ceiling >= 0 && s.ceiling <= 100
    && typeof s.running === "boolean" && Number.isSafeInteger(s.epoch) && s.epoch >= 0;
}

export function naturalDesireValue(state: PersistedDesireState, now: number): number {
  if (state.mode === "locked" || !state.running) return state.anchorValue;
  // A user's setting above the automatic ceiling must not drop when unlocked.
  return Math.max(state.anchorValue, Math.min(state.ceiling,
    state.anchorValue + Math.max(0, now - state.anchorAt) / HOUR * state.growthPerHour));
}

export function desireStateValue(state: PersistedDesireState, history: readonly DesireSample[], now: number): number {
  if (state.mode === "locked") return Math.round(state.anchorValue);
  const natural = naturalDesireValue(state, now);
  // Legacy cumulative numbers cannot establish a live contribution or a trustworthy timestamp.
  const warm = history.filter(s => s.reason === "warm" && s.numeric === true && s.epoch === state.epoch && s.at <= now);
  let contribution = 0;
  for (let i = 0; i < warm.length; i++) {
    const recent = warm.slice(0, i).filter(s => warm[i].at - s.at >= 0 && warm[i].at - s.at < 4 * HOUR).length;
    contribution += Math.max(2, Math.round(33 / (1 + recent)));
  }
  return Math.round(Math.max(natural, Math.min(state.ceiling, natural + contribution)));
}

/** Recompute display values too: deleting an earlier source must not leave its total in later rows. */
export function replayDesireHistory(history: readonly DesireSample[]): DesireSample[] {
  const epochs = new Map<number, { total: number; warm: number[] }>();
  return history.map(sample => {
    if (sample.numeric === false) return { ...sample }; // The observed manual lock was user-authored.
    if (sample.numeric !== true || sample.epoch === undefined) return { ...sample };
    const previous = epochs.get(sample.epoch) ?? { total: 0, warm: [] };
    if (sample.reason === "warm") {
      const recent = previous.warm.filter(at => sample.at - at >= 0 && sample.at - at < 4 * HOUR).length;
      previous.total += Math.max(2, Math.round(33 / (1 + recent))); previous.warm.push(sample.at);
    }
    epochs.set(sample.epoch, previous);
    const base = sample.baseValueAtEvent ?? 18;
    return { ...sample, value: Math.round(Math.max(base, Math.min(sample.ceilingAtEvent ?? 60, base + previous.total))) };
  });
}

export function desireStateSnapshot(state: PersistedDesireState, history: readonly DesireSample[], rel: RelationshipState, now: number): CompanionDesireState {
  const frozenReason = desireFrozenReason(rel);
  return { version: 1, mode: state.mode, value: desireStateValue(state, history, now), growthPerHour: state.growthPerHour,
    ceiling: state.ceiling, frozen: !!frozenReason, ...(frozenReason ? { frozenReason } : {}), updatedAt: state.updatedAt };
}

/** Freeze/resume/configuration changes checkpoint only the independent natural baseline. */
export function checkpointDesire(state: PersistedDesireState, rel: RelationshipState, now: number): PersistedDesireState {
  return { ...state, anchorValue: naturalDesireValue(state, now), anchorAt: Math.max(state.anchorAt, now),
    running: !desireFrozenReason(rel), updatedAt: now };
}

export function setManualDesire(state: PersistedDesireState, value: number, now: number): PersistedDesireState {
  if (!Number.isInteger(value) || value < 0 || value > 100) throw new Error("性欲值应为 0 到 100 的整数");
  return { ...state, mode: "locked", anchorValue: value, anchorAt: Math.max(state.anchorAt, now), epoch: state.epoch + 1, updatedAt: now };
}

export function unlockDesire(state: PersistedDesireState, rel: RelationshipState, now: number): PersistedDesireState {
  if (state.mode !== "locked") return state;
  return { ...state, mode: "auto", anchorAt: Math.max(state.anchorAt, now), running: !desireFrozenReason(rel), epoch: state.epoch + 1, updatedAt: now };
}

export function configureDesire(state: PersistedDesireState, rel: RelationshipState, now: number, growthPerHour: number, ceiling: number): PersistedDesireState {
  if (!Number.isFinite(growthPerHour) || growthPerHour < 0 || growthPerHour > 20
    || !Number.isInteger(ceiling) || ceiling < 0 || ceiling > 100) throw new Error("自动增长速率应为 0 到 20 点/小时，上限应为 0 到 100 的整数");
  return { ...checkpointDesire(state, rel, now), growthPerHour, ceiling };
}
