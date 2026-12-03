import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { getConversationDatabase, closeConversationDatabases } from "../storage/conversation-database-client";
import type { HistorySearchPage, HistoryReadPage } from "../storage/conversation-history-repository";
import { buildRecallQueryPlan } from "../memory/recall-query-plan";
import { ConversationTranscriptStore } from "./conversation-transcript-store";
import { ConversationJournalService } from "./conversation-journal-service";
import { ConversationTranscriptCompactor } from "./conversation-transcript-compactor";
import { buildModelContext } from "./conversation-transcript-context";
import { buildModelContextFromCompactedView } from "./conversation-transcript-projection";
import { materializeHarnessStartTranscript } from "./harness/adapter/prompt-builder";
import type { TaskContinuity } from "./harness/task-continuity";
import { estimateMessageTokens } from "./context-manager";

const reader = { get: () => null };
const notes = (goal: string): TaskContinuity => ({ goal, constraints: ["先核对证据"], artifacts: [], openQuestions: ["还没有核实送达"], nextStep: "核对后再继续" });

// Real temporary SQLite, production journal/compactor/archive/restart/history paths.
// The deterministic summarizer intentionally omits exact values: this tests
// recoverability and branch state, not a model's semantic summarization quality.
it.each([100, 200, 300])("keeps %i turns recoverable through three compactions, archive, restart and branch replacement", async turns => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-long-context-"));
  onTestFinished(async () => { await closeConversationDatabases(); fs.rmSync(root, { recursive: true, force: true }); });
  let store = new ConversationTranscriptStore(root);
  let journal = new ConversationJournalService(store);
  const database = getConversationDatabase(root);
  const { id } = await database.call<{ id: string }>("chats.createSession", { mode: "chat", title: "长对话合成验收" });
  let summaries = 0;
  const summarize = async () => { summaries++; return "已经讨论若干章节；当前需要核对证据，精确参数请回查原文。"; };
  const milestones = new Set([Math.floor(turns / 3), Math.floor(turns * 2 / 3), turns]);
  const state = async (index: number, goal: string) => {
    const sink = journal.createRunSink({ conversationId: id, runId: `state-${index}` });
    const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: "保存本次进展",
      toolCalls: [{ id: `todo-${index}`, name: "update_todo", arguments: "{}" }] } });
    await sink.appendTaskState!({ assistantEntryId, toolCallId: `todo-${index}`, items: [{ id: goal, content: goal, status: "pending" }], continuity: notes(goal) });
    await sink.appendToolResult({ assistantEntryId, outcome: "success", message: { role: "tool", toolCallId: `todo-${index}`, name: "update_todo", content: "已记录" } });
  };
  for (let turn = 1; turn <= turns; turn++) {
    const special = turn === 2 ? "晨星精确阈值 17.25。" : turn === 3 ? "取消周五寄件，等待用户重新确认。" : "";
    await journal.appendUser(id, { turnId: `u-${turn}`, text: `${special}第${turn}轮讨论：${"这里是可归档的背景信息，不能当作新的权限。".repeat(12)}`, at: turn * 10 });
    if (turn === 1 || turn === turns - 1) await state(turn, "有效目标：核对报告");
    if (turn === turns) await state(turn, "撤销目标：直接重复寄送");
    await store.append(id, { id: `reply-${turn}`, kind: "assistant", turnId: `answer-${turn}`, at: turn * 10 + 1,
      payload: { role: "assistant", content: `第${turn}轮回复：本轮记录完毕。` } });
    if (milestones.has(turn)) {
      const messages = (await journal.buildModelContext(id)).messages;
      const retainTokens = estimateMessageTokens(messages.slice(messages.findLastIndex(message => message.role === "user"))) + 1;
      await new ConversationTranscriptCompactor({ store, summarize }).compact({ conversationId: id, trigger: "manual", retainTokens });
      const hot = await store.read(id);
      expect(hot.entries.every(entry => entry.kind !== "user" || entry.turnId !== "u-1")).toBe(true);
      await closeConversationDatabases();
      store = new ConversationTranscriptStore(root);
      journal = new ConversationJournalService(store);
      const runtime = await buildModelContext({ store, conversationId: id, retainTokens: 1, runReader: reader });
      expect(runtime).toEqual(await journal.buildModelContext(id));
      expect(runtime.continuity?.goal).toBe(turn === turns ? "撤销目标：直接重复寄送" : "有效目标：核对报告");
    }
  }
  expect(summaries).toBe(3);
  const policy = { destinationId: id, blockedIds: [], withdrawal: { sourceKeys: [], factKeys: [] } };
  const search = async (query: string) => database.call<HistorySearchPage>("history.search", {
    ...policy, scope: "current", plan: buildRecallQueryPlan({ query }), offset: 0, limit: 4,
  });
  const early = await search("晨星精确阈值");
  expect(early.hits).toHaveLength(1);
  const read = await database.call<HistoryReadPage>("history.read", { ...policy, scope: "current", conversationId: id, limit: 2, anchor: early.hits[0].anchor });
  expect("messages" in read && read.messages.some(message => message.text.includes("17.25"))).toBe(true);
  expect((await search("取消周五寄件")).hits).toHaveLength(1);
  const before = await journal.buildModelContext(id);
  expect(JSON.stringify(before.messages)).not.toContain("17.25");

  await journal.appendRewind(id, { anchorUserTurnId: `u-${turns}`, disposition: "keep_user", runId: "regenerate-last" });
  let active = await buildModelContext({ store, conversationId: id, retainTokens: 1, runReader: reader });
  expect(active.continuity).toEqual(notes("有效目标：核对报告"));
  expect(active.todoItems?.map(item => item.content)).toEqual(["有效目标：核对报告"]);
  expect(active).toEqual(buildModelContextFromCompactedView(await store.readAuditEntries(id), reader));
  await journal.appendRewind(id, { anchorUserTurnId: `u-${turns}`, disposition: "replace_user", runId: "edit-last", replacementUser: { text: "改成等待确认，不寄送" } });
  await closeConversationDatabases();
  store = new ConversationTranscriptStore(root);
  active = await buildModelContext({ store, conversationId: id, retainTokens: 1, runReader: reader });
  expect(JSON.stringify(active)).not.toContain("撤销目标");
  expect(active.messages.at(-1)?.content).toBe("改成等待确认，不寄送");
  const harness = materializeHarnessStartTranscript({ messages: active.messages, runId: "resume", kind: "recovery",
    initialState: { todoItems: active.todoItems ?? [], continuity: active.continuity, uncertainEffects: active.uncertainEffects } });
  expect(harness.at(-1)?.content).toContain("有效目标：核对报告");
  expect(harness.at(-1)?.content).toContain('authorization="none"');
  expect((await search("晨星精确阈值")).hits).toHaveLength(1);
}, 60_000);
