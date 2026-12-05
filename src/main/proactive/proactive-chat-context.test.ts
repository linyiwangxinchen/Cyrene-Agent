import { describe, expect, it } from "vitest";
import { buildProactiveChatContext, type ProactiveChatContextInput } from "./proactive-chat-context";

const input: ProactiveChatContextInput = {
  conversationId: "chat-a", channel: "wechat", recipientScope: "peer:a", enabled: true, paused: false, target: "wechat",
  route: { available: true, recipient: { sessionId: "external-a", conversationId: "chat-a", targetId: "private-target", recipientScope: "peer:a", updatedAt: 1 } },
  diagnostics: { reason: "generation_retry", failureReason: "timeout", retryAt: 123 },
};

describe("chat proactive capability facts", () => {
  it("distinguishes capability, enabled settings and failed generation without claiming delivery", () => {
    const text = buildProactiveChatContext(input);
    expect(text).toContain("支持后台主动发消息");
    expect(text).toContain("主动聊天开关：已开启");
    expect(text).toContain("主动消息生成失败");
    expect(text).toContain("还没有发送成功");
    expect(text).not.toContain("private-target");
    expect(buildProactiveChatContext({ ...input, enabled: false, paused: true })).toContain("主动聊天开关：已关闭");
  });

  it.each([{ conversationId: "chat-b" }, { recipientScope: "peer:b" }, { recipientScope: undefined }, { channel: "feishu" as const }])
    ("does not disclose another recipient's failures or settings: %j", patch => {
      const text = buildProactiveChatContext({ ...input, ...patch });
      expect(text).toContain("尚未确认当前对话");
      expect(text).not.toContain("主动消息生成失败");
      expect(text).not.toContain("主动聊天开关");
    });

  it("does not turn local delivery or offline status into a mobile success promise", () => {
    expect(buildProactiveChatContext({ ...input, channel: undefined, target: "local" })).toContain("不能据此承诺手机渠道会收到");
    expect(buildProactiveChatContext({ ...input, channel: undefined, route: { available: false, reason: "channel_offline" } })).toContain("投递条件尚未满足");
  });
});
