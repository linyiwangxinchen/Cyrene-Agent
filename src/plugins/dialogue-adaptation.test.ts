import { describe, expect, it } from "vitest";
import { commonTransition, dialogueFeedback, dialogueFits } from "./dialogue-adaptation";

describe("recipient-specific speaking preferences", () => {
  const choice = { user: "该选哪款？", assistant: "我挑蓝的，衬你。" };
  const effect = (feedback: string) =>
    dialogueFeedback([choice, { user: feedback, assistant: "嗯。" }], () => ["preference"]);
  it("uses only direct assessments of the preceding response, scoped by intent and order", () => {
    expect(effect("我喜欢你这样接")("我选短的，轻快。", ["preference"])).toBeGreaterThan(0);
    expect(effect("刚才这样回很自然")("我想走路，近。", ["preference"])).toBeGreaterThan(0);
    expect(effect("这种说法好尬")("我投素色，好看。", ["preference"])).toBe(-Infinity);
    expect(effect("这种说法好尬")("我投素色，好看。", ["play"])).toBe(0);
    expect(effect("这种说法好尬")("素色显白，我投素色。", ["preference"])).toBe(0);
    for (const line of [
      "这句话她说很尬",
      "他说这种说法好尬",
      "“这种说法好尬”",
      "假如这种说法好尬呢？",
      "没觉得这种说法好尬",
      "哈哈哈",
      "嗯",
      "……",
      "今天下雨啦",
      "我喜欢你",
    ]) {
      expect(effect(line)("我挑素色，衬你。", ["preference"]), line).toBe(0);
    }
  });
  it("only learns an order when independent replies share it", () => {
    const a = { quote: "慢一点，不过会稳。", leadSize: 12 };
    const b = { quote: "贵些，但挺值的。", leadSize: 10 };
    expect(commonTransition([a])).toBe("");
    expect(commonTransition([a, b])).toContain("转折");
    expect(commonTransition([a, b, { quote: "听你说。", leadSize: 6 }])).toBe("");
    expect(
      commonTransition([
        { quote: "哥哥们去排队，我先睡了。", leadSize: 6 },
        { quote: "地方空着，我想坐这儿。", leadSize: 6 },
      ])
    ).toContain("后半句");
  });
  it("checks the reply and the suggested technique against scoped user requests", () => {
    expect(dialogueFits("没错。", "顺口问一句", undefined, { questions: "less" })).toBe(false);
    expect(dialogueFits("周五见？", "另辟蹊径", undefined, { questions: "less" })).toBe(false);
    expect(dialogueFits("周五见？", "另辟蹊径", undefined, { questions: "more" })).toBe(true);
    expect(dialogueFits("宝宝真行", undefined, undefined, { nicknames: "less" })).toBe(false);
    expect(dialogueFits("挺好", "铺陈后再回应", undefined, { length: "less" })).toBe(false);
    expect(dialogueFits("挺好呀♪", undefined, undefined, { flourishes: "less" })).toBe(false);
    expect(dialogueFits("别急", undefined, "reassure", { support: "less" })).toBe(false);
  });
});
