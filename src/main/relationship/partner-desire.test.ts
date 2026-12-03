import { describe, expect, it } from "vitest";
import { addDesireSample, desireContext, desireSignal } from "./partner-desire";
import { createDefaultRelationshipState } from "../persona/persona-spec";
import type { DesireSample } from "../../shared/companion";

const relationship = { ...createDefaultRelationshipState(0), relationshipMode: "partner" as const, affection: true, desireEnabled: true, desireInitiative: true };

describe("伴侣当前亲密意图", () => {
  it.each(["我今天不想吃面了", "不要继续运行这个程序", "停止下载", "今天很累是她说的", "她说，别再吻我", "朋友说：想亲你", "‘停’是什么意思", "他说「我很累」", "我不是不想亲你", "不要停止亲我", "如果我说停你会怎么办", "> 别再亲我\n这是一句台词"])("does not treat unrelated, quoted, reported or negated wording as personal consent/refusal: %s", text => {
    expect(desireSignal(text)).toBeUndefined();
  });

  it.each(["停", "别再吻我", "我不想亲你", "先停一下", "我不想和你亲热", "别亲我了，想你抱抱我", "我不是让你停，但是别再吻我", "别碰我", "我不想要亲亲"])("prioritizes an explicit refusal: %s", text => {
    expect(desireSignal(text)).toBe("stop");
  });

  it.each(["我很累，想你抱抱", "我好累，但抱抱我", "想抱你", "我不舒服，今晚陪我"])("responds to requested closeness despite fatigue: %s", text => {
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
});
