import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createCompanionStateService, createInMemoryCompanionStateService } from "../companion/companion-state-service";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { InitiativeOpportunityStore, type InitiativeOpportunityInput } from "./initiative-opportunities";
import { initiativePreference, projectOpportunity, reconcileInitiatives } from "./companion-initiative";

const now = Date.parse("2026-12-18T23:58:00+08:00");
const minute = 60_000;
const story: InitiativeOpportunityInput = {
  id: "pressed-flowers", source: "amphoreus", sourceEventId: "book", evidenceVersion: 1,
  motive: "progress", summary: "把花瓣压进书里做成了一枚书签", occurredAt: now, expiresAt: now + 60 * minute,
  strengthPerHour: 1, replyBurden: "none", score: 76,
};
let root: string;
let file: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-wish-"));
  file = path.join(root, "opportunities.json");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
afterEach(async () => {
  vi.useRealTimers();
  await closeConversationDatabases();
  fs.rmSync(root, { recursive: true, force: true });
});

it("跨日重开后仍能选择昨天的愿望，但不能跳过静默、时间门槛或预算", async () => {
  let service = createCompanionStateService(root);
  let store = new InitiativeOpportunityStore(file, () => 0.99);
  const first = store.evaluate({ now, eligible: true, opportunities: [story] });
  expect(first.selected).toBeUndefined();
  await reconcileInitiatives(() => service, await service.getSnapshot(), first.entries);
  await closeConversationDatabases();
  const tomorrow = now + 3 * minute;
  vi.setSystemTime(tomorrow);
  service = createCompanionStateService(root);
  store = new InitiativeOpportunityStore(file, () => 0.99);
  const state = await service.getSnapshot();
  expect(state.desires).toMatchObject([{ status: "active", kind: "completion" }]);
  const other = { ...story, id: "new", sourceEventId: "new", occurredAt: tomorrow, score: 78 };
  const input = { opportunities: [other, story], preference: initiativePreference(state, tomorrow) };
  expect(store.select({ ...input, now: tomorrow, eligible: false })).toBeUndefined();
  expect(store.select({ ...input, now: tomorrow + minute, eligible: true })).toBeUndefined();
  expect(store.select({ ...input, now: tomorrow + 2 * minute, eligible: true, dayKey: "2026-12-19", dailyAttemptLimit: 0 })).toBeUndefined();
  const selected = store.select({ ...input, now: tomorrow + 3 * minute, eligible: true })!;
  expect(selected.id).toBe(story.id);
  expect(store.resolve(selected.key, "send", { now: tomorrow + 3 * minute })).toBe(true);
  const sent = store.find(selected.key)!;
  await projectOpportunity(service, sent);
  const final = await service.getSnapshot();
  await projectOpportunity(service, sent);
  expect(await service.rebuild()).toEqual(final);
  expect(final.desires).toMatchObject([{ status: "satisfied", kind: "completion" }]);
  expect(JSON.stringify(final)).not.toContain(story.summary);
});

it.each(["delivery_partial", "delivery_unknown", "hold", "drop", "expired"] as const)(
  "恢复中断的投递结算，%s 不会当成满足", async result => {
    const service = createInMemoryCompanionStateService();
    const store = new InitiativeOpportunityStore(file, () => 0.99);
    const first = store.evaluate({ now, eligible: true, opportunities: [story] });
    await reconcileInitiatives(() => service, await service.getSnapshot(), first.entries);
    if (result !== "expired") expect(store.resolve(story.id, result, { now: now + minute })).toBe(true);
    const resumed = store.evaluate({ now: result === "expired" ? story.expiresAt : now + minute, eligible: false, opportunities: [] });
    await reconcileInitiatives(() => service, await service.getSnapshot(), resumed.entries);
    expect((await service.getSnapshot()).desires[0].status).toBe(result === "expired" || result === "drop" ? "cancelled" : "deferred");
  },
);
