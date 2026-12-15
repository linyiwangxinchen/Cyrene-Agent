import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RelationshipLogStore } from "./relationship-log-core";
import { createCompanionSourceAuthority } from "./companion-source-authority";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { createDailyRecaps } from "./daily-recap";
import type { CompanionSourceAuthority, CompanionSourceRef } from "../../shared/companion-sources";

describe("CTA-backed companion learning", () => {
  let root: string;
  let file: string;
  let store: RelationshipLogStore;
  let authority: CompanionSourceAuthority;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-learning-authority-"));
    file = path.join(root, "relationship-log.json");
    authority = createCompanionSourceAuthority(root);
    store = new RelationshipLogStore(file, { sourceAuthority: authority });
  });
  afterEach(async () => {
    await getConversationDatabase(root).close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const db = () => getConversationDatabase(root);
  async function user(id = "one", text = "以后回复详细一点", conversationId = "first") {
    await db().call("transcript.append", conversationId, { id: `entry-${id}`, kind: "user", turnId: id, revision: 1, at: Date.now(), payload: { text } });
    return { conversationId, userTurnId: id, userEntryId: `entry-${id}`, userRevision: 1 };
  }
  async function accept(id = "one", text = "以后回复详细一点", conversationId = "first") {
    const source = await user(id, text, conversationId);
    await store.recordAcceptedCompanionFeedback({ ...source, text, speechScope: "owner", channel: "desktop" });
    return source;
  }
  async function edit(source: CompanionSourceRef) {
    await db().call("transcript.append", source.conversationId, { id: `edit-${source.userTurnId}`, kind: "turn_rewind", turnId: source.userTurnId, revision: 2,
      at: Date.now(), payload: { anchorUserTurnId: source.userTurnId, disposition: "replace_user", reason: "edit", replacementUser: { text: "新的普通问题" } } });
  }
  function derived<T>(action: (database: DatabaseSync) => T): T {
    const database = new DatabaseSync(file.replace(/json$/, "sqlite"));
    try { return action(database); } finally { database.close(); }
  }
  const raw = () => JSON.parse(derived(database => database.prepare("SELECT body FROM companion_state").get()!.body) as string);
  const context = (conversationId = "first") => store.buildContext(conversationId, true, "继续聊", true);

  it("filters outside expression examples with the current recipient's verified preferences", async () => {
    const source = await accept("less", "以后少问我问题");
    const style = (text = "", id = "first", scope = "owner") =>
      store.getVerifiedExpressionPolicy(id, text, scope, { mode: "chat" });
    expect((await style()).preferences).toEqual({ questions: "less" });
    expect((await style()).style.join("")).toContain("少用问句");
    expect((await style("这次多问我一点")).preferences).toEqual({ questions: "more" });
    expect((await style()).preferences).toEqual({ questions: "less" });
    expect((await style("", "second")).preferences).toEqual({});
    expect((await style("", "first", "peer:" + "a".repeat(64))).preferences).toEqual({});
    await edit(source);
    expect((await style()).preferences).toEqual({});
    expect((await style()).allowFeedback).toBe(true);
    await store.updatePreferences({ learnConversationStyle:false });
    expect((await style()).allowFeedback).toBe(false);
    expect((await style("这次少问我问题")).preferences).toEqual({ questions: "less" });
  });

  it("returns only exact typed expression sources in the supplied identity scopes", async () => {
    await store.updatePreferences({ learnPrivateExpressions: true });
    const preference = await accept("preference", "以后微信里倾诉时回复短一点", "owner-preference");
    const peer = `peer:${"a".repeat(64)}`;
    const expression = await user("expression", "以后把加班叫作星光夜航", "peer-expression");
    await store.recordAcceptedCompanionFeedback({ ...expression, text: "以后把加班叫作星光夜航", speechScope: peer, channel: "wechat" });
    const fact = await user("fact", "我去年搬到了杭州", "ordinary-fact");
    await store.recordTurn({ conversationId: fact.conversationId, companionTurnId: fact.userTurnId, speechScope: "owner",
      userText: "我去年搬到了杭州", assistantText: "知道了", cyreneFeeling: "平静", channel: "desktop",
      companionFeedback: { text: "我去年搬到了杭州", userTurnId: fact.userTurnId, revision: store.getControls().learningRevision,
        source: { userEntryId: fact.userEntryId, userRevision: 1 } } });
    await store.recordTaskObservation({ ...fact, workspaceKey: "project", task: "read-document", method: "read-direct", outcome: "worked", revision: store.getTaskLearningRevision()! });
    const ownerKey = JSON.stringify([preference.conversationId, preference.userEntryId]);
    const peerKey = JSON.stringify([expression.conversationId, expression.userEntryId]);
    expect(await store.expressionSourceKeys(["owner"])).toEqual(new Set([ownerKey]));
    expect(await store.expressionSourceKeys([peer])).toEqual(new Set([peerKey]));
    expect(await store.expressionSourceKeys([peer, "owner"])).toEqual(new Set([ownerKey, peerKey]));
    expect(await store.expressionSourceKeys([peer])).not.toContain(ownerKey); // Removing the identity link takes effect immediately.
    expect(await store.expressionSourceKeys([])).toEqual(new Set());
  });

  it("reads expression source withdrawal without cleanup writes and keeps unavailable sources unclassified", async () => {
    const source = await accept("expression-only", "以后多撒娇一点", "source-expression");
    const before = raw();
    await edit(source);
    expect(await store.expressionSourceKeys(["owner"])).toEqual(new Set());
    expect(raw()).toEqual(before); // This exclusion query must not mutate the learning store.
    await db().close();
    store = new RelationshipLogStore(file, { sourceAuthority: createCompanionSourceAuthority(root) });
    expect(await store.expressionSourceKeys(["owner"])).toEqual(new Set());
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany: async () => { throw new Error("fixture unavailable"); } } });
    expect(await store.expressionSourceKeys(["owner"])).toEqual(new Set());
    expect(raw()).toEqual(before);
  });

  it("withdraws a conditioned preference after its CTA source is edited, preserving an independent condition", async () => {
    await accept("celebrating", "以后微信里庆祝时回复短一点");
    const first = await accept("venting", "以后微信里倾诉时回复短一点");
    const read = (text: string) => store.buildContext("first", true, text, true, false, "owner", undefined, { mode: "chat", channel: "wechat" });
    expect(await read("我想倾诉一下")).toContain("日常接话短一点");
    await edit(first);
    await db().close();
    store = new RelationshipLogStore(file, { sourceAuthority: createCompanionSourceAuthority(root) });
    expect(await read("我想倾诉一下")).not.toContain("日常接话短一点");
    expect(await read("我在庆祝")).toContain("日常接话短一点");
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ situation: "celebrating" }]);
    expect(raw().companionPreferenceEvidence.shared.some((item: any) => item.situation === "venting")).toBe(false);
  });

  it("checks original, edited, withdrawn, missing and deleted sources together without requiring an assistant reply", async () => {
    const original = await user();
    const session = await db().call<{ id: string }>("chats.createSession", { mode: "chat" });
    const deleted = await user("deleted", "普通消息", session.id);
    await db().call("chats.deleteSession", session.id);
    expect(await authority.checkMany([original, deleted, { conversationId: "missing", userTurnId: "u" }]))
      .toEqual([{ state: "active", userEntryId: original.userEntryId, userRevision: 1 }, { state: "retracted" }, { state: "unknown" }]);
    await edit(original);
    const replacement = { ...original, userEntryId: "edit-one", userRevision: 2 };
    expect(await authority.checkMany([original, { conversationId: "first", userTurnId: "one" }, replacement]))
      .toEqual([{ state: "retracted" }, { state: "retracted" }, { state: "active", userEntryId: "edit-one", userRevision: 2 }]);
    await db().call("transcript.append", "first", { id: "withdraw", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "one", reason: "pending_withdrawn" } });
    expect(await authority.checkMany([replacement])).toEqual([{ state: "retracted" }]);
  });

  it.each(["edit", "delete"])("blocks %s recall despite cleanup failure and retries after restart", async mode => {
    const session = await db().call<{ id: string }>("chats.createSession", { mode: "chat" });
    const source = await accept("one", "以后回复详细一点", session.id);
    await store.updatePreferences({ learnPrivateExpressions: true });
    expect(await context("next-chat")).toContain("解释充分一些");
    derived(database => database.exec("CREATE TRIGGER deny_cleanup BEFORE UPDATE ON companion_state BEGIN SELECT RAISE(ABORT,'fixture cleanup failed'); END"));
    if (mode === "edit") await edit(source);
    else await db().call("chats.deleteSession", session.id);
    expect(await context("next-chat")).not.toContain("解释充分一些");
    expect(raw().companionPreferenceEvidence.shared).toHaveLength(1);
    expect((await store.snapshot()).revision).toBe(store.getControls().revision);
    await store.recordAcceptedCompanionFeedback({ ...source, speechScope: "owner", channel: "desktop", text: "以后多用昵称" });
    expect(raw().companionFeedback).toHaveLength(1);
    derived(database => database.exec("DROP TRIGGER deny_cleanup"));
    await db().close();
    store = new RelationshipLogStore(file, { sourceAuthority: createCompanionSourceAuthority(root) });
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    expect(raw().companionPreferenceEvidence.shared).toEqual([]);
    expect(raw().companionFeedback).toEqual([]);
  });

  it("keeps unknown legacy evidence intact but resolves untouched legacy turns, using one batch for a read", async () => {
    const legacy = new RelationshipLogStore(file);
    for (const [id, conversationId] of [["known", "first"], ["unknown", "legacy-missing"]]) {
      await legacy.recordTurn({ conversationId, userText: "以后回复详细一点", assistantText: "好", channel: "desktop", cyreneFeeling: "平静",
        companionFeedback: { text: "以后回复详细一点", userTurnId: id, revision: legacy.getControls().learningRevision } });
    }
    await user("known");
    const checkMany = vi.fn((sources: readonly CompanionSourceRef[]) => authority.checkMany(sources));
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany } });
    const snapshot = await store.snapshot();
    expect(checkMany).toHaveBeenCalledTimes(1);
    expect(snapshot.learningSourceStatus).toBe("unknown");
    expect(snapshot.learnedPreferences).toMatchObject([{ conversationId: "first" }]);
    expect(raw().companionPreferenceEvidence.local).toHaveLength(2);
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany: async () => { throw new Error("fixture unavailable"); } } });
    expect((await store.snapshot()).learningSourceStatus).toBe("unavailable");
    expect(await context()).not.toContain("解释充分一些");
    expect(raw().companionPreferenceEvidence.local).toHaveLength(2);
  });

  it("rejects a late accepted preference and task observation after their source was edited", async () => {
    const source = await user();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const checking = new Promise<void>(resolve => { entered = resolve; });
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany: async sources => { entered(); await gate; return authority.checkMany(sources); } } });
    const late = store.recordAcceptedCompanionFeedback({ ...source, speechScope: "owner", channel: "desktop", text: "以后回复详细一点" });
    const task = store.recordTaskObservation({ ...source, workspaceKey: "project", task: "read-document", method: "read-direct", outcome: "worked", revision: store.getTaskLearningRevision()! });
    const turn = store.recordTurn({ conversationId: source.conversationId, companionTurnId: source.userTurnId,
      userText: "以后回复详细一点", assistantText: "迟到回复", cyreneFeeling: "平静", channel: "desktop", speechScope: "owner",
      companionFeedback: { text: "以后回复详细一点", userTurnId: source.userTurnId, revision: store.getControls().learningRevision,
        source: { userEntryId: source.userEntryId!, userRevision: 1 } } });
    await checking;
    await edit(source);
    release();
    await Promise.all([late, task, turn]);
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    expect(raw().taskObservations).toEqual([]);
    expect(raw().entries).toEqual([]);
  });

  it("does not recreate forgotten learning when an accepted source check completes after clear_history", async () => {
    const source = await user();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const checkMany = vi.fn(async (sources: readonly CompanionSourceRef[]) => { await gate; return authority.checkMany(sources); });
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany } });
    const late = store.recordAcceptedCompanionFeedback({ ...source, speechScope: "owner", channel: "desktop", text: "以后回复详细一点" });
    await vi.waitFor(() => expect(checkMany).toHaveBeenCalled());
    await store.command({ type: "clear_history", expectedRevision: store.getControls().revision });
    release();
    await late;
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    expect(raw().companionFeedback).toEqual([]);
    expect(raw().entries).toEqual([]);
  });

  it("honors same-owner and explicitly linked expression scopes without changing settings", async () => {
    await accept();
    expect(await context()).toContain("解释充分一些");
    expect(await context("next-chat")).not.toContain("解释充分一些");
    const peer = "peer:wechat";
    const linked = (expression: string[]) => store.buildContext("wechat-chat", true, "继续", true, false, peer, undefined,
      { mode: "chat", channel: "wechat" }, { expression, addressing: [peer], relationship: [peer] });
    expect(await linked([peer, "owner"])).toContain("解释充分一些");
    expect(await linked([peer])).not.toContain("解释充分一些");
    expect((await store.snapshot()).relationship.learnPrivateExpressions).toBeFalsy();
    await store.updatePreferences({ learnPrivateExpressions: true });
    expect(await context("next-chat")).toContain("解释充分一些");
    await store.updatePreferences({ learnConversationStyle: false });
    expect(await context()).not.toContain("解释充分一些");
    expect(await linked([peer, "owner"])).not.toContain("解释充分一些");
    expect((await store.snapshot()).preferenceStates).toMatchObject([{ status: "paused" }]);
  });

  it("excludes retracted task evidence from verified lessons and preserves the remaining pending run", async () => {
    const sources = await Promise.all([user("one"), user("two", "普通消息", "second")]);
    for (const source of sources) await store.recordTaskObservation({ ...source, workspaceKey: "project", task: "read-document", method: "read-direct", outcome: "worked", revision: store.getTaskLearningRevision()! });
    expect(await store.getVerifiedTaskLessons("project", "read-document")).toMatchObject([{ confirmations: 2 }]);
    expect(store.getTaskLessons("project", "read-document")).toEqual([]);
    await db().call("transcript.append", "first", { id: "withdraw-task", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "one", reason: "pending_withdrawn" } });
    expect(await store.getVerifiedTaskLessons("project", "read-document")).toEqual([]);
    expect((await store.snapshot()).taskLearningStates).toMatchObject([{ status: "pending", confirmations: 1 }]);
  });

  it("stops recalled private wording and expression corrections when their sources are retracted", async () => {
    await store.updatePreferences({ learnPrivateExpressions: true });
    await accept("alias", "以后把加班叫作星光夜航", "alias-chat");
    const reply = () => store.buildContext("next-chat", true, "今天要加班", true, false);
    expect(await reply()).toContain("星光夜航");
    await accept("block", "以后不要说星光夜航", "block-chat");
    expect(await store.getVerifiedBlockedExpressions("next-chat", "")).toContain("星光夜航");
    await db().call("transcript.append", "block-chat", { id: "withdraw-block", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "block", reason: "pending_withdrawn" } });
    expect(await store.getVerifiedBlockedExpressions("next-chat", "")).not.toContain("星光夜航");
    await db().call("transcript.append", "alias-chat", { id: "withdraw-alias", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "alias", reason: "pending_withdrawn" } });
    expect(await reply()).not.toContain("星光夜航");
  });

  it.each(["before", "during"])("blocks a daily recap whose source is revoked %s generation even when cleanup fails", async phase => {
    const source = await user("recap", "原始聊天中的专属资料", "recap-source");
    await store.recordTurn({ conversationId: source.conversationId, companionTurnId: source.userTurnId, speechScope: "owner",
      userText: "原始聊天中的专属资料", assistantText: "原始回应", cyreneFeeling: "平静", channel: "desktop" });
    let release!: (text: string) => void;
    const write = vi.fn(() => new Promise<string>(resolve => { release = resolve; }));
    const recap = createDailyRecaps({ material: () => store.getVerifiedDailyRecapMaterial(), save: entry => store.saveDailyRecap(entry),
      worldDiary: () => [], expressions: () => [], timezone: () => "UTC", configured: () => true, write, now: () => Date.now() + 86400000 });
    expect(JSON.stringify(await recap.list())).toContain("专属资料");
    derived(database => database.exec("CREATE TRIGGER deny_recap_cleanup BEFORE UPDATE ON companion_state BEGIN SELECT RAISE(ABORT,'fixture cleanup failed'); END"));
    let pending: Promise<void> | undefined;
    if (phase === "during") {
      pending = recap.tick();
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    }
    try { await edit(source); } finally { release?.("含有已撤回资料的迟到回顾"); }
    if (pending) await pending; else await recap.tick();
    expect(write).toHaveBeenCalledTimes(phase === "during" ? 1 : 0);
    expect(await recap.list()).toEqual([]);
    expect(raw().dailyRecaps ?? []).toEqual([]);
    expect(raw().entries).toHaveLength(1); // Physical cleanup failed, but both model and display reads are blocked.
    await store.saveDailyRecap({ date: "2026-12-02", digest: "late", attemptedAt: Date.now(), text: "late",
      turns: [{ id: "old", conversationId: source.conversationId, turnId: source.userTurnId, userEntryId: source.userEntryId, userRevision: 1 }],
      expressionIds: [], privateWords: [], factHashes: [] });
    expect(raw().dailyRecaps ?? []).toEqual([]);
  });
});
