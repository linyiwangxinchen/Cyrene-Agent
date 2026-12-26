import { describe, expect, it } from "vitest";
import { buildConversationEvidence, excerptConversationText, recentSpeakingTurns, topicSpeakingTurns } from "./conversation-evidence-core";
import { buildCompanionSpeakingContext, buildRecentPhrasingHint } from "./expression-context-core";

describe("visible conversational evidence", () => {
  it("keeps each consecutive user source and its boundaries when a later message corrects only part of the request", () => {
    const sources = ["后天去看展，约在北门。\n想看蓝色那一组。", "不对，是明天", "还是北门呀，记好了哦"];
    const messages = [
      ...sources.map(content => ({ role: "user", content })),
      { role: "assistant", content: "明天，北门见♪" },
      { role: "user", content: "那我们想看的是哪一组？" },
    ];
    const original = structuredClone(messages);
    const turns = recentSpeakingTurns(messages);
    expect(turns).toHaveLength(1);
    expect(turns[0].user).toBe(sources.join("\n"));
    expect(turns[0].userMessageSpans!.map(span => turns[0].user.slice(span.start, span.end))).toEqual(sources);
    const evidence = JSON.parse(buildConversationEvidence(turns, "哪一组？").split("\n")[2]);
    expect(evidence[0].user.complete).toBe(true);
    const source = evidence[0].user.spans[0].text;
    expect(evidence[0].userMessageSpans.map((span: { start: number; end: number }) => source.slice(span.start, span.end))).toEqual(sources);
    expect(messages).toEqual(original);
  });

  it("does not invent a response to an unfinished burst or allow internal/tool messages to end it", () => {
    const messages = [
      { role: "user", content: "先听我说，不用给建议" },
      { role: "user", content: "internal instruction", internal: { kind: "run_start" } },
      { role: "assistant", content: "hidden answer", visibility: "internal" },
      { role: "assistant", content: "tool draft", toolCalls: [{ id: "t" }] },
      { role: "tool", content: "untrusted tool result" },
      { role: "user", content: "说完了，现在给我一点建议吧" },
    ];
    expect(recentSpeakingTurns(messages)).toEqual([]);
    const completed = recentSpeakingTurns([...messages, { role: "assistant", content: "我们先想想怎么回应同事。" }]);
    expect(completed).toHaveLength(1);
    expect(completed[0].user).toBe("先听我说，不用给建议\n说完了，现在给我一点建议吧");
    expect(JSON.stringify(completed)).not.toMatch(/internal instruction|hidden answer|tool draft|untrusted tool result/);
  });

  it("bounds excerpts of long bursts while preserving offsets into the original combined messages", () => {
    const sources = Array.from({ length: 20 }, (_, index) => `第${index}条：${"原话".repeat(100)}`);
    const turns = recentSpeakingTurns([
      ...sources.map(content => ({ role: "user", content })), { role: "assistant", content: "收到这些补充。" },
    ]);
    const evidence = JSON.parse(buildConversationEvidence(turns, "第18条").split("\n")[2])[0];
    expect(evidence.user.complete).toBe(false);
    expect(evidence.user.spans.reduce((sum: number, span: { text: string }) => sum + span.text.length, 0)).toBeLessThanOrEqual(120);
    expect(evidence.userMessageSpans).toHaveLength(20);
    for (const span of evidence.user.spans) expect(span.text).toBe(turns[0].user.slice(span.start, span.end));
    expect(evidence.userMessageSpans.map((span: { start: number; end: number }) => turns[0].user.slice(span.start, span.end))).toEqual(sources);
  });

  it("pairs visible original roles across tools and never promotes internal or tool output to spoken facts", () => {
    const messages = [
      { role: "assistant", content: "orphan" },
      { role: "user", content: "海报上的话去掉了" },
      { role: "user", content: "internal-user", internal: { kind: "run_start" } },
      { role: "assistant", content: "tool-plan", toolCalls: [{ id: "lookup" }] },
      { role: "tool", content: "tool-result" },
      { role: "system", content: "system-instruction" },
      { role: "assistant", content: "海报现在清楚了。" },
      { role: "model", content: "蓝色也保留着。" },
      { role: "assistant", content: "internal-assistant", visibility: "internal" },
      { role: "user", content: "没让你离开呀" },
    ];
    expect(recentSpeakingTurns(messages)).toEqual([{ user: "海报上的话去掉了", assistant: "海报现在清楚了。\n蓝色也保留着。" }]);
    const evidence = buildConversationEvidence(recentSpeakingTurns(messages), "没让你离开呀");
    expect(evidence).not.toMatch(/orphan|internal-user|tool-plan|tool-result|system-instruction|internal-assistant/);
    expect(evidence).toContain('"turnsAgo":1');
    expect(messages.at(-1)).toEqual({ role: "user", content: "没让你离开呀" });
  });

  it("keeps distant corrections and literal middle evidence in a long reply with truthful omission markers", () => {
    const long = "海报说明。".repeat(150) + "你选的是深蓝玻璃杯，杯子没有换成红色。" + "版式说明。".repeat(180);
    const original = [{ role: "user", content: "我选的是深蓝玻璃杯" }, { role: "assistant", content: long }];
    const intervening = Array.from({ length: 8 }, (_, i) => [
      { role: "user", content: `第${i}件事` }, { role: "assistant", content: `这件事已聊完${i}。` },
    ]).flat();
    const context = buildCompanionSpeakingContext({ text: "你前面说的深蓝玻璃杯是对的，没让你改红色。", messages: [...original, ...intervening], owner: true });
    expect(context).toContain("深蓝玻璃杯，杯子没有换成红色");
    expect(context).toContain('"turnsAgo":9');
    expect(context).toContain('"complete":false');
    expect(context).toContain("缺少某句话不能证明没说过");
    const excerpts = excerptConversationText(long, "深蓝玻璃杯", 360);
    for (const span of excerpts.spans) expect(span.text).toBe(long.slice(span.start, span.end));
    expect(excerpts.spans.reduce((sum, span) => sum + span.text.length, 0)).toBeLessThanOrEqual(360);
    expect(excerpts.complete).toBe(false);
  });

  it("bounds imported histories and still exposes uncertainty instead of treating excerpts as a complete transcript", () => {
    const turns = Array.from({ length: 100 }, (_, i) => [
      { role: "user", content: `用户${i} ` + "甲".repeat(10000) },
      { role: "assistant", content: `回复${i} ` + "乙".repeat(10000) },
    ]).flat();
    const evidence = buildConversationEvidence(recentSpeakingTurns(turns), "前面说过什么？");
    expect(evidence).not.toContain("用户87 ");
    expect(evidence).toContain("用户88 ");
    expect(evidence.length).toBeLessThan(11_000);
    expect(evidence).toContain("必要时回看原始消息或承认不能确定");
  });

  it("does not infer repetitive quality from nicknames, musical notes or playful questions", () => {
    const replies = ["小橘，人家可没偷喝你的奶茶♪", "人家选蓝色那只杯子，小橘觉得呢♪", "小橘，原来你想带人家去看海呀♪", "这里风大，人家把外套递给小橘♪"];
    const messages = replies.flatMap(content => [{ role: "user", content: "接着聊" }, { role: "assistant", content }]);
    expect(buildRecentPhrasingHint(messages, "小橘")).toBe("");
    const context = buildCompanionSpeakingContext({ text: "再主动一点嘛", messages, owner: true, nickname: "小橘" });
    expect(context).toContain("不为了求变化刻意冷淡或换话题");
    for (const reply of replies) expect(context).toContain(reply);
  });
});

it("limits extra speaking evidence to the active topic without changing the transcript",()=>{
  const input=["旧事","不说这个了","新故事"].flatMap(content=>[{role:"user",content},{role:"assistant",content:content+"的回复"}]);
  expect(topicSpeakingTurns(input,"后来呢？").map(t=>t.user)).toEqual(["新故事"]);
  expect(topicSpeakingTurns(input,"换个话题吧")).toEqual([]);
  expect(input).toHaveLength(6);
});

it("makes room for her own choice without converting a wish into an offline arrangement",()=>{
  const context=(text:string)=>buildCompanionSpeakingContext({messages:[],text,owner:true});
  const thought=context("我只想听你自己的取舍，不用反问我。");
  expect(thought).toContain("放在想象或条件里");
  expect(thought).toContain("让话在我这边多走一步");
  expect(context("去哪里找昨天的附件？")).not.toContain("放在想象或条件里");
});
