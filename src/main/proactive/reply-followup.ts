import { createHash } from "node:crypto";
import type { ProactiveDensity } from "../../shared/preferences";
import type { InitiativeOpportunityInput } from "./initiative-opportunities";
import type { ProactiveHistoryTurn } from "./proactive-prompt";
import { REQUESTS_SPACE } from "./relationship-opportunities";

export const REPLY_FOLLOWUP_SOURCE = "reply_followup";
export const REPLY_FOLLOWUP_MAX_AGE_MS = 3 * 3_600_000;

export function replyFollowupDelayMs(density: ProactiveDensity = "active"): number {
  return ({ active: 15, natural: 30, quiet: 60 }[density]) * 60_000;
}

// Explicit pauses and short closing acknowledgements are not an unanswered conversation.
// Ambiguous endings are left to the decision model with the original turns.
const PAUSE_OR_GOODBYE = /(?:^|[，,。！!；;\n])\s*(?:晚安|拜拜|(?:回头|明天)(?:再)?聊|先这样|(?:那)?(?:我|咱|人家)?(?:先|要|得|准备)?(?:去睡(?:了|觉)?|睡觉了|睡了|去忙(?:了|会儿|一会儿?)?|忙去了|去开会|去上课|去洗澡|去洗个澡|去吃饭|去上班|去做饭)|(?:等会|待会|晚点|稍后|一会儿?)(?:儿)?(?:再|回来再)(?:聊|说|回)|(?:那)?(?:我|你)?先忙(?:吧|着|了|会儿|一会儿?)?)(?:[了呀啦咯哦呢吧哈～~♪\s，,。！!]|$)/u;
const CLOSING_ACK = /^(?:好(?:的|啦|呀|哦|哒|吧)?|嗯+|收到|知道(?:了|啦)|行(?:吧|啦)?|ok|okay|谢谢(?:你)?)[\s～~♪!！。.,，]*$/iu;

/** One stable opportunity for an ordinary answer left without a new user turn. */
export function replyFollowupOpportunity(
  ordinary: readonly ProactiveHistoryTurn[],
  proactive: readonly ProactiveHistoryTurn[],
  conversationId: string | undefined,
  clock: { now: number; density?: ProactiveDensity },
  replayIntentId?: string,
): InitiativeOpportunityInput | undefined {
  if (!conversationId || !Number.isFinite(clock.now)) return;
  const reply = ordinary.at(-1);
  if (!reply || reply.role !== "model" || reply.replyComplete === false || !reply.content.trim()) return;
  const user = [...ordinary.slice(0, -1)].reverse().find(turn => turn.role === "user");
  if (!user || !user.content.trim()) return;
  const endedAt = reply.replyEndedAt ?? reply.at;
  if (![user.at, reply.at, endedAt].every(at => Number.isFinite(at) && at > 0 && at <= clock.now)
    || user.at > reply.at || endedAt < reply.at) return;
  const dueAt = endedAt + replyFollowupDelayMs(clock.density);
  if (clock.now < dueAt || clock.now >= endedAt + REPLY_FOLLOWUP_MAX_AGE_MS) return;
  if (REQUESTS_SPACE.test(user.content) || PAUSE_OR_GOODBYE.test(user.content)
    || /等我(?:自己|主动|想好|准备好|回来|来说|来问|来找你)|我会主动|我自己会说|我想说了再说|暂时不想说|不用追问/u.test(user.content)
    || CLOSING_ACK.test(user.content.trim()) || PAUSE_OR_GOODBYE.test(reply.content)) return;
  if (proactive.some(turn => turn.role === "model" && turn.at >= reply.at
    && !(replayIntentId && turn.runId === replayIntentId))) return;
  const sourceEventId = createHash("sha256").update(JSON.stringify([
    conversationId, user.messageId, user.at, user.content, reply.messageId, reply.at, reply.content,
  ])).digest("hex");
  return {
    id: `${REPLY_FOLLOWUP_SOURCE}:${sourceEventId}`, source: REPLY_FOLLOWUP_SOURCE,
    sourceEventId, evidenceVersion: 1, conversationId, motive: "followup",
    summary: "对方刚才主动和你聊天，你回过以后这段私聊暂时停住了。回看最后几句，判断话题是否还留着接话的余地；可以顺着刚才的话再问一句，或简短问问是不是忙起来了。已经自然聊完就不追问。未回复只表示还没接话，不代表已读、故意不理你或出了什么事。",
    occurredAt: dueAt, expiresAt: endedAt + REPLY_FOLLOWUP_MAX_AGE_MS,
    strengthPerHour: 12, replyBurden: "question", sceneId: REPLY_FOLLOWUP_SOURCE,
    score: 88, sceneCooldownMs: 0,
  };
}
