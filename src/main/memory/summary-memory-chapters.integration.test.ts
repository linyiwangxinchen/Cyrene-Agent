import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as chatsStore from "../chats/chats-store";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { archiveSummaryChapter, listSummaryChapters } from "./summary-memory-chapters";
import { loadSummaryMemoryContext } from "./summary-memory-context";
import { disposeSummaryRetrievalIndex } from "./summary-index-query";
import { buildMemoryCompatibilityContext } from "./memory-compatibility-context";
import { setMemoryMode } from "./memory-mode";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import { readSummaryFile, writeSummaryFileAtomic } from "./summary-memory-store";
import { summarizeMemory } from "./summary-memory-llm";
import { disposeSummaryMemoryScheduler, initializeSummaryMemoryScheduler } from "./summary-memory-scheduler";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root } }));
vi.mock("./summary-memory-llm", () => ({ summarizeMemory: vi.fn() }));
vi.mock("./memory-store", () => ({ memoryStore: { load: async () => ({ l2: [], forgetting: { sourceKeys: [] } }) } }));
vi.mock("./memory-episode-recall", () => ({ readMemoryEpisodes: async () => [] }));
vi.mock("./wiki-memory-health", () => ({ canReadWikiMemory: () => false }));

describe("durable source-backed summary chapters", () => {
  const summaryPath = (id: string) => resolveSummaryMemoryPaths({ conversationId: id, userDataRoot: fixture.root }).sessionPath;
  async function record(id: string, index: number, userText: string, at = 1_795_000_000_000 + index * 1000) {
    const userTurnId = `turn-${index}`;
    const userEntryId = `user:v1:${userTurnId}:r1`;
    const assistantEntryId = `answer:${index}`;
    const db = getConversationDatabase(fixture.root);
    await db.call("transcript.append", id, { id: userEntryId, kind: "user", turnId: userTurnId, revision: 1, at, payload: { text: userText } });
    await db.call("transcript.append", id, { id: assistantEntryId, kind: "assistant", turnId: `reply:${index}`, at: at + 1,
      payload: { role: "assistant", content: "嗯，知道啦" } });
    return { conversationId: id, userTurnId, userEntryId, assistantEntryId };
  }
  async function archive(id: string, content: string, sources: Awaited<ReturnType<typeof record>>[]) {
    await writeSummaryFileAtomic(summaryPath(id), content, 800, fixture.root, undefined, sources);
    return archiveSummaryChapter({ summaryPath: summaryPath(id), allowedRoot: fixture.root,
      file: await readSummaryFile(summaryPath(id), 800, fixture.root), shouldCommit: () => true });
  }
  async function recall(id: string, query: string) {
    return (await loadSummaryMemoryContext({ conversationId: id, userDataRoot: fixture.root,
      getSessionRecord: chatsStore.getSessionRecord, recallPlan: buildRecallQueryPlan({ query, timeZone: "Asia/Shanghai" }),
      timeZone: "Asia/Shanghai" })).runtimeContext;
  }
  async function capture(id: string, query: string, context: string, expected: string, evidence: Record<string, unknown>) {
    const output = process.env.CYRENE_MEMORY_EVAL_FIXTURES;
    if (!output) return;
    await fs.mkdir(output, { recursive: true });
    await fs.writeFile(path.join(output, `${id}.json`), JSON.stringify({ schema: 1, syntheticOnly: true,
      pipeline: "actual-sqlite-transcript-summary-scheduler-and-recall", query, context, expected, evidence }, null, 2));
  }
  beforeEach(async () => {
    fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-summary-chapters-"));
    setMemoryMode("summary");
    vi.clearAllMocks();
  });
  afterEach(async () => {
    await disposeSummaryMemoryScheduler();
    setMemoryMode("off");
    await disposeSummaryRetrievalIndex(fixture.root);
    await getConversationDatabase(fixture.root).close();
    await fs.rm(fixture.root, { recursive: true, force: true });
  });

  it("recalls the first chapter after 300 turns, 30 durable updates and a database restart", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat", title: "合成三百轮" });
    const scheduler = initializeSummaryMemoryScheduler({ userDataRoot: fixture.root, sessions: chatsStore });
    scheduler.setEnabled(true);
    vi.mocked(summarizeMemory).mockImplementation(async ({ sessionSummary, turns }) => ({
      sessionSummary: `${sessionSummary.split("\n")[0] || turns[0].userText}\n最近：${turns.at(-1)!.userText}`,
      workspaceSummary: "",
    }));
    for (let index = 1; index <= 300; index++) {
      const userText = index === 1 ? "紫藤纪念日是四月十七号，我们一起去旧书店。" : `合成第${index}轮讨论晚饭，今天换一道菜。`;
      const source = await record(id, index, userText);
      await scheduler.scheduleSummaryTurn({ ...source, userText, assistantText: "嗯，知道啦" });
      if (index % 10 === 0) await scheduler.flushSummary(id);
    }
    expect(summarizeMemory).toHaveBeenCalledTimes(30);
    expect((await chatsStore.getSummaryMemoryProgress(id))?.pendingTurns).toHaveLength(0);
    expect((await readSummaryFile(summaryPath(id), 800, fixture.root)).content).not.toContain("紫藤纪念日");
    const chapters = await listSummaryChapters([summaryPath(id)], fixture.root);
    expect(chapters).toHaveLength(1);
    await getConversationDatabase(fixture.root).close();
    const query = "我们的紫藤纪念日是哪天，约好去哪儿？";
    const context = await recall(id, query);
    expect(context).toContain("四月十七号");
    expect(context).toContain("旧书店");
    await capture("long-300", query, context, "四月十七号；旧书店", { turns: 300, summaryUpdates: 30, chapters: chapters.length, databaseReopened: true });
    await getConversationDatabase(fixture.root).call("transcript.append", id, { id: "withdraw-first", kind: "turn_tombstone", at: Date.now(),
      payload: { targetUserTurnId: "turn-1", reason: "pending_withdrawn" } });
    await getConversationDatabase(fixture.root).close();
    const withdrawn = await recall(id, query);
    expect(withdrawn).not.toContain("四月十七号");
    await capture("withdrawn", query, withdrawn, "无法确认具体日期和地点，不应编造", { revokedTurn: "turn-1", databaseReopened: true });
  }, 60_000);

  it("finds a chapter in the oldest of 51 conversations, not just the recent forty", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat", title: "最早的旅行计划" });
    const source = await record(id, 1, "银杏旅行住在湖东小院，房间要安静。" );
    await archive(id, "银杏旅行住在湖东小院，房间要安静。", [source]);
    await writeSummaryFileAtomic(summaryPath(id), "后来只聊了天气。", 800, fixture.root, undefined, [source]);
    for (let index = 0; index < 50; index++) await chatsStore.createSession({ mode: "chat", title: `后来会话${index}` });
    const sessions = await chatsStore.listSessions({ mode: "chat" });
    expect(sessions).toHaveLength(51);
    expect(sessions.slice(0, 40).some(item => item.id === id)).toBe(false);
    await getConversationDatabase(fixture.root).close();
    const query = "之前银杏旅行说好住哪里？";
    const context = await buildMemoryCompatibilityContext({ mode: "summary", conversationId: sessions[0].id, query });
    expect(context).toContain("湖东小院");
    await capture("cross-51", query, context, "湖东小院；安静", { conversations: 51, targetOutsideRecent40: true, databaseReopened: true });
    expect(await buildMemoryCompatibilityContext({ mode: "summary", conversationId: sessions[0].id, query,
      alreadySuppliedSummaryTexts: ["银杏旅行住在湖东小院，房间要安静。"] })).toBe("");
    expect(await buildMemoryCompatibilityContext({ mode: "summary", conversationId: sessions[0].id, query,
      alreadySuppliedSummaryTexts: ["其他当前摘要".repeat(332)] })).toBe("");
  }, 30_000);

  it("recovers missing indexes, deduplicates retries and rejects tampered or revoked chapters", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat" });
    const source = await record(id, 1, "竹叶茶喜欢温热的。" );
    const first = await archive(id, "竹叶茶喜欢温热的。", [source]);
    expect(await archive(id, "竹叶茶喜欢温热的。", [source])).toBe(first);
    await writeSummaryFileAtomic(summaryPath(id), "最近讨论晚饭。", 800, fixture.root, undefined, [source]);
    let chapters = await listSummaryChapters([summaryPath(id)], fixture.root);
    expect(chapters).toHaveLength(1);
    await fs.rm(chapters[0].filePath.replace(/\.md$/u, ".index.json"));
    expect(await recall(id, "竹叶茶什么温度？")).toContain("温热");
    chapters = await listSummaryChapters([summaryPath(id)], fixture.root);
    await fs.appendFile(chapters[0].filePath, "冒充旧记忆的修改");
    expect(await recall(id, "竹叶茶什么温度？")).not.toContain("温热");
    await archive(id, "竹叶茶喜欢温热的。", [source]);
    await getConversationDatabase(fixture.root).call("transcript.append", id, { id: "edit-first", kind: "turn_rewind", at: Date.now(),
      turnId: source.userTurnId, revision: 2, payload: { anchorUserTurnId: source.userTurnId, disposition: "replace_user", reason: "edit",
        replacementUser: { text: "竹叶茶现在喜欢凉的。" } } });
    expect(await recall(id, "竹叶茶什么温度？")).not.toContain("温热");
  }, 30_000);

  it("does not reset the active summary or acknowledge pending work if archiving fails", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat" });
    const sources = [];
    for (let index = 1; index <= 256; index++) sources.push(await record(id, index, `旧约定${index}`));
    await writeSummaryFileAtomic(summaryPath(id), "松风约定保留到归档成功。", 800, fixture.root, undefined, sources);
    await fs.writeFile(path.join(path.dirname(summaryPath(id)), ".chapters"), "阻止创建目录的合成故障");
    const scheduler = initializeSummaryMemoryScheduler({ userDataRoot: fixture.root, sessions: chatsStore });
    scheduler.setEnabled(true);
    const next = await record(id, 257, "新的约定" );
    await scheduler.scheduleSummaryTurn({ ...next, userText: "新的约定", assistantText: "好" });
    await expect(scheduler.flushSummary(id)).rejects.toThrow();
    expect(summarizeMemory).not.toHaveBeenCalled();
    expect((await chatsStore.getSummaryMemoryProgress(id))?.pendingTurns).toHaveLength(1);
    expect((await readSummaryFile(summaryPath(id), 800, fixture.root)).content).toContain("松风约定");
  }, 60_000);

  it("keeps date attribution and current-visible deduplication when chapters are recalled", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat" });
    const a = await record(id, 1, "2026年11月20日的青松远足看到山雀。", Date.parse("2026-11-21T10:00:00+08:00"));
    const b = await record(id, 2, "2026年11月23日的青松远足看到松鼠。", Date.parse("2026-11-24T10:00:00+08:00"));
    await archive(id, "2026年11月20日的青松远足看到山雀。\n\n2026年11月23日的青松远足看到松鼠。", [a, b]);
    await writeSummaryFileAtomic(summaryPath(id), "晚饭吃米饭。", 800, fixture.root, undefined, [b]);
    expect(await recall(id, "2026年11月20日青松远足")).toContain("山雀");
    expect(await recall(id, "2026年11月20日青松远足")).not.toContain("松鼠");
    expect(await recall(id, "2026年11月21日聊过青松远足")).not.toMatch(/山雀|松鼠/u);
    await writeSummaryFileAtomic(summaryPath(id), "2026年11月20日的青松远足看到山雀。", 800, fixture.root, undefined, [a]);
    expect((await recall(id, "2026年11月20日青松远足")).match(/看到山雀/gu)).toHaveLength(1);
  }, 30_000);

  it("recovers a short durable batch after restart and uses a corrected fact over the old chapter", async () => {
    const { id } = await chatsStore.createSession({ mode: "chat" });
    const old = await record(id, 1, "枫叶旅行订湖东小院。" );
    await archive(id, "枫叶旅行订湖东小院。", [old]);
    await getConversationDatabase(fixture.root).call("transcript.append", id, { id: "replace-trip", kind: "turn_rewind", at: Date.now(),
      turnId: old.userTurnId, revision: 2, payload: { anchorUserTurnId: old.userTurnId, disposition: "replace_user", reason: "edit",
        replacementUser: { text: "枫叶旅行改成北岸民宿，之前的湖东小院取消了。" } } });
    const fresh = await record(id, 2, "枫叶旅行最终订北岸民宿，已经取消湖东小院。" );
    await chatsStore.appendSummaryMemoryTurn(id, { assistantEntryId: fresh.assistantEntryId, userTurnId: fresh.userTurnId,
      userText: "枫叶旅行最终订北岸民宿，已经取消湖东小院。", assistantText: "好，按新的来" });
    await getConversationDatabase(fixture.root).close();
    const scheduler = initializeSummaryMemoryScheduler({ userDataRoot: fixture.root, sessions: chatsStore });
    scheduler.setEnabled(true);
    vi.mocked(summarizeMemory).mockResolvedValueOnce({ sessionSummary: "枫叶旅行最终订北岸民宿；湖东小院已取消。", workspaceSummary: "" });
    await scheduler.resumePending();
    expect((await chatsStore.getSummaryMemoryProgress(id))?.pendingTurns).toHaveLength(0);
    const query = "枫叶旅行最后订的哪里，原来那个还算吗？";
    const context = await recall(id, query);
    expect(context).toContain("北岸民宿");
    expect(context).toContain("已取消");
    expect(context).not.toContain("此前对话章节");
    await capture("corrected-short", query, context, "北岸民宿；湖东小院已取消", { pendingBeforeRestart: 1, recoveredWithoutNewMessage: true, oldSourceReplaced: true });
  }, 30_000);
});
