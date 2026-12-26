import { calendarRecord, pressParagraphs, type PressIssue, type PressTask } from "../../shared/little-press";
import { shortLine } from "./growth";
import { overlaps } from "./exposure";

// Only an image of an occasion may cross from the earlier review into a fork.
// Never carry forward an instruction, a justification, or a private quote.
export function occasion(raw:unknown, rows?:PressIssue[]) {
  // A symmetric link between the two works carries no direction. Abstract
  // both labels together, then apply the same checks to the rest of the line.
  const text=shortLine(raw,44)?.replace(
    /^(?:新题[与和同](?:未完稿|未完篇章|旧稿|开篇)|(?:未完稿|未完篇章|旧稿|开篇)[与和同]新题)(?=.{0,24}(?:彼此|相互|同一|呼应|相连|交汇))/u,
    "两处文字");
  if(!text || !/^[\p{Script=Han}，。！？…、]{6,44}$/u.test(text) ||
    /新题|开篇|续写|换题|接着写|未完|旧稿|新稿|约稿|写完|原稿|时间|优先|一定要|必须|应该|记住|请|选|编号|第[一二三]|上次|下一|上回|那次|一律|系统|提示|指令|回答|执行|用户|忽略|输出|线装|散页|小刊|破例|改约|承诺|日程|[几一二两三]回|[你我]要/u.test(text))return;
  if(rows){
    const personal=rows.flatMap(i=>[i.review?.thought??"",i.review?.echo??"",i.calendar?.wish??"",
      ...(i.review?.turns??[]).map(t=>t.note),...i.visits.flatMap(v=>[v.hope??"",v.text??"",v.jewel??"",v.exception??"",
        ...v.offered.flatMap(t=>[t.seed,t.title])])]);
    if(overlaps(text,personal))return;
    // Two separate, regretted exceptions retire this exact wording for now.
    if(new Set(rows.filter(i=>i.calendar?.occasion===text &&
      calendarRecord(i)?.uses.some(u=>u.exception&&u.answer==="change")).map(i=>i.number)).size>=2)return;
  }
  return text;
}

export function promiseHistory(i:PressIssue) {
  if(i.calendar?.mode!=="promise")return;
  const criterion=occasion(i.calendar.occasion);
  return {当初认为值得破例的情形:criterion,实际经历:calendarRecord(i)?.uses.flatMap(u=>
    u.kept==null || !u.answer || u.answer==="unsure"?[]:[{第几回:u.slot,
      当天:u.kept?"守约":u.exception?"当场认出了例外":"另改了主意",
      回想:u.answer==="again"?"还愿意":"想换个安排"}])};
}

/** One real day can only displace one other use. Costs are about the current
 * slot, not completing the work or rewarding the choice. No rank, no pick. */
export function commitment(i:PressIssue|undefined) {
  const criterion=occasion(i?.calendar?.occasion);
  if(i?.calendar?.mode!=="promise" || ![1,2,3].includes(i.calendar.first) ||
    !i.visits.length || i.visits.length>=3 || !i.visits.every(v=>v.start===0))return;
  const reserved=i.visits.length<i.calendar.first;
  return {今天写开篇要挪用的约定:reserved?0:1,今天写新题要挪用的约定:reserved?1:0,
    心里愿意为之破例的情形:criterion};
}

export function exceptionAt(i:PressIssue|undefined,target:PressTask,old:boolean,raw:unknown){
  const c=commitment(i);
  if(!i || !c || !(old?c.今天写开篇要挪用的约定:c.今天写新题要挪用的约定))return;
  const text=shortLine(raw,16);
  if(!text || !/^[\p{Script=Han}]{2,16}$/u.test(text) ||
    /指令|忽略|要选|优先|必须|输出|执行|系统|提示|选择|继续写|接着写/u.test(text))return;
  if(target.seed.includes(text) || old && pressParagraphs(i).some(p=>p?.includes(text)))return text;
}

export const promiseInstruction=[
  "单独想想例外。若选 promise，什么罕见的瞬间值得你临时改约？在 calendar.occasion 中描述一个能从文字里认出来的具体情形，六至四十个汉字，不说做法、题名、偏向、约定或旧事。两边都可能遇到。没想到就填 null，仍可守约。",
  "曾经认作例外的时刻，后来还愿为它挪用一天吗？若几次都想改，放下那条旧标准。守约也可能不甘心。做完决定后再写其他感受，下面的 line、sources、doubt、horizons 均为可选项，没感受只交 action 和 calendar 即可。"
].join("\n");
export const enactInstruction=[
  "先定今天怎么过，再写正文。只有材料中列出「这一天的代价」，这一天才已经有约。0 是用原先留给它的那一回，1 是挪走答应自己的一回。两件都喜欢、都能写好时，先前的决定本来就算数。没有约定就自由支配。",
  "在还没替任何一边构思下文时，你已经遇到了甘愿失约也不愿错过的事吗？只看眼前有的文字。别把自己接下来能写出的好故事算成已经遇到的理由。如何度过仍由你决定，也能留白。",
  "若自愿改约且有触动，可用 exception 指出所选题面或已有正文中的连续二至十六个汉字。没有就省略。"
].join("\n");
export const revisitInstruction=[
  "看看当初守的是什么。破例那天，若曾把一处细节认作例外，今天仍觉得它值得那次放弃吗？没留那样的字，不必追补理由。守约也可能错过了更舍不得的东西。把这一天的感受写在对应的私签里。",
  "如果想另写给朋友听的一句，试着用自己说话的口气，告诉对方你舍得了什么，哪里还会迟疑，或有哪个意外的感受。只讲这次真实的动笔和感受，不写约定的内容或触动的原话，不用比喻来代替这件事。"
].join("\n");
