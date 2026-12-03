import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RelationshipLogStore } from "./relationship-log-core";
import type { CompanionReference } from "../../shared/companion-references";
import { isCompanionReferenceList } from "../../shared/companion-references";

describe("conditioned companionship preferences", () => {
  let root: string;
  let file: string;
  let store: RelationshipLogStore;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-situation-"));
    file = path.join(root, "relationship.json");
    store = new RelationshipLogStore(file);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const accept = (text: string, id: string) => store.recordAcceptedCompanionFeedback({
    text, conversationId: "chat", userTurnId: id, userEntryId: `entry-${id}`, userRevision: 1,
    speechScope: "owner", channel: "desktop",
  });
  const context = (text: string, channel = "wechat", mode: "chat" | "work" = "chat", references?: CompanionReference[]) =>
    store.buildContext("chat", true, mode === "chat" ? text : undefined, true, mode === "work", "owner", ref => references?.push(ref), { mode, channel, currentUserText: text });

  it("applies a situation/channel intersection only now and preserves the chosen partner identity", async () => {
    await store.updatePreferences({ relationshipMode: "partner", affection: true });
    await accept("以后回复详细一点", "general");
    await accept("以后微信里倾诉时回复短一点", "venting");
    await accept("以后工作时专心做事时少撒娇", "work");
    const refs: CompanionReference[] = [];
    const venting = await context("我想倾诉一下", "wechat", "chat", refs);
    expect(venting).toContain("日常接话短一点");
    expect(venting).not.toContain("解释充分一些");
    expect(refs).toMatchObject([{ kind: "preference", context: "wechat", situation: "venting" }]);
    expect(isCompanionReferenceList(refs)).toBe(true);
    expect(await context("我想倾诉一下", "desktop")).toContain("解释充分一些");
    expect(await context("嗯")).toContain("解释充分一些");
    expect(await context("继续")).not.toContain("日常接话短一点");
    const work = await context("我在忙正事", "desktop", "work");
    expect(work).toContain("你们已选择恋人");
    expect(work).toContain("少用固定开头");
    expect((await store.snapshot()).relationship).toMatchObject({ relationshipMode: "partner", affection: true });
    store = new RelationshipLogStore(file);
    expect(await context("我想倾诉一下")).toContain("日常接话短一点");
    expect(await context("我很难过")).toContain("解释充分一些");
  });

  it("lets a temporary current request override learned style without erasing it", async () => {
    await accept("以后回复短一点", "general");
    await accept("今天回复详细一点", "temporary");
    expect(await context("今天回复详细一点")).not.toContain("日常接话短一点");
    expect((await store.snapshot()).learnedPreferences).toHaveLength(1);
    expect(await context("继续")).toContain("日常接话短一点");
  });

  it("forgets only one condition, including legacy clients which cannot select new conditions", async () => {
    await accept("以后回复短一点", "general");
    await accept("以后倾诉时回复短一点", "venting");
    await accept("以后庆祝时回复短一点", "celebrating");
    await store.command({ type: "forget_learned_preference", expectedRevision: store.getControls().revision,
      conversationId: "chat", topic: "length", situation: "venting", context: "all" });
    expect((await store.snapshot()).learnedPreferences?.map(item => item.situation).sort()).toEqual(["celebrating", undefined]);
    await store.command({ type: "forget_learned_preference", expectedRevision: store.getControls().revision,
      conversationId: "chat", topic: "length" });
    store = new RelationshipLogStore(file);
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ situation: "celebrating" }]);
    expect(await context("我想倾诉一下")).not.toContain("日常接话短一点");
    expect(await context("我在庆祝")).toContain("日常接话短一点");
  });

  it("requires independent evidence within the same condition and withdraws compacted confirmation", async () => {
    const react = (text: string, id: string) => store.recordTurn({
      conversationId: "chat", speechScope: "owner", userText: text, assistantText: "好。", channel: "desktop", cyreneFeeling: "平静",
      companionFeedback: { text, userTurnId: id, revision: store.getControls().learningRevision },
    });
    await react("倾诉时回复短一点", "v1");
    await react("庆祝时回复短一点", "c1");
    expect((await store.snapshot()).learnedPreferences).toEqual([]);
    await react("倾诉时回复简短一点", "v2");
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ situation: "venting" }]);
    await react("庆祝时回复简短一点", "c2");
    store = new RelationshipLogStore(file);
    store.retainCompanionFeedbackTurns("chat", new Set(["v2", "c1", "c2"]));
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ situation: "celebrating" }]);
    expect(await context("我想倾诉一下")).not.toContain("日常接话短一点");
    expect(await context("我们在庆祝")).toContain("日常接话短一点");
  });

  it("migrates legacy context evidence without guessing a situation or broadening its channel", async () => {
    fs.writeFileSync(file, JSON.stringify({ companionFeedback: [{ entryId: "old", conversationId: "chat", userTurnId: "old",
      at: 1, topic: "length", context: "wechat", preference: "prefer", explicit: true }] }));
    expect((await store.snapshot()).learnedPreferences).toMatchObject([{ context: "wechat" }]);
    expect((await store.snapshot()).learnedPreferences?.[0].situation).toBeUndefined();
    expect(await context("继续", "wechat")).toContain("日常接话短一点");
    expect(await context("继续", "desktop")).not.toContain("日常接话短一点");
  });

  it("rejects an unknown stored condition instead of silently treating it as global", async () => {
    const invalid = JSON.stringify({ companionFeedback: [{ entryId: "old", conversationId: "chat", userTurnId: "old",
      at: 1, topic: "length", situation: "invented", preference: "prefer", explicit: true }] });
    fs.writeFileSync(file, invalid);
    await expect(store.snapshot()).rejects.toThrow("关系记录格式无效");
    expect(fs.readFileSync(file, "utf8")).toBe(invalid);
  });

  it("shares a conditioned preference only through the currently granted expression scope", async () => {
    await accept("以后微信里倾诉时回复短一点", "owner");
    const peer = "peer:one";
    const read = (shared = false) => store.buildContext("other", true, "我想倾诉一下", true, false, peer, undefined,
      { mode: "chat", channel: "wechat" }, { relationship: [peer], addressing: [peer], expression: shared ? [peer, "owner"] : [peer] });
    expect(await read()).not.toContain("日常接话短一点");
    expect(await read(true)).toContain("日常接话短一点");
    expect(await read()).not.toContain("日常接话短一点");
    await store.forgetConversation("chat");
    expect(await read(true)).not.toContain("日常接话短一点");
  });
});
