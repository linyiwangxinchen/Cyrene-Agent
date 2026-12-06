import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { companionPresenceOpportunity } from "./companion-presence";
import { InitiativeOpportunityStore, type InitiativeOpportunityInput } from "./initiative-opportunities";
import { canStartProactiveGeneration, createDefaultProactiveState, markProactiveCommitted, markUserActivity } from "./proactive-policy";
import { formatLocalDate, getZonedDateParts } from "./proactive-trigger";
import type { ProactiveCandidate, ProactiveRuntimeSnapshot } from "./proactive-types";

const START = Date.parse("2026-12-06T09:00:00+08:00");
const minute = 60_000;
const turn = { content: "我最近在看星际旅行", at: START - 60 * minute };
const candidate = (item: InitiativeOpportunityInput): ProactiveCandidate => ({
  sceneId: item.sceneId!, score: item.score!, sceneCooldownMs: item.sceneCooldownMs!,
  sourceEventId: item.sourceEventId, replyBurden: item.replyBurden,
});
function clock(now: number): ProactiveRuntimeSnapshot {
  const local = getZonedDateParts(new Date(now), "Asia/Shanghai");
  return { now, localDate: formatLocalDate(new Date(now), "Asia/Shanghai"), localHour: local.hour, localMinute: local.minute,
    timezone: "Asia/Shanghai", quietStartMinute: 5 * 60, quietEndMinute: 9 * 60, dailyLimit: 12, density: "active",
    enabled: true, conversationBusy: false, generationBusy: false, screenLocked: false, idleSec: 3600 };
}

describe("active companion rhythm", () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-presence-")); });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each([0.2, 0.5, 0.8])("allows 8–12 independent openings across a waking day, including a restart (draw=%s)", draw => {
    const file = path.join(root, "opportunities.json");
    const savedState = path.join(root, "state.json");
    let store = new InitiativeOpportunityStore(file, () => draw);
    let state = createDefaultProactiveState();
    const sent: number[] = [];
    // Simulate accepted, distinct messages; the actual model can decline a
    // repetitive or unsuitable idea. No provider or channel is contacted.
    for (let offset = 0; offset < 15 * 60; offset++) {
      const snapshot = clock(START + offset * minute);
      if (offset === 6 * 60) {
        fs.writeFileSync(savedState, JSON.stringify(state));
        state = JSON.parse(fs.readFileSync(savedState, "utf8"));
        store = new InitiativeOpportunityStore(file, () => draw);
      }
      const opportunity = companionPresenceOpportunity(turn, "private", snapshot)!;
      const selected = store.select({ now: snapshot.now, opportunities: [opportunity], density: "active",
        eligible: item => canStartProactiveGeneration(snapshot, state, candidate(item)).allowed });
      if (!selected) continue;
      expect(store.markAttempt(selected.key, snapshot.now, snapshot.localDate!, 28)).toBe(true);
      markProactiveCommitted(state, candidate(selected), snapshot.now, snapshot.localDate);
      store.resolve(selected.key, "send", { now: snapshot.now });
      sent.push(snapshot.now);
    }
    expect(sent.length).toBeGreaterThanOrEqual(8);
    expect(sent.length).toBeLessThanOrEqual(12);
    expect(state.unansweredCount).toBe(sent.length);
    for (let index = 2; index < sent.length; index++) expect(sent[index] - sent[index - 1]).toBeGreaterThanOrEqual(90 * minute);
  });

  it("continues independent shares after two unanswered messages, while questions and repeats wait", () => {
    const state = createDefaultProactiveState();
    const previous = companionPresenceOpportunity(turn, "private", clock(START))!;
    markProactiveCommitted(state, candidate(previous), START, "2026-12-06");
    state.unansweredCount = 2;
    const snapshot = clock(START + 91 * minute);
    const next = candidate(companionPresenceOpportunity(turn, "private", snapshot)!);
    expect(canStartProactiveGeneration(snapshot, state, next).allowed).toBe(true);
    expect(canStartProactiveGeneration(snapshot, state, { ...next, replyBurden: "question" }).reason).toBe("followup_requires_new_content");
    expect(canStartProactiveGeneration(snapshot, state, candidate(previous)).reason).toBe("followup_requires_new_content");
    for (const density of ["quiet", "natural"] as const) expect(canStartProactiveGeneration({ ...snapshot, density }, state, next).reason).toBe("unanswered_limit");
    markUserActivity(state);
    expect(state.unansweredCount).toBe(0);
  });

  it("retains quiet hours, a zero budget, busy/locked gates and the daily cap across midnight", () => {
    const state = createDefaultProactiveState();
    const snapshot = clock(START);
    const item = candidate(companionPresenceOpportunity(turn, "private", snapshot)!);
    for (const patch of [{ dailyLimit: 0 }, { enabled: false }, { screenLocked: true }, { conversationBusy: true }, { generationBusy: true }]) {
      expect(canStartProactiveGeneration({ ...snapshot, ...patch }, state, item).allowed).toBe(false);
    }
    expect(canStartProactiveGeneration(clock(START - minute), state, item).reason).toBe("custom_quiet_period");
    Object.assign(state, { dailyMessageDate: "2026-12-06", dailyMessageCount: 12, lastProactiveAt: Date.parse("2026-12-06T23:30:00+08:00"), unansweredCount: 12 });
    expect(canStartProactiveGeneration(clock(START), state, item).reason).toBe("daily_limit");
    expect(canStartProactiveGeneration(clock(Date.parse("2026-12-07T00:01:00+08:00")), state, item).reason).toBe("global_cooldown");
  });

  it("does not accumulate offline opportunities or revive an expired window after restart", () => {
    const file = path.join(root, "opportunities.json");
    let store = new InitiativeOpportunityStore(file, () => 0.5);
    const old = companionPresenceOpportunity(turn, "private", clock(START))!;
    store.select({ now: START, opportunities: [old], eligible: true });
    store = new InitiativeOpportunityStore(file, () => 0.5);
    const now = START + 6 * 60 * minute;
    const current = companionPresenceOpportunity(turn, "private", clock(now))!;
    expect(store.select({ now, opportunities: [old, current], eligible: true })).toBeUndefined();
    expect(store.find(old.id)?.status).toBe("expired");
    expect(store.find(current.id)?.accumulated).toBe(0);
  });

  it("needs a recent private interaction and honours an explicit request for space", () => {
    for (const text of ["先不聊了", "今天别给我发消息", "让我一个人待一会"]) {
      expect(companionPresenceOpportunity({ ...turn, content: text }, "private", clock(START))).toBeUndefined();
    }
    for (const at of [NaN, START + 1, START - 8 * 86_400_000]) {
      expect(companionPresenceOpportunity({ ...turn, at }, "private", clock(START))).toBeUndefined();
    }
    expect(companionPresenceOpportunity(turn, undefined, clock(START))).toBeUndefined();
  });
});
