import type { ProactiveDeliveryTarget } from "../../shared/preferences";
import type { ProactiveChannelAvailability } from "../channels/proactive-delivery";
import type { ChannelId } from "../channels/types";

export interface ProactiveChatContextInput {
  conversationId: string;
  channel?: ChannelId;
  recipientScope?: string;
  enabled: boolean;
  paused: boolean;
  target: ProactiveDeliveryTarget;
  route?: ProactiveChannelAvailability;
  diagnostics?: { reason: string; retryAt?: number; failureReason?: string };
}

/** Current capability facts are independent of persona, model identity and the current tool list. */
export function buildProactiveChatContext(input: ProactiveChatContextInput): string {
  const base = [
    "【主动联系的运行事实】",
    "昔涟所在的应用支持后台主动发消息，不需要对方先发消息才有这项能力。当前这一轮没有发送工具，也不等于后台不能主动联系。",
  ];
  const recipient = input.route?.available ? input.route.recipient : undefined;
  const matched = !input.channel || (input.channel === input.target && recipient
    && (recipient.conversationId ?? recipient.sessionId) === input.conversationId
    && !!input.recipientScope && recipient.recipientScope === input.recipientScope);
  if (!matched) {
    base.push("尚未确认当前对话就是主动消息的投递目标；不能借用其他私聊的状态、记录或对象来回答这里的收发情况。");
  } else {
    const target = { local: "应用内聊天", wechat: "微信", feishu: "飞书" }[input.target];
    base.push(`主动聊天开关：${input.enabled ? "已开启" : "已关闭"}；陪伴暂停：${input.paused ? "是" : "否"}；投递渠道：${target}。`);
    base.push(input.target === "local" ? "当前目标是应用内聊天，不能据此承诺手机渠道会收到。"
      : input.route?.available ? "当前渠道具备投递条件；这不代表已经发出或对方已经收到。"
        : "当前渠道的投递条件尚未满足；具体原因尚未核实，不猜测对方的状态。");
    const reason = input.diagnostics?.reason;
    if (reason === "generation_retry") base.push("当前有一条主动消息生成失败，已安排稍后重试；还没有发送成功。");
    else if (reason === "generation_retry_exhausted") base.push("当前主动生成多次失败，自动重试已停止；还没有发送成功。");
    else if (reason === "held_user_message" || reason === "held_evidence_change") base.push("当前有暂时搁置的主动话题；这是这条话题的安排，不是应用没有主动联系能力。");
    else base.push("是否发出取决于当前话题、间隔、勿扰、未回复次数和生成结果；开启不等于承诺固定时刻必发。");
  }
  base.push("这些是本轮可核对的事实。被问为什么没收到时，只说有记录支持的部分；当前状态不能证明整天没发的原因。前一条回复若与这些事实矛盾，直接纠正说错的那一点，不再把错误解释一遍，不用撒娇或安慰绕过疑问。对方只是疑问上一句话时，改正那句话就够了，不顺带交代开关、后台重试和整套排查范围。平常聊天不主动播报这些设置和内部状态。");
  return base.join("\n");
}
