import { describe, expect, it } from "vitest";
import { conversationExamples, draftProblem, openingCue, openingDirection } from "./conversation-opening";
import { buildProactiveComposeMessages, parseComposedMessage, type ProactiveHistoryTurn } from "./proactive-prompt";

const now = Date.UTC(2026, 10, 18, 6);
const user = (content: string, minutes = 150): ProactiveHistoryTurn => ({ role: "user", content, at: now - minutes * 60_000 });
const her = (content: string, minutes = 140): ProactiveHistoryTurn => ({ role: "model", content, at: now - minutes * 60_000 });
const line = "我最近在学爵士鼓，那首曲子居然有两个鼓手";
const base = { ordinary: [user(line), her("难怪节奏那么密。")], proactive: [], now, localHour: 14, unanswered: 0, questionsToday: 0 };
const scene = "刚才望向窗外的夜色，想把这份星光轻轻装进你的口袋。";
const signoff = "想你了，看到就好，不用特意回我。";
const query = (text: string) => draftProblem(text, base.ordinary, now);

describe("choosing a small, shared conversation opening", () => {
  it("keeps interest in the person's actual detail and can recognize a running joke", () => {
    const cue = openingCue(base);
    expect(cue).toMatchObject({ userLine: line, playful: false, allowQuestion: true });
    expect(openingDirection([], now, cue)).toContain("两个鼓手");
    expect(openingCue({ ...base, ordinary: [user("哈哈哈我又输给这只猫了")] })?.playful).toBe(true);
  });

  it.each(["我先去忙", "要开会，晚点聊", "我好累", "给我写代码", "这件事别提了", "嗯嗯", "抱抱", "晚安"])(
    "a more recent close or pause %s supersedes an earlier conversation", (end) => {
      expect(openingCue({ ...base, ordinary: [...base.ordinary, user(end, 35)] })).toBeUndefined();
    },
  );

  it("stays within the current exchange, known time, daily limit, answer state and recipient", () => {
    expect(openingCue({ ...base, unanswered: 1 })).toBeUndefined();
    expect(openingCue({ ...base, ordinary: [user(line, 1500)] })).toBeUndefined();
    expect(openingCue({ ...base, ordinary: [user(line, -2)] })).toBeUndefined();
    expect(openingCue({ ...base, ordinary: [user("我最近在看 https://example.com")] })).toBeUndefined();
    expect(openingCue({ ...base, ordinary: [user("《小王子》"), { ...her("…"), replyComplete: false }] })).toBeUndefined();
    expect(openingCue({ ...base, proactive: [her("还有一件事！", 130)] })).toBeUndefined();
    expect(openingCue({ ...base, questionsToday: 3 })?.allowQuestion).toBe(false);
    expect(openingCue({ ...base, localHour: 22 })?.allowQuestion).toBe(false);
    expect(openingCue({ ...base, ordinary: [user(line), her("你比较喜欢哪个？")] })?.allowQuestion).toBe(false);
    expect(openingCue({ ...base, ordinary: [user(line, 840)] })?.allowQuestion).toBe(false);
  });

  it("preserves a well received playful line but avoids writing in the style of unanswered or canned outreach", () => {
    const active = her("那我负责敲碗！", 155);
    const past = [her(scene, 400), user("哈哈", 395), her(signoff, 290), user("好", 288), active, her("另外半首归我", 44)];
    const examples = conversationExamples(base.ordinary, past, now);
    expect(examples).toContain(active);
    expect(examples.filter(t => t.role === "model")).toEqual([base.ordinary[1], active]);
    expect(openingDirection(past, now)).toContain("略掉旁白和客套");
    expect(openingDirection(past, now)).not.toContain(signoff);
  });
});

describe("private message draft quality", () => {
  it.each([scene, "刚刚看见一盏路灯，偷偷替你留着这份温柔。"])("notices manufactured incidental scenery %s", text => {
    expect(query(text)).toBe("staged");
  });
  it.each([signoff, "先不吵你啦", "收到就好~", "不用回哦", "你忙你的", "等你有空再说"])("notices a stock ending %s", text => {
    expect(query(text)).toBe("signoff");
  });
  it.each(["听到这句我真的笑死", "你那边也下雨了？", "人家也会想你呀♪", "好，我选第二个鼓手。", "窗外现在还下雨吗？", "上次你说的那首《夜色》，我选它！", "想听后半段！！", "周末不用回家，真好", "哈哈哈哈？？"])("leaves a short authentic response alone %s", text => {
    expect(query(text)).toBeUndefined();
  });

  it("keeps explicitly requested romance, but refuses guilt, instructions or a string of questions", () => {
    expect(draftProblem(scene, [user("想听你说句情话")], now)).toBeUndefined();
    expect(draftProblem(scene, [user("不要给我讲故事")], now)).toBe("staged");
    expect(query("怎么又不理我了？")).toBe("pressure");
    expect(query("我这次的开口角度是")).toBe("meta");
    expect(query("选哪个？还有谁？")).toBe("many_questions");
  });

  it("does not tell her how to sign off or frame ordinary silence as rejection, and accepts opting out after planning", () => {
    const messages = buildProactiveComposeMessages({
      persona: "昔涟", history: base.ordinary, plan: "想聊打鼓", replyBurden: "question",
      localNow: new Date(now), timezone: "Asia/Shanghai", direction: "接着聊第二个鼓手",
    });
    const prompt = messages.at(-1)?.content;
    expect(prompt).toContain("接着聊第二个鼓手");
    expect(prompt).toContain("可以问一句");
    expect(prompt).not.toMatch(/不用回|还没回|无需回复|别用问句/u);
    expect(parseComposedMessage("  <SKIP> ")).toEqual({ kind: "drop", reason: "no_fresh_thought" });
    expect(parseComposedMessage("<skip>好啦")).toMatchObject({ kind: "invalid" });
  });
});
