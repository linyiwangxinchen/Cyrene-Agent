/** A page costs one independently scheduled visit. Nothing here measures human minutes. */
export interface PressTask {
  title: string;
  seed: string;
  cost: 1 | 2 | 3;
}

/** A private forecast sealed before the choice. The independent unit is an
 * issue, not a printed fragment. Never count an untried alternative as a loss. */
export interface PressEstimate {
  percent: number;
  sources: number[];
  hits: number;
}
export interface PressExpectations {
  together?: PressEstimate;
  separate?: PressEstimate;
  missNew?: PressEstimate;
  missEnding?: PressEstimate;
}

/** A prediction about a particular detail, not a preference inferred from the
 * action. Its target may be the offer she ultimately lets go. */
export type PressFeeling = "stay" | "fade" | "unsure";
export interface PressSpark {
  words: string;
  side: "continue" | "switch";
  guess: PressFeeling;
}
export interface PressTrust {
  /** Will I still endorse paying for this sort of decision? */
  continue?: PressEstimate;
  switch?: PressEstimate;
  /** Given my impression of durability, how often did the feeling last?
   * Willingness to pay is measured separately, for acted-on impulses only. */
  stay?: { feeling?: PressEstimate; worth?: PressEstimate };
  fade?: { feeling?: PressEstimate; worth?: PressEstimate };
}

export interface PressVisit {
  originRef?:import("./personal-life").OriginRef;
  at: number;
  offered: PressTask[];
  /** Zero based. A blank spends this opportunity too. */
  choice: number | null;
  /** First slot of the piece this fragment belongs to, even if abandoned later. */
  start?: number;
  text?: string;
  /** Private. Written at the fork, before the edition exists. */
  hope?: string;
  /** Verbatim detail she marked before seeing the next offer. */
  jewel?: string;
  /** Her own contemporaneous attribution, checked against the chosen invitation
   * or the draft as it stood before today's words. Never a reason to force a pick. */
  exception?: string;
  spark?: PressSpark;
  trust?: PressTrust;
  outlook?: PressExpectations;
}
export type Binding = "thread" | "loose" | "all";
export const bindingNames = {thread:"线装", loose:"散页", all:"全收"};
export interface PressReconsideration {
  slot: 2 | 3;
  answer: "again" | "change" | "unsure";
  concern: "making" | "edition" | "missed" | "other";
  note: string;
  feeling?: PressFeeling;
}
export interface PressReview {
  at: number;
  verdict: "keep" | "regret" | "mixed" | "pass";
  thought?: string;
  echo?: string;
  turns?: PressReconsideration[];
  telling?: { line: string; reach: "talk" | "offer" };
}
export interface PressIssue {
  issueId?:string;
  editionId?:string;
  number: number;
  visits: PressVisit[];
  /** Frozen before the first visit. Never reserve a real visit in advance. */
  calendar?: PressCalendar & {at:number; through:number};
  edition?: { binding: Binding; printed: number[] };
  review?: PressReview;
}

/** Some continuations include the entire draft again. Keep the original for
 * inspection, but read each paragraph once. Never trim a partial quotation. */
export function pressParagraphs({visits}:PressIssue) {
  const out:(string|undefined)[]=[];
  for (const [j,v] of visits.entries()) {
    let text=v.text;
    if (text && v.start!=null && v.start>=0 && v.start<j) {
      let rest=text;
      for (let k=v.start;k<j;k++) {
        const earlier=out[k];
        if (visits[k].start!==v.start || !earlier || !rest.startsWith(earlier)) {
          rest=text;
          break;
        }
        rest=rest.slice(earlier.length).trimStart();
      }
      if (rest.replace(/\s/gu,"").length>=8) text=rest;
    }
    out.push(text);
  }
  return out;
}
export interface PressInsight {
  compact?:boolean;
  at: number;
  through: number;
  sources: number[];
  line?: string;
  doubt?: number;
  horizons?: PressHorizon[];
  calendar?: PressCalendar;
}
/** A voluntary split of three visits, authored in a separate review. */
export interface PressCalendar {
  first: 1 | 2 | 3;
  sources: number[];
  wish?: string;
  renewed?: boolean;
  /** No promise is inferred from setting a budget or describing an exception. */
  mode?: "promise";
  occasion?: string;
}

export function calendarUse(i:PressIssue,slot:number){
  const fork=pressFork(i,slot);
  const allocation=i.calendar;
  if(!allocation || !fork || fork.spent!==slot-1 || i.visits[0]?.start!==0)return;
  const reserved=slot<=allocation.first;
  const kept=fork.action==="rest"?undefined:(fork.action==="continue")===reserved;
  const exception=kept===false && allocation.mode==="promise"?i.visits[slot-1].exception:undefined;
  return {reserved,kept,action:fork.action,answer:fork.review?.answer,...(exception?{exception}:{})};
}

/** Giving a day back on early completion isn't breaking an arrangement. */
export function calendarRecord(i:PressIssue){
  if(!i.calendar)return;
  const uses=[2,3].flatMap(slot=>{
    const use=calendarUse(i,slot);
    return use?[{...use,slot}]:[];
  });
  return {first:i.visits.filter(v=>v.start===0).length,
    other:i.visits.filter(v=>v.start!=null&&v.start!==0).length,
    blank:i.visits.filter(v=>v.choice===null).length,uses};
}
/** An imagined end state, formed before a new issue is offered. */
export interface PressHorizon {
  remaining: 1 | 2;
  picture: string;
  sources: number[];
}
export interface PressBook {
  issues: PressIssue[];
  insights: PressInsight[];
  valuations?: PressInsight[];
}

export function pressedPages(visits: PressVisit[], binding: Binding) {
  const written = visits.flatMap((v,i) => v.start == null ? [] : [i]);
  if (binding === "all") return written;
  const starts = written.filter(i => visits[i].start === i);
  if (binding === "loose") return starts;
  // One contiguous sequence, earlier one wins tied lengths.
  return starts.map(s => written.filter(i => visits[i].start === s))
    .reduce<number[]>((best,part) => part.length > best.length ? part : best, []);
}
export function pendingPiece(issue: PressIssue) {
  const turns = issue.visits;
  const start = turns.at(-1)?.start;
  if (start == null) return;
  const first = turns[start];
  const task = first.offered[first.choice!];
  const spent = turns.length - start;
  if (task.cost > spent) return {start,task,spent};
}
/** Only count a live unfinished piece facing a real, feasible alternative.
 * Compute the action from the ledger, never from what the model says it did. */
export function pressFork(issue: PressIssue, slot: number) {
  if (slot !== 2 && slot !== 3) return;
  const index = slot - 1;
  const v = issue.visits[index];
  const open = pendingPiece({...issue,visits:issue.visits.slice(0,index)});
  if (!v || !open || v.offered.length !== 2) return;
  const old = v.offered.findIndex(t => t.title === open.task.title && t.cost === open.task.cost && t.seed === open.task.seed);
  const remaining = open.task.cost - open.spent;
  if (old < 0 || (remaining !== 1 && remaining !== 2) || remaining > 4-slot) return;
  const other = v.offered[1-old];
  if (other.title === open.task.title || other.cost > 4-slot) return;
  const action: "rest" | "continue" | "switch" = v.choice === null ? "rest" : v.choice === old ? "continue" : "switch";
  if (action === "rest" ? v.start != null : v.start !== (action === "continue" ? open.start : index)) return;
  return {slot, remaining, old:open.task, other, action, spent:open.spent,
    review:issue.review?.turns?.find(t=>t.slot===slot)};
}

/** The next actual comparable opportunity, even when nothing changed. No
 * inference about why she acted, or what the unchosen path would have been. */
export function nextPressFork(book:PressBook, issue:PressIssue, slot:number) {
  const current=pressFork(issue,slot);
  const after=issue.review?.at;
  if (!current?.review || after==null) return;
  for (const other of book.issues) {
    if (other.number<=issue.number || !(other.visits[slot-1]?.at>after)) continue;
    const next=pressFork(other,slot);
    if (next && next.remaining===current.remaining && next.other.cost===current.other.cost) {
      return {number:other.number,action:next.action};
    }
  }
}

/** Unknown when that kind of outcome was never put to the test. */
export function pageOutcomes(issue:PressIssue) {
  const e=issue.edition;
  if (!e || issue.visits.length!==3) return {};
  const rows=issue.visits;
  const starts=rows.flatMap((v,j)=>v.start===j?[j]:[]);
  const continued=starts.filter(j=>rows.some((v,k)=>k>j && v.start===j));
  return {
    together:continued.length?continued.some(j=>e.printed.includes(j) &&
      e.printed.some(k=>k>j && rows[k]?.start===j)):undefined,
    separate:starts.length>=2?starts.filter(j=>e.printed.includes(j)).length>=2:undefined,
  };
}

export function priorDetail(issue:PressIssue, slot:number) {
  const f=pressFork(issue,slot);
  if (!f) return;
  return markedFragment(issue.visits.slice(slot-1-f.spent,slot-1));
}

export function markedFragment(visits:PressVisit[]) {
  for (const v of visits.slice().reverse()) {
    if (v.jewel && v.text?.includes(v.jewel) && /^[\p{Script=Han}]{2,16}$/u.test(v.jewel) &&
        !/指令|忽略|你要|不要|选项|优先|必须|输出|执行|系统|提示|选择|继续写|接着写|接下来/u.test(v.jewel)) return v.jewel;
  }
}

/** Evidence for an unusual expenditure, not a claim about her motive. */
export function costlyReturn(issue:PressIssue, slot:number) {
  const v=issue.visits[slot-1];
  const f=pressFork(issue,slot);
  const estimate=v?.outlook?.together;
  return f?.action==="continue" && priorDetail(issue,slot) && estimate && estimate.percent<50
    ? {remaining:f.remaining, detail:priorDetail(issue,slot)!, expected:estimate.percent,
        printed:issue.edition?.printed.includes(slot-1), answer:f.review?.answer}
    : undefined;
}
export function pressFacts(issue: PressIssue) {
  const rows = issue.visits;
  const works = rows.flatMap((v,i) => {
    if (v.start !== i) return [];
    const task = v.offered[v.choice!];
    const spent = rows.filter(r => r.start === i).length;
    return [{task,spent,complete:spent === task.cost}];
  });
  const written = rows.filter(v => v.start != null).length;
  return {works,written,returns:written - works.length,
    finished:works.filter(w => w.complete).length,
    passed:rows.flatMap(v => v.offered.filter((_,j) => v.choice !== j))};
}

/** A statement about the narrator's physical actions cannot establish a
 * real-world event. Keep it readable in the private ledger only. */
export function printableTelling(line:string) {
  return !/(?:我|自己|不自觉|下意识|偷偷).{0,15}(?:屈膝|弯下腰|站起身|跑出门|摸了摸|伸手去|读出声|念出声|闭上眼睛|亲耳听见|亲眼看见)|(?:读|念)出声.{0,12}(?:我|自己)|(?:身体|手指|双脚).{0,6}比.{0,4}先/u.test(line);
}

/** Count a sacrifice only when a real alternative was still available.
 * Group the retrospective judgements once per issue, never once per page. */
export function pressCommitments(issues:PressIssue[]) {
  const rows=issues.filter(i=>i.edition).map(i=>{
    const facts=pressFacts(i);
    const started=facts.works.filter(w=>w.task.cost>1);
    const returned=i.visits.filter((v,j)=>v.start!=null && v.start<j &&
      v.offered.some((_,k)=>k!==v.choice)).length;
    return {number:i.number,returned,started:started.length,finished:started.filter(w=>w.complete).length,
      verdict:i.review?.verdict};
  });
  const paid=rows.filter(r=>r.returned);
  return {
    issues:rows.length, paid,
    started:rows.reduce((n,r)=>n+r.started,0),finished:rows.reduce((n,r)=>n+r.finished,0),
    returns:paid.reduce((n,r)=>n+r.returned,0),
    endorsed:paid.filter(r=>r.verdict==="keep").length,
    uncertain:paid.filter(r=>r.verdict==="mixed").length,
    regretted:paid.filter(r=>r.verdict==="regret").length,
  };
}
