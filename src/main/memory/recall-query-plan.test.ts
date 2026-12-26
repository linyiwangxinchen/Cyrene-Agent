import { describe, expect, it } from "vitest";
import { buildRecallQueryPlan, chatRecallFocus, recallTopicHint, tokenizeRecallText, validateRecallEventDate } from "./recall-query-plan";
import { createRecallScorer, presentRecallDetail, omitRecall, recallAlreadyVisible, selectRecallByTopic, validMemoryGist } from "./recall-presentation";

const now = Date.parse("2026-11-26T16:05:00Z");

describe("local recall plan and presentation", () => {
  it("separates corrections from questions and quotes and lets the user reopen a topic", () => {
    const history = ["不是青岛，是烟台"];
    expect(chatRecallFocus(history[0], [])).toMatchObject({ subject: "烟台", corrected: true, rejectedTerms: ["青岛"] });
    for (const line of ["不是青岛，是烟台吗？", "他问“不是青岛，是烟台”", "如果不是青岛，是烟台", "不是青岛，是青岛北"]) {
      expect(chatRecallFocus(line, []).corrected).toBe(false);
    }
    const focus = chatRecallFocus("接着说", history);
    expect(focus.semanticQuery).toBe("烟台");
    const plan = buildRecallQueryPlan({ query: focus.subject, topicHint: focus.topicHint, rejectedTerms: focus.rejectedTerms });
    expect(omitRecall(plan, "那次去青岛看海")).toBe(true);
    expect(omitRecall(plan, "那次去烟台看海")).toBe(false);
    expect(chatRecallFocus("那青岛呢", history).rejectedTerms).toEqual([]);
    expect(chatRecallFocus("后来呢", ["海边", "换个话题"]).paused).toBe(true);
    expect(chatRecallFocus("你忘了上次去哪里了吗", history).paused).toBe(false);
  });

  it("grounds short continuations in the last usable user turn, respecting corrections and topic changes", () => {
    const topicHint = recallTopicHint("后来呢？", ["去看海", "不是青岛，是烟台", "嗯嗯。"]);
    expect(topicHint).toBe("烟台");
    expect(buildRecallQueryPlan({query:"后来呢？",topicHint,now}).clauses).toEqual(["后来呢","烟台"]);
    for (const stop of ["换个话题", "别再提那件事", "https://example.test/", "看这个 C:\\private"]) {
      expect(recallTopicHint("那件事呢？", ["旧话题", stop])).toBeUndefined();
    }
    expect(recallTopicHint("忘掉那个吧",["旧话题"])).toBeUndefined();
    expect(recallTopicHint("今天吃面",["旧话题"])).toBeUndefined();
  });
  it("handles explicit conversation dates on either side of local midnight and DST", () => {
    const plan = buildRecallQueryPlan({ query: "昨天我们聊了什么？", now, timeZone: "Asia/Shanghai" });
    expect(plan).toMatchObject({
      kind: "query", timeBasis: "conversation", clauses: [], from: Date.parse("2026-11-25T16:00:00Z"), to: Date.parse("2026-11-26T16:00:00Z"),
    });
    const dst = buildRecallQueryPlan({ query: "2026-03-08 的演出", now, timeZone: "America/New_York" });
    expect(dst).toMatchObject({
      timeBasis: "event", from: Date.parse("2026-03-08T05:00:00Z"), to: Date.parse("2026-03-09T04:00:00Z"),
    });
    const range = buildRecallQueryPlan({ query: "找 2026年11月21日 到 2026年11月25日 的观星", now });
    expect(range).toMatchObject({
      clauses: ["找 的观星"], from: Date.parse("2026-11-20T16:00:00Z"), to: Date.parse("2026-11-25T16:00:00Z"),
    });
  });

  it("does not silently broaden conflicting or impossible time constraints", () => {
    for (const query of ["昨天的观星和前天的露营", "2026-02-30 的观星", "2026-11-25 到 2026-11-22 的露营",
      "昨天的远足；昨天聊过的远足", "昨天的远足；上周的远足；请用简短语言", "昨天的远足；今天的散步；前天的露营；大前天的观星"]) {
      const plan = buildRecallQueryPlan({ query, now });
      expect(plan.ambiguousTime).toBe(true);
      expect(plan.from).toBeUndefined();
      expect(plan.scoped).toBeUndefined();
      expect(createRecallScorer(plan)("昨天的观星")).toEqual({ score: 0, topics: [] });
    }
    expect(validateRecallEventDate("2026-02-30", "2026-02-30 演出")).toBeUndefined();
    expect(validateRecallEventDate("2026-11-25", "25日去看星星")).toBeUndefined();
    expect(validateRecallEventDate("2026-11-25", "２０２６年１１月２５日去看星星")).toBe("2026-11-25");
  });

  it("uses independent explicit non-overlapping dates without forcing a single range", () => {
    const plan = buildRecallQueryPlan({ query: "昨天的远足；前天聊过的远足", now });
    expect(plan.ambiguousTime).toBe(true);
    expect(plan.from).toBeUndefined();
    expect(plan.scoped).toMatchObject([
      { dateLabel: "2026-11-26", timeBasis: "event" },
      { dateLabel: "2026-11-25", timeBasis: "conversation" },
    ]);
  });

  it("keeps distinct topics, literal token boundaries and a bounded pronominal hint", () => {
    expect(buildRecallQueryPlan({ query: "嗯嗯。", now }).kind).toBe("recent");
    const hints = buildRecallQueryPlan({ query: "那件事还记得吗？", topicHint: "去松林观星", now });
    expect(hints.clauses).toEqual(["那件事还记得吗", "去松林观星"]);
    expect(tokenizeRecallText("露营,ＣＡＭＰ テスト", "query")).toEqual(["露营", "camp", "テス", "スト"]);
    const scorer = createRecallScorer(buildRecallQueryPlan({ query: "露营；观星；camp", now }));
    expect(scorer("campus").score).toBe(0);
    const ranked = ["露营前准备", "露营后一趟", "观星等月亮", "camp in the mountains"].map(text => ({ text, ...scorer(text) }));
    expect(selectRecallByTopic(ranked, 3).map(item => item.text)).toEqual(["露营前准备", "观星等月亮", "camp in the mountains"]);
  });

  it("retains detail at high strength, accepts only a complete derived gist and omits text already visible", () => {
    const fact = "用户喜欢无糖石榴汁。";
    const detail = fact + "访谈原话只是补充了心情。".repeat(20);
    const plan = buildRecallQueryPlan({ query: "无糖石榴汁", recentVisible: [`请继续聊聊${fact}`] });
    expect(recallAlreadyVisible(plan, detail, fact)).toBe(true);
    expect(validMemoryGist(fact, detail)).toBe(fact);
    expect(validMemoryGist("糖石榴汁", detail)).toBeUndefined();
    expect(presentRecallDetail(detail, 1, { gist: fact })).toBe(`（简短线索）${fact}`);
    expect(presentRecallDetail(detail, 4, { gist: fact })).toBe(detail);
    expect(presentRecallDetail(detail, 1)).toMatch(/…$/u);
  });
});

it("follows colloquial corrections, boundaries, and deliberate new recall requests", () => {
  for (const turn of ["不是青岛啦，是烟台呀", "我说的是烟台，不是青岛。", "你记反了，是烟台，不是青岛"]) {
    expect(chatRecallFocus("后来呢", [turn])).toMatchObject({semanticQuery:"烟台",rejectedTerms:["青岛"]});
  }
  expect(chatRecallFocus("不想再聊这件事了，陪我安静一会儿。", ["毕业旅行"])).toMatchObject({paused:true,reset:true});
  expect(chatRecallFocus("后来呢？", ["毕业旅行","算了，换个话题吧"])).toMatchObject({paused:true,reset:true});
  expect(chatRecallFocus("嗯，换个话题吧", ["毕业旅行"])).toMatchObject({paused:true});
  expect(chatRecallFocus("先不聊这个了，讲讲上次在青岛吃的那家店", ["毕业旅行"])).toMatchObject({
    paused:false, semanticQuery:"讲讲上次在青岛吃的那家店",
  });
  expect(chatRecallFocus("后来呢", ["不是青岛，是烟台", "换个话题", "电影节"])).toMatchObject({semanticQuery:"电影节",rejectedTerms:[]});
});

it("keeps a sourced location for a different person after a correction and incidental mention",()=>{
 const text="我爸妈住在哪儿？";
 const focus=chatRecallFocus(text,["我明天去青岛出差","不是青岛，是烟台。","青岛不是还有别人吗？"]);
 expect(focus.rejectedTerms).toEqual(["青岛"]);
 const plan=buildRecallQueryPlan({query:text,correctionAnchors:focus.correctionAnchors,rejectedTerms:focus.rejectedTerms});
 expect(omitRecall(plan,"我爸妈住在青岛")).toBe(false);
 expect(omitRecall(plan,"我明天去青岛出差")).toBe(true);
 expect(omitRecall(plan,"爸妈住在青岛，我明天去青岛出差")).toBe(true);
});
