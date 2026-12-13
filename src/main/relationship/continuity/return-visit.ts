import { adjacent, DAY, dayNumber, deferral, hardStop, HOUR, ordinaryLine, problemSolving, quiet, shortPause, withdrawMemory, type SharedTurn } from "./shared";
import { timeOfQuote } from "./relative-time";
import type { ConversationThread } from "./threads";

/** A greeting on return, with no other request or topic. Never an invitation to send a message. */
export const cameBack = /^(?:我?(?:终于|总算|现在|刚刚?)?(?:下班|忙完|有空|闲下来|空下来|到家)(?:了|啦|咯|喽)?[,，。!！~～\s]*)?我?(?:又|终于|总算)?(?:回来|来找你|来啦|来咯|来看你|来陪你)(?:了|了呀|啦|喽|咯|呀|哦|啊|~|～|。|!|！|♪|\s)*$/u;

const withholdToday = /(?:今天|今晚|今夜).{0,5}(?:先不|暂时不|还不|不能|不可以|不给|不想|不给你|不许|没法)(?:能|跟你|告诉你|给你|说|看|揭晓|透露|问|偷看)/u;
export function earliestDayOffset(quote:string) {
  if (/后天|过两天/u.test(quote)) return 2;
  if (/明[天早晚午]/u.test(quote) || withholdToday.test(quote)) return 1;
  return 0;
}

// A playful “先别笑” or “先别期待太高” says how to react. It can never
// authorize outreach. Leave all other deferrals and withdrawals in force.
export function teasingOnly(u:string) {
  const rest=u.replace(/先别(?:笑(?:话我|出声)?|期待(?:得)?太(?:高|早|多|认真|正经))/gu,"");
  return rest!==u && !deferral.test(rest) && !hardStop.test(rest) && !shortPause.test(rest);
}

const holdBack = /等我(?:自己|来|说|主动|开口|通知)|我(?:自己|主动|会|来)(?:再)?(?:说|提|揭晓|告诉你|联系你)|别问|不许问|不想说|别催|不要急|不打听|先别提|别期待了|不许提|不一定|改天|取消|推迟|换个时间|过几天|不告诉你了|骗你|开玩笑的|如果|万一|假如|也许|可能|到时候再看/u;
const sharePlan = /(明天|明早|明晚|后天)(?:早上|上午|中午|下午|傍晚|晚上|夜里)?(?:我|就|再|才|一定|亲口|亲手|来|会|可以|把.{1,8}){0,4}(?:揭晓|揭开|告诉你|(?:给你|让你)(?:看|瞧|听|猜)|发给你)/u;
export function isLaterReveal(text:string) {
  const u=ordinaryLine(text,120);
  return !!u && sharePlan.test(u) && !/成绩|比赛|新闻|分数|考试|结果|开票|录取|通知|谜语|谜题|节目/u.test(u);
}
const acceptance = /好[呀啊啦的吧,。!~]|说好|说定|成交|一言为定|想知道|想看|好奇|期待|等着|等你|明[天早晚]|后天/u;

/** A very short, uninterrupted exchange can contain an agreement in the *next*
 * message. Remember the actual wording once on the agreed day, only as part of
 * a reply. A return with a new subject, an old quote alone, or a gap in the
 * verified history gives no such cue. Never promote this to a contact opportunity. */
export function sharedPlanOnReturn(
  item:ConversationThread, history:readonly SharedTurn[], now:number, zone?:string,
): string | undefined {
  if (item.kind!=="surprise" || item.state!=="open" || item.turnsSince>3 || now<item.readyAt || now>=item.expiresAt) return;
  const span=history.filter(t=>t.conversation===item.conversation && t.at<=now).slice(-4);
  const first=span.findIndex(t=>t.id===item.sourceId);
  if (first<0 || span.length-first!==item.turnsSince+1) return;
  let plan:SharedTurn | undefined;
  let day=0, hour=0;
  for (let i=first;i<span.length;i++) {
    const t=span[i];
    if (i>first && !adjacent(span[i-1],t,2*HOUR)) return;
    const u=ordinaryLine(t.user,120), a=ordinaryLine(t.assistant,220);
    if (!u || !a || holdBack.test(u) || hardStop.test(u) || problemSolving.test(u) || quiet.test(u) || shortPause.test(u)
      || (deferral.test(u) && !teasingOnly(u) && !(i===first && withholdToday.test(u)))) return;
    if (/等你(?:自己|想|主动|来|愿意|开口)|不催|不打听|不再问|不再提|不主动问/u.test(a)) return;
    const timing=sharePlan.exec(u);
    if (!timing || !isLaterReveal(u)) continue;
    if (plan || !acceptance.test(a) || /[?？]|别|不要|不再|(?:明天|明早|明晚|后天).{0,3}(?:没|不)/u.test(u)) return;
    plan=t;
    day=dayNumber(t.at,zone)+(timing[1]==="后天" ? 2 : 1);
    hour=/明晚|晚上|傍晚|夜里/u.test(timing[0]) ? 19 : /下午/u.test(timing[0]) ? 15 : /中午/u.test(timing[0]) ? 12 : 0;
  }
  if (!plan || day!==dayNumber(now,zone) || day<(item.earliestDay??0)
    || dayNumber(span.at(-1)!.at,zone)===day || now-span.at(-1)!.at<2*HOUR) return;
  if (hour) {
    try {
      const h=Number(new Intl.DateTimeFormat("en-GB",{hour:"numeric",hourCycle:"h23",timeZone:zone}).format(now));
      if (h<hour) return;
    } catch { return; }
  }
  return [
    plan.id!==item.sourceId ? "后来对方还说过 "+JSON.stringify(plan.user.trim()) : "",
    plan.id!==item.sourceId ? timeOfQuote(plan.user,plan.at,now,zone) : "",
    "到了约好的这天，对方来找我了。可以让他看出我还记得那个悬念。由他揭晓，不催、不追问。",
  ].filter(Boolean).join("\n");
}

const byMe=/(?:等我|我会|由我|我(?:坚持|要|打算|说要)?)(?:再|自己|亲口|亲自|来|主动|到时|回头|那天){1,3}(?:揭晓|揭开|告诉你|说给你|说|讲)/u;
const suspended=/先别问|先不要问|先不(?:说|讲|告诉)|暂时不|还不想说|暂时还不能说|先保密|不许偷看|等我(?:来|自己|亲口|亲自|主动)/u;
const announces=/(?:现在|终于|今天|今晚|这回|这次|这就|这会儿|准备好|可以).{0,9}(?:揭晓|揭开|告诉你|讲给你|说给你|说了|说啦)/u;
const otherPerson=/朋友|同事|表[哥姐弟妹]|我[妈爸哥姐弟妹]|别人|他[的说问要想来]|她[的说问要想来]|室友|同学|故事|游戏|台词|如果|假装|开拓者/u;
const closed=/已经.{0,10}(?:说了|告诉过|揭晓|说过)|答案(?:就是|是)|谜底|惊喜(?:就是|是|在)|不打算说|说错|搞错|记错|收回|反悔|别再|别提|不用等|开玩笑|骗你的|算了吧|说着玩的/u;

/** The speaker can choose to lift their own suspense long after a topic
 * expires. Only recall the agreement to wait. Never open a new thread,
 * reveal the original text or guess what was being withheld. */
export function readyToTell(history:readonly SharedTurn[],text:string,now:number) {
  const u=ordinaryLine(text,112);
  if(!u || !announces.test(u) || !byMe.test(u) || !/记得|记不记得|上次|之前|那[一个件份]|前[几些]天/u.test(u)
      || hardStop.test(u) || quiet.test(u) || shortPause.test(u) || deferral.test(u) || otherPerson.test(u)
      || problemSolving.test(u) || closed.test(u) || /不(?:能|可以|想|会)|还没|能不能|可以吗|能吗|不是|要不要|换一个|另一件|吗[?？。]?$/u.test(u)) return;
  // Even an ambiguous allusion shouldn't retrieve a different recent
  // achievement just because the person said "我自己" in both messages.
  const listening="他想亲口告诉我一件事。听他接着说就好，不替他猜，不用回顾其他话题。";
  let seen=false;
  for(let i=history.length-1;i>=0;i--) {
    const t=history[i];
    if(now-t.at>30*DAY) break;
    const raw=t.user.normalize("NFKC");
    if(withdrawMemory.test(raw) || closed.test(raw)) break;
    if(byMe.test(raw) && suspended.test(raw)) {
      const line=ordinaryLine(raw,116);
      if(!line || seen || otherPerson.test(line) || problemSolving.test(line) || quiet.test(line)
          || !/(?:一?件|一桩|有个|惊喜|礼物|秘密|给你|留了|保密|揭晓)/u.test(line)
          || /不(?:会|打算|愿意|准备)(?:再|给你|对你|和你)?(?:说|讲|告诉|揭晓)|忘掉|取消|作废|不想提|不要提|不许问|别问了/u.test(line)) return listening;
      seen=true;
    } else if(hardStop.test(raw) || announces.test(raw) || /我.{0,8}(?:给你|准备|留).{0,10}(?:惊喜|秘密|礼物)/u.test(raw)) break;
  }
  return seen ? "【等他自己说】当时他确实留了个悬念，要自己来讲。记得的是这件小约定，内容还留给他揭晓。现在他自己回来了，接住这份兴致，不让他先提醒我是什么，也不催。" : listening;
}
