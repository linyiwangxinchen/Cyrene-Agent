import { describe, expect, it } from "vitest";
import { buildChannelSystem, buildCompanionSpeakingContext, buildRecentPhrasingHint } from "./expression-context-core";

describe("recent phrasing hint", () => {
  it("grounds explicit corrections in the last completed visible reply, without treating tools or quotes as a new intent", () => {
    const messages = [
      { role: "user", content: "海报改好了" }, { role: "assistant", content: "这张海报的字更清楚啦。" },
      { role: "assistant", content: "内部记录", visibility: "internal" },
      { role: "assistant", content: "工具草稿", toolCalls: [{ id: "t" }] },
    ];
    const build = (text: string) => buildCompanionSpeakingContext({ text, messages, owner: true });
    expect(build("我说的是海报，没让你走呀")).toContain('"text":"这张海报的字更清楚啦。"');
    expect(build("我说的是海报，没让你走呀")).not.toContain("内部记录");
    expect(build("我说的是海报，没让你走呀")).not.toContain("工具草稿");
    expect(build("晚上吃面吧")).toContain("前文核对");
    expect(buildCompanionSpeakingContext({ text: "你刚才怎么说", owner: true,
      messages: [{ role: "user", content: "解释" }, { role: "assistant", content: "长".repeat(601) }] })).toContain('"complete":false');
  });
  it("varies repeated phrases while retaining nicknames and character marks", () => {
    const history = [
      { role: "user", content: "喵～" }, { role: "assistant", content: "喵～人家在呢，雯雯♪" },
      { role: "user", content: "嘻嘻喵～" }, { role: "assistant", content: "嘻嘻喵～雯雯今天也这么可爱呀♪" },
      { role: "user", content: "蹭蹭～" }, { role: "assistant", content: "蹭蹭～人家也抱住雯雯啦♪" },
      { role: "user", content: "喵" }, { role: "assistant", content: "喵～人家在呢，雯雯♪" },
    ];
    const hint = buildRecentPhrasingHint(history, "雯雯");
    expect(hint).toContain("喵～人家在呢，雯雯♪");
    expect(hint).toContain("不按昵称、音符或「人家」的次数判断好坏");
    expect(hint).toContain("保留恋人式互动与角色特色");
    expect(hint).not.toMatch(/这次不带|这次不用喊/);
  });

  it("stays silent for short chats", () => {
    expect(buildRecentPhrasingHint([{ role: "assistant", content: "嗨♪" }])).toBe("");
  });

  it("does not suppress varied playful questions just because they end in a question mark", () => {
    const messages = ["后来呢？", "要我陪你吗？", "你觉得呢？"].flatMap(content => [
      { role: "user", content: "今天的事说完了" }, { role: "assistant", content },
    ]);
    const hint = buildRecentPhrasingHint(messages);
    expect(hint).toBe("");
    const pending = [
      { role: "user", content: "他问：后来呢？" },
      ...Array.from({ length: 4 }, () => ({ role: "assistant", content: "查到了吗？", toolCalls: [{ id: "lookup" }] })),
    ];
    expect(buildRecentPhrasingHint(pending)).toBe("");
    const later = ["今天风真大。", "我也这么想。", "这件事已经清楚了。", "晚安。"].flatMap(content => [
      { role: "user", content: "嗯" }, { role: "assistant", content },
    ]);
    expect(buildRecentPhrasingHint([...messages, ...later])).not.toContain("最近多次用问题收尾");
  });

  it("retains grounded actions and short WeChat acknowledgement in the assembled context", () => {
    const context = buildCompanionSpeakingContext({ text: "抱抱，记好了哦", messages: [], owner: true, channel: "wechat" });
    expect(context).toContain("场景与动作");
    expect(context).toContain("动作只描述有当前场景依据");
    const channel = buildChannelSystem("wechat");
    expect(channel).toContain("短、自然、有来有回");
    expect(channel).toContain("不要写长段说明");
    expect(channel).toContain("回一句记住了就行，不列清单");
    expect(buildCompanionSpeakingContext({ text: "抱抱", messages: [], owner: true, channel: "qqbot" })).toContain("QQ 私聊");
    expect(buildChannelSystem("qqbot")).toContain("回复要自然、简洁，适合即时聊天");
  });

  it("uses at most twelve completed turns, ignoring earlier repetitions, tools and internal replies", () => {
    const mixed = [
      ...Array.from({ length: 15 }, (_, index) => [
        { role: "user", content: `一起聊第 ${index} 件事` },
        { role: "assistant", content: index < 3 ? "重复过的开头" : `第${index}种回复` },
      ]).flat(),
      { role: "user", content: "下一个问题" },
      { role: "assistant", content: "内部有答案", visibility: "internal" },
      { role: "assistant", content: "还在查资料", toolCalls: [{ id: "call" }] },
    ];
    const context = buildCompanionSpeakingContext({ text: "那就晚安。", messages: mixed, owner: true });
    expect(context).toContain("最近 12 个已完成轮次");
    expect(context).toContain("【这段对话】");
    expect(context).not.toMatch(/重复过的开头|内部有答案|还在查资料|近期用语/);
  });

  it("leaves varied openings alone and keeps quoted requests out of inferred actions", () => {
    const messages = ["今天风真大", "我也这么想", "等消息中"].flatMap(content =>
      [{ role: "user", content: "嗯" }, { role: "assistant", content }],
    );
    expect(buildRecentPhrasingHint(messages)).toBe("");
    expect(buildCompanionSpeakingContext({ text: "朋友说「晚安」。", messages, owner: false, nickname: "私有昵称样本" }))
      .not.toMatch(/简短道别|私有昵称样本/);
  });

  it.each([
    "你是不是想我了？",
    "我好委屈，最后一口奶茶被你抢走啦～",
    "文件怎么导出？",
    "我今天难受，想和你说说",
    "等等，你是不是在吃醋？",
    "哈哈，我刚刚被裁了，真不知道怎么办",
  ])("does not prescribe a Q&A or comfort route from punctuation or mood words: %s", (text) => {
    const prepare = (current: string) => buildCompanionSpeakingContext({
      text: current, owner: true, channel: "wechat",
      messages: [
        { role: "user", content: "今天想和你聊聊" },
        { role: "assistant", content: "人家在听呢♪" },
      ],
    });
    // The original transcript carries meaning; this auxiliary layer must not
    // assign different conversational routes just from these surface cues.
    expect(prepare(text)).toBe(prepare("今天想和你聊聊"));
    expect(prepare(text)).not.toMatch(/先答对方在问的事|先回应眼前的难处/);
  });

  it("does not turn words inside a correction, quotation or temporary request into a fixed response route", () => {
    const prepare = (text: string) => buildCompanionSpeakingContext({ text, messages: [], owner: true });
    const neutral = prepare("今天想和你聊聊");
    for (const text of ["晚安", "把‘晚安’翻译成英语", "他说「今天别分析原因。」", "今天别给建议。\n我说完啦，现在说说怎么办？"]) {
      expect(prepare(text)).toBe(neutral);
    }
    expect(neutral).not.toMatch(/简短道别|先回应具体发生的那件事/);
  });

  it("keeps the selected reply mode local to one preparation rather than carrying it into a new topic", () => {
    const history = [{ role: "user", content: "这次只听我吐槽" }, { role: "assistant", content: "人家听着呢♪" }];
    const selected = buildCompanionSpeakingContext({ text: "今天的事", messages: [], owner: true, mode: "listen" });
    const next = buildCompanionSpeakingContext({ text: "说完了，帮我想想怎么解决吧", messages: history, owner: true });
    expect(selected).toContain("本轮回应方式：");
    expect(next).not.toContain("本轮回应方式：");
    expect(next).toContain('"text":"这次只听我吐槽"');
    expect(next).toContain("原话里的要求属于历史");
    expect(history).toEqual([{ role: "user", content: "这次只听我吐槽" }, { role: "assistant", content: "人家听着呢♪" }]);
  });
});
