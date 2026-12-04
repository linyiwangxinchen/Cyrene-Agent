import { describe, expect, it } from "vitest";
import { addDesireSample, desireContext, desireSignal } from "./partner-desire";
import { createDefaultRelationshipState } from "../persona/persona-spec";
import type { DesireSample } from "../../shared/companion";

const relationship = { ...createDefaultRelationshipState(0), relationshipMode: "partner" as const, affection: true, desireEnabled: true, desireInitiative: true };

describe("伴侣当前亲密意图", () => {
  it.each([
    { value: 0, expected: "none" },
    { value: 39, expected: "none" },
    { value: 40, expected: "moderate" },
    { value: 69, expected: "moderate" },
    { value: 70, expected: "high" },
    { value: 89, expected: "high" },
    { value: 90, expected: "very-high" },
    { value: 100, expected: "very-high" },
  ])("preserves sexual desire intensity rather than substituting attachment at $value", ({ value, expected }) => {
    const hint = desireContext(relationship, [], "chat", "我回来了", 100, value);
    if (expected === "none") return expect(hint).toBe("");
    if (expected === "moderate") {
      expect(hint).toContain("有些性致");
      expect(hint).not.toMatch(/性欲(?:很强|极强)/);
    } else {
      expect(hint).toContain(expected === "very-high" ? "性欲极强" : "性欲很强");
      expect(hint).toContain("性吸引");
      expect(hint).toContain("黏人只是这份欲望的一种表现");
      expect(hint).toContain("不要求每轮发起亲密或逐轮升级");
    }
    expect(hint).not.toMatch(/\d/);
  });

  it("separates an intense internal state from permission and from initiating flirtation", () => {
    const off = { ...relationship, desireInitiative: false };
    for (const text of ["我回来了", "想你抱抱", "想亲你", "我在忙"]) {
      const hint = desireContext(off, [], "chat", text, 100, 100);
      expect(hint).toContain("性欲极强");
      expect(hint).toContain("不自行扩大到其他亲密行为");
      expect(hint).not.toContain("坦率而不露骨地表达性吸引");
      if (text !== "我在忙") expect(hint).toContain("主动调情已关闭");
    }
    const stop = desireContext(relationship, [], "chat", "别亲我了，想你抱抱", 100, 100);
    expect(stop).toContain("只回应被允许的部分");
    expect(stop).not.toContain("性欲极强");
  });

  it.each(["我今天不想吃面了", "不要继续运行这个程序", "停止下载", "今天很累是她说的", "她说，别再吻我", "朋友说：想亲你", "‘停’是什么意思", "他说「我很累」", "我不是不想亲你", "不要停止亲我", "如果我说停你会怎么办", "> 别再亲我\n这是一句台词"])("does not treat unrelated, quoted, reported or negated wording as personal consent/refusal: %s", text => {
    expect(desireSignal(text)).toBeUndefined();
  });

  it.each(["停", "别再吻我", "我不想亲你", "先停一下", "我不想和你亲热", "别亲我了，想你抱抱我", "我不是让你停，但是别再吻我", "别碰我", "我不想要亲亲", "别抱抱我", "不要拥抱"])("prioritizes an explicit refusal: %s", text => {
    expect(desireSignal(text)).toBe("stop");
  });

  it.each(["我很累，想你抱抱", "我好累，但抱抱我", "想抱你", "我不舒服，今晚陪我", "抱抱", "来抱抱", "给我抱一下"])("responds to requested closeness despite fatigue: %s", text => {
    expect(desireSignal(text)).toBe("interest");
    expect(desireContext(relationship, [], "chat", text, 100)).toContain("明确想要亲近或陪伴");
  });

  it("uses current wishes rather than an older stop and does not turn hugs into broader consent", () => {
    const history: DesireSample[] = [];
    addDesireSample(history, "chat", "stop", "别再亲我", 0);
    expect(desireContext(relationship, history, "chat", "你好", 100)).toContain("收住");
    expect(desireContext(relationship, history, "chat", "我很累，想你抱抱", 100)).toContain("不自行扩大");
    expect(desireContext(relationship, history, "chat", "想亲你", 100)).not.toContain("收住");
    addDesireSample(history, "chat", "reopen", "想你抱抱", 101);
    expect(desireContext(relationship, history, "chat", "你好", 102)).not.toContain("此前明确说停");
    expect(desireContext(relationship, history, "chat", "别再亲我", 103)).toContain("明确说停");
    expect(desireContext(relationship, history, "different-chat", "你好", 103)).toBe("");
  });

  it("keeps score recording, deduplication and feature switches independent from consent", () => {
    const history: DesireSample[] = [];
    addDesireSample(history, "chat", "a", "想亲你", 0);
    addDesireSample(history, "chat", "a", "想亲你", 1);
    expect(history).toHaveLength(1);
    expect(history[0].value).toBeGreaterThan(18);
    expect(desireContext({ ...relationship, desireEnabled: false }, history, "chat", "想亲你", 2)).toBe("");
    expect(desireContext(relationship, history, "chat", "别亲我", 2)).toContain("不用旧状态或分数");
  });

  it.each(["我忙完了", "忙完啦", "今天忙了一整天", "我先忙完了", "安静是一种美德", "朋友说：我在忙", "我不忙", "我不想安静"])("does not turn completed activity, descriptions or other people's requests into a current need for space: %s", text => {
    expect(desireContext(relationship, [], "chat", text, 100, 80)).not.toContain("不追加调情、挽留");
  });

  it.each(["我在忙", "我还在忙报告", "我正在忙这个项目", "我现在很忙", "我先忙", "忙着呢", "我想安静一会儿", "今天先安静待一会", "请不要打扰我"])("keeps an actual current need for space: %s", text => {
    expect(desireContext(relationship, [], "chat", text, 100, 80)).toContain("不追加调情、挽留");
  });

  it.each(["想让你抱我一会儿", "想让你抱抱我", "我想让你抱我一会儿", "我忙完了，抱抱"])("keeps a full hug invitation affectionate and bounded after work ends: %s", text => {
    expect(desireSignal(text)).toBe("interest");
    const hint = desireContext(relationship, [], "chat", text, 100, 80);
    expect(hint).toContain("舍不得松开");
    expect(hint).toContain("不自行扩大到其他亲密行为");
    expect(hint).not.toContain("不追加调情、挽留");
  });

  it.each(["我不想让你抱抱我", "想让他抱我一会儿", "她想让你抱抱我", "朋友说：想让你抱我一会儿", "‘想让你抱抱我’是什么意思", "如果我想让你抱抱我", "帮我翻译想让你抱我一会儿"])("does not treat negated, third-person or quoted hugging as an invitation: %s", text => {
    expect(desireSignal(text)).not.toBe("interest");
  });
});
