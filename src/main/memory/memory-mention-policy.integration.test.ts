import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { withConversationDatabase } from "../../test-utils/conversation-storage";
import { confirmDesktopMemoryMentions, prepareMemoryMentions, stageMemoryMentions } from "./memory-mention-policy";
import type { PreparedMemoryMentionFact } from "./memory-mention-types";

const roots: string[] = [];
const FACT = "我们去年十月住过海边那家蓝灯旅馆";
const PEER = `peer:${"a".repeat(64)}`;
const OTHER = `peer:${"b".repeat(64)}`;
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-mention-")); roots.push(root);
  const store = new ConversationTranscriptStore(root);
  const journal = new ConversationJournalService(store);
  await journal.appendUser("source", { id: "source-user", turnId: "source-turn", revision: 1, text: FACT, at: 1000 });
  const candidates = [{ text: FACT, sources: [{ conversationId: "source", messageId: "source-user" }], kind: "fact" as const }];
  const prepare = (scope = "owner", requested = false) => prepareMemoryMentions(root, { recipientScope: scope, facts: candidates, requested });
  let sequence = 0;
  async function reply(text: string, scope = "owner", facts?: PreparedMemoryMentionFact[], options: { internal?: boolean; tool?: boolean } = {}) {
    const n = ++sequence, conversationId = "reply", runId = `run-${n}`, turnId = `answer-${n}`;
    await journal.appendUser(conversationId, { id: `user-${n}`, turnId: `user-${n}`, revision: 1, text: "说说刚才的事", at: 2000 + n });
    const sink = journal.createRunSink({ conversationId, runId, assistantTurnId: turnId });
    const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: text,
      ...(options.internal ? { visibility: "internal" as const } : {}),
      ...(options.tool ? { toolCalls: [{ id: "tool", name: "read_file", arguments: "{}" }] } : {}) } });
    if (scope !== "owner") await journal.appendPresentationNext(conversationId, assistantEntryId, `scope-${n}`, {
      channelSource: { channel: "wechat", chatType: "private", recipientScope: scope }, content: text,
    });
    await stageMemoryMentions(root, { conversationId, assistantEntryId, recipientScope: scope, facts: facts ?? (await prepare(scope)).facts });
    return { conversationId, assistantEntryId, turnId, runId };
  }
  const confirm = (turn: Awaited<ReturnType<typeof reply>>) => confirmDesktopMemoryMentions(root, turn.conversationId, turn.assistantEntryId);
  const receipt = (turn: Awaited<ReturnType<typeof reply>>, status: "delivered" | "failed", revision = 1, errorCode?: string) =>
    journal.appendDeliveryReceipt(turn.conversationId, { assistantTurnId: turn.turnId, channel: "wechat", status, revision, errorCode, runId: turn.runId });
  return { root, store, journal, candidates, prepare, reply, confirm, receipt };
}
afterEach(async () => { await closeConversationDatabases(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe("persistent delivered factual mentions", () => {
  it("does not confuse retrieval or generated/staged text with a final visible reply; survives worker restart", async () => {
    const f = await fixture();
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    const turn = await f.reply(FACT);
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    await f.confirm(turn);
    expect((await f.prepare()).facts[0].disposition).toBe("background");
    await closeConversationDatabases();
    expect((await f.prepare()).facts[0].disposition).toBe("background");
    expect((await f.prepare("owner", true)).facts[0].disposition).toBe("requested");
  });
  it("requires the actual final presentation text, never model intent, tool output or internal text", async () => {
    const f = await fixture();
    await f.confirm(await f.reply("想起海边那次了"));
    await f.confirm(await f.reply(FACT, "owner", undefined, { internal: true }));
    await f.confirm(await f.reply(FACT, "owner", undefined, { tool: true }));
    const turn = await f.reply(FACT);
    await f.journal.appendPresentationNext(turn.conversationId, turn.assistantEntryId, "edited-before-visible", { content: "现在聊眼前这件事" });
    await f.confirm(turn);
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
  });
  it("only a complete channel receipt counts, including a retry after restart; recipients never share cooldown", async () => {
    const f = await fixture();
    const turn = await f.reply(FACT, PEER);
    await f.confirm(turn); // desktop cannot bless a channel generation
    await f.receipt(turn, "failed", 1, "DELIVERY_UNCONFIRMED");
    expect((await f.prepare(PEER)).facts[0].disposition).toBe("allowed");
    await closeConversationDatabases();
    await f.receipt(turn, "delivered", 2);
    expect((await f.prepare(PEER)).facts[0].disposition).toBe("background");
    expect((await f.prepare(OTHER)).facts[0].disposition).toBe("allowed");
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    await f.receipt(turn, "failed", 3, "PARTIAL_DELIVERY");
    expect((await f.prepare(PEER)).facts[0].disposition).toBe("allowed");
  });
  it("counts a typed fact only with its trailing validity restriction, never its first sentence alone", async () => {
    const f = await fixture();
    const first = "我每周五会去蓝灯旅馆旁边吃晚饭。";
    const complete = `${first}这个安排只在去年寄住海边期间有效，现在已经取消。`;
    await f.journal.appendUser("qualified-source", { id: "qualified", turnId: "qualified-turn", text: complete, at: 3000 });
    const prepare = () => prepareMemoryMentions(f.root, { recipientScope: "owner", facts: [{ text: complete, kind: "fact",
      sources: [{ conversationId: "qualified-source", messageId: "qualified" }] }] });
    const initial = await prepare();
    expect(initial.facts).toHaveLength(1);
    expect(initial.facts[0].text).toBe(complete);
    await f.confirm(await f.reply(first, "owner", initial.facts));
    await closeConversationDatabases();
    expect((await prepare()).facts[0].disposition).toBe("allowed");
    const whole = await prepare();
    await f.confirm(await f.reply(`你当时完整说的是：“${complete}”`, "owner", whole.facts));
    expect((await prepare()).facts[0].disposition).toBe("background");
  });
  it("expires by recent completed reply turns and does not refresh when the same commit is retried", async () => {
    const f = await fixture();
    const original = await f.reply(FACT); await f.confirm(original);
    for (let i = 0; i < 3; i++) await f.confirm(await f.reply(`新的话题${i}`, "owner", []));
    await f.confirm(original);
    expect((await f.prepare()).facts[0].disposition).toBe("background");
    await f.confirm(await f.reply("已经说起另一件事", "owner", []));
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
  });
  it("invalidates a source revision even when its first 4000 characters remain identical", async () => {
    const f = await fixture();
    const prefix = `${FACT}${"x".repeat(4001)}`;
    withConversationDatabase(f.root, db => db.prepare("UPDATE transcript_entries SET entry_json=json_set(entry_json,'$.payload.text',?) WHERE conversation_id='source'").run(`${prefix}旧细节`));
    const original = await f.reply(FACT); await f.confirm(original);
    withConversationDatabase(f.root, db => db.prepare("UPDATE transcript_entries SET entry_json=json_set(entry_json,'$.revision',2,'$.payload.text',?) WHERE conversation_id='source'").run(`${prefix}更正`));
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    await f.confirm(original); // late retry must not validate old prepared provenance
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
  });
  it("deletes source-dependent derivatives and rejects late commits after source removal", async () => {
    const f = await fixture();
    const turn = await f.reply(FACT); await f.confirm(turn);
    await f.store.deleteConversation("source");
    await f.confirm(turn);
    expect((await f.prepare()).facts).toEqual([]);
    withConversationDatabase(f.root, db => expect(db.prepare("SELECT staged_facts_json,confirmed_facts_json FROM memory_mention_turns").get())
      .toMatchObject({ staged_facts_json: "[]", confirmed_facts_json: "[]" }));
  });
  it("rejects cancelled partial replies and late delivery after a source rewind", async () => {
    const f = await fixture();
    const cancelled = await f.reply(FACT);
    await f.store.append(cancelled.conversationId, { id: "cancel", kind: "interruption", at: 3000, runId: cancelled.runId,
      payload: { reason: "user_cancel" } });
    await f.confirm(cancelled);
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    const pending = await f.reply(FACT, PEER);
    await f.store.append("source", { id: "edited", kind: "turn_rewind", at: 4000, turnId: "source-turn", revision: 2,
      payload: { anchorUserTurnId: "source-turn", disposition: "replace_user", reason: "edit", replacementUser: { text: "是另外一家旅馆，我刚刚说错了" } } });
    await f.receipt(pending, "delivered");
    expect((await f.prepare(PEER)).facts).toEqual([]);
  });
  it("invalidates visible body changes without interpreting paraphrases or backfilling old messages", async () => {
    const f = await fixture();
    const turn = await f.reply(FACT); await f.confirm(turn);
    await f.journal.appendPresentationNext(turn.conversationId, turn.assistantEntryId, "later-body-edit", { content: "我把刚才的话改一下" });
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    await f.store.append("old", { id: "old-assistant", kind: "assistant", at: 1, payload: { role: "assistant", content: FACT } });
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
  });
  it("does not resurrect an older cooldown when an unrelated candidate source is removed from later visible turns", async () => {
    const f = await fixture();
    await f.confirm(await f.reply(FACT));
    const otherText = "另一趟旅行已经预订了松树林旁的营地";
    await f.journal.appendUser("other-source", { id: "other", turnId: "other", text: otherText, at: 3000 });
    const other = await prepareMemoryMentions(f.root, { recipientScope: "owner", facts: [{ text: otherText,
      sources: [{ conversationId: "other-source", messageId: "other" }], kind: "fact" }] });
    for (let i = 0; i < 4; i++) await f.confirm(await f.reply(`新的话题${i}`, "owner", other.facts));
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
    await f.store.deleteConversation("other-source");
    expect((await f.prepare()).facts[0].disposition).toBe("allowed");
  });
  it("does not count nicknames or expression candidates, and leaves unknown sources unrestricted", async () => {
    const f = await fixture();
    const input = { recipientScope: "owner", facts: [
      { ...f.candidates[0], text: "小笨蛋♪" },
      { ...f.candidates[0], text: "亲爱的，我今晚只想悄悄靠在你身边♪", kind: "expression" as const },
      { ...f.candidates[0], sources: [{ conversationId: "missing", messageId: "missing" }] },
    ] };
    expect((await prepareMemoryMentions(f.root, input)).facts).toEqual([]);
  });
});
