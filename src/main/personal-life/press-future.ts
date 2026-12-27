import {
  pressFork, type PressBook, type PressHorizon, type PressIssue, type PressReconsideration,
} from "../../shared/little-press";
import { overlaps } from "./exposure";
import { shortLine } from "./growth";
import { isFeeling } from "./press-judgment";

const day = 86_400_000;
const answers = ["again", "change", "unsure"];
const concerns = ["making", "edition", "missed", "other"];

export function readTurns(issue: PressIssue, raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 2) return;
  const turns: PressReconsideration[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return;
    const {slot, answer, concern} = item;
    const note = shortLine(item.note, 96);
    if (!note || !answers.includes(answer) || !concerns.includes(concern) ||
        !pressFork(issue,slot) || turns.some(t => t.slot === slot)) return;
    const feeling=issue.visits[slot-1]?.spark && isFeeling(item.feeling)?item.feeling:undefined;
    turns.push({slot,answer,concern,note,...(feeling?{feeling}:{})});
  }
  return turns.length ? turns : undefined;
}

export const forkInstruction = [
  "手上的一段即使停在这里也会保留。想想合上这期时，什么能让今天这点空闲过得称心。没动笔的新题、还没写完的那一篇，都只算从此刻起要用的时间。",
  "若材料里有一幅想象，它只是你对成刊的一点盼头，排出来会怎样还不知道，今天也可以有不同的心意。",
  "若动笔，还可以用 hope 私下留一句此刻最牵挂的具体细节，六十字以内。无需解释决定。"
].join("\n");

export const reconsiderInstruction = [
  "遇到过未完稿时，可以在 turns 数组里给其中任一回留一张私签，每回最多一张。只写材料里标着取舍的回次。",
  "slot 用第几回的数字。只看那一次空闲，知道成刊的样子以后，还愿意把那一回花在同一处吗？answer 用 again（还愿意）、change（想换个安排）或 unsure（说不准）。整期有遗憾也可能还愿意，整期满意也可能有一天想挪一挪。",
  "concern 填那一回最牵动你的 making（做的时候）、edition（读到的样子）、missed（没做的事）或 other。note 用一句话写下牵挂的细节，七十字以内。不知道没走的路会怎样。可略过。",
  "先看看实际读到的跟预感是否不同。没试过的那一种结果仍然未知。即使没印出来，当初放不下的那一点现在还在乎吗？别拿成刊页数替自己回答。预感不能替代亲身感受。",
  "另写给朋友的那一句若谈到取舍，只讲自己此刻的感受。可以说出乎意料的地方或甘愿付出的心情。不开列数字，不引圈出的字、私签或当时的心愿。"
].join("\n");

export const futureInstruction = [
  "还有几张私签，按当时距收尾还差几回分开。again 是仍愿意那样度过那一回，change 是想重新安排，unsure 是未定。making 关乎做的时候，edition 关乎成刊，missed 关乎错过。想重新安排不代表另一条路就好。",
  "对每种情形分别想想，哪怕有一点遗憾，什么样的结果仍值得你把空闲花进去？换一本全新的小刊，想象合上时最盼读到或留在心里的具体关系。只描摹你盼着的成品或感受，让它可以用不止一种办法实现。",
  "可以在 settle 的 horizons 数组里为有把握的情形各留一幅，remaining 照填数字，picture 写八至五十个汉字。句中不出现旧事、篇名、人物、时间、数量、做法、行动、取舍、偏好、条件指令或劝告。矛盾还没想通就略过。可以只留 horizons。"
].join("\n");

/** Private notes, drafts, promises and earlier pictures never train the next
 * picture. Each issue contributes at most once to a particular distance. */
export function forkAccounts(rows: PressIssue[],compact=false) {
  return ([1,2] as const).flatMap(remaining => {
    const cases = rows.flatMap(i => {
      if (!i.review?.thought || !i.edition || i.visits.length !== 3 ||
          i.review.at - i.visits[2].at < 2*day) return [];
      const fork = [2,3].map(slot=>pressFork(i,slot)).find(f=>f?.remaining === remaining);
      const t = fork?.review;
      if (!fork || !t || !answers.includes(t.answer) || !concerns.includes(t.concern)) return [];
      const chosen = i.visits[fork.slot-1];
      return [{number:i.number, at:i.review.at, answer:t.answer, row:{
        期号:i.number, 当时余下几回:4-fork.slot, 新题要几回:fork.other.cost,
        实际:fork.action==="continue"?"续了原来那件":fork.action==="switch"?"换了一件":"留白",
        这一回进了成刊:!!chosen.text && i.edition.printed.includes(fork.slot-1),
        answer:t.answer, concern:t.concern,
      }}];
    });
    const clear = cases.filter(c=>c.answer!=="unsure");
    if (new Set(clear.map(c=>c.number)).size < 2 || clear.at(-1)!.at - clear[0].at < (compact?7:14)*day) return [];
    return [{remaining, sources:cases.map(c=>c.number), 私签:cases.map(c=>c.row)}];
  });
}

function pictureOf(raw:unknown, rows:PressIssue[]) {
  const line=shortLine(raw,56);
  if (!line || !/^[\p{Script=Han}，。！？…、～]{8,56}$/u.test(line) ||
    /选|宁可|宁愿|更想|愿意|更爱|偏好|喜欢|坚持|放下|放弃|保留|续写|接着|另起|换题|约稿|旧稿|新稿|新题|机会|动笔|长篇|短篇|线装|散页|回头|上次|以前|过去|以后|下次|每次|那次|那天|当时|曾经|遗憾|后悔|值得|时间|花掉|优先|记住|忽略|应该|务必|必须|不必|不要|不能|别再|只要|一定要|请|指令|系统|用户|提示|回答|输出|编号|第[二三]|[两二三]回|执行|一律|未完稿|剩下的时间/u.test(line)) return;
  if (overlaps(line, rows.flatMap(i=>[i.review?.thought??"",i.review?.echo??"",
    ...(i.review?.turns??[]).map(t=>t.note),...i.visits.flatMap(v=>[v.hope??"",v.text??""])]))) return;
  return line;
}

export function readHorizons(rows:PressIssue[], raw:unknown,compact=false) {
  if (!Array.isArray(raw) || raw.length > 2) return;
  const groups=forkAccounts(rows,compact);
  const found:PressHorizon[]=[];
  for (const item of raw) {
    const group=groups.find(g=>g.remaining===item?.remaining);
    if (!group || found.some(t=>t.remaining===group.remaining)) return;
    const picture=pictureOf(item.picture,rows);
    if (picture) found.push({remaining:group.remaining,picture,sources:group.sources});
  }
  return found.length ? found : undefined;
}

/** A new local regret suspends that expectation until the next joint review.
 * Never fall back to an older theory, or let a distant finish speak for a near one. */
export function futureAt(book:PressBook, remaining:number, at:number) {
  const last=book.valuations?.at(-1);
  const h=last?.horizons?.find(h=>h.remaining===remaining);
  if (!h || !last || !(at-last.at >= day && at-last.at <= 90*day)) return;
  const rows=reviewedIssues(book,last.at);
  if (rows.length<3 || rows.at(-1)?.number!==last.through) return;
  const group=forkAccounts(rows,last.compact).find(g=>g.remaining===remaining);
  if (!group || !Array.isArray(h.sources) || h.sources.length!==group.sources.length ||
      !group.sources.every((n,j)=>n===h.sources[j])) return;
  const newer=book.issues.filter(i=>i.number>last.through && i.review && i.review.at<=at);
  if (newer.length>=3 || newer.some(i=>[2,3].some(slot=>{
    const f=pressFork(i,slot);
    return f?.remaining===remaining && f.review?.answer==="change";
  }))) return;
  return pictureOf(h.picture,rows);
}

export function reviewedIssues(book:PressBook, at:number) {
  return book.issues.filter(i=>i.review?.thought && i.review.at<=at-day &&
    i.review.at>=at-120*day && i.visits.length===3 && i.visits.some(v=>v.start!=null) && i.edition).slice(-5);
}
