import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as chatsStore from "../chats/chats-store";
import { getConversationDatabase } from "../storage/conversation-database-client";
import type { SummaryIndexState } from "../storage/conversation-summary-index-types";
import { buildMemoryCompatibilityContext } from "./memory-compatibility-context";
import { getSummaryRetrievalIndex } from "./summary-retrieval-index";
import { INCOMPLETE_SUMMARY_RECALL, querySummaryCandidates, summaryIndexScope } from "./summary-index-query";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import { areSummaryMemorySourcesCurrent, type SummaryMemoryTurnSource } from "./summary-memory-sources";
import { writeSummaryFileAtomic } from "./summary-memory-store";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { setMemoryMode } from "./memory-mode";

const fixture = vi.hoisted(() => ({ root: "" }));
// Only the Electron path boundary is substituted. Index, transcript/source
// authority, file reads, scoring and final context assembly remain real.
vi.mock("electron", () => ({ app: { getPath: () => fixture.root } }));

beforeEach(async () => {
  fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-summary-coverage-"));
  setMemoryMode("summary");
});
afterEach(async () => {
  await getSummaryRetrievalIndex(fixture.root).dispose();
  await getConversationDatabase(fixture.root).close();
  setMemoryMode("off");
  vi.restoreAllMocks();
  await fs.rm(fixture.root, { recursive: true, force: true });
});

it("reports incomplete recall when five withdrawn front candidates hide a still-valid sixth, without rescanning a complete catalog", async () => {
  const database = getConversationDatabase(fixture.root);
  const current = await chatsStore.createSession({ mode: "chat", title: "当前合成会话" });
  const sources = new Map<string, { source: SummaryMemoryTurnSource; content: string }>();
  for (let index = 0; index < 6; index++) {
    const { id } = await chatsStore.createSession({ mode: "chat", title: `旧旅行会话 ${index}` });
    const content = `松风旅行安排在第${index}号湖边小院。`;
    const source = { conversationId: id, userTurnId: "turn", userEntryId: "user:v1:turn:r1", assistantEntryId: "answer" };
    await database.call("transcript.append", id, { id: source.userEntryId, kind: "user", turnId: source.userTurnId,
      revision: 1, at: 1000 + index, payload: { text: content } });
    await database.call("transcript.append", id, { id: source.assistantEntryId, kind: "assistant", turnId: "reply",
      at: 2000 + index, payload: { role: "assistant", content: "记得啦。" } });
    const file = resolveSummaryMemoryPaths({ conversationId: id, userDataRoot: fixture.root }).sessionPath;
    await writeSummaryFileAtomic(file, content, 800, fixture.root, undefined, [source]);
    sources.set(id, { source, content });
  }

  const index = getSummaryRetrievalIndex(fixture.root);
  const scope = summaryIndexScope(fixture.root);
  const query = "松风旅行安排";
  const plan = buildRecallQueryPlan({ query });
  expect(plan.from).toBeUndefined(); // This production branch verifies five candidates.
  await index.start([scope]); await index.settle();
  expect((await database.call<SummaryIndexState>("summaryIndex.state", { scope })).coverage).toBe("complete");
  const ranked = await querySummaryCandidates({ userDataRoot: fixture.root, kind: "summary", plan, excludeConversationId: current.id });
  expect(ranked.coverage).toBe("complete");
  expect(ranked.candidates).toHaveLength(6);

  // Withdraw precisely the five entries that the actual persisted ranking put
  // first. No manufactured return values or guessed ordering enter the test.
  for (const candidate of ranked.candidates.slice(0, 5)) {
    const { source } = sources.get(candidate.conversationId!)!;
    await database.call("transcript.append", source.conversationId, { id: "withdraw-source", kind: "turn_tombstone", at: 3000,
      payload: { targetUserTurnId: source.userTurnId, reason: "pending_withdrawn" } });
    expect(await areSummaryMemorySourcesCurrent(fixture.root, [source])).toBe(false);
  }
  const remaining = sources.get(ranked.candidates[5].conversationId!)!;
  expect(await areSummaryMemorySourcesCurrent(fixture.root, [remaining.source])).toBe(true);
  const afterWithdrawal = await querySummaryCandidates({ userDataRoot: fixture.root, kind: "summary", plan, excludeConversationId: current.id });
  expect(afterWithdrawal.coverage).toBe("complete");
  expect(afterWithdrawal.candidates.map(row => row.conversationId)).toEqual(ranked.candidates.map(row => row.conversationId));

  const opendir = vi.spyOn(fs, "opendir"), readdir = vi.spyOn(fs, "readdir");
  const context = await buildMemoryCompatibilityContext({ mode: "summary", conversationId: current.id, query, recallPlan: plan });
  expect(context).toContain(INCOMPLETE_SUMMARY_RECALL);
  for (const { content } of sources.values()) expect(context).not.toContain(content);
  // The sixth fact really exists but was outside this turn's source-check
  // budget; a partial result cannot be presented as proof it never happened.
  await index.settle();
  expect((await database.call<SummaryIndexState>("summaryIndex.state", { scope })).coverage).toBe("complete");
  expect(opendir).not.toHaveBeenCalled();
  expect(readdir).not.toHaveBeenCalled();
}, 30_000);
