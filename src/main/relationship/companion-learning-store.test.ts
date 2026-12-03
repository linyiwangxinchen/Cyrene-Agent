import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RelationshipLogStore } from "./relationship-log-core";

describe("learning how to reply in a private chat", () => {
  let directory: string;
  let file: string;
  let store: RelationshipLogStore;
  let sequence: number;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-style-"));
    file = path.join(directory, "relationship-log.json");
    store = new RelationshipLogStore(file);
    sequence = 0;
  });
  afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

  function turn(text: string, userTurnId: string, options: { revision?: number; privateContext?: boolean; conversationId?: string } = {}) {
    return store.recordTurn({
      userText: "聊天记录里的内容", assistantText: "好。", cyreneFeeling: "平静", channel: "desktop",
      conversationId: options.conversationId ?? "private-one", privateContext: options.privateContext,
      runId: `run-${++sequence}`,
      companionFeedback: { text, userTurnId, revision: options.revision ?? store.getControls().learningRevision },
    });
  }

  const lesson = "【这段私聊的表达习惯】";
  const style = (id = "private-one", current = "嗯嗯") => store.buildContext(id, true, current, true);

  it("persists positive affection, withdraws its source, and never converts a one-off reaction into it", async () => {
    await turn("多撒娇一点", "one-off");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    await turn("以后你可以多主动撩我一点", "durable");
    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ topic: "flourishes", direction: "more", intensity: "gentle" }]);
    expect(await style()).toContain("对方喜欢你撒娇、俏皮和主动亲近");
    expect(await style()).not.toContain("少用固定开头");
    store.retainCompanionFeedbackTurns("private-one", new Set(["one-off"]));
    expect((await new RelationshipLogStore(file).snapshot()).learnedPreferences).toEqual([]);
  });

  it("applies scene-specific choices across chats only when sharing is enabled and forgets one scene independently", async () => {
    const current = (mode: "chat" | "work", channel: string, id = "private-one") => store.buildContext(id, true, "继续", true, mode === "work", "owner", undefined, { mode, channel });
    store.recordAcceptedCompanionFeedback({ conversationId: "private-one", userTurnId: "scenes", userEntryId: "scenes:r1", userRevision: 1, speechScope: "owner", channel: "desktop", text: "以后工作时回答详细一点，微信里回复简短一点" });
    expect(await current("work", "desktop")).toContain("解释充分一些");
    expect(await current("work", "desktop")).not.toContain("日常接话短一点");
    expect(await current("chat", "wechat")).toContain("日常接话短一点");
    expect(await current("chat", "desktop")).not.toContain(lesson);
    expect(await current("work", "desktop", "other")).not.toContain("解释充分一些");
    await store.updatePreferences({ learnPrivateExpressions: true });
    store = new RelationshipLogStore(file);
    expect(await current("work", "desktop", "other")).toContain("解释充分一些");
    const before = await store.snapshot();
    await store.command({ type: "forget_learned_preference", expectedRevision: before.revision, conversationId: "private-one", topic: "length", context: "wechat" });
    expect(await current("chat", "wechat")).not.toContain("日常接话短一点");
    expect(await current("work", "desktop")).toContain("解释充分一些");
  });

  it("prefers a channel-specific setting over a general one without losing either source", async () => {
    await turn("以后回复详细一点", "general");
    await turn("以后微信里回复短一点", "channel");
    const context = () => store.buildContext("private-one", true, "继续", true, false, "owner", undefined, { mode: "chat", channel: "wechat" });
    expect(await context()).toContain("日常接话短一点");
    expect(await context()).not.toContain("解释充分一些");
    store.retainCompanionFeedbackTurns("private-one", new Set(["general"]));
    expect(await context()).toContain("解释充分一些");
  });

  it("keeps identity read permissions separate and immediately stops shared reads when a link is withdrawn", async () => {
    await store.updatePreferences({ relationshipMode: "partner", affection: true, userLabel: "小月亮" });
    store.recordAcceptedCompanionFeedback({ conversationId: "desktop", userTurnId: "owner-style", userEntryId: "owner-style:r1", userRevision: 1, speechScope: "owner", channel: "desktop", text: "以后多撒娇一点" });
    const peer = "peer:trusted-one";
    const context = (scopes?: { relationship: string[]; addressing: string[]; expression: string[] }) => store.buildContext("wechat-chat", true, "你好", true, false, peer, undefined, { mode: "chat", channel: "wechat" }, scopes);
    const unlinked = await context();
    expect(unlinked).not.toContain("小月亮");
    expect(unlinked).not.toContain("你们已选择恋人");
    expect(unlinked).not.toContain("对方喜欢你撒娇");
    const expressionsOnly = await context({ relationship: [peer], addressing: [peer], expression: [peer, "owner"] });
    expect(expressionsOnly).toContain("对方喜欢你撒娇");
    expect(expressionsOnly).not.toContain("小月亮");
    expect(expressionsOnly).not.toContain("你们已选择恋人");
    const addressingOnly = await context({ relationship: [peer], addressing: [peer, "owner"], expression: [peer] });
    expect(addressingOnly).toContain("小月亮");
    expect(addressingOnly).not.toContain("你们已选择恋人");
    const relationshipOnly = await context({ relationship: [peer, "owner"], addressing: [peer], expression: [peer] });
    expect(relationshipOnly).toContain("你们已选择恋人");
    expect(relationshipOnly).not.toContain("小月亮");
    expect(await context()).not.toContain("对方喜欢你撒娇");
    await store.updatePreferences({ learnConversationStyle: false });
    expect(await context({ relationship: [peer], addressing: [peer], expression: [peer, "owner"] })).not.toContain("对方喜欢你撒娇");
  });

  it("lets the current Work preference override saved style without feeding work text to mood or desire", async () => {
    await turn("以后工作时回复短一点", "old-work");
    const context = await store.buildContext("private-one", true, undefined, true, true, "owner", undefined,
      { mode: "work", channel: "desktop", currentUserText: "以后工作时回答详细一点" });
    expect(context).not.toContain("日常接话短一点");
    expect(context).not.toContain("【本轮语气参考】");
  });

  it("requires two separate reactions and keeps the resulting preference after restart", async () => {
    await turn("回复短一点", "first");
    await turn("回复短一点", "first");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    expect(await style()).not.toContain(lesson);
    await turn("回复简短一点", "second");

    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ conversationId: "private-one", topic: "length" }]);
    expect(await style()).toContain("日常接话短一点");
    expect(await style("private-two")).not.toContain(lesson);
    expect(await store.buildContext("private-one")).not.toContain(lesson);
    expect(await store.buildContext("private-one", false, "嗯嗯", true)).toBe("");
    expect(await store.exportData()).not.toContain("回复短一点");
  });

  it("applies a durable request immediately and respects a later reversal", async () => {
    await turn("以后少问一点", "first");
    expect(await style()).toContain("少用问句收尾");
    expect(await style("private-one", "以后可以追问我")).not.toContain(lesson);
    await turn("以后可以追问我", "second");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("learns ordinary conversational corrections without turning one reaction into a permanent style", async () => {
    await turn("别加音符了", "first");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    await turn("这次别加音符", "temporary");
    await turn("她说，别加音符了", "reported");
    await turn("请润色这段文案：别加音符了", "editing");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    await turn("少加音符", "second");
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ topic: "flourishes" }]);

    store.recordAcceptedCompanionFeedback({ conversationId: "private-one", userTurnId: "questions", userEntryId: "questions:r1",
      userRevision: 1, speechScope: "owner", channel: "desktop", text: "以后别每句话都反问我" });
    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).learnedPreferences.map(item => item.topic).sort()).toEqual(["flourishes", "questions"]);
    store.retainCompanionFeedbackTurns("private-one", new Set(["first", "second"]));
    expect((await store.snapshot()).learnedPreferences.map(item => item.topic)).toEqual(["flourishes"]);
  });

  it("does not learn reduced character expression from a general request to avoid customer-service tone", async () => {
    await turn("别像客服一样说话", "first");
    await turn("以后别用机器人的语气回复", "second");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    expect(await style()).not.toContain("少用固定开头、抒情收尾和语气装饰");
  });

  it("stops learning while disabled, rejects stale completions and supports scoped deletion", async () => {
    await turn("以后少问一点", "first");
    await turn("以后回复短一点", "second", { conversationId: "private-two" });
    const oldRevision = store.getControls().learningRevision;
    await store.updatePreferences({ learnConversationStyle: false });
    await turn("以后回复短一点", "third");
    expect(await style()).not.toContain(lesson);
    await store.updatePreferences({ learnConversationStyle: true });
    await turn("以后回复短一点", "fourth", { revision: oldRevision });
    await turn("以后回复短一点", "group", { privateContext: false });
    expect(await style()).not.toContain("日常接话短一点");
    const { revision } = await store.snapshot();
    await store.command({ type: "forget_learned_preference", conversationId: "private-one", topic: "questions", expectedRevision: revision });
    expect(await style()).not.toContain(lesson);
    expect(await style("private-two")).toContain("日常接话短一点");
    await store.forgetConversation("private-two");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("removes evidence when its source turns are rewritten, deleted or reset", async () => {
    await turn("回复短一点", "first");
    await turn("回复简短一点", "second");
    store.retainCompanionFeedbackTurns("private-one", new Set(["first"]));
    expect(await style()).not.toContain(lesson);

    const source = await turn("以后少问一点", "third");
    const { revision } = await store.snapshot();
    await store.command({ type: "delete_record", expectedRevision: revision, id: source!.id });
    expect(await style()).not.toContain(lesson);

    await turn("以后少问一点", "fourth");
    const reset = await store.snapshot();
    await store.command({ type: "reset_relationship", expectedRevision: reset.revision });
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("remembers an accepted explicit revision across restart even without any model response", async () => {
    await store.updatePreferences({ learnPrivateExpressions: true });
    const accepted = { conversationId: "private-one", userTurnId: "instruction", userEntryId: "instruction:r1",
      userRevision: 1, speechScope: "owner", channel: "desktop" as const, text: "以后少问我问题" };
    store.recordAcceptedCompanionFeedback(accepted);
    const before = await store.snapshot();
    store.recordAcceptedCompanionFeedback(accepted);
    expect((await store.snapshot()).revision).toBe(before.revision);
    store = new RelationshipLogStore(file);
    expect(await store.buildContext("another-private", true, "嗯", true, false)).toContain("少用问句收尾");
    expect(await store.buildContext("private-one", true, "嗯", true, false, "peer:other")).not.toContain("少用问句收尾");
    store.retainCompanionFeedbackTurns("private-one", new Set());
    store.recordAcceptedCompanionFeedback({ ...accepted, userEntryId: "instruction:r2", userRevision: 2, text: "以后可以追问我" });
    expect((await new RelationshipLogStore(file).snapshot()).learnedPreferences).toEqual([]);
  });

  it("does not count repetition or temporary and reported preferences as confirmed lessons", async () => {
    await turn("回复短一点", "first");
    await turn("回复短一点！", "copied");
    await turn("我不是让你以后少问我问题", "denied");
    await turn("这次先听我说", "temporary");
    await turn("我同事说以后少问我问题", "reported");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("withdraws automatic standing corrections with their source and suppresses replay after forgetting", async () => {
    const accepted = { conversationId: "private-one", userTurnId: "instruction", userEntryId: "instruction:r1",
      userRevision: 1, speechScope: "owner", channel: "desktop" as const, text: "纠正：说慢一点" };
    store.recordAcceptedCompanionFeedback(accepted);
    expect(await style()).toContain("说慢一点");
    store.retainCompanionFeedbackTurns("private-one", new Set());
    expect(await style()).not.toContain("说慢一点");
    const next = { ...accepted, userEntryId: "instruction:r2", userRevision: 2, text: "以后少问我问题" };
    store.recordAcceptedCompanionFeedback(next);
    const saved = await store.snapshot();
    await store.command({ type: "forget_learned_preference", conversationId: "private-one", topic: "questions", expectedRevision: saved.revision });
    store = new RelationshipLogStore(file);
    store.recordAcceptedCompanionFeedback(next);
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("retains current and pending source evidence beyond 1000 unrelated observations and through restart", async () => {
    await turn("以后多撒娇一点", "durable-affection");
    await turn("回复短一点", "pending-length");
    store.recordAcceptedCompanionFeedback({ conversationId: "other-chat", userTurnId: "noise-seed", userEntryId: "noise-seed:r1",
      userRevision: 1, speechScope: "owner", channel: "desktop", text: "以后少问一点" });
    // Seed older persisted traffic, then cross the real audit limit through the public write path.
    const traffic = JSON.parse(await store.exportData());
    const noise = traffic.companionFeedback.at(-1);
    traffic.companionFeedback.push(...Array.from({ length: 997 }, (_, index) => ({ ...noise,
      entryId: `old-noise-${index}`, userTurnId: `old-noise-${index}`, userEntryId: `old-noise-${index}:r1` })));
    file = path.join(directory, "traffic.json"); fs.writeFileSync(file, JSON.stringify(traffic));
    store = new RelationshipLogStore(file);
    for (let i = 0; i < 4; i++) {
      store.recordAcceptedCompanionFeedback({ conversationId: "other-chat", userTurnId: `noise-${i}`, userEntryId: `noise-${i}:r1`,
        userRevision: 1, speechScope: "owner", channel: "desktop", text: "以后少问一点" });
    }
    store = new RelationshipLogStore(file);
    expect(await style()).toContain("对方喜欢你撒娇");
    expect(await style()).not.toContain("日常接话短一点");
    await turn("回复简短一点", "confirm-length");
    expect(await style()).toContain("日常接话短一点");
    const exported = JSON.parse(await store.exportData());
    expect(exported.companionFeedback).toHaveLength(1000);
    expect(exported.companionFeedback.some((row: any) => row.userTurnId === "durable-affection")).toBe(false);
    expect(exported.companionPreferenceEvidence.local.length).toBeLessThanOrEqual(6);
    expect(exported.companionPreferenceEvidence.shared.length).toBeLessThanOrEqual(6);
    store.retainCompanionFeedbackTurns("private-one", new Set(["durable-affection", "pending-length"]));
    store = new RelationshipLogStore(file);
    expect(await style()).toContain("对方喜欢你撒娇");
    expect(await style()).not.toContain("日常接话短一点");
    await store.forgetConversation("private-one");
    expect(await style()).not.toContain("对方喜欢你撒娇");
  });

  it("an explicit default replaces persisted evidence and is not undone by old audit records", async () => {
    await turn("以后回复短一点", "short");
    await turn("以后正常回复", "normal");
    store = new RelationshipLogStore(file);
    expect(await style()).not.toContain("日常接话短一点");
    await turn("回复短一点", "pending-again");
    store = new RelationshipLogStore(file);
    expect(await style()).not.toContain("日常接话短一点");
    await turn("回复简短一点", "confirmed-again");
    expect(await style()).toContain("日常接话短一点");
    const revision = store.getControls().learningRevision;
    const snapshot = await store.snapshot();
    await store.command({ type: "forget_learned_preference", expectedRevision: snapshot.revision, conversationId: "private-one", topic: "length" });
    await turn("以后回复短一点", "late-old-run", { revision });
    store = new RelationshipLogStore(file);
    expect(await style()).not.toContain("日常接话短一点");
    expect(JSON.parse(await store.exportData()).companionPreferenceEvidence).toEqual({ local: [], shared: [] });
  });

  it("withdraws compacted record sources and clears pending evidence without retaining raw history forever", async () => {
    const source = await turn("以后多撒娇一点", "affection");
    for (let i = 0; i < 12; i++) await turn("以后少问一点", `question-${i}`);
    const saved = await store.snapshot();
    await store.command({ type: "delete_record", expectedRevision: saved.revision, id: source!.id });
    store = new RelationshipLogStore(file);
    expect(await style()).not.toContain("对方喜欢你撒娇");
    const compacted = JSON.parse(await store.exportData()).companionPreferenceEvidence;
    expect(compacted.local).toHaveLength(1);
    expect(compacted.shared).toHaveLength(1);
    await turn("回复短一点", "pending");
    const beforeClear = await store.snapshot();
    await store.command({ type: "clear_history", expectedRevision: beforeClear.revision });
    store = new RelationshipLogStore(file);
    await turn("回复简短一点", "after-clear");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
  });

  it("migrates old feedback once while keeping bounded local and shared decisions separate", async () => {
    await store.updatePreferences({ learnPrivateExpressions: true });
    const accept = (conversationId: string, userTurnId: string, text: string) => store.recordAcceptedCompanionFeedback({
      conversationId, userTurnId, userEntryId: `${userTurnId}:r1`, userRevision: 1, speechScope: "owner", channel: "desktop", text,
    });
    accept("private-one", "more", "以后多撒娇一点");
    accept("private-two", "normal", "以后可以撒娇");
    const legacy = JSON.parse(await store.exportData()); delete legacy.companionPreferenceEvidence;
    const migrationFile = path.join(directory, "legacy.json"); fs.writeFileSync(migrationFile, JSON.stringify(legacy));
    store = new RelationshipLogStore(migrationFile);
    expect(await style()).not.toContain("对方喜欢你撒娇");
    await store.updatePreferences({ learnPrivateExpressions: false });
    expect(await style()).toContain("对方喜欢你撒娇");
    expect(await style("private-two")).not.toContain("对方喜欢你撒娇");
    await store.forgetConversation("private-one");
    store = new RelationshipLogStore(migrationFile);
    expect(await style()).not.toContain("对方喜欢你撒娇");
  });

  it("does not reinterpret pending evidence as a new confirmation after compacting an intervening correction", async () => {
    const first = await turn("回复短一点", "first-short");
    await turn("回复简短一点", "second-short");
    await turn("回复详细一点", "pending-long");
    await turn("回答简短一点", "pending-short-again");
    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ topic: "length", userTurnId: "second-short" }]);
    const saved = await store.snapshot();
    await store.command({ type: "delete_record", expectedRevision: saved.revision, id: first!.id });
    store = new RelationshipLogStore(file);
    expect(await style()).not.toContain("日常接话短一点");
    await turn("回答短一点", "new-confirmation");
    expect(await style()).toContain("日常接话短一点");
  });

  it("shows pending feedback separately and carries both confirming sources with the actual direction and scene", async () => {
    await turn("回复详细一点", "first");
    expect((await store.snapshot()).preferenceStates).toMatchObject([{ status: "pending", direction: "more" }]);
    await turn("回答详细一点", "second");
    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).preferenceStates).toMatchObject([{ status: "active", direction: "more",
      sources: [{ userTurnId: "first" }, { userTurnId: "second" }] }]);
    await turn("回复短一点", "pending-opposite");
    expect((await store.snapshot()).preferenceStates).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: "active", direction: "more" }), expect.objectContaining({ status: "pending", topic: "length" }),
    ]));
    await turn("以后微信里回复详细一点", "explicit-scene");
    const references: unknown[] = [];
    await store.buildContext("private-one", true, "继续", true, false, "owner", ref => references.push(ref), { mode: "chat", channel: "wechat" });
    expect(references).toMatchObject([{ kind: "preference", direction: "more", context: "wechat", sources: [{ conversationId: "private-one", userTurnId: "explicit-scene" }] }]);
    await turn("以后可以正常回复", "default");
    expect((await store.snapshot()).preferenceStates?.filter(item => !item.context || item.context === "all")).toEqual([]);
  });
});
