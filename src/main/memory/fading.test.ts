import { beforeEach, describe, expect, it, vi } from "vitest";
import type { L2Memory } from "./memory-types";
import { cuesOf, matchEvent, observeEvents, panelMemory } from "./fading";
import { afterOwnerMessage, recallOldEvent } from "./fading-service";

const day = 86400000;
const fixture = vi.hoisted(() => ({
  store: { l2: [] as L2Memory[] },
  entry: vi.fn(),
  facts: vi.fn(),
  verify: vi.fn(),
  save: vi.fn(),
}));
vi.mock("./memory-store", () => ({ memoryStore: { load: async () => fixture.store, save: fixture.save } }));
vi.mock("./memory-owner-recall", () => ({
  activeMemorySourceEntry: fixture.entry,
  activeMemorySourceFacts: fixture.facts,
  selectOwnerL2Memories: fixture.verify,
}));
const words = "那次去白石桥看紫藤花";
function event(id = "1") {
  return {
    id,
    content: "在白石桥拍过紫藤花",
    triggerText: words,
    sourceQuote: words,
    keywords: ["白石桥", "紫藤花", "花", "那次"],
    basis: { stability: "one_off", certainty: "explicit", attribution: "user_explicit" },
    mentionKind: "fact",
    weight: 24,
    accessCount: 0,
    status: "active",
    sourceConversationId: "chat",
    sourceMessageIds: ["msg"],
    createdAt: 1,
    ragId: "vector",
    syncStatus: "synced",
  } as unknown as L2Memory;
}
function fade() {
  const m = event();
  observeEvents([m], 100, "", "a");
  observeEvents([m], 90 * day + 100, "", "b");
  return m;
}
beforeEach(() => {
  vi.resetAllMocks();
  fixture.store.l2 = [fade()];
});
describe("放淡的旧事", () => {
  it("从首次可验证观察起计九十天，不倒推旧库、不输出原句", () => {
    const m = event();
    observeEvents([m], 120 * day, "天气", "a");
    observeEvents([m], 210 * day - 1, "下雨", "b");
    expect(m.recall?.visibility).toBe("normal");
    expect(observeEvents([m], 210 * day, "今天", "c")).toBe(true);
    expect(panelMemory(m)).toMatchObject({
      content: "白石桥 · 紫藤花",
      triggerText: "",
      sourceConversationId: "",
    });
    expect(JSON.stringify(panelMemory(m))).not.toMatch(/那次去|拍过|ragId|sourceQuote|sourceMessageIds/);
    expect(m.recall?.visibility).toBe("faded");
  });
  it("只沿用当事人明确说过的感受，含糊时不猜测", () => {
    const m = event();
    m.sourceQuote = words + "，我当时很开心。";
    observeEvents([m], 0, "", "a");
    observeEvents([m], 91 * day, "", "b");
    expect(panelMemory(m).recall?.tone).toBe("开心");
    m.sourceQuote = words + "，我并不开心。";
    expect(panelMemory(m).recall?.tone).toBeUndefined();
  });
  it("排除核心项、冲突、私密内容和泛指，对更正、单个意象和歧义保持沉默", () => {
    const m = fade();
    for (const patch of [
      { isPinned: true },
      { weight: 90 },
      { conflictWith: ["x"] },
      { content: "密码 白石桥 紫藤花" },
      { status: "archived" as const },
    ])
      expect(cuesOf({ ...m, ...patch })).toEqual([]);
    for (const text of ["下雨", "白石桥", "不是" + words, "记错了，" + words, "别再提" + words])
      expect(matchEvent([m], text)).toBeUndefined();
    expect(matchEvent([m, event("2")], words)).toBeUndefined();
    expect(matchEvent([m], words)).toBe(m);
    expect(m.recall?.visibility).toBe("faded");
  });
  it("仅使用仍在授权范围内的原始线索，回看本身不更改记录", async () => {
    const observer = vi.fn();
    fixture.verify.mockResolvedValueOnce([]).mockResolvedValue(fixture.store.l2);
    expect(await recallOldEvent(words, observer)).toBe("");
    fixture.facts.mockResolvedValueOnce([{ role: "assistant", text: words }]);
    expect(await recallOldEvent(words, observer)).toBe("");
    fixture.facts.mockResolvedValueOnce([{ role: "user", text: words }]);
    const hint = await recallOldEvent(words, observer);
    expect(hint).toContain("白石桥 · 紫藤花");
    expect(hint).not.toContain(words);
    expect(observer).toHaveBeenCalledTimes(1);
    expect(fixture.save).not.toHaveBeenCalled();
  });
  it("只有已接受的私聊消息可恢复，用数据库的消息 ID 核对正文", async () => {
    fixture.entry.mockResolvedValue("user-entry");
    fixture.verify.mockResolvedValue(fixture.store.l2);
    fixture.facts
      .mockResolvedValueOnce([{ role: "user", text: "另一个版本" }])
      .mockResolvedValueOnce([{ role: "user", text: words }]);
    const source = { userTurnId: "turn", assistantEntryId: "assistant" };
    await afterOwnerMessage("chat", source, words);
    expect(fixture.save).not.toHaveBeenCalled();
    await afterOwnerMessage("chat", source, words);
    expect(fixture.facts).toHaveBeenCalledWith([{ conversationId: "chat", messageId: "user-entry" }]);
    expect(fixture.save).toHaveBeenCalledTimes(1);
    expect(fixture.save.mock.calls[0][0].l2[0].recall.visibility).toBe("normal");
  });
});
