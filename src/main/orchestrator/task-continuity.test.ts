import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { ConversationTranscriptStore } from "./conversation-transcript-store";
import { ConversationJournalService } from "./conversation-journal-service";
import { ConversationTranscriptCompactor } from "./conversation-transcript-compactor";
import { executeUpdateTodo } from "./harness/builtin-tools";
import { validateTaskContinuity, buildTaskContinuityContext, type TaskContinuity } from "./harness/task-continuity";
import { materializeHarnessStartTranscript } from "./harness/adapter/prompt-builder";
import type { AgentState } from "./harness/types";
import { validateLoadedTranscriptEntry } from "./conversation-transcript-validation";
import { buildModelContext } from "./conversation-transcript-context";
import { buildModelContextFromCompactedView } from "./conversation-transcript-projection";
import { withConversationDatabase } from "../../test-utils/conversation-storage";
import { estimateMessageTokens } from "./context-manager";

const notes: TaskContinuity = { goal: "整理报告并通过微信发给用户", constraints: ["先核对原图，不凭空造图"], artifacts: ["/storage/report.pdf：文件存在，尚未确认发送"], openQuestions: ["收件端是否已经收到？"], nextStep: "先查询投递记录，不重复发送未知结果的附件" };

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-continuity-"));
  onTestFinished(async () => { await closeConversationDatabases(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = new ConversationTranscriptStore(root);
  const journal = new ConversationJournalService(store);
  return { root, store, journal };
}

async function appendTask(journal: ConversationJournalService, conversationId: string, runId: string, continuity?: TaskContinuity) {
  const sink = journal.createRunSink({ conversationId, runId, assistantTurnId: `${runId}-assistant` });
  const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: "工作记录", toolCalls: [{ id: "todo", name: "update_todo", arguments: "{}" }] } });
  await sink.appendTaskState!({ assistantEntryId, toolCallId: "todo", items: [{ id: "check", content: "检查发送结果", status: "pending" }], ...(continuity ? { continuity } : {}) });
  await sink.appendToolResult({ assistantEntryId, message: { role: "tool", toolCallId: "todo", content: "工作记录已更新" }, outcome: "success" });
}

describe("task continuity using canonical task_state", () => {
  it("validates persisted task_state and checkpoint notes while accepting old rows", () => {
    const rows = [
      { id: "task", seq: 1, at: 1, kind: "task_state", payload: { assistantEntryId: "assistant", toolCallId: "todo", items: [] } },
      { id: "checkpoint", seq: 1, at: 1, kind: "compaction_checkpoint", payload: { baseThroughSeq: 0, sourceThroughSeq: 0, sourceDigest: "digest", trigger: "manual", replacement: { role: "assistant", content: "summary" }, recoveryState: { uncertainEffects: [] } } },
    ];
    for (const row of rows) {
      expect(() => validateLoadedTranscriptEntry(row)).not.toThrow();
      const set = (continuity: unknown) => row.kind === "task_state" ? { ...row, payload: { ...row.payload, continuity } }
        : { ...row, payload: { ...row.payload, recoveryState: { uncertainEffects: [], continuity } } };
      expect(() => validateLoadedTranscriptEntry(set(notes))).not.toThrow();
      for (const invalid of [null, {}, { ...notes, goal: null }, { ...notes, nextStep: "x".repeat(1001) }, { ...notes, artifacts: [5] }]) {
        expect(() => validateLoadedTranscriptEntry(set(invalid))).toThrow("TRANSCRIPT_CORRUPT_ROW");
      }
    }
  });
  it("validates bounded notes, preserves omitted notes, and rolls back a failed durable mutation", async () => {
    const state: AgentState = { todoItems: [], uncertainEffects: [], continuity: notes };
    const persist = vi.fn(async () => undefined);
    const call = (args: object) => ({ id: "todo", name: "update_todo", arguments: JSON.stringify(args) });
    await executeUpdateTodo(call({ todos: [] }), state, undefined, persist);
    expect(state.continuity).toEqual(notes);
    expect(persist).toHaveBeenCalledWith([], notes);
    const previousItems = state.todoItems;
    await expect(executeUpdateTodo(call({ todos: [{ id: "new", content: "new", status: "pending" }], continuity: { goal: "新目标" } }), state, undefined,
      async () => { throw new Error("disk unavailable"); })).rejects.toThrow("disk unavailable");
    expect(state.todoItems).toBe(previousItems);
    expect(state.continuity).toBe(notes);
    const invalid = await executeUpdateTodo(call({ todos: [], continuity: { nextStep: "x".repeat(1001) } }), state);
    expect(invalid.outcome).toBe("failure");
    expect(state.continuity).toBe(notes);
    expect(() => validateTaskContinuity({ permissionMode: "allow_all" })).toThrow("未知字段");
  });

  it("keeps notes across compaction, database restart and an old-format todo-only update", async () => {
    const { root, store, journal } = fixture();
    await journal.appendUser("channel", { turnId: "initial", text: "长期任务原文".repeat(150) });
    await appendTask(journal, "channel", "first", notes);
    await journal.appendUser("channel", { turnId: "continue", text: "继续处理" });
    await appendTask(journal, "channel", "todo-only");
    await journal.appendUser("channel", { turnId: "current", text: "下一步" });
    await new ConversationTranscriptCompactor({ store, summarize: async () => "报告已准备，发送状态待核对" }).compact({ conversationId: "channel", trigger: "manual", retainTokens: 1 });
    await closeConversationDatabases();
    const reopened = new ConversationJournalService(new ConversationTranscriptStore(root));
    const context = await reopened.buildModelContext("channel");
    expect(context.continuity).toEqual(notes);
    // The runtime dependency uses this wrapper after every durable compaction.
    expect(await buildModelContext({ store: new ConversationTranscriptStore(root), conversationId: "channel", retainTokens: 1,
      runReader: { get: () => null } })).toEqual(context);
    expect(JSON.stringify(context.messages)).not.toContain("长期任务原文");
    const messages = materializeHarnessStartTranscript({ messages: context.messages, runId: "resume", kind: "recovery", initialState: { todoItems: context.todoItems ?? [], uncertainEffects: context.uncertainEffects, continuity: context.continuity } });
    expect(messages.at(-1)?.content).toContain(notes.nextStep);
    expect(messages.at(-1)?.content).toContain('authorization="none"');
    expect(buildTaskContinuityContext(context.continuity)).toContain("权限仍由运行时决定");
    expect((await reopened.buildModelContext("different-conversation")).continuity).toBeUndefined();
  });

  it.each(["current", "legacy-suffix-seed", "legacy-without-state"] as const)("does not revive retained suffix notes after archive, restart and rewind (%s)", async format => {
    const { root, store, journal } = fixture();
    await journal.appendUser("branch-seed", { turnId: "prefix", text: "需要继续的旧目标背景".repeat(150) });
    await appendTask(journal, "branch-seed", "prefix-task", notes);
    await journal.appendUser("branch-seed", { turnId: "suffix", text: "尝试另一个方案" });
    const discarded = { ...notes, goal: "已经撤回的分支", nextStep: "不应重做这步" };
    await appendTask(journal, "branch-seed", "suffix-task", discarded);
    const retainTokens = estimateMessageTokens((await journal.buildModelContext("branch-seed")).messages.slice(-3)) + 1;
    await new ConversationTranscriptCompactor({ store, summarize: async () => "已压缩的旧目标" })
      .compact({ conversationId: "branch-seed", trigger: "manual", retainTokens });
    const checkpoint = (await store.read("branch-seed")).entries.find(entry => entry.kind === "compaction_checkpoint")!;
    expect(checkpoint.kind).toBe("compaction_checkpoint");
    if (checkpoint.kind !== "compaction_checkpoint") throw new Error("missing checkpoint");
    expect(checkpoint.payload.recoveryState?.continuity).toEqual(notes);
    if (format !== "current") {
      await closeConversationDatabases();
      if (format === "legacy-without-state") delete checkpoint.payload.recoveryState;
      else checkpoint.payload.recoveryState = { continuity: discarded,
        todoItems: [{ id: "obsolete", content: "撤销的待办", status: "pending" }], uncertainEffects: [] };
      withConversationDatabase(root, db => db.prepare("UPDATE transcript_entries SET entry_json=? WHERE conversation_id=? AND entry_id=?")
        .run(JSON.stringify(checkpoint), "branch-seed", checkpoint.id));
    }
    await closeConversationDatabases();
    const reopenedStore = new ConversationTranscriptStore(root);
    const reopened = new ConversationJournalService(reopenedStore);
    expect((await reopened.buildModelContext("branch-seed")).continuity).toEqual(discarded);
    await reopened.appendRewind("branch-seed", { anchorUserTurnId: "suffix", disposition: "keep_user", runId: "remove-suffix" });
    const recovered = await reopened.buildModelContext("branch-seed");
    expect(recovered.continuity).toEqual(notes);
    expect(recovered.todoItems).toEqual([{ id: "check", content: "检查发送结果", status: "pending" }]);
    expect(JSON.stringify(recovered)).not.toMatch(/已经撤回|不应重做|撤销的待办/);
    if (format === "current") {
      const full = buildModelContextFromCompactedView(await reopenedStore.readAuditEntries("branch-seed"), { get: () => null });
      expect(full).toEqual(recovered);
    }
  });

  it("does not inherit notes from a rewound branch and supports explicit clearing", async () => {
    const { journal } = fixture();
    await journal.appendUser("branch", { turnId: "first", text: "任务一" });
    await appendTask(journal, "branch", "base", notes);
    await journal.appendUser("branch", { turnId: "branch-start", text: "换一个任务" });
    await appendTask(journal, "branch", "discarded", { ...notes, goal: "被撤销的分支" });
    await journal.appendRewind("branch", { anchorUserTurnId: "branch-start", disposition: "keep_user", runId: "rewind" });
    expect((await journal.buildModelContext("branch")).continuity).toEqual(notes);
    await appendTask(journal, "branch", "clear", validateTaskContinuity({}));
    expect((await journal.buildModelContext("branch")).continuity?.goal).toBe("");
    expect((await journal.buildModelContext("branch")).continuity?.artifacts).toEqual([]);
  });

  it("drops suffix-only goals but preserves an unresolved external effect after rewind", async () => {
    const { root, store, journal } = fixture();
    await journal.appendUser("effect-branch", { turnId: "old", text: "原始背景".repeat(200) });
    await store.append("effect-branch", { id: "old-answer", kind: "assistant", at: 1, payload: { role: "assistant", content: "收到背景" } });
    await journal.appendUser("effect-branch", { turnId: "retry", text: "开始发送" });
    const sink = journal.createRunSink({ conversationId: "effect-branch", runId: "sending" });
    const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: "发送中", toolCalls: [
      { id: "todo", name: "update_todo", arguments: "{}" }, { id: "send", name: "channel_send_file", arguments: "{}" },
    ] } });
    await sink.appendTaskState!({ assistantEntryId, toolCallId: "todo", items: [{ id: "obsolete", content: "旧分支待办", status: "pending" }], continuity: notes });
    await sink.appendToolResult({ assistantEntryId, message: { role: "tool", toolCallId: "todo", content: "已记录" }, outcome: "success" });
    await sink.appendToolStarted!({ assistantEntryId, toolCallId: "send", toolName: "channel_send_file", sideEffect: "non_idempotent_side_effect", fingerprint: "unconfirmed-send" });
    const before = await journal.buildModelContext("effect-branch");
    const retainTokens = estimateMessageTokens(before.messages.slice(2)) + 1;
    await new ConversationTranscriptCompactor({ store, summarize: async () => "只有背景信息" })
      .compact({ conversationId: "effect-branch", trigger: "manual", retainTokens });
    await journal.appendRewind("effect-branch", { anchorUserTurnId: "retry", disposition: "keep_user", runId: "retry-without-replay" });
    await closeConversationDatabases();
    const active = await new ConversationJournalService(new ConversationTranscriptStore(root)).buildModelContext("effect-branch");
    expect(active.continuity).toBeUndefined();
    expect(active.todoItems).toBeUndefined();
    expect(active.uncertainEffects).toEqual(before.uncertainEffects);
    expect(active.uncertainEffects).toHaveLength(1);
  });
});
