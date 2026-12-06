import type { InitiativeOpportunityInput } from "./initiative-opportunities";
import { ACTIVE_NORMAL_QUIET_MS, ACTIVE_PROACTIVE_INTERVAL_MS } from "./proactive-policy";
import { REQUESTS_SPACE } from "./relationship-opportunities";

export const COMPANION_PRESENCE_SOURCE = "companion_presence";

/** A chance to initiate contact, not evidence that something happened. */
export function companionPresenceOpportunity(
  turn: { content: string; at: number } | undefined,
  conversationId: string | undefined,
  clock: { now: number; localDate?: string; localHour: number; localMinute?: number; lastActivity?: number },
): InitiativeOpportunityInput | undefined {
  if (!turn || !conversationId || !clock.localDate || REQUESTS_SPACE.test(turn.content)) return;
  if (!Number.isFinite(turn.at) || turn.at <= 0 || turn.at > clock.now || clock.now - turn.at >= 7 * 86_400_000) return;
  const idle = clock.now - Math.max(turn.at, clock.lastActivity ?? turn.at);
  if (!Number.isFinite(idle) || idle < ACTIVE_NORMAL_QUIET_MS) return;
  const slot = `${clock.localDate}:${clock.localHour}`;
  // Local hour windows also work with non-whole-hour UTC offsets. Missed
  // windows expire; restarting cannot replay a day's worth of openings.
  const remaining = (60 - (clock.localMinute ?? 0)) * 60_000 - clock.now % 60_000;
  return {
    id: `${COMPANION_PRESENCE_SOURCE}:${conversationId}:${slot}`,
    source: COMPANION_PRESENCE_SOURCE,
    sourceEventId: `${conversationId}:${slot}`, evidenceVersion: 1, conversationId,
    motive: "connection",
    summary: "想找恋人说句话，不需要等对方先开口。可以接共同兴趣、说一个有依据的具体想法，也可以单纯亲昵打趣。这个机会只表示想联系，不表示刚发生了什么；不要编造见闻或猜对方状态。与最近发过的话换一个实际内容，没合适的话就跳过。",
    occurredAt: clock.now, expiresAt: clock.now + remaining,
    strengthPerHour: 6, replyBurden: "none", sceneId: COMPANION_PRESENCE_SOURCE,
    score: 72, sceneCooldownMs: ACTIVE_PROACTIVE_INTERVAL_MS,
  };
}
