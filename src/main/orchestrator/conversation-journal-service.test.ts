import { withConversationDatabase } from "../../test-utils/conversation-storage";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConversationJournalService,
  type JournalUserInput,
} from "./conversation-journal-service";
import { ConversationTranscriptCompactor } from "./conversation-transcript-compactor";
import {
  ConversationTranscriptStore,
} from "./conversation-transcript-store";

const roots: string[] = [];

function createJournal() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-journal-"));
  roots.push(root);
  const store = new ConversationTranscriptStore(root, { now: () => 1_000 });
  return {
    root,
    store,
    journal: new ConversationJournalService(store, { runReader: { get: () => null } }),
  };
}

function userInput(turnId: string, text: string): JournalUserInput {
  return { id: `user:${turnId}`, turnId, text, revision: 1, at: 1_000 };
}

it("keeps a verified recipient away from channel turns whose source metadata was never written", async () => {
  const { journal } = createJournal();
  const conversation = "missing-channel-source";
  await journal.appendUser(conversation, { ...userInput("unknown", "UNVERIFIED_LEGACY_MESSAGE"), id: "channel:unknown" });
  const current = await journal.appendUser(conversation, { ...userInput("new", "当前消息"), id: "channel:new" });
  expect(await journal.buildModelContext(conversation, {
    currentUserEntryId: current.id, recipientScope: "peer:verified-contact", otherBinding: false,
  })).toMatchObject({ recipientIsolated: true, messages: [{ role: "user", content: "当前消息" }] });
});

it("shares visible turns with a single trusted channel without exposing browser tools or their archived summary", async () => {
  const { store, journal } = createJournal();
  const conversation = "bound-browser-history";
  await journal.appendUser(conversation, userInput("desktop", "旧桌面问题".repeat(80)));
  const sink = journal.createRunSink({ conversationId: conversation, runId: "desktop-browser", assistantTurnId: "desktop-reply" });
  const assistantEntryId = await sink.appendAssistant({
    message: { role: "assistant", content: "", toolCalls: [{ id: "page", name: "browser_get_page_elements", arguments: "{}" }] },
  });
  await sink.appendToolResult({
    assistantEntryId, outcome: "success",
    message: { role: "tool", toolCallId: "page", name: "browser_get_page_elements", content: "BROWSER_FIXTURE_RESULT" },
  });
  await sink.appendAssistant({ message: { role: "assistant", content: "可以共享的回复" } });
  await journal.appendUser(conversation, userInput("following", "继续原话题"));
  await new ConversationTranscriptCompactor({ store, summarize: async () => "BROWSER_FIXTURE_SUMMARY" })
    .compact({ conversationId: conversation, trigger: "manual", retainTokens: 1 });
  const reopened = new ConversationJournalService(store);
  const current = await reopened.appendUser(conversation, { ...userInput("channel", "渠道里的当前消息"), id: "channel:current" });
  expect(JSON.stringify((await reopened.buildModelContext(conversation)).messages)).toContain("BROWSER_FIXTURE_SUMMARY");
  const initial = await reopened.buildModelContext(conversation, {
    currentUserEntryId: current.id, recipientScope: "peer:verified-contact", otherBinding: false,
  });
  expect(initial).toMatchObject({ recipientIsolated: true, uncertainEffects: [] });
  expect(JSON.stringify(initial.messages)).not.toMatch(/BROWSER_FIXTURE|browser_get_page_elements/u);
  expect(initial.messages).toContainEqual({ role: "assistant", content: "可以共享的回复" });
  expect(initial.messages.at(-1)?.content).toBe("渠道里的当前消息");
});

it("压缩归档后仍识别已处理的微信轮次和投递回执", async () => {
  const { store, journal } = createJournal();
  await journal.appendUser("wechat-archive", userInput("wechat-user-1", "处理这个请求".repeat(80)));
  const sink = journal.createRunSink({ conversationId: "wechat-archive", runId: "wechat-run-1", assistantTurnId: "wechat-assistant-1" });
  await sink.appendAssistant({ message: { role: "assistant", content: "已经完成并发送" } });
  await journal.appendDeliveryReceipt("wechat-archive", { assistantTurnId: "wechat-assistant-1", channel: "wechat", status: "delivered", revision: 1 });
  await journal.appendUser("wechat-archive", userInput("wechat-user-2", "继续下一个问题"));
  await new ConversationTranscriptCompactor({ store, summarize: async () => "已完成旧请求" }).compact({ conversationId: "wechat-archive", trigger: "manual", retainTokens: 1 });
  const reopened = new ConversationJournalService(store);
  const state = await reopened.getChannelTurnState("wechat-archive", { userTurnId: "wechat-user-1", assistantTurnId: "wechat-assistant-1" });
  expect(state?.assistantEntry).toBeDefined();
  expect(state?.latestReceipt?.payload.status).toBe("delivered");
  expect((await reopened.buildModelContext("wechat-archive")).messages.at(-1)?.content).toBe("继续下一个问题");
});

it("已压缩的旧检查点按需恢复任务状态，只读取一次归档且不回填模型历史", async () => {
  const { root, store, journal } = createJournal();
  await journal.appendUser("legacy-recovery", userInput("goal", "旧任务正文不应重新进入模型。".repeat(80)));
  const sink = journal.createRunSink({ conversationId: "legacy-recovery", runId: "legacy-run", assistantTurnId: "legacy-assistant" });
  const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: "还有一步", toolCalls: [{ id: "todo", name: "update_todo", arguments: "{}" }] } });
  const todos = [{ id: "remaining", content: "完成最后一步", status: "pending" as const }];
  await sink.appendTaskState!({ assistantEntryId, toolCallId: "todo", items: todos });
  await sink.appendToolResult({ assistantEntryId, message: { role: "tool", toolCallId: "todo", name: "update_todo", content: "已更新" }, outcome: "success" });
  await journal.appendUser("legacy-recovery", userInput("continue", "继续"));
  await new ConversationTranscriptCompactor({ store, summarize: async () => "有一项任务尚未完成" }).compact({ conversationId: "legacy-recovery", trigger: "manual", retainTokens: 1 });
  // Simulate the checkpoint format written before recovery state was introduced.
  withConversationDatabase(root, db => db.prepare("UPDATE transcript_entries SET entry_json=json_remove(entry_json,'$.payload.recoveryState') WHERE conversation_id=? AND kind='compaction_checkpoint'").run("legacy-recovery"));
  await closeConversationDatabases();
  const reopenedStore = new ConversationTranscriptStore(root);
  const audit = vi.spyOn(reopenedStore, "readAuditEntries");
  const reopened = new ConversationJournalService(reopenedStore);
  const first = await reopened.buildModelContext("legacy-recovery");
  const second = await reopened.buildModelContext("legacy-recovery");
  expect(first.todoItems).toEqual(todos);
  expect(second.todoItems).toEqual(todos);
  expect(audit).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(first.messages)).not.toContain("旧任务正文不应重新进入模型");
  expect(first.messages.at(-1)?.content).toBe("继续");
});

async function corruptSnapshotProjection(root: string, conversationId: string): Promise<void> {
  const { getConversationDatabase } = await import("../storage/conversation-database-client");
  // 先确保会话行存在，再把投影写坏：快照解析失败时必须能从权威条目重建
  await getConversationDatabase(root).call("transcript.read", conversationId);
  withConversationDatabase(root, db =>
    db.prepare("UPDATE conversations SET projection_json='{\"throughSeq\":\"corrupt\"}' WHERE id=?").run(conversationId));
}

afterEach(async () => {
  await closeConversationDatabases();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("ConversationJournalService", () => {
  it("derived checkpoint failure does not block canonical input or model context", async () => {
    const { root, journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    withConversationDatabase(root, db => db.exec("CREATE TRIGGER fail_projection BEFORE UPDATE OF projection_json ON conversations BEGIN SELECT RAISE(ABORT,'INJECTED'); END"));
    await expect(journal.appendUser("c1", userInput("u2", "next"))).resolves.toMatchObject({ kind: "user" });
    expect((await journal.buildModelContext("c1")).messages.map(message => message.content)).toEqual(["hello", "next"]);
  });
  it("待发撤回先落 withdrawing，墓碑后崩溃可由重启对账完成", async () => {
    const { root, journal } = createJournal();
    await journal.appendUser("c1", userInput("p1", "hidden ghost"));
    let withdrawing = false;
    const pendingStore = {
      beginPendingWithdrawal: async () => {
        withdrawing = true;
        return { ok: true as const, withdrawalId: "withdraw:c1:p1" };
      },
      commitPendingWithdrawal: async () => {
        withdrawing = false;
        return { ok: true as const, removed: true };
      },
      listPendingWithdrawals: async () => withdrawing ? [{
        sessionId: "c1", messageId: "p1", withdrawalId: "withdraw:c1:p1",
      }] : [],
    };
    const coordinator = new ConversationJournalService({
      store: new ConversationTranscriptStore(root, { now: () => 1_000 }),
      pendingStore,
    });
    coordinator.failAfterTombstoneOnce();
    await expect(coordinator.withdrawPendingMessage("c1", "p1")).rejects.toThrow("TEST_CRASH");
    expect((await coordinator.readProjection("c1")).messages).toEqual([]);
    const reopened = new ConversationJournalService({
      store: new ConversationTranscriptStore(root, { now: () => 1_000 }),
      pendingStore,
    });
    await reopened.reconcilePendingWithdrawals();
    expect(withdrawing).toBe(false);
    expect(await reopened.withdrawPendingMessage("c1", "p1")).toEqual({ ok: true, removed: true });
  });

  it("canonical user 不存在时不预埋墓碑但仍提交 pending", async () => {
    const { root } = createJournal();
    let removed = false;
    const pendingStore = {
      beginPendingWithdrawal: () => ({ ok: true as const, withdrawalId: "withdraw:c1:p1" }),
      commitPendingWithdrawal: () => {
        removed = true;
        return { ok: true as const, removed: true };
      },
      listPendingWithdrawals: () => [],
    };
    const coordinator = new ConversationJournalService({
      store: new ConversationTranscriptStore(root, { now: () => 1_000 }),
      pendingStore,
    });
    expect(await coordinator.withdrawPendingMessage("c1", "p1")).toEqual({ ok: true, removed: true });
    expect(removed).toBe(true);
    expect((await coordinator.readProjection("c1")).messages).toEqual([]);
    expect((await new ConversationTranscriptStore(root, { now: () => 1_000 }).read("c1")).entries).toEqual([]);
  });

  it("journal 失败时保留 withdrawing，重复撤回共享确定结果", async () => {
    const { root } = createJournal();
    let begun = 0;
    let committed = 0;
    const pendingStore = {
      beginPendingWithdrawal: () => {
        begun++;
        return { ok: true as const, withdrawalId: "withdraw:c1:p1" };
      },
      commitPendingWithdrawal: () => {
        committed++;
        return { ok: true as const, removed: true };
      },
      listPendingWithdrawals: () => [],
    };
    const coordinator = new ConversationJournalService({
      store: new ConversationTranscriptStore(root, { now: () => 1_000 }),
      pendingStore,
    });
    vi.spyOn(coordinator, "withdrawUserTurn").mockRejectedValue(new Error("journal down"));
    expect(await coordinator.withdrawPendingMessage("c1", "p1")).toEqual({ ok: false, error: "write-failed" });
    expect(await Promise.all([
      coordinator.withdrawPendingMessage("c1", "p1"),
      coordinator.withdrawPendingMessage("c1", "p1"),
    ])).toEqual([
      { ok: false, error: "write-failed" },
      { ok: false, error: "write-failed" },
    ]);
    expect(begun).toBe(2);
    expect(committed).toBe(0);
  });

  it("投影快照损坏时从日志重建且模型上下文不变", async () => {
    const { root, journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    await journal.appendPresentation("c1", "user:u1", 1, { sticker: "calm" });
    await corruptSnapshotProjection(root, "c1");

    const reopened = new ConversationJournalService(
      new ConversationTranscriptStore(root, { now: () => 1_000 }),
      { runReader: { get: () => null } },
    );
    expect((await reopened.readProjection("c1")).messages[0].sticker).toBe("calm");
    expect((await reopened.buildModelContext("c1")).messages[0].content).toBe("hello");
  });

  it("canonical 行损坏时保持 fail-closed", async () => {
    const { root, journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    withConversationDatabase(root, db => db.prepare("UPDATE transcript_entries SET entry_json='{}' WHERE conversation_id=?").run("c1"));
    await expect(journal.readProjection("c1")).rejects.toThrow("CONVERSATION_STORE_INTEGRITY_ERROR");
  });

  it("展示补丁使用确定性 ID 并按投影尾部分页", async () => {
    const { journal } = createJournal();
    const user = await journal.appendUser("c1", userInput("u1", "hello"));
    const first = await journal.appendPresentation("c1", user.id, 1, { sticker: "calm" });
    const retry = await journal.appendPresentation("c1", user.id, 1, { sticker: "calm" });
    expect(retry.id).toBe(first.id);

    await journal.appendUser("c1", userInput("u2", "world"));
    const page = await journal.readProjectionPage("c1", null, 1);
    expect(page.messages.map((message) => message.content)).toEqual(["world"]);
    expect(page.hasMore).toBe(true);
    expect((await journal.readProjectionPage("c1", 1, 1)).messages[0].sticker).toBe("calm");
  });

  it("按 canonical 顺序查询渠道 turn，并按 assistant receipt revision 取最新状态", async () => {
    const { journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    expect(await journal.getChannelTurnState("c1", {
      userTurnId: "u1",
      assistantTurnId: "a1",
    })).toMatchObject({ userEntry: { turnId: "u1" } });

    const sink = journal.createRunSink({ conversationId: "c1", runId: "run-1", assistantTurnId: "a1" });
    await sink.appendAssistant({ message: { role: "assistant", content: "reply" } });
    expect(await journal.getChannelTurnState("c1", { userTurnId: "u1", assistantTurnId: "a1" }))
      .toMatchObject({ assistantEntry: { turnId: "a1" } });

    await journal.appendDeliveryReceipt("c1", {
      assistantTurnId: "a1", channel: "qq", status: "failed", errorCode: "DELIVERY_UNCONFIRMED", revision: 1,
    });
    await journal.appendDeliveryReceipt("c1", {
      assistantTurnId: "a1", channel: "qq", status: "delivered", revision: 2,
    });
    expect(await journal.getChannelTurnState("c1", { userTurnId: "u1", assistantTurnId: "a1" }))
      .toMatchObject({ latestReceipt: { payload: { status: "delivered", revision: 2 } } });
  });

  it("由主进程队列分配单调 presentation revision 并按 mutation key 幂等", async () => {
    const { journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    const first = await journal.appendPresentationNext("c1", "user:u1", "run:r1", { sticker: "calm" });
    const retry = await journal.appendPresentationNext("c1", "user:u1", "run:r1", { sticker: "calm" });
    const [tts, activity] = await Promise.all([
      journal.appendPresentationNext("c1", "user:u1", "tts:k1:v1", { ttsCacheKey: "k1", ttsCacheVersion: "v1" }),
      journal.appendPresentationNext("c1", "user:u1", "run:activity", { reasoning: "thinking" }),
    ]);
    expect(first.payload.patchRevision).toBe(1);
    expect(retry.id).toBe(first.id);
    expect([tts.payload.patchRevision, activity.payload.patchRevision].sort()).toEqual([2, 3]);
    await expect(journal.appendPresentationNext("c1", "user:u1", "run:r1", { sticker: "different" }))
      .rejects.toThrow("PRESENTATION_MUTATION_CONFLICT");
    expect((await journal.readProjection("c1")).messages[0]).toMatchObject({
      sticker: "calm",
      ttsCacheKey: "k1",
      ttsCacheVersion: "v1",
      reasoning: "thinking",
    });
  });

  it("同一 store 的多个 JournalService 共享 revision 写队列", async () => {
    const { root } = createJournal();
    const store = new ConversationTranscriptStore(root, { now: () => 1_000 });
    const first = new ConversationJournalService(store);
    const second = new ConversationJournalService(store);
    await first.appendUser("c1", userInput("u1", "hello"));
    const entries = await Promise.all([
      first.appendPresentationNext("c1", "user:u1", "writer-a", { reasoning: "a" }),
      second.appendPresentationNext("c1", "user:u1", "writer-b", { reasoningBlocks: [] }),
    ]);
    expect(entries.map((entry) => entry.payload.patchRevision).sort()).toEqual([1, 2]);
    expect((await second.readProjection("c1")).messages[0]).toMatchObject({ reasoning: "a", reasoningBlocks: [] });
  });

  it("编辑/重新生成不能穿过已归档的压缩边界", async () => {
    const { store, journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "旧问题".repeat(20)));
    const sink = journal.createRunSink({ conversationId: "c1", runId: "run-1" });
    await sink.appendAssistant({ message: { role: "assistant", content: "旧回答".repeat(20) } });
    // 手动压缩并归档：u1 进入压缩前缀，热日志只剩检查点与后缀
    const compactor = new ConversationTranscriptCompactor({ store, summarize: async () => "摘要" });
    await compactor.compact({ conversationId: "c1", trigger: "manual", retainTokens: 1 });

    expect((await journal.readProjectionPage("c1", 1, 1)).messages[0].content).toBe("旧问题".repeat(20));

    // UI 投影仍保留完整历史，但锚点已位于压缩边界之前：必须拒绝，
    // 否则 UI 截断旧尾部而模型视图仍保留摘要与旧回答，造成分支分裂
    await expect(journal.appendRewind("c1", {
      anchorUserTurnId: "u1", disposition: "replace_user", runId: "run-edit",
      replacementUser: { turnId: "u1", text: "编辑后的新问题" },
    })).rejects.toThrow("TRANSCRIPT_REWIND_ACROSS_COMPACTION");

    // 压缩边界之后的新 user 轮次仍可正常编辑/重新生成
    await journal.appendUser("c1", userInput("u2", "新问题"));
    const rewind = await journal.appendRewind("c1", {
      anchorUserTurnId: "u2", disposition: "keep_user", runId: "run-regenerate",
    });
    expect(rewind.kind).toBe("turn_rewind");
  });

  it("拒绝空展示补丁和未知字段而不写入轨迹", async () => {
    const { journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    await expect(journal.appendPresentationNext("c1", "user:u1", "bad-empty", {}))
      .rejects.toThrow("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
    await expect(journal.appendPresentationNext("c1", "user:u1", "bad-field", { answersUserMessageId: "u1" } as never))
      .rejects.toThrow("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
    expect((await journal.readProjection("c1")).messages[0]).toMatchObject({ content: "hello" });
  });

  it("深度校验展示字段并拒绝非法子结构", async () => {
    const { journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    const invalidPatches = [
      { runSnapshot: {} },
      { runSnapshot: { status: "terminal", updatedAt: "now" } },
      { toolExecutions: [null] },
      { agentRounds: [{ id: "r1", status: "unknown", startedAt: 1 }] },
      { contextUsage: { phase: "terminal", updatedAt: 1 } },
      { musicCard: { setId: "s", source: "search", tracks: [{ id: "t", name: "n", artists: [1] }] } },
      { runSnapshot: { status: "running", updatedAt: 1, runId: undefined } },
      { toolExecutions: [{ id: "tool", name: "tool", status: "running", changes: [{ file: "a", kind: "bad" }] }] },
    ];
    for (const patch of invalidPatches) {
      await expect(journal.appendPresentationNext("c1", "user:u1", `invalid:${JSON.stringify(patch)}`, patch as never))
        .rejects.toThrow("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
    }
    expect((await journal.readProjection("c1")).messages[0]).toMatchObject({ content: "hello" });
  });

  it("使用绝对 before 游标分页时连续返回完整投影尾部", async () => {
    const { journal } = createJournal();
    for (let index = 1; index <= 5; index++) {
      await journal.appendUser("c1", userInput(`u${index}`, String(index)));
    }

    const first = await journal.readProjectionPage("c1", null, 2);
    const second = await journal.readProjectionPage("c1", first.nextBefore, 2);
    const third = await journal.readProjectionPage("c1", second.nextBefore, 2);
    expect(first.messages.map((message) => message.content)).toEqual(["4", "5"]);
    expect(second.messages.map((message) => message.content)).toEqual(["2", "3"]);
    expect(third.messages.map((message) => message.content)).toEqual(["1"]);
    expect(first).toMatchObject({ messageCount: 5, hasMore: true, nextBefore: 3 });
    expect(second).toMatchObject({ messageCount: 5, hasMore: true, nextBefore: 1 });
    expect(third).toMatchObject({ messageCount: 5, hasMore: false, nextBefore: null });
  });

  it("serves older pages without requesting the full audit and refreshes after branch changes", async () => {
    const { root, store, journal } = createJournal();
    for (let n = 1; n <= 6; n++) await journal.appendUser("c1", userInput(`u${n}`, String(n)));
    const latest = await journal.readProjectionPage("c1", null, 2);
    expect(latest.messages.map(message => message.content)).toEqual(["5", "6"]);

    const audit = vi.spyOn(store, "readAuditEntries");
    const older = await journal.readProjectionPage("c1", latest.nextBefore, 2);
    expect(older.messages.map(message => message.content)).toEqual(["3", "4"]);
    expect(audit).not.toHaveBeenCalled();

    await journal.appendPresentation("c1", "user:u2", 1, { sticker: "calm" });
    await journal.withdrawUserTurn("c1", "u4");
    const branch = await journal.readProjectionPage("c1", latest.nextBefore, 2);
    expect(branch.messages.map(message => message.content)).toEqual(["2", "3"]);
    expect(branch.messages[0].sticker).toBe("calm");
    expect(branch.messageCount).toBe(3);

    await closeConversationDatabases();
    const reopened = new ConversationJournalService(new ConversationTranscriptStore(root));
    expect(await reopened.readProjectionPage("c1", null, 2)).toEqual(branch);

    await store.deleteConversation("c1");
    for (let n = 1; n <= 6; n++) await journal.appendUser("c1", userInput(`n${n}`, `new ${n}`));
    expect((await journal.readProjectionPage("c1", 2, 2)).messages.map(message => message.content))
      .toEqual(["new 1", "new 2"]);
  });

  it("withdrawUserTurn 写入墓碑且重复撤回为 absent", async () => {
    const { journal } = createJournal();
    await journal.appendUser("c1", userInput("u1", "hello"));
    expect(await journal.withdrawUserTurn("c1", "u1")).toBe("written");
    expect(await journal.withdrawUserTurn("c1", "u1")).toBe("absent");
    expect((await journal.readProjection("c1")).messages).toEqual([]);
  });
});
