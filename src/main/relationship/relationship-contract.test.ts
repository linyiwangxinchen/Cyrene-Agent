import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RelationshipLogStore } from "./relationship-log-core";

describe("relationship contract and event bridge", () => {
  let root = "";
  afterEach(() => { if (root) fs.rmSync(root, { recursive: true, force: true }); });

  function makeStore() {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "relationship-contract-"));
    return new RelationshipLogStore(path.join(root, "relationship-log.json"));
  }

  it("keeps the selected relationship mode explicit and permission independent", async () => {
    const store = makeStore();
    const initial = await store.snapshot();
    const next = await store.command({
      type: "preferences",
      expectedRevision: initial.revision,
      patch: { relationshipMode: "partner", affection: true },
    });
    expect(next.relationship.relationshipMode).toBe("partner");
    expect(next.permissions).toEqual(initial.permissions);
    const partnerContext = await store.buildContext();
    expect(partnerContext).toContain("按对方选的伴侣式相处");
    expect(partnerContext).toContain("话题和语气合适时，可以自然表达亲近");
    expect(partnerContext).toContain("主动表达想念、撒娇");
    expect(partnerContext).toContain("私聊时可以顺着话题主动调情");
    expect(partnerContext).not.toContain("不自行发起调情");
    expect(partnerContext).toContain("切换 Work 不会把这段关系退回普通助手");
    expect(partnerContext).not.toMatch(/关系阶段|亲密度|羁绊进度|partner/);
    await store.updatePreferences({ desireInitiative: true, desireEnabled: true });
    await store.command({ type: "desire_set_value", value: 100, expectedRevision: (await store.snapshot()).revision });
    const chatContext = await store.buildContext("chat", true, "晚上好", false, false);
    expect(chatContext).toContain("私聊时可以顺着话题主动调情");
    expect(chatContext).toMatch(/性欲(?:很强|极强)/);
    const workContext = await store.buildContext("work", true, "帮我写代码", false, true);
    expect(workContext).toContain("主动表达想念、撒娇");
    expect(workContext).toContain("私聊时可以顺着话题主动调情");
    expect(workContext).not.toMatch(/不自行发起调情|性欲(?:很强|极强)|舍不得松开/);
    await store.updatePreferences({ affection: false });
    expect(await store.buildContext()).toContain("省去恋爱称呼和撒娇");
    expect(await store.buildContext()).not.toContain("主动表达想念、撒娇");
    await store.updatePreferences({ paused: true, affection: true });
    const pausedContext = await store.buildContext();
    expect(pausedContext).toContain("亲昵互动等对方恢复后再聊");
    expect(pausedContext).not.toContain("按对方选的伴侣式相处");
  });

  it.each([
    { desireEnabled: false, desireInitiative: false, proactive: true },
    { desireEnabled: true, desireInitiative: false, proactive: false },
    { desireEnabled: true, desireInitiative: true, proactive: true },
  ])("applies the flirting subsetting only while its desire module is enabled: %j", async ({ desireEnabled, desireInitiative, proactive }) => {
    const store = makeStore();
    await store.updatePreferences({ relationshipMode: "partner", affection: true, desireEnabled, desireInitiative });
    await store.command({ type: "desire_set_value", value: 100, expectedRevision: (await store.snapshot()).revision });
    const ordinary = await store.buildContext("chat", true, "睡不着", false, false);
    const invited = await store.buildContext("chat", true, "想你抱抱", false, false);
    const work = await store.buildContext("work", true, "只返回 JSON", false, true);
    for (const result of [ordinary, invited, work]) {
      expect(result).toContain("已选择恋人／伴侣关系");
      expect(result).toContain("主动表达想念、撒娇");
      expect(result.includes("私聊时可以顺着话题主动调情")).toBe(proactive);
      expect(result.includes("不自行发起调情")).toBe(!proactive);
    }
    if (desireEnabled && !desireInitiative) {
      expect(ordinary).toContain("更黏人");
      expect(invited).toContain("回应对方这次主动表达的亲近");
      expect(invited).toContain("舍不得松开");
    }
    if (!desireEnabled) expect(ordinary).not.toMatch(/主动调情已关闭|性欲(?:很强|极强)/);
    expect(work).not.toMatch(/性欲(?:很强|极强)|舍不得松开/);
    expect((await store.snapshot()).relationship).toMatchObject({ relationshipMode: "partner", desireEnabled, desireInitiative });
  });

  it("tracks a repair from acknowledgement through resolution", async () => {
    const store = makeStore();
    const initial = await store.snapshot();
    const created = await store.command({
      type: "repair",
      expectedRevision: initial.revision,
      note: "先回答问题，再询问感受",
      conversationId: "chat-1",
    });
    expect(created.repairCases?.[0]).toMatchObject({ status: "acknowledged", note: "先回答问题，再询问感受" });
    const caseId = created.repairCases?.[0]?.id;
    if (!caseId) throw new Error("repair id missing");
    const resolved = await store.command({
      type: "repair_status",
      expectedRevision: created.revision,
      id: caseId,
      status: "resolved",
      resolutionNote: "已经按约定调整",
    });
    expect(resolved.repairCases?.[0]).toMatchObject({ status: "resolved", resolutionNote: "已经按约定调整" });
    expect(await store.buildContext("chat-1")).not.toContain("【对方明确提出的调整】");
  });

  it("isolates a saved correction to its private conversation after reopening the store", async () => {
    const store = makeStore();
    const initial = await store.snapshot();
    const global = await store.command({
      type: "repair",
      expectedRevision: initial.revision,
      note: "请先回应我的问题",
    });
    await store.command({
      type: "repair",
      expectedRevision: global.revision,
      conversationId: "chat-1",
      note: "这个话题请别追问",
    });

    const restored = new RelationshipLogStore(path.join(root, "relationship-log.json"));
    const originalContext = await restored.buildContext("chat-1");
    expect(originalContext).toContain("这个话题请别追问");
    expect(originalContext).toContain("请先回应我的问题");
    const anotherContext = await restored.buildContext("chat-2");
    expect(anotherContext).not.toContain("这个话题请别追问");
    expect(anotherContext).toContain("请先回应我的问题");
    expect(await restored.buildContext()).not.toContain("这个话题请别追问");
    expect(await restored.buildContext("chat-1", false)).toBe("");
  });

  it("rejects an empty repair scope without saving a global correction", async () => {
    const store = makeStore();
    const { revision } = await store.snapshot();
    await expect(store.command({
      type: "repair", expectedRevision: revision, conversationId: "", note: "仅此会话使用",
    })).rejects.toThrow("修复约定的会话无效");
    expect((await store.snapshot()).repairCases).toEqual([]);
  });

  it("bridges explicit goal and milestone mentions into affect and bond events", async () => {
    const store = makeStore();
    const initial = await store.snapshot();
    const configured = await store.command({
      type: "preferences",
      expectedRevision: initial.revision,
      patch: { sharedGoals: ["一起完成小项目"], milestones: ["第一次发布"] },
    });
    const before = configured.affect;
    await store.recordTurn({
      userText: "我们一起完成小项目了，第一次发布也顺利完成！",
      assistantText: "记下这个共同的进展。",
      cyreneFeeling: "开心",
      channel: "desktop",
      conversationId: "chat-1",
    });
    const after = await store.snapshot();
    expect(after.bondProgress?.score).toBeGreaterThan(configured.bondProgress?.score ?? 0);
    expect(after.affect.valence).toBeGreaterThan(before.valence);
    expect(after.affect.warmth).toBeGreaterThan(before.warmth);
  });
});
