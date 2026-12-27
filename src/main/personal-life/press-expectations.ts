import {
  pageOutcomes, pressFork, type PressBook, type PressEstimate, type PressExpectations, type PressIssue,
} from "../../shared/little-press";

const day=86_400_000;
type Observation={issue:PressIssue; value:boolean};
function estimate(samples:Observation[],compact:boolean):PressEstimate|undefined {
  if(samples.length<2 || samples.at(-1)!.issue.review!.at-samples[0].issue.review!.at<(compact?7:14)*day) return;
  const hits=samples.filter(s=>s.value).length;
  // A uniform prior keeps a run of two successes from becoming a promise.
  return {percent:Math.round(100*(hits+1)/(samples.length+2)),hits,sources:samples.map(s=>s.issue.number)};
}

function reconsidered(i:PressIssue, action:"continue"|"switch", remaining:number) {
  for(const slot of [2,3]){
    const f=pressFork(i,slot);
    if(!f || f.remaining!==remaining || f.action!==action)continue;
    if(f.review?.answer==="change")return true;
    if(f.review?.answer==="again")return false;
  }
}

/** No printing rule, choice prompt, plot, desired future or other forecast is an
 * observation. The only feedback is what was printed and what she would redo. */
export function expectations(book:PressBook, at:number, remaining:number,compact=false):PressExpectations|undefined {
  const eligible=book.issues.filter(i=>i.visits.length===3 && i.edition && i.review?.thought &&
    i.review.verdict!=="pass" && i.review.at<=at-day && i.review.at>=i.visits[2].at+2*day);
  const last=eligible.at(-1)?.review?.at;
  if(!last || last<at-90*day || (remaining!==1 && remaining!==2))return;
  const rows=eligible.filter(i=>i.review!.at>=last-120*day).slice(-7);
  if(rows.length<3 || new Set(rows.map(i=>i.number)).size!==rows.length)return;
  const from=(observe:(issue:PressIssue)=>boolean|undefined)=>estimate(rows.flatMap(issue=>{
    const value=observe(issue);
    return value===undefined?[]:[{issue,value}];
  }),compact);
  const together=from(i=>pageOutcomes(i).together);
  const separate=from(i=>pageOutcomes(i).separate);
  const missNew=from(i=>reconsidered(i,"continue",remaining));
  const missEnding=from(i=>reconsidered(i,"switch",remaining));
  if(together||separate||missNew||missEnding)return {together,separate,missNew,missEnding};
}

export function imaginedPages(outlook:PressExpectations|undefined) {
  if(!outlook?.together && !outlook?.separate)return;
  return {
    同篇有后文时开头与后文能一起收入:outlook.together?.percent,
    写了不同篇时能看到不止一篇的开头:outlook.separate?.percent,
  };
}

export function personalCost(outlook:PressExpectations|undefined) {
  if(!outlook?.missNew && !outlook?.missEnding)return;
  return {
    错过新题来续篇后想重新安排这一天:outlook.missNew?.percent,
    放下未完稿换题后想重新安排这一天:outlook.missEnding?.percent,
  };
}

export const choosingInstruction=[
  "给这次空闲做决定。可以先在心里试翻合上时的本子，再想想眼前真正舍不得的东西。只按尚需的回数考虑余下的日子，今天放过的题不保证再来。",
  "预感是你自己对未来的粗略估计，数值是百分比。缺一项就是还没把握。能否一同收入和自己隔些天还肯不肯这样花时间，是两件事。实际排印仍然未知。",
  "今天这段即便只留在私稿里，也可能本身就让你觉得值得。你圈过的字只是你在意过的细节，也可以放它停在这里。两件事都可以破例，自己决定。千万别替以后那一回把话写完。",
].join("\n");

export const markInstruction="若今天写的是还要回来才能完成的一篇，并且里头真有一处即使没人读你也放不下，可在 jewel 里圈出今天正文中连续的二至十六个汉字。不做承诺，不用概括，不勉强留。";
