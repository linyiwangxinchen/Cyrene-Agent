import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import * as chatsStore from "../chats/chats-store";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { buildMemoryCompatibilityContext } from "./memory-compatibility-context";
import { readMemoryEpisodes } from "./memory-episode-recall";
import { loadSummaryMemoryContext } from "./summary-memory-context";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import { writeSummaryFileAtomic } from "./summary-memory-store";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { memoryStore } from "./memory-store";
import { memoryManager } from "./memory-manager";
import { parseMemoryJudgeResult } from "./memory-schemas";
import { initializeWikiMemoryScheduler } from "./wiki-memory-scheduler";
import { createWikiChatSourceReader } from "./wiki-source";
import { disposeSummaryRetrievalIndex } from "./summary-index-query";
import { setMemoryMode } from "./memory-mode";
import { prepareMemoryMentions } from "./memory-mention-policy";
import type { MemoryMentionFact } from "./memory-mention-types";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root } }));
vi.mock("./obsidian-exporter", () => ({ notifyMemoryChanged: vi.fn() }));
vi.mock("../rag/index", () => ({ addL2MemoryVector: async () => "offline-vector", searchMemoryEntries: async () => [] }));

it("collects exact host provenance from real vector, summary and wiki recall without changing the returned bodies", async () => {
  fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-mention-recall-"));
  const root = fixture.root, transcript = getConversationTranscriptStore(root);
  const { store } = initializeWikiMemoryScheduler({ userDataRoot: root, sourceReader: createWikiChatSourceReader({
    transcriptStore: transcript, listSessions: chatsStore.listSessions, ensureConversationMigrated: async id => chatsStore.getSessionRecord(id),
  }) });
  async function source(name: string, text: string) {
    const session = await chatsStore.createSession({ title: name, mode: "chat" });
    const userEntryId = `user:v1:${name}:r1`, userTurnId = `turn-${name}`, assistantEntryId = `assistant-${name}`;
    await transcript.append(session.id, { kind: "user", id: userEntryId, turnId: userTurnId, revision: 1, at: 1000, payload: { text } });
    await transcript.append(session.id, { kind: "assistant", id: assistantEntryId, turnId: `answer-${name}`, at: 1001, payload: { role: "assistant", content: "好呀♪" } });
    return { conversationId: session.id, userEntryId, userTurnId, assistantEntryId };
  }
  try {
    setMemoryMode("vector");
    const vectorText = "露营睡袋是从松林小屋买来的红色款式";
    const summaryText = "露营地点已经改成松林水库旁边的营地";
    const wikiText = "露营炉一直使用带旋转阀门的异丁烷罐";
    const vector = await source("向量", vectorText), summary = await source("摘要", summaryText), wiki = await source("维基", wikiText);
    const current = await chatsStore.createSession({ mode: "chat" });
    const extracted = parseMemoryJudgeResult({ candidates: [{ layer: "L2", content: vectorText, triggerText: "露营睡袋",
      confidence: 0.95, mentionKind: "fact" }], entities: [] });
    await memoryManager.writeMemory(extracted.candidates.map(candidate => ({ ...candidate, sourceConversationId: vector.conversationId, sourceMessageIds: [vector.userEntryId] })));
    const persisted = JSON.parse(await fs.readFile(path.join(root, "memory.json"), "utf8"));
    expect(persisted.l2[0].mentionKind).toBe("fact");
    await writeSummaryFileAtomic(resolveSummaryMemoryPaths({ conversationId: summary.conversationId, userDataRoot: root }).sessionPath,
      summaryText, 800, root, undefined, [summary]);
    await store.applyClaims([{ subject: "露营", predicate: "装备", value: wikiText, scope: { kind: "global" }, statementKind: "assertion",
      sourceText: wikiText, source: { kind: "chat", conversationId: wiki.conversationId, messageId: wiki.userEntryId, revision: "1", assertedAt: 1000 } }]);
    const query = "露营装备和露营地点", plan = buildRecallQueryPlan({ query });
    const vectorFacts: MemoryMentionFact[] = [];
    expect(await readMemoryEpisodes({ query, plan, onFact: fact => vectorFacts.push(fact) })).toEqual(await readMemoryEpisodes({ query, plan }));
    expect(vectorFacts).toContainEqual({ text: expect.stringContaining(vectorText), kind: "fact", sources: [{ conversationId: vector.conversationId, messageId: vector.userEntryId }] });
    const loaded = await loadSummaryMemoryContext({ conversationId: summary.conversationId, userDataRoot: root, getSessionRecord: chatsStore.getSessionRecord });
    expect(loaded.mentionFacts).toContainEqual({ text: summaryText, kind: "unknown", sources: [{ conversationId: summary.conversationId, messageId: summary.userEntryId }] });
    setMemoryMode("wiki");
    const facts: MemoryMentionFact[] = [];
    const body = await buildMemoryCompatibilityContext({ mode: "wiki", conversationId: current.id, query, onFact: fact => facts.push(fact) });
    for (const text of [vectorText, summaryText, wikiText]) {
      expect(body).toContain(text);
      expect(facts.some(fact => fact.text.includes(text))).toBe(true);
    }
    const prepared = await prepareMemoryMentions(root, { recipientScope: "owner", facts });
    expect(prepared.facts).toHaveLength(1);
    expect(prepared.facts.every(fact => fact.disposition === "allowed" && fact.sources.every(source => source.fingerprint.length === 64))).toBe(true);
    expect(prepared.context).not.toContain("以下事实最近几轮");
    await memoryStore.updateL2Content(persisted.l2[0].id, "露营睡袋这次已经换成了另一种颜色");
    const changed = await memoryStore.getAllL2();
    expect(changed[0].mentionKind).toBeUndefined();
  } finally {
    await store.close();
    await disposeSummaryRetrievalIndex(root);
    await closeConversationDatabases();
    setMemoryMode("vector");
    await fs.rm(root, { recursive: true, force: true });
    fixture.root = "";
  }
});
