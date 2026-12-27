import { calendarRecord, pressFork, type PressBook, type PressCalendar, type PressIssue } from "../../shared/little-press";
import { reviewedIssues } from "./press-future";
import { shortLine } from "./growth";
import { overlaps } from "./exposure";
import { occasion, promiseHistory } from "./press-promise";

const day=86400000;

/** One vote per issue at most. A verdict on the entire book is not a judgment
 * on an individual visit. Both trying something new and going back count. */
function evidence(rows:PressIssue[],compact:boolean){
  if(rows.length<3)return;
  const cases=rows.flatMap(i=>{
    if(!i.review?.thought || i.review.verdict==="pass" || !i.edition || i.visits.length!==3 ||
       i.review.at<i.visits[2].at+2*day || i.visits[0].start!==0)return [];
    const turns=[2,3].flatMap(slot=>{
      const f=pressFork(i,slot);
      if(!f || f.spent!==slot-1 || f.action==="rest" ||
          (f.review?.answer!=="again" && f.review?.answer!=="change"))return [];
      const spark=i.visits[slot-1].spark;
      return [{第几回:slot,实际给了:f.action==="continue"?"开篇":"新题",
        第一眼:spark?{当时以为:spark.guess,后来:f.review.feeling,顺着心动去做了:spark.side===f.action}:undefined,
        隔几天再想:f.review.answer==="again"?"还愿意":"想换个安排"}];
    });
    if(!turns.length)return [];
    const record=calendarRecord(i);
    return [{number:i.number,at:i.review.at,turns,first:i.calendar?.first,
      lived:record?.uses.some(x=>x.kept!=null)}];
  });
  if(cases.length<2 || new Set(cases.map(x=>x.number)).size!==cases.length ||
    cases.at(-1)!.at-cases[0].at<(compact?7:14)*day)return;
  return cases;
}

export function calendarHistory(rows:PressIssue[],compact=false){
  return evidence(rows,compact)?.map(x=>({期号:x.number,开篇原留几回:x.first,用过又回想过的日子:x.turns,
    亲自定下的约定:promiseHistory(rows.find(i=>i.number===x.number)!)}));
}
export const calendarInstruction=[
  "先为自己做一个决定。下一期题目还没来，每期有三次空闲。翻一翻自己隔了几天写下的私签：当时为哪件事放过了另一件？什么代价现在也愿意付，哪一天却想重来？想重来不等于知道另一条路的结果。",
  "看看自己什么时候看得准，什么时候只是一时兴起。第一眼和后来，stay 是仍惦记，fade 是淡了，unsure 是不确定。仍惦记却不愿再花这一天也说得通。把这点分寸带到这次安排里，不必重复过去的做法。",
  "交一个 JSON 对象，action 用 settle，先填 calendar。先独立选它的 mode：promise 表示答应自己，遇到另一个也很好的机会仍愿照此过；plan 表示暂时这样打算，临场再决定；open 表示不预先安排。三种都可以，按你愿意承担的代价来定。",
  "promise 或 plan 时还要填 calendar.first。1 是只把第一回给开篇，另留两回给临时遇到的事。2 是先给开篇两回，另留一回。3 是三回都先给开篇。早写完就提前腾出来。calendar.wish 可留一句私下的心愿。open 只填 mode。新决定会取代旧安排。"
].join("\n");

export function readCalendar(rows:PressIssue[],raw:unknown,compact=false):PressCalendar|undefined{
  if(!raw||typeof raw!=="object"||Array.isArray(raw))return;
  const {first,wish,mode}=raw as Record<string,unknown>;
  if((mode!==undefined&&mode!=="plan"&&mode!=="promise") || first!==1&&first!==2&&first!==3)return;
  const cases=evidence(rows,compact);
  if(!cases)return;
  const line=shortLine(wish,56);
  const hidden=rows.flatMap(i=>[i.review!.thought??"",...i.visits.flatMap(v=>[v.hope??"",v.text??""]),
    ...(i.review!.turns??[]).map(t=>t.note)]);
  const latest=cases.filter(c=>c.lived).at(-1);
  const standard=mode==="promise"?occasion((raw as Record<string,unknown>).occasion,rows):undefined;
  return {first,sources:cases.map(c=>c.number),
    ...(mode==="promise"?{mode}:{}),
    ...(standard?{occasion:standard}:{}),
    ...(line&&!overlaps(line,hidden)?{wish:line}:{}),
    ...(latest?.first===first?{renewed:true}:{})};
}

/** Resolve *before* opening. Absence on the latest review releases the old
 * calendar. Regret after keeping it twice in separate issues pauses it. */
export function openingCalendar(book:PressBook,at:number):PressIssue["calendar"] {
  const entry=book.valuations?.at(-1);
  const plan=entry?.calendar;
  if(!entry || !plan || !(at-entry.at>=day && at-entry.at<=90*day) || !Array.isArray(plan.sources))return;
  const rows=reviewedIssues(book,entry.at);
  if(rows.at(-1)?.number!==entry.through)return;
  const checked=readCalendar(rows,plan);
  if(!checked||checked.sources.length!==plan.sources.length||checked.sources.some((n,j)=>n!==plan.sources[j]))return;
  const later=book.issues.filter(i=>i.number>entry.through && i.visits[0]?.at<=at);
  if(later.length>=3 || later.filter(i=>i.review && i.review.at<=at && i.calendar?.at===entry.at &&
    calendarRecord(i)?.uses.some(u=>u.kept && u.answer==="change")).length>=2)return;
  return {...checked,at:entry.at,through:entry.through};
}

export function balance(i:PressIssue|undefined){
  const c=i?.calendar;
  if(!i || !c || i.visits.length>=3 || !i.visits.every(v=>v.start===0))return;
  // Once she borrows time from the other part of the week, it is spent.
  const left=Math.max(0,c.first-i.visits.length);
  return {开篇余下的空闲:left,另留的空闲:3-i.visits.length-left};
}

export function calendarProof(i:PressIssue){
  const r=calendarRecord(i);
  if(!r)return;
  return {本期开始前给开篇留的回数:i.calendar!.first,实际给开篇:r.first,实际给别的题:r.other,留白:r.blank,
    给自己的承诺:i.calendar!.mode==="promise"?{愿意改约的情形:occasion(i.calendar!.occasion)??"没有预定情形"}:undefined,
    仍有两条路的那天:r.uses.map(u=>({第几回:u.slot,当日原留给:u.reserved?"开篇":"别的题",
      后来:u.kept==null?"留白":u.kept?"照原样过":"临时改了安排",当时主动指认的触动:u.exception}))};
}

export const balanceInstruction=[
  "若有事先分好的空闲，那是你还不知道题目时自己划的日子，已经扣掉花过的时间。开篇指手中这件未完的作品，另留的空闲是给临时遇到的事的。早写完可以提前腾出来。",
  "今天怎么花仍由你定。两份约稿都能选，留白也行。若临时改了主意，hope 只写让你舍不得的细节，不解释规则。不另报数字。已有的正文不必再抄，写下今天新增的那一段。"
].join("\n");
export const calendarReview="看看原先划的日子和真正花掉的时间。照着过也可能有遗憾，临时改过也可能庆幸。若为哪一天留私签，把这份差别放在心上。愿意给朋友听的话只写一句当下的感受，别抄日程、原文、私签或心愿。";
