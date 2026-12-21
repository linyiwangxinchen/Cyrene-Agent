import { createHash } from "node:crypto";
import type { InitiativeOpportunityInput } from "./initiative-opportunities";
import type { ProactiveHistoryTurn } from "./proactive-prompt";
import type { ContinuityView } from "../relationship/continuity/view";
import { HOUR, deferral, hardStop, ordinaryLine, quiet, shortPause } from "../relationship/continuity/shared";
import { projectThreads, ready, relatedThread } from "../relationship/continuity/threads";
import { timeOfQuote } from "../relationship/continuity/relative-time";
import { writingTurns } from "../relationship/continuity/co-writing";
import { REQUESTS_SPACE } from "./relationship-opportunities";
import { personalContext, textOf } from "../relationship/continuity/personal-material";
import { projectPursuits, pursuitContext, stillCurious } from "../relationship/continuity/pursuits";
import { introducesCall } from "../relationship/continuity/familiar-reply";
import { pickActivity } from "../relationship/continuity/shared-activity";
import { describePage, overlapsPage, suppressed } from "../personal-life/chat";

export const CONTINUITY_SOURCE = "shared_conversation";
export interface ContinuityHistory {
  conversationId?: string;
  careAllowed: boolean;
  ordinary: readonly ProactiveHistoryTurn[];
  proactive: readonly ProactiveHistoryTurn[];
  /** Host projection only. The absence of a later user turn in the relationship log is not consent. */
  visibleUserIds: readonly string[];
}

const unsuitable = /加班|先走了|再见|下线|走了哈|晚点聊|不方便|忙着|没空|保密|别管我|开会中|等我回来|回头说|明天再|不聊啦|睡了|明天见|休息了|拜拜|不必回|不用回|不打扰|到此为止|不要发|别发|挂了|再说吧/u;
const sensitive = /医院|治疗|复诊|生病|生理期|检查单|检验|手术|体检|健康|家里出|家人|亲人|离婚|分手|失恋|复合|借钱|还钱|钱|欠款|财务|收入|辞职|离职|裁员|诉讼|报警|法律|裸|性癖|内衣|私密|惊吓|吓人|悲伤|难受|秘密|保密|隐瞒|同事|朋友的|别人|老师说|公司|客户/u;
const meaning = {
  surprise:"当时只知道有人卖了个关子，东西是什么还没有揭晓。我想起自己被吊胃口的那一刻。",
  choice:"当时还在犹豫，我有点好奇后来挑了什么。",
  outcome:"当时还在等一件事的下文。我想知道后来怎么样了。",
};
export function mayRecallThread(history: ContinuityHistory, now: number, localHour: number, replayIntentId?: string) {
  if (!history.careAllowed || !history.conversationId || !history.visibleUserIds.length
    || !Number.isSafeInteger(now) || !Number.isInteger(localHour) || localHour < 9 || localHour >= 22) return false;
  const reply = history.ordinary.at(-1);
  const user = [...history.ordinary].reverse().find(t => t.role === "user");
  if (!user || !reply || reply.role !== "model" || reply.replyComplete === false || !reply.content.trim()
    || user.messageId !== history.visibleUserIds.at(-1)) return false;
  const ended = reply.replyEndedAt ?? reply.at;
  if (![user.at, reply.at, ended].every(t=>Number.isSafeInteger(t) && t > 0 && t <= now)
    || user.at > reply.at || ended < reply.at || now - ended < HOUR) return false;
  if (!ordinaryLine(user.content) || REQUESTS_SPACE.test(user.content) ||
    [user.content, reply.content].some(s => shortPause.test(s) || hardStop.test(s) || deferral.test(s)
      || quiet.test(s) || unsuitable.test(s))) return false;
  return !history.proactive.some(t => t.role === "model" && t.at >= reply.at && !(replayIntentId && t.runId === replayIntentId));
}

/** Only the digest and a generic description go to the opportunity ledger. Rebuild the actual
 * cue from active sources at planning, before composition, and inside the delivery lock. */
export function continuityOpportunity(input: {
  history: ContinuityHistory; view: ContinuityView; scope: string; channel:string;
  now:number; timeZone:string; localHour:number; replayIntentId?:string;
}): { opportunity:InitiativeOpportunityInput; context:string } | undefined {
  const {view, history, scope, channel, now, timeZone, localHour, replayIntentId} = input;
  const conversationId = history.conversationId;
  if (!view.enabled || !view.spontaneous || !view.allowContact || !scope || !channel || !conversationId || view.current?.() === false
    || !mayRecallThread(history,now,localHour,replayIntentId)) return;
  const turns = view.turns.filter(t=>t.conversation===conversationId && t.userEntryId);
  const verified = new Set(turns.map(t=>t.userEntryId));
  const written=writingTurns(turns,now);
  const threads = projectThreads(turns.filter(t=>!written.has(t.id)), now, timeZone);
  for (const item of threads.reverse()) {
    const {kind} = item;
    if ((kind !== "choice" && kind !== "surprise" && kind !== "outcome") || !item.contact || !ready(item,now,timeZone)
      || sensitive.test(item.quote) || now-item.lastAt < 2*HOUR || now-item.openedAt < 3*HOUR) continue;
    const original = turns.find(turn=>turn.id === item.sourceId);
    if (!original?.userEntryId) continue;
    const index = history.visibleUserIds.indexOf(original.userEntryId);
    if (index < 0 || history.visibleUserIds.slice(index).some(id=>!verified.has(id))) continue;
    // Orphaned feedback, a rejected answer or a withdrawal can leave a gap. Do not guess past it.
    if (history.proactive.some(t => t.role === "model" && t.at >= item.openedAt && relatedThread(item,t.content)
      && !(replayIntentId && t.runId === replayIntentId))) continue;
    const sourceEventId = createHash("sha256").update(JSON.stringify([scope,channel,conversationId,item.sourceId,kind])).digest("hex");
    const time = new Intl.DateTimeFormat("zh-CN",{ timeZone, month:"2-digit", day:"2-digit", hour:"2-digit",minute:"2-digit",hourCycle:"h23" }).format(item.openedAt);
    return {
      opportunity:{
        id: CONTINUITY_SOURCE + ":" + sourceEventId, source:CONTINUITY_SOURCE, sourceEventId, evidenceVersion:1,
        conversationId, motive:"followup", summary:"同一段私聊里有一件我还惦记的小事。具体内容需回到原会话核对。",
        // This opportunity starts when it first becomes suitable, not the morning it was mentioned.
        // The ledger preserves that first timestamp, and expiry stays anchored to the original exchange.
        occurredAt:now, expiresAt:item.expiresAt, strengthPerHour:2.5, decayPerHour:0.04,
        replyBurden:"question", sceneId:CONTINUITY_SOURCE, score:87, sceneCooldownMs:12*HOUR,
      },
      context:[meaning[kind],"对方在 " + time + " 说过（只读原话） " + JSON.stringify(item.quote),
        timeOfQuote(item.quote,item.openedAt,now,timeZone)].filter(Boolean).join("\n"),
    };
  }

  // An idea of her own can make a small, one-way offering. Only after the
  // partner actually joined in, and only on the same fully verified route.
  const ctx=personalContext({...view,turns:turns.filter(t=>!introducesCall(t.user))},conversationId,now,timeZone,written);
  const offers=projectPursuits(ctx).filter(item=>stillCurious(item,ctx,true)).map(p=>({
    origin:p.origin,turns:p.turns,idea:p.idea,last:p.last,context:pursuitContext(p,"","contact")
  }));
  const project=pickActivity(ctx);
  if(project){
    const {origin,pages,title}=project.activity;
    const last=pages.at(-1)!.turn.at;
    if(pages.length>1 && now-last<7*24*HOUR && last-origin.turn.at>=6*HOUR &&
      pages.some(m=>/以后|下回|下一|再来|咱们|一起|记得给我|想听你|轮到你|你来/u.test(m.user))){
      offers.push({origin,turns:pages,idea:title,last,context:project.context});
    }
  }
  for(const item of offers) {
    const source=item.origin.turn;
    if(!source.userEntryId) continue;
    const start=history.visibleUserIds.indexOf(source.userEntryId);
    if(start<0 || history.visibleUserIds.slice(start).some(id=>!verified.has(id)) ||
      item.turns.some(m=>!m.turn.userEntryId || !history.visibleUserIds.includes(m.turn.userEntryId) ||
        sensitive.test(textOf(m)) || unsuitable.test(textOf(m)) || REQUESTS_SPACE.test(m.user))) continue;
    if(turns.some(t=>t.at>=source.at && (deferral.test(t.user) || REQUESTS_SPACE.test(t.user) ||
      hardStop.test(t.user) || /改天|等我|暂时不|以后再|没兴致|没兴趣|不喜欢|听够|换个|另一个|别再|先放/u.test(t.user)))) continue;
    if(history.proactive.some(t=>t.role==="model" && t.at>=source.at &&
      !(replayIntentId && t.runId===replayIntentId) && t.content.includes(item.idea))) continue;
    const context=item.context;
    if(!context || now>=item.last+7*24*HOUR) continue;
    const sourceEventId=createHash("sha256").update(JSON.stringify([scope,channel,conversationId,
      "interest",item.turns.map(m=>m.turn.id),context])).digest("hex");
    return { opportunity:{
      id:CONTINUITY_SOURCE+":"+sourceEventId,source:CONTINUITY_SOURCE,sourceEventId,evidenceVersion:1,
      conversationId,motive:"interesting",summary:"这段私聊里有件一起聊过的趣事，只在原会话核对。",
      occurredAt:now,expiresAt:item.last+7*24*HOUR,strengthPerHour:1.4,decayPerHour:0.04,
      replyBurden:"none",sceneId:CONTINUITY_SOURCE,score:73,sceneCooldownMs:24*HOUR,
    },context:context+"\n这次只在能添出新内容时分享一点，不问进度，不用对方接话。没有新意就放下。"};
  }

  // Only an explicit, independently made offer can enter the normal local delivery process.
  // Never widen a page derived from someone else's writing or conversation.
  const desk=view.desk, last=turns.at(-1);
  if(scope!=="owner" || channel!=="desktop" || !desk || desk.conversation!==conversationId || !desk.current() ||
    !last || last.userEntryId!==history.visibleUserIds.at(-1) ||
    history.visibleUserIds.some(id=>!verified.has(id) && !desk.verifiedEarlierContact?.(id)) ||
    sensitive.test(last.user+last.assistant) || turns.slice(-3).some(t=>REQUESTS_SPACE.test(t.user) || hardStop.test(t.user) ||
      unsuitable.test(t.user) || quiet.test(t.user) || deferral.test(t.user)))return;
  const page=desk.items.find(c=>c.self && c.offer && c.at>=last.at && now-c.at>=HOUR && now-c.at<2*24*HOUR &&
    !suppressed(c,turns) && !sensitive.test(JSON.stringify(c)) && !unsuitable.test(c.note) &&
    !turns.slice(-8).some(t=>overlapsPage(c,t.assistant)) &&
    !history.proactive.some(t=>t.role==="model" && !(replayIntentId && t.runId===replayIntentId) && overlapsPage(c,t.content)));
  if(!page)return;
  const sourceEventId=createHash("sha256").update(JSON.stringify([scope,channel,conversationId,"desk",page.id])).digest("hex");
  return {opportunity:{
    id:CONTINUITY_SOURCE+":"+sourceEventId,source:CONTINUITY_SOURCE,sourceEventId,evidenceVersion:1,
    conversationId,motive:"interesting",summary:"有一件我愿意分享的小事。再看一眼它还适不适合开口。",
    occurredAt:now,expiresAt:page.at+48*HOUR,strengthPerHour:1,decayPerHour:0.04,
    replyBurden:"none",sceneId:CONTINUITY_SOURCE,score:68,sceneCooldownMs:24*HOUR,
  },context:describePage(page,now,timeZone)+"\n不追问，不催对方回应，不合适就不发。"};
}
