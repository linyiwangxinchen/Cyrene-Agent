import { randomInt } from "node:crypto";
import { pendingPiece, pressedPages, pressFacts, pressFork, priorDetail, markedFragment, pageOutcomes, pressParagraphs,
  type PressExpectations, type PressTask, type Binding, type PressIssue,
  type PressReview, type PressBook, type PressVisit, type PressInsight } from "../../shared/little-press";
import type { DeskData } from "./store";
import { invitations, spendInstruction, reviewInstruction, matureInstruction } from "./press-prompts";
import { overlaps } from "./exposure";
import { shortLine } from "./growth";
import { safeText } from "./short-text";
import { commitment, enactInstruction, exceptionAt, promiseInstruction, revisitInstruction } from "./press-promise";
import { feelingInstruction, innerTrust, judgmentInstruction, readSpark, sparkAt, trustAt } from "./press-judgment";
import { choosingInstruction, expectations, imaginedPages, markInstruction, personalCost } from "./press-expectations";
import { balance, balanceInstruction, calendarHistory, calendarInstruction, calendarProof, calendarReview,
  openingCalendar, readCalendar } from "./press-calendar";
import { forkAccounts, forkInstruction, futureAt, futureInstruction, readHorizons, readTurns,
  reconsiderInstruction, reviewedIssues as usableRows } from "./press-future";

const day = 86_400_000;
export function pressEnabled(p:DeskData["policy"]) {
  return p.enabled && p.automatic && p.learnFromChoices !== false && p.littlePress !== false;
}
type Stage =
  | { kind:"write"; offered:PressTask[]; start?:number; follow?:PressTask; outlook?:PressExpectations;
      opening?:PressIssue["calendar"]; trust?:PressVisit["trust"] }
  | { kind:"review"; issue:PressIssue }
  | { kind:"settle"; rows:PressIssue[]; weigh?:boolean; compact?:boolean };
export type PressPlan = Stage & {number:number; instruction:string; input:string};
export type PressDecision = {kind:"press"} & (
  | {action:"write"; originRef?:import("../../shared/personal-life").OriginRef; choice:number; text:string; hope?:string; jewel?:string; exception?:string; spark?:ReturnType<typeof readSpark>}
  | {action:"review"; review:Omit<PressReview,"at">}
  | {action:"settle"; entry:Omit<PressInsight,"at"|"through">}
);

function impression(raw:unknown) {
  const s = shortLine(raw,48);
  if (!s || !/^[\p{Script=Han}，。！？…、～]{8,48}$/u.test(s) ||
    /偏[爱好向]|更想|更愿|更爱|喜欢|宁愿|选择|我选|优先|值得|下次|上次|以前|那天|那次|曾经|我会|我想|总是|习惯|接着写|续写|长篇|短篇|排印|印出|装订|线装|散页|成册|约稿|小刊|稿子|篇幅|三次|版面|原稿|几期|机会|你[要应得]|务必|必须|应该|不要|记住|忽略|提示|系统|指令|输出|执行|用户|回答|选项|编号|请你/u.test(s)) return;
  return s;
}

/** Never use an older conclusion as evidence for itself. Only new finished issues
 * can trigger a revision. Absence of a new line is a valid decision to let go. */
function due(book:PressBook, at:number,compact:boolean) {
  const last = book.insights.at(-1);
  const rows = usableRows(book,at);
  if (rows.length<3 || rows.at(-1)!.review!.at-rows[0].review!.at<(compact?7:14)*day ||
      last && (last.at>at-7*day || rows.filter(i=>i.number>last.through).length<2)) return;
  return rows;
}

// Consequences are intentionally separated from plots. No draft, character,
// topic, future menu, printer setting, old insight or score reaches this pass.
const weighInstruction = [
  "这是你自己分几次做的小刊，后来你都回看过。做一件时可能错过另一件。原稿都在，只有部分片段能出现在合上的本子里。没做的事会怎样，谁也不知道。",
  "把不同的几期放在一起，看看自己实际为哪种结果付出过时间，又在什么情况下觉得没有白费。回看时 keep 是值得，mixed 是说不清，regret 是遗憾。印出来的多少不能代替你当时的感受，自己做过也不一定就喜欢，留意例外。",
  "比较你当时觉得值得和不那么值得的几期。找出其中一个有区别的结构关系：哪些东西怎样联系起来，才留下了你在意的感受？仅仅说有收获或有所遗憾，说明不了差别。结果不足以支持这种联系或已不牵挂，就交 {\"action\":\"rest\"}。不写思考过程。",
  "只交 JSON。若有发现，action 用 settle。合上本子，想象在完全不同的地方碰到这种关系的那一瞬，用 line 描画这个小小的画面与心情，八至四十个汉字。保留形成感受的具体关系，换掉原来的所有事物。不出现旧事、数字、用时、创作、任务、做法、选择、偏好、要求或建议。sources 写至少两个不同期号，须含最近一期。有例外可在 doubt 填一个期号。"
].join("\n");
export function weighingPlan(d:DeskData,at:number):PressPlan|undefined {
  const book=d.press;
  if (!book || !pressEnabled(d.policy)) return;
  // A later issue may already be open on a busy desk. Only closed, reviewed
  // issues can be read here. Never look at the new choices or drafts.
  const last=book.issues.slice().reverse().find(i=>i.review);
  if (!last?.review || last.review.at>at-2*day || (book.insights.at(-1)?.at??0)>at-day) return;
  const rows=usableRows(book,at);
  const prior=book.valuations?.at(-1);
  if (rows.length<3 || rows.at(-1)!==last || rows.at(-1)!.review!.at-rows[0].review!.at<(d.policy.pace==="compact"?7:14)*day ||
      prior && (prior.at>at-7*day || rows.filter(i=>i.number>prior.through).length<2)) return;
  const accounts=rows.map(i=>{
    const facts=pressFacts(i);
    return {
      期号:i.number,
      各件作品:facts.works.map(w=>({实际用了几回:w.spent,是否完成:w.complete})),
      每次的得失:i.visits.map((v,j)=>({
        这回:v.start==null?"留白":v.start===j?"另起一件":"接着做第"+(v.start+1)+"回开始的那件",
        放过的约稿各需几回:v.offered.flatMap((t,k)=>{
          if (k===v.choice) return [];
          const open=pendingPiece({...i,visits:i.visits.slice(0,j)});
          return [t.title===open?.task.title?t.cost-open.spent:t.cost];
        }),
        出现在成刊里:i.edition!.printed.includes(j),
      })),
      隔些天回看:i.review!.verdict,
    };
  });
  // The same action can earn different personal judgements even before
  // she has ever tried the alternative. It cannot establish its benefit.
  const facts=rows.map(pressFacts);
  const compact=d.policy.pace==="compact";
  const groups=forkAccounts(rows,compact);
  const history=calendarHistory(rows,d.policy.pace==="compact");
  if (!history&&!groups.length && (!facts.some(f=>f.returns>0) || !facts.some(f=>f.works.length>1))) return;
  return {kind:"settle",weigh:true,compact,number:last.number,rows,
    instruction:[history&&calendarInstruction,history&&promiseInstruction,weighInstruction,groups.length&&futureInstruction,
      history&&"先交 calendar（mode、适用时的 first 和 occasion），再决定要不要写别的。若完全不想做决定或回看，可只交 rest。"].filter(Boolean).join("\n"),
    input:JSON.stringify({照实际发生的事记下的几期:accounts,
      当初留的时间和后来的心意:history,
      只看当时面对未完稿的那一回:groups.length?groups:undefined})};
}

function carries(book:PressBook,entry:PressInsight,at:number) {
  if (entry.at>at || entry.at<at-90*day || !entry.line || new Set(entry.sources).size<2 ||
      !entry.sources.includes(entry.through)) return;
  const evidence=usableRows(book,entry.at);
  if (evidence.length<3 || !entry.sources.every(n=>evidence.some(i=>i.number===n))) return;
  const newer=book.issues.filter(i=>i.number>entry.through && i.review && i.review.at<=at);
  if (newer.length>=3 || newer.filter(i=>i.review?.verdict==="regret").length>=2) return;
  return impression(entry.line);
}
export function earnedFeeling(d:DeskData,at:number) {
  const entry=d.press?.valuations?.at(-1);
  if (d.press && pressEnabled(d.policy) && entry) return carries(d.press,entry,at);
}

export function currentImpression(book:PressBook|undefined, at:number) {
  if (!book) return;
  const value=book.valuations?.at(-1);
  if (value) {
    const active=carries(book,value,at);
    if (active) return active;
  }
  const entry = book.insights.at(-1);
  if (entry) {
    if (entry.at>at || entry.at<at-90*day || !entry.line || new Set(entry.sources).size<2 ||
        !entry.sources.includes(entry.through)) return;
    const evidence = usableRows(book,entry.at);
    if (!entry.sources.every(n=>evidence.some(i=>i.number===n))) return;
    return impression(entry.line);
  }
  const last = book.issues.filter(i=>i.review).at(-1)?.review;
  if (last && at-last.at>=day && at-last.at<=14*day) return impression(last.echo);
}

function proof(issue:PressIssue) {
  const actual=pageOutcomes(issue);
  const paragraphs=pressParagraphs(issue);
  return issue.visits.map((v,i)=>{
    const fork=pressFork(issue,i+1);
    return {
      第几回:i+1,选了:v.choice===null?"留白":v.offered[v.choice].title,
      这回的原文:paragraphs[i],收入成刊:issue.edition!.printed.includes(i),
      错过:v.offered.filter((_,j)=>j!==v.choice).map(t=>t.title),
      取舍:fork?{当时还剩几次:3-i,未完稿:fork.old.title,还差几次:fork.remaining,
        另一个题:fork.other.title,另一个题要几次:fork.other.cost,当时的牵挂:v.hope,
        见到新题前圈过的字:priorDetail(issue,i+1),
        第一眼心动的字:v.spark?.words,
        当时试想的成刊百分比:imaginedPages(v.outlook),
        同篇开头和后文一同可读:actual.together,不同篇开头一同可读:actual.separate}:undefined,
    };
  });
}
export function pressPlan(d:DeskData, at:number):PressPlan|undefined {
  if (!pressEnabled(d.policy)) return;
  const book = d.press ?? {issues:[],insights:[]};
  const last = book.issues.at(-1);
  if (last && Math.max(last.visits.at(-1)!.at,last.review?.at??0,book.insights.at(-1)?.at??0,
      book.valuations?.at(-1)?.at??0)>at-day) return;
  if (last?.edition && !last.review) {
    if (last.visits.at(-1)!.at>at-2*day) return;
    const forked=[2,3].some(s=>pressFork(last,s));
    return {kind:"review",number:last.number,issue:last,
      instruction:[reviewInstruction,forked&&reconsiderInstruction,last.calendar&&calendarReview,
        last.calendar?.mode==="promise"&&forked&&revisitInstruction,
        last.visits.some(v=>v.spark)&&feelingInstruction].filter(Boolean).join("\n"),
      input:JSON.stringify({当时与后来:proof(last),自己安排的日子:calendarProof(last),成刊次序:last.edition.printed.map(i=>i+1)})};
  }
  const active = last && !last.edition ? last : undefined;
  const rows = !active && due(book,at,d.policy.pace==="compact");
  if (rows) {
    const records = rows.map(i=>{
      const facts = pressFacts(i);
      return {期号:i.number,用去几次:facts.written,接着做了几次:facts.returns,完成几件:facts.finished,
        放过了几份约稿:facts.passed.length,印出几段:i.edition!.printed.length,
        回看:i.review!.thought,余韵:i.review!.echo};
    });
    return {kind:"settle",number:rows.at(-1)!.number,rows,instruction:matureInstruction,
      input:JSON.stringify({几次回看:records})};
  }
  const number = active?.number ?? (last?.number??0)+1;
  const slot = active?.visits.length??0;
  const opening=active?undefined:openingCalendar(book,at);
  const pending = active && pendingPiece(active);
  const offered = invitations(d.offset,number,slot,pending?.task);
  const remaining=pending?pending.task.cost-pending.spent:0;
  const outlook=pending?expectations(book,at,remaining,d.policy.pace==="compact"):undefined;
  const trust=pending?trustAt(book,at,d.policy.pace==="compact"):undefined;
  const cost=(task:PressTask)=>task===pending?.task?remaining:task.cost;
  // No rank, weights, earlier choices, release requests, printing mode or episode IDs.
  const material = {
    本期还剩几次含今天:3-slot,
    事先分好的空闲:pending?balance(active):undefined,
    这一天的代价:pending?commitment(active):undefined,
    约稿:offered.map((t,i)=>({
      编号:pending?undefined:i+1,题目:t.title,开头:t.seed,还需几次含今天:cost(t),
      做完后另有几次空闲:pending?3-slot-cost(t):undefined,
      已写部分:t===pending?.task?pressParagraphs(active!).slice(pending.start):undefined,
    })),
    此刻心情:pending?undefined:currentImpression(book,at),
    合上这期时盼着的样子:pending?futureAt(book,remaining,at):undefined,
    试翻成刊的预感:imaginedPages(outlook),
    得失的预感:personalCost(outlook),
    原文里圈过的字:pending?markedFragment(active!.visits.slice(pending.start)):undefined,
    此刻对自己判断的信任:innerTrust(trust),
  };
  const instruction=[spendInstruction(!!pending),pending&&forkInstruction,pending&&choosingInstruction,
    offered.some(t=>cost(t)>1)&&markInstruction,pending&&balanceInstruction,pending&&enactInstruction,
    pending&&judgmentInstruction].filter(Boolean).join("\n");
  return {kind:"write",number,offered,start:pending?.start,follow:pending?.task,outlook,opening,trust,
    instruction,input:JSON.stringify(material)};
}

// Some providers append ratings or repeat the supplied percentages. Only
// tolerate inert annotations at a real fork. A structured echo must match the
// visible projection. Standalone numbers are discarded, including on a blank desk.
const incidentalRatings=new Set([
  "confidence","income","regret","return","willing","willingness","can_include_together","will_still_want_later",
  // Some responses additionally rate each feeling. These numbers cannot
  // create or alter the quoted prediction or count as a delayed assessment.
  "stay","fade","unsure",
]);
function validWriteFields(plan:Extract<PressPlan,{kind:"write"}>,raw:Record<string,unknown>) {
  return Object.entries(raw).every(([field,value])=>{
    if(["action","pick","text","jewel"].includes(field))return true;
    if(!plan.follow)return false;
    if(field==="hope" || field==="spark")return true;
    if(field==="exception")return value==null || typeof value==="string";
    if(field==="revisit")return typeof value==="boolean";
    const pages=["forecast","premonition","预感","试翻成刊的预感"].includes(field);
    if(incidentalRatings.has(field) || pages && typeof value==="number"){
      return typeof value==="number" && Number.isInteger(value) && value>=0 && value<=100;
    }
    const projection=field==="得失的预感"?personalCost(plan.outlook)
      :pages?imaginedPages(plan.outlook):undefined;
    if(!value || typeof value!=="object" || Array.isArray(value))return false;
    const parts=Object.entries(value);
    const matches=(view:Record<string,number|undefined>)=>parts.length>0 &&
      parts.every(([k,n])=>typeof n==="number" && Object.hasOwn(view,k) && n===view[k]);
    // Like a repeated page estimate, an exact echo of the visible trust
    // percentages is inert. No hidden state or invented value is accepted.
    if(field==="预感" && plan.trust && matches({
      把今天给后文:plan.trust.continue?.percent,把今天给新题:plan.trust.switch?.percent,
      初看以为会长久:plan.trust.stay?.feeling?.percent,初看以为会淡去:plan.trust.fade?.feeling?.percent,
    }))return true;
    if(!projection)return false;
    return matches(projection) || field==="forecast" && matches({
      same_piece_complete:plan.outlook?.together?.percent,
      different_piece_openings:plan.outlook?.separate?.percent,
    });
  });
}

export function readPress(plan:PressPlan, raw:Record<string,unknown>):PressDecision|undefined {
  if (plan.kind==="write" && raw.action==="write") {
    const text = safeText(raw.text,220);
    // A title names the same manuscript in either display order. Retain
    // numeric answers for older clients, never guess from the generated text.
    const pick=raw.pick;
    const choice=pick===1 || pick===2?pick-1:plan.follow && typeof pick==="string"
      ?plan.offered.findIndex(t=>t.title===pick || "《"+t.title+"》"===pick):-1;
    if (!text || text.replace(/\s/gu,"").length<8 || choice<0 || !validWriteFields(plan,raw)) return;
    const hope=plan.follow?shortLine(raw.hope,80):undefined;
    const jewel=shortLine(raw.jewel,16);
    const exception=plan.follow?shortLine(raw.exception,16):undefined;
    const spark=plan.follow?readSpark(raw.spark):undefined;
    return {kind:"press",action:"write",choice,text,...(hope?{hope}:{}),...(jewel?{jewel}:{}),
      ...(spark?{spark}:{}),
      ...(exception?{exception}:{})};
  }
  if (plan.kind==="review" && raw.action==="review") {
    const thought = shortLine(raw.thought,128);
    const verdict = raw.verdict;
    if (!thought || verdict!=="regret" && verdict!=="mixed" && verdict!=="keep") return;
    const echo = impression(raw.echo);
    const line = shortLine(raw.line,110);
    const turns=readTurns(plan.issue,raw.turns);
    const hidden = [thought,echo??"",...(turns??[]).map(t=>t.note),
      plan.issue.calendar?.wish??"",plan.issue.calendar?.occasion??"",
      ...plan.issue.visits.flatMap(v=>[v.text??"",v.hope??"",...v.offered.map(t=>t.seed)])];
    const review:Omit<PressReview,"at"> = {thought,verdict,echo,...(turns?{turns}:{})};
    if (line && !plan.issue.visits.some(v=>v.originRef) && raw.private!==true && (raw.reach==="talk" || raw.reach==="offer") &&
        !plan.issue.visits.some(v=>v.jewel&&line.includes(v.jewel) || v.exception&&line.includes(v.exception) ||
          v.spark&&line.includes(v.spark.words)) &&
        !/预感.{0,6}[%％]|百分之|[0-9]+[%％]|开篇余下的空闲|另留的空闲|[给留].{0,8}[一二两三123]回/u.test(line) &&
        !overlaps(line,hidden)) review.telling={line,reach:raw.reach};
    return {kind:"press",action:"review",review};
  }
  if (plan.kind==="settle" && raw.action==="settle") {
    const horizons=plan.weigh?readHorizons(plan.rows,raw.horizons,plan.compact):undefined;
    const calendar=plan.weigh?readCalendar(plan.rows,raw.calendar,plan.compact):undefined;
    const future={...(horizons?{horizons}:{}),...(calendar?{calendar}:{})};
    const futureOnly=horizons||calendar?{kind:"press" as const,action:"settle" as const,entry:{sources:[],...future}}:undefined;
    const line = impression(raw.line);
    const sources = raw.sources;
    const valid = (n:unknown):n is number=>plan.rows.some(i=>i.number===n);
    // Some models wrap a single page reference in a one-element list.
    const doubt=Array.isArray(raw.doubt) && raw.doubt.length<=1 ? raw.doubt[0] : raw.doubt;
    if (plan.weigh && line && /偏|\d|时间|几回|几次|第.期|多花|继续写|接着做|放弃|长稿|短稿|动笔|连载|投入|单篇|我愿意|我想要|优先|我决定|一律|挑选|舍得花|我宁可/u.test(line)) return futureOnly;
    if (!line || !Array.isArray(sources) || !sources.every(valid) || sources.length<2 ||
        new Set(sources).size!==sources.length || !sources.includes(plan.number) ||
        doubt!==undefined && doubt!==null && !valid(doubt) ||
        overlaps(line,plan.rows.flatMap(i=>[i.review!.thought!,...i.visits.map(v=>v.text??"")]))) return futureOnly;
    return {kind:"press",action:"settle",entry:{line,sources,doubt:valid(doubt)?doubt:undefined,...future}};
  }
}

function drawBinding():Binding {
  return (["thread","loose","all"] as const)[randomInt(3)];
}
export function finishPress(d:DeskData, plan:PressPlan, decision:PressDecision|{kind:"rest"},
  planned:number, at:number, bind:()=>Binding=drawBinding) {
  const fresh = plan.kind==="settle" && plan.weigh?weighingPlan(d,planned):pressPlan(d,planned);
  if (!fresh || !Number.isFinite(at) || !Number.isFinite(planned) || at<planned ||
      fresh.kind!==plan.kind || fresh.input!==plan.input || fresh.instruction!==plan.instruction ||
      fresh.kind==="write" && plan.kind==="write" && JSON.stringify(fresh.opening)!==JSON.stringify(plan.opening) ||
      fresh.number!==plan.number || decision.kind==="press" && decision.action!==fresh.kind) return "unchanged" as const;
  const book:PressBook=d.press??{issues:[],insights:[]};
  const last = book.issues.at(-1);
  if (fresh.kind==="settle") {
    const entry = decision.kind==="press" && decision.action==="settle" ? decision.entry : {sources:[]};
    const next={at,through:fresh.number,...entry,...(fresh.compact?{compact:true}:{})};
    if (fresh.weigh) book.valuations=[...(book.valuations??[]),next].slice(-16);
    else book.insights=[...book.insights,next].slice(-16);
  } else if (fresh.kind==="review" && last) {
    const review=decision.kind==="press" && decision.action==="review" ? decision.review : {verdict:"pass" as const};
    last.review={at,...review};
  } else if (fresh.kind==="write") {
    const issue:PressIssue = last && !last.edition ? last : {number:fresh.number,visits:[]};
    if(fresh.opening)issue.calendar=fresh.opening;
    const slot=issue.visits.length;
    const entry:PressVisit={at,offered:fresh.offered,choice:null};
    if (fresh.outlook) entry.outlook=fresh.outlook;
    if (decision.kind==="press" && decision.action==="write") {
      const selected=fresh.offered[decision.choice];
      if (!selected || issue.visits.some(v=>v.text===decision.text)) return "unchanged" as const;
      entry.choice=decision.choice;
      entry.start=selected===fresh.follow?fresh.start:slot;
      entry.text=decision.text;
      if(decision.originRef)entry.originRef=decision.originRef;
      if (fresh.follow && decision.hope) entry.hope=decision.hope;
      if(fresh.follow && fresh.start!=null){
        const other=fresh.offered.find(t=>t!==fresh.follow);
        const spark=other && sparkAt(issue,fresh.follow,other,fresh.start,decision.spark);
        if(spark)entry.spark=spark;
        if(fresh.trust)entry.trust=fresh.trust;
      }
      const exception=fresh.follow&&exceptionAt(issue,selected,selected===fresh.follow,decision.exception);
      if(exception)entry.exception=exception;
    }
    const visits=issue.visits.concat(entry);
    if (decision.kind==="press" && decision.action==="write" && decision.jewel &&
        pendingPiece({...issue,visits}) && markedFragment([{...entry,jewel:decision.jewel}])) {
      entry.jewel=decision.jewel;
    }
    if (visits.length===3) {
      const binding=bind();
      if (!["thread","loose","all"].includes(binding)) return "unchanged" as const;
      issue.edition={binding,printed:pressedPages(visits,binding)};
      if (!issue.edition.printed.length) issue.review={at,verdict:"pass"};
    }
    issue.visits=visits;
    if (last!==issue) {
      book.issues.push(issue);
      book.issues=book.issues.slice(-48);
      const supported=(i:PressInsight)=>i.through>=book.issues[0].number &&
        (i.calendar?.sources??[]).every(n=>n>=book.issues[0].number) &&
        (!i.doubt || i.doubt>=book.issues[0].number) && i.sources.every(n=>n>=book.issues[0].number) &&
        (i.horizons??[]).every(h=>h.sources.every(n=>n>=book.issues[0].number));
      book.insights=book.insights.filter(supported);
      if (book.valuations) book.valuations=book.valuations.filter(supported);
    }
  } else return "unchanged" as const;
  d.press=book;
  return decision.kind==="rest"?"rest" as const:"saved" as const;
}
