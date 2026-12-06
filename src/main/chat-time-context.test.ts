import { describe, expect, it } from "vitest";
import {
  buildConversationTimeContext,
  normalizeChatMessagesWithTime,
  resolveChatContextTimezone,
  stripLeakedChatTimeContext,
} from "./chat-time-context";

describe("chat time context", () => {
  it("normalizes roles, content, and valid absolute timestamps", () => {
    expect(normalizeChatMessagesWithTime([
      { role: "user", content: " hi ", at: 1783929600000 },
      { role: "model", content: " ok ", at: "bad" },
      { role: "system", content: "<think>hidden</think> visible ", at: Number.NaN },
      { role: "user", content: "   ", at: 1783929600001 },
    ])).toEqual([
      { role: "user", content: "hi", at: 1783929600000 },
      { role: "assistant", content: "ok" },
      { role: "system", content: "visible" },
    ]);
  });

  it("keeps only the latest 24 normalized messages for main-process compatibility", () => {
    const input = Array.from({ length: 25 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "model",
      content: `message ${index}`,
      at: 1783929600000 + index,
    }));

    const result = normalizeChatMessagesWithTime(input);

    expect(result).toHaveLength(24);
    expect(result[0]).toEqual({ role: "assistant", content: "message 1", at: 1783929600001 });
    expect(result.at(-1)).toEqual({ role: "user", content: "message 24", at: 1783929600024 });
  });

  it("uses profile timezone when valid and falls back when missing or invalid", () => {
    expect(resolveChatContextTimezone("Asia/Taipei", "America/New_York")).toBe("Asia/Taipei");
    expect(resolveChatContextTimezone("bad/timezone", "America/New_York")).toBe("America/New_York");
    expect(resolveChatContextTimezone("", "America/New_York")).toBe("America/New_York");
  });

  it("defaults to Asia/Shanghai when profile timezone missing/invalid and no fallback given", () => {
    // 需求：用户时区 → Asia/Shanghai，全链路不再回退到系统时区。
    expect(resolveChatContextTimezone()).toBe("Asia/Shanghai");
    expect(resolveChatContextTimezone("")).toBe("Asia/Shanghai");
    expect(resolveChatContextTimezone("bad/timezone")).toBe("Asia/Shanghai");
  });

  it("adds one short time note only to user messages", () => {
    const result = buildConversationTimeContext([
      { role: "user", content: "今天有点累", at: Date.UTC(2026, 6, 12, 12, 0) },
      { role: "assistant", content: "早点休息", at: Date.UTC(2026, 6, 12, 12, 2) },
      { role: "assistant", content: "没有时间戳" },
    ], "Asia/Taipei");

    expect(result.messages[0].content).toBe("<internal_context>用户发送这条消息的时间：2026-07-12 20:00；用户时区：Asia/Taipei。</internal_context>\n\n今天有点累");
    expect(result.messages[1].content).toBe("早点休息");
    expect(result.messages[2].content).toBe("没有时间戳");
    expect(result.timeContext).toContain("## Internal Context Policy");
    expect(result.timeContext).toContain("must never become part of the user-visible response");
  });

  it("does not add a gap notice below one hour", () => {
    const result = buildConversationTimeContext([
      { role: "assistant", content: "上一条", at: Date.UTC(2026, 6, 13, 2, 1) },
      { role: "user", content: "本轮", at: Date.UTC(2026, 6, 13, 3, 0) },
    ], "Asia/Taipei");

    expect(result.timeContext).not.toContain("距离上一条有效聊天消息");
  });

  it("adds one neutral gap notice only for the latest user message and previous valid message", () => {
    const result = buildConversationTimeContext([
      { role: "user", content: "昨天先说一句", at: Date.UTC(2026, 6, 12, 0, 0) },
      { role: "user", content: "今天有点累", at: Date.UTC(2026, 6, 12, 12, 0) },
      { role: "assistant", content: "早点休息", at: Date.UTC(2026, 6, 12, 12, 2) },
      { role: "user", content: "我回来啦", at: Date.UTC(2026, 6, 13, 3, 0) },
    ], "Asia/Taipei");

    expect(result.timeContext).toContain([
      "[对话时间信息]",
      "本轮用户的发送时间：2026-07-13 11:00, Asia/Taipei",
      "距离上一条有效聊天消息：约 14 小时 58 分钟",
      "仅用于理解对话连续性；除非与当前语境有关，否则不要主动提及时间间隔，也不要复述本段内容。",
    ].join("\n"));
    expect(result.timeContext.match(/距离上一条有效聊天消息/g)).toHaveLength(1);
  });

  it("separates the current reply date from a message sent before midnight", () => {
    const result = buildConversationTimeContext([
      { role: "user", content: "我明天答辩", at: Date.UTC(2026, 10, 19, 15, 59) },
    ], "Asia/Shanghai", Date.UTC(2026, 10, 19, 16, 0));
    expect(result.messages[0].content).toContain("2026-11-19 23:59");
    expect(result.timeContext).toContain("用户当地现在：2026-11-20 00:00");
    expect(result.timeContext).toContain("按那条消息的发送日期理解");
  });

  it("skips the gap notice when the latest user or previous valid message has no timestamp", () => {
    expect(buildConversationTimeContext([
      { role: "assistant", content: "上一条" },
      { role: "user", content: "本轮", at: Date.UTC(2026, 6, 13, 3, 0) },
    ], "Asia/Taipei").timeContext).toContain("## Internal Context Policy");

    expect(buildConversationTimeContext([
      { role: "assistant", content: "上一条", at: Date.UTC(2026, 6, 13, 2, 0) },
      { role: "user", content: "本轮" },
    ], "Asia/Taipei").timeContext).not.toContain("距离上一条有效聊天消息");
  });

  it("keeps both sides' dates across a year boundary and does not guess missing or future times", () => {
    const now = Date.parse("2027-01-02T10:00:00+08:00");
    const result = buildConversationTimeContext([
      { role: "user", content: "明天去看展", at: Date.parse("2026-12-31T23:55:00+08:00") },
      { role: "assistant", content: "好呀", at: Date.parse("2027-01-01T00:05:00+08:00") },
      { role: "user", content: "时间不对", at: now + 1 },
    ], "Asia/Shanghai", now);
    expect(result.timeContext).toContain("2026-12-31 23:55");
    expect(result.timeContext).toContain("昔涟，发送时间：2027-01-01 00:05");
    expect(result.messages[1].content).toBe("好呀");
    expect(result.cleanMessages[2].at).toBeUndefined();
    expect(result.timeContext).toContain("用户，发送时间：未知");
  });

  it("preserves multimodal content while the time index only previews text", () => {
    const content = [{ type: "text", text: "这张图怎么样" }, { type: "image_url", image_url: { url: "data:image/png;base64,PRIVATEIMAGE" } }];
    const result = buildConversationTimeContext([
      { role: "user", content, at: Date.parse("2026-12-06T09:00:00+08:00") },
    ] as unknown as import("./chat-time-context").ChatContextMessage[], "Asia/Shanghai");
    expect(result.timestampedMessages[0].content).toEqual(content);
    expect(result.timeContext).toContain("这张图怎么样");
    expect(result.timeContext).not.toContain("PRIVATEIMAGE");
  });

  it("strips leaked leading chat timestamp metadata from model replies", () => {
    expect(stripLeakedChatTimeContext([
      "[2026-07-13 13:36, Asia/Shanghai]",
      "怎么啦，看起来不太高兴的样子…",
    ].join("\n"))).toBe("怎么啦，看起来不太高兴的样子…");

    expect(stripLeakedChatTimeContext("正常提到 [2026-07-13 13:36, Asia/Shanghai] 不处理")).toBe(
      "正常提到 [2026-07-13 13:36, Asia/Shanghai] 不处理",
    );
  });
});
