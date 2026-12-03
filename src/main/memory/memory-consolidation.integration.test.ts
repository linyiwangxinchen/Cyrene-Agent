import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { L2Memory } from "./memory-types";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { candidateSources, memorySourceKey } from "./memory-source-policy";

const f = vi.hoisted(() => ({ root: "", vectors: [] as Array<{ id: string; embedding: number[] }>,
  compress: vi.fn(), reflect: vi.fn(), add: vi.fn(), remove: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => f.root } }));
vi.mock("./obsidian-exporter", () => ({ notifyMemoryChanged: vi.fn() }));
vi.mock("../rag/index", () => ({
  getEntriesBySource: () => f.vectors, addL2MemoryVector: f.add, deleteUserMemoryVectors: f.remove,
  searchMemoryEntries: async () => [],
}));
vi.mock("./memory-llm-client", () => ({ invokeMemoryLlm: f.compress, invokeMemoryStructuredOutput: f.reflect, getDefaultMaxOutputTokens: () => 1000 }));

async function runtime() {
  const { getConversationDatabase } = await import("../storage/conversation-database-client");
  const { memoryStore } = await import("./memory-store");
  const db = getConversationDatabase(f.root);
  const { runMemoryCompression } = await import("./memory-compressor");
  const { readMemoryEpisodes } = await import("./memory-episode-recall");
  const { selectOwnerL2Memories, selectOwnerProfileFields } = await import("./memory-owner-recall");
  return { db, memoryStore, runMemoryCompression, selectOwnerL2Memories, selectOwnerProfileFields,
    recall: () => readMemoryEpisodes({ query: "以前说过的菌菇偏好", plan: buildRecallQueryPlan({ query: "以前说过的菌菇偏好" }) }) };
}

async function seed(conversation = "chat-a", turn = "one", text = "我喜欢菌菇，特别是香菇", at = 1) {
  const r = await runtime();
  const messageId = `user:v1:${turn}:r1`;
  await r.db.call("transcript.append", conversation, { id: messageId, kind: "user", turnId: turn, revision: 1, at,
    payload: { text } });
  return r.memoryStore.addL2Memory({ content: text, triggerText: text, sourceQuote: text, sourceConversationId: conversation,
    sourceMessageIds: [messageId], ragId: `rag:${conversation}:${turn}`, isPinned: false });
}
async function group() {
  const memories = [await seed(), await seed("chat-b", "one", "我喜欢菌菇，平菇也很好吃"), await seed("chat-b", "two", "我喜欢菌菇，尤其煎杏鲍菇")];
  f.vectors = memories.map(memory => ({ id: memory.ragId!, embedding: [1, 0, 0] }));
  return memories;
}
async function withdraw(memory: L2Memory) {
  const r = await runtime();
  const source = candidateSources(memory)[0];
  const turn = source.messageId.split(":")[2];
  await r.db.call("transcript.append", source.conversationId, { id: `withdraw:${turn}`, kind: "turn_tombstone", at: 10,
    payload: { targetUserTurnId: turn, reason: "pending_withdrawn" } });
}
async function restart() {
  await (await runtime()).db.close();
  await vi.dynamicImportSettled();
  vi.resetModules();
  return runtime();
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.resetModules();
  f.root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-consolidation-"));
  f.vectors = [];
  f.compress.mockReset().mockResolvedValue({ text: "用户喜欢菌菇，尤其香菇、平菇和煎杏鲍菇。" });
  f.reflect.mockReset().mockResolvedValue([]);
  f.add.mockReset().mockResolvedValue("rag:summary");
  f.remove.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await (await runtime()).db.close();
  await vi.dynamicImportSettled();
  fs.rmSync(f.root, { recursive: true, force: true });
});

describe("consolidation against real temporary CTA and memory storage", () => {
  it("does not attribute a multi-date summary to one matching conversation day", async () => {
    const parents = [await seed("a", "one", "我喜欢菌菇香菇", Date.UTC(2026, 11, 1, 2)),
      await seed("b", "two", "我喜欢菌菇平菇", Date.UTC(2026, 11, 2, 2)),
      await seed("b", "three", "我喜欢菌菇杏鲍菇", Date.UTC(2026, 11, 2, 3))];
    f.vectors = parents.map(memory => ({ id: memory.ragId!, embedding: [1, 0, 0] }));
    const r = await runtime(); await r.runMemoryCompression();
    const { readMemoryEpisodes } = await import("./memory-episode-recall");
    const query = "2026年12月1日说过的菌菇偏好";
    expect(await readMemoryEpisodes({ query, plan: buildRecallQueryPlan({ query }), timeZone: "UTC" })).toEqual([]);
    expect((await r.recall()).join("\n")).toContain("菌菇");
  });

  it("keeps parents recoverable when the final atomic publication fails, then retries once", async () => {
    await group(); const r = await runtime();
    const io = await import("./memory-store-io");
    const write = io.writeMemoryFile;
    const fail = vi.spyOn(io, "writeMemoryFile").mockImplementation((file, state) => {
      if (state.l2.some(memory => memory.isSummary && !memory.consolidationPending && memory.status === "active")) throw new Error("fixture atomic disk failure");
      write(file, state);
    });
    await r.runMemoryCompression();
    fail.mockRestore();
    expect((await r.memoryStore.getAllL2()).map(memory => memory.status)).toEqual(["active", "active", "active"]);
    const reopened = await restart(); await reopened.runMemoryCompression();
    expect((await reopened.memoryStore.getAllL2()).filter(memory => memory.isSummary)).toHaveLength(1);
  });
  it("compresses exact sources across conversations, recalls after reopen, and cascades explicit forgetting", async () => {
    const parents = await group();
    let r = await runtime();
    await r.runMemoryCompression();
    const summary = (await r.memoryStore.getAllL2()).find(memory => memory.isSummary)!;
    expect(candidateSources(summary)).toEqual(parents.flatMap(candidateSources));
    expect(new Set(candidateSources(summary).map(memorySourceKey)).size).toBe(3);
    expect(summary.sourceMessageIds).toBeUndefined();
    expect((await r.recall()).join("\n")).toContain("煎杏鲍菇");
    r = await restart();
    expect((await r.recall()).join("\n")).toContain("煎杏鲍菇");
    const { createMemoryGovernance } = await import("./memory-governance");
    const governance = createMemoryGovernance({ load: () => r.memoryStore.load(), save: state => r.memoryStore.save(state), sync: async () => {}, deleteVectors: f.remove });
    const preview = (await governance.explain(parents[0].id)).related!;
    expect(preview.memories.map(memory => memory.id)).toContain(summary.id);
    await governance.change({ action: "delete", id: parents[0].id, expectedContent: parents[0].content,
      selection: { revision: preview.revision, memoryIds: preview.memories.map(memory => memory.id), profileKeys: [], wikiClaims: [], preventReplay: true } });
    r = await restart();
    expect(await r.recall()).toEqual([]);
    expect((await r.memoryStore.getAllL2()).some(memory => memory.id === summary.id)).toBe(false);
  });

  it.each(["withdraw", "edit"] as const)("suppresses a completed cross-chat summary after source %s, including restart", async action => {
    const parents = await group();
    let r = await runtime();
    await r.runMemoryCompression();
    if (action === "withdraw") await withdraw(parents[1]);
    else await r.db.call("transcript.append", "chat-b", { id: "edit-one", kind: "turn_rewind", at: 10, turnId: "one", revision: 2,
      payload: { anchorUserTurnId: "one", disposition: "replace_user", reason: "edit", replacementUser: { text: "我不吃菌菇了" } } });
    expect(await r.recall()).toEqual([]);
    r = await restart();
    expect(await r.recall()).toEqual([]);
  });

  it.each(["model", "embedding"] as const)("discards a late %s result after source withdrawal without archiving surviving parents", async phase => {
    const parents = await group();
    const r = await runtime();
    const gate = deferred<any>();
    (phase === "model" ? f.compress : f.add).mockReturnValueOnce(gate.promise);
    const pending = r.runMemoryCompression();
    await vi.waitFor(() => expect(phase === "model" ? f.compress : f.add).toHaveBeenCalledTimes(1));
    if (phase === "embedding") expect((await r.selectOwnerL2Memories(await r.memoryStore.load())).some(memory => memory.isSummary)).toBe(false);
    await withdraw(parents[0]);
    gate.resolve(phase === "model" ? { text: "用户喜欢菌菇，尤其香菇、平菇和煎杏鲍菇。" } : "rag:late");
    await pending;
    expect((await r.memoryStore.getAllL2()).map(memory => memory.status)).toEqual(["active", "active", "active"]);
    if (phase === "embedding") expect(f.remove).toHaveBeenCalledWith(["rag:late"]);
    await expect((await restart()).memoryStore.getAllL2().then(memories => memories.some(memory => memory.isSummary))).resolves.toBe(false);
  });

  it("rejects model results after an off→vector generation change", async () => {
    await group(); const r = await runtime(); const gate = deferred<any>();
    f.compress.mockReturnValueOnce(gate.promise);
    const pending = r.runMemoryCompression();
    await vi.waitFor(() => expect(f.compress).toHaveBeenCalled());
    const { setMemoryMode } = await import("./memory-mode");
    setMemoryMode("off"); setMemoryMode("vector");
    gate.resolve({ text: "旧模式请求返回的菌菇总结" });
    await pending;
    expect(f.add).not.toHaveBeenCalled();
    expect((await r.memoryStore.getAllL2()).every(memory => memory.status === "active")).toBe(true);
  });

  it("recovers an interrupted staged summary without duplicate publication or parent loss", async () => {
    const parents = await group(); let r = await runtime();
    await r.memoryStore.addL2Memory({ content: "未完成的菌菇摘要", triggerText: "", sourceConversationId: "chat-a",
      sourceLocators: parents.flatMap(candidateSources), subEntryIds: parents.map(memory => memory.id), isSummary: true,
      consolidationPending: true, isPinned: false, ragId: "rag:interrupted" });
    r = await restart();
    expect((await r.recall()).join("\n")).not.toContain("未完成");
    await r.runMemoryCompression();
    expect(f.remove).toHaveBeenCalledWith(["rag:interrupted"]);
    expect((await r.memoryStore.getAllL2()).filter(memory => memory.isSummary)).toHaveLength(1);
    await r.runMemoryCompression();
    expect(f.compress).toHaveBeenCalledTimes(1);
  });

  it("keeps exact profile provenance on no-op, rejects unsupported rewrite and protects manual fields", async () => {
    const parent = await seed(); const r = await runtime(); const sources = candidateSources(parent);
    await r.memoryStore.upsertL0Field("longTermInterests", parent.content, undefined, sources);
    await r.memoryStore.updateL0({ preferredName: "手工昵称" });
    f.reflect.mockResolvedValue([
      { layer: "L0", field: "longTermInterests", content: parent.content, confidence: 0.9 },
      { layer: "L1", field: "recentGoals", content: "要开菌菇餐厅", confidence: 0.99 },
      { layer: "L0", field: "preferredName", content: "模型昵称", confidence: 0.9, evidence: [{ sourceId: "s1", quote: "我喜欢菌菇" }] },
    ]);
    await r.runMemoryCompression();
    expect((await r.memoryStore.load()).profileSources?.["L0.longTermInterests"]?.sources).toEqual(sources);
    expect((await r.memoryStore.getL1()).recentGoals).toBe("");
    expect((await r.memoryStore.getL0()).preferredName).toBe("手工昵称");
    expect(await r.selectOwnerProfileFields(await r.memoryStore.load())).toContain("L0.longTermInterests");
  });

  it("commits a quoted profile update, preserving evidence across restart and withdrawal", async () => {
    const parent = await seed(); let r = await runtime();
    f.reflect.mockImplementation(async request => {
      const evidence = JSON.parse(request.userPrompt).evidence[0];
      return request.parseSchema({ updates: [{ layer: "L1", field: "recentPreferences", content: "近期喜欢吃香菇", confidence: 0.9,
        evidence: [{ sourceId: evidence.sourceId, quote: "特别是香菇" }] }] });
    });
    await r.runMemoryCompression(); r = await restart();
    expect((await r.memoryStore.getL1()).recentPreferences).toBe("近期喜欢吃香菇");
    expect(await r.selectOwnerProfileFields(await r.memoryStore.load())).toContain("L1.recentPreferences");
    await withdraw(parent);
    expect(await r.selectOwnerProfileFields(await r.memoryStore.load())).not.toContain("L1.recentPreferences");
  });

  it.each(["source", "owner"] as const)("does not overwrite the profile when %s changes during reflection", async change => {
    const parent = await seed(); const r = await runtime();
    await r.memoryStore.replaceL1Field("recentPreferences", "原有菌菇偏好", undefined, candidateSources(parent));
    const gate = deferred<any>(); f.reflect.mockReturnValueOnce(gate.promise);
    const pending = r.runMemoryCompression();
    await vi.waitFor(() => expect(f.reflect).toHaveBeenCalled());
    if (change === "source") await withdraw(parent);
    else await r.memoryStore.updateL1({ recentPreferences: "用户手动更改" });
    gate.resolve([{ layer: "L1", field: "recentPreferences", content: "新香菇偏好", confidence: 0.9, evidence: [{ sourceId: "s1", quote: "我喜欢菌菇" }] }]);
    await pending;
    expect((await r.memoryStore.getL1()).recentPreferences).toBe(change === "source" ? "原有菌菇偏好" : "用户手动更改");
  });

  it("resolves cross-chat conflict with exact tuples and cascades deletion through resolver parents", async () => {
    const old = await seed("chat-a", "same", "我以前喜欢菌菇");
    const current = await seed("chat-b", "same", "我现在不吃菌菇了");
    const r = await runtime();
    const log = await r.memoryStore.appendConflictLog({ status: "candidate", sourceL2Id: current.id, targetL2Id: old.id, reason: "changed", confidence: 1, detector: "local" });
    await r.memoryStore.scoreConflictLog(log.id, { conflictScore: 80, resolverPriority: "high", scoringSignals: {} });
    f.reflect.mockResolvedValue({ resolutionType: "preference_evolution", resolvedSummary: "用户以前喜欢菌菇，现在不吃了", reason: "明确更正", confidence: 1,
      actions: { createResolvedMemory: true, oldMemoryStatus: "superseded", newMemoryStatus: "merged" } });
    const { resolveNextConflict } = await import("./memory-resolver");
    expect((await resolveNextConflict()).status).toBe("resolved");
    const resolved = (await r.memoryStore.getAllL2()).find(memory => memory.subEntryIds?.includes(old.id))!;
    expect(candidateSources(resolved)).toEqual([...candidateSources(old), ...candidateSources(current)]);
    await r.memoryStore.retractFact(candidateSources(old)[0], old.content);
    await expect((await restart()).memoryStore.getAllL2().then(memories => memories.some(memory => memory.id === resolved.id))).resolves.toBe(false);
  });
});
