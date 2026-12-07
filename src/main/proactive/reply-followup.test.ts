import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InitiativeOpportunityStore } from "./initiative-opportunities";
import { canStartProactiveGeneration, createDefaultProactiveState } from "./proactive-policy";
import { buildProactiveComposeMessages, buildProactiveMessages, type ProactiveHistoryTurn } from "./proactive-prompt";
import { REPLY_FOLLOWUP_MAX_AGE_MS, REPLY_FOLLOWUP_SOURCE, replyFollowupOpportunity } from "./reply-followup";

const NOW = Date.parse("2026-12-07T14:00:00+08:00");
const minute = 60_000;
const turns: ProactiveHistoryTurn[] = [
  { role: "user", content: "这段剧情我没看懂", at: NOW - minute, messageId: "u1" },
  { role: "model", content: "哪一段呀？", at: NOW, messageId: "a1" },
];
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("following up on an unanswered ordinary reply", () => {
  it.each([["active", 15], ["natural", 30], ["quiet", 60]] as const)("waits for the %s rhythm without imposing the longer ordinary-share delay", (density, delay) => {
    expect(replyFollowupOpportunity(turns, [], "chat", { now: NOW + delay * minute - 1, density })).toBeUndefined();
    const opportunity = replyFollowupOpportunity(turns, [], "chat", { now: NOW + delay * minute, density })!;
    expect(opportunity).toMatchObject({ source: REPLY_FOLLOWUP_SOURCE, conversationId: "chat", replyBurden: "question" });
    const state = { ...createDefaultProactiveState(), lastNormalConversationEndedAt: NOW };
    const snapshot = { now: NOW + delay * minute, density, localHour: 15, idleSec: 3600, enabled: true, conversationBusy: false, generationBusy: false, screenLocked: false };
    const candidate = { ...opportunity, sceneId: REPLY_FOLLOWUP_SOURCE, sceneCooldownMs: 0, score: 88 };
    expect(canStartProactiveGeneration(snapshot, state, candidate).allowed).toBe(true);
    expect(canStartProactiveGeneration({ ...snapshot, conversationBusy: true }, state, candidate).reason).toBe("conversation_busy");
    expect(canStartProactiveGeneration({ ...snapshot, dailyLimit: 0 }, state, candidate).reason).toBe("daily_limit");
    expect(canStartProactiveGeneration({ ...snapshot, localMinute: 0, quietStartMinute: 14 * 60, quietEndMinute: 16 * 60 }, state, candidate).reason).toBe("custom_quiet_period");
    expect(canStartProactiveGeneration(snapshot, { ...state, unansweredCount: 1 }, candidate).allowed).toBe(false);
  });

  it("waits from the completed reply, and refuses partial, failed, missing, future or expired turns", () => {
    const reply = turns[1];
    expect(replyFollowupOpportunity([turns[0], { ...reply, replyEndedAt: NOW + 10 * minute }], [], "chat", { now: NOW + 20 * minute })).toBeUndefined();
    for (const history of [[], [turns[0]], [reply], [...turns, { ...turns[0], at: NOW + minute }],
      [turns[0], { ...reply, at: 0 }], [turns[0], { ...reply, at: NOW + 30 * minute }],
      [turns[0], { ...reply, replyComplete: false }]]) {
      expect(replyFollowupOpportunity(history, [], "chat", { now: NOW + 20 * minute })).toBeUndefined();
    }
    expect(replyFollowupOpportunity(turns, [], "chat", { now: NOW + REPLY_FOLLOWUP_MAX_AGE_MS })).toBeUndefined();
  });

  it.each(["我去忙了", "那我先去洗澡啦", "晚安～", "我先去开会", "待会再聊", "明天再聊", "我先忙一会儿", "那我先忙了", "你先忙吧", "先不聊了", "别再问了", "好哒♪", "嗯嗯", "知道啦"])("respects the explicit pause or closing %s", content => {
    expect(replyFollowupOpportunity([{ ...turns[0], content }, turns[1]], [], "chat", { now: NOW + 20 * minute })).toBeUndefined();
  });

  it.each(["我睡不着", "我不去忙了，接着说", "我明天去开会", "你刚才说晚安是什么意思"])("does not mistake %s for a goodbye", content => {
    expect(replyFollowupOpportunity([{ ...turns[0], content }, turns[1]], [], "chat", { now: NOW + 20 * minute })).toBeDefined();
  });

  it("does not pursue a gap already filled by an unsolicited message, while exact intent replay stays idempotent", () => {
    const sent = { role: "model" as const, content: "忙起来啦？", at: NOW + 16 * minute, runId: "proactive-intent-1" };
    expect(replyFollowupOpportunity(turns, [sent], "chat", { now: NOW + 20 * minute })).toBeUndefined();
    expect(replyFollowupOpportunity(turns, [sent], "chat", { now: NOW + 20 * minute }, sent.runId)).toBeDefined();
    expect(replyFollowupOpportunity(turns, [sent, { ...sent, runId: "proactive-intent-2" }], "chat", { now: NOW + 20 * minute }, sent.runId)).toBeUndefined();
  });

  it("persists one opportunity for the same gap across polls and restarts, and allows a later genuine exchange", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "reply-followup-")); roots.push(root);
    const file = path.join(root, "opportunities.json");
    const store = new InitiativeOpportunityStore(file, () => 0.9999);
    const first = replyFollowupOpportunity(turns, [], "chat", { now: NOW + 15 * minute })!;
    const later = replyFollowupOpportunity(turns, [], "chat", { now: NOW + 16 * minute })!;
    expect(first.sourceEventId).toBe(later.sourceEventId);
    expect(first.expiresAt).toBe(later.expiresAt);
    expect(store.select({ now: NOW + 15 * minute, opportunities: [first], eligible: true })).toBeUndefined();
    const selected = store.select({ now: NOW + 16 * minute, opportunities: [later], eligible: true })!;
    expect(selected).toBeDefined();
    store.resolve(selected.key, "send", { now: NOW + 16 * minute });
    const restarted = new InitiativeOpportunityStore(file, () => 0.9999);
    expect(restarted.select({ now: NOW + 17 * minute, opportunities: [later], eligible: true })).toBeUndefined();
    const next = replyFollowupOpportunity(turns.map(turn => ({ ...turn, at: turn.at + 60 * minute })), [], "chat", { now: NOW + 75 * minute })!;
    expect(next.sourceEventId).not.toBe(first.sourceEventId);
    restarted.select({ now: NOW + 75 * minute, opportunities: [next], eligible: true });
    expect(restarted.select({ now: NOW + 76 * minute, opportunities: [next], eligible: true })).toMatchObject({ sourceEventId: next.sourceEventId });
    expect(new InitiativeOpportunityStore(path.join(root, "fresh.json")).select({ now: NOW + 60 * minute, opportunities: [first], eligible: true })).toBeUndefined();
  });

  it("carries the same conversation purpose, persona and real timestamps into both decision and composition", () => {
    const decision = buildProactiveMessages({ basePersona: "昔涟；恋人关系", ordinaryHistory: turns, proactiveHistory: [],
      sceneId: REPLY_FOLLOWUP_SOURCE, localNow: new Date(NOW + 20 * minute), timezone: "Asia/Shanghai", idleSec: 1200, unansweredCount: 0, replyBurden: "question" });
    const composed = buildProactiveComposeMessages({ persona: "昔涟；恋人关系", history: turns, plan: "接着刚才的剧情聊一句",
      localNow: new Date(NOW + 20 * minute), timezone: "Asia/Shanghai", replyFollowup: true, replyBurden: "question" });
    for (const messages of [decision, composed]) {
      const text = JSON.stringify(messages);
      expect(text).toContain("[本轮接话追问]");
      expect(text).toContain("昔涟；恋人关系");
      expect(text).toContain("这段剧情我没看懂");
      expect(text).toContain("2026-12-07");
      expect(text).not.toContain("[followup_system]");
      expect(text).not.toContain("别用问句收尾");
    }
  });
});
