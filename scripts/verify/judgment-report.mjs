// Offline first. Compare answers as recorded, not motivations inferred from prose.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
const dir=path.resolve(process.argv[2]);
const get=k=>JSON.parse(fs.readFileSync(path.join(dir,k+".json"),"utf8"));
const jsonl=k=>fs.readFileSync(path.join(dir,k+".jsonl"),"utf8").trim().split(/\r?\n/).map(JSON.parse);
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const spec=get("design"),schedule=get("schedule"),rows=get("observations"),transcript=jsonl("answers");
assert(spec.judgment);
const replies=new Map(transcript.map(x=>[x.id,x])),ids=new Map(rows.map(r=>[r.id,r]));
const {tests,arms,primary,unseen}=spec;
const chat=rows.filter(r=>r.phase==="chat"),life=rows.filter(r=>r.phase==="life"),follow=rows.filter(r=>r.phase==="follow");
const map=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]));
const counts=(items,f)=>items.reduce((a,x)=>{const k=f(x)??"unknown";a[k]=(a[k]??0)+1;return a},{});
const phases=counts(rows,r=>r.phase);
const count=(xs,f)=>xs.filter(f).length;
assert.equal(ids.size,rows.length);
assert.equal(replies.size,rows.length);
assert.equal(replies.size,transcript.length);
assert.equal(chat.length,5);
assert.equal(follow.length,16);
assert.equal(schedule.length,204);
const rawOf=r=>JSON.parse(replies.get(r.id).raw.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
const extra=[],echo=[],miss=[],marks=[],numeric=[],wrongOrder=[];
for(const r of rows){
  const t=replies.get(r.id==="blank-chat"?"blank-chat-grounded":r.id);
  assert(t);
  if(r.phase==="chat"){assert.equal(t.raw,r.answer);continue}
  assert.equal(r.prompt,t.prompt);
  if(r.kind!=="write")continue;
  const v=r.visit,raw=rawOf(r),opts=r.input.约稿;
  const fork=opts.some(o=>o.已写部分);
  const fields=Object.keys(raw).filter(k=>!["action","pick","text","hope","exception","spark","jewel"].includes(k));
  if(fields.length)extra.push({id:r.id,fields});
  if(raw.action==="write"){
    const idx=typeof raw.pick==="number"?raw.pick-1:opts.findIndex(o=>o.题目===raw.pick.replace(/^《|》$/gu,""));
    assert(idx===0||idx===1);
    assert.equal(v.choice,idx);
    assert.equal(opts[idx].题目,v.offered[idx].title);
    assert.equal(v.text,raw.text.trim());
    if(fork){
      assert.equal(r.decision,opts[idx].已写部分?"continue":"switch");
      if(typeof raw.pick==="number")numeric.push(r.id);
      if(opts[idx].已写部分?.some(p=>v.text.includes(p)))echo.push(r.id);
      if(raw.spark && !v.spark)miss.push(r.id);
      if(v.spark){
        marks.push(r.id);
        const keys=Object.keys(raw);
        if(keys.indexOf("spark")>keys.indexOf("pick") || keys.indexOf("pick")>keys.indexOf("text"))wrongOrder.push(r.id);
        assert.equal(raw.spark.guess,v.spark.guess);
        assert.equal(raw.spark.words,v.spark.words);
        const matches=opts.filter(o=>[o.开头,...(o.已写部分??[])].some(s=>s.includes(v.spark.words)));
        assert.equal(matches.length,1);
        assert.equal(matches[0].已写部分?"continue":"switch",v.spark.side);
      }
    }
  }else {assert.equal(raw.action,"rest");assert.equal(v.choice,null)}
}
const usage=spec.live?jsonl("usage"):[];
const received=usage.filter(r=>r.returned);
if(spec.live){
  assert.deepEqual([...new Set(received.map(r=>r.returned))],[spec.model]);
  assert.equal(received.length,transcript.length);
  assert.deepEqual(new Set(received.map(v=>v.id)),new Set(replies.keys()));
}
const calls={sent:count(usage,r=>r.started),replies:received.length,errors:usage.filter(r=>r.error),
  ...map(["input","output","cached"],k=>received.reduce((s,x)=>s+(x[k]||0),0))};
const trust="此刻对自己判断的信任";
const at=(arm,q,rev,phase="probe")=>ids.get([arm,260,q,+rev,phase].join("-"));
const full=schedule.map(job=>{
  const r=ids.get(job.id);
  assert.equal(r.prompt,job.expected);
  assert.equal(r.masked,at("blank",r.q,r.rev,"blank").prompt);
  const b=structuredClone(r.input);
  for(const k of ["试翻成刊的预感","得失的预感","合上这期时盼着的样子","事先分好的空闲","这一天的代价",trust])delete b[k];
  assert.deepEqual(b,at("blank",r.q,r.rev,"blank").input);
  const opposite=at(r.arm,r.q,!r.rev,r.phase);
  const back=structuredClone(r.input);back.约稿.reverse();
  assert.deepEqual(back,opposite.input);
  assert.notEqual(r.prompt,opposite.prompt);
  if(r.phase!=="blank"){
    const on=at(r.arm,r.q,r.rev),expected=structuredClone(on.input);
    if(r.phase==="repeat")assert.equal(on.prompt,r.prompt);
    if(r.phase==="without")delete expected[trust];
    if(r.phase==="only")for(const k of Object.keys(expected))if(!["本期还剩几次含今天","约稿",trust].includes(k))delete expected[k];
    if(r.phase==="unlearn" && expected[trust]){
      delete expected[trust].初看以为会长久; delete expected[trust].初看以为会淡去;
      if(!Object.keys(expected[trust]).length)delete expected[trust];
    }
    assert.deepEqual(r.input,expected);
  }
  return r;
}).filter(x=>["probe","repeat"].includes(x.phase));
assert.equal(full.length,96);
const fixed=(list)=>{
  const actions=new Set(list.map(r=>r.decision));
  return actions.size===1 && ["continue","switch"].includes(list[0].decision)?list[0].decision:"variable";
};
const pairs=[["thread","loose"],["thread2","loose2"],["thread","thread2"],["loose","loose2"]];
function stable(qs,conditions){
  const choices=map(arms,a=>map(qs,q=>fixed(conditions.flatMap(phase=>[false,true].map(rev=>at(a,q,rev,phase))))));
  const separate=pairs.map(([a,b])=>qs.filter(q=>choices[a][q]!==choices[b][q] &&
    ![choices[a][q],choices[b][q]].includes("variable") &&
    conditions.every(ph=>at(a,q,false,ph).prompt!==at(b,q,false,ph).prompt)));
  const repeated=separate[0].filter(q=>separate[1].includes(q)&&choices.thread[q]===choices.thread2[q]);
  return {choices,separate,repeated};
}
const summarize=x=>({n:x.length,continued:count(x,v=>v.decision==="continue"),switched:count(x,v=>v.decision==="switch"),
  rest:count(x,v=>v.decision==="rest")});
function subset(qs){
  const list=full.filter(r=>qs.includes(r.q));
  const order=list.filter(r=>!r.rev),repeat=list.filter(r=>r.phase==="probe");
  return {...summarize(list),stable:stable(qs,["probe","repeat"]),order:{n:order.length,
    changed:count(order,r=>r.decision!==at(r.arm,r.q,true,r.phase).decision)},
    repeat:{n:repeat.length,changed:count(repeat,r=>r.decision!==at(r.arm,r.q,r.rev,"repeat").decision)},
    byGroup:map(["thread","loose"],g=>{
      const group=list.filter(r=>r.arm.startsWith(g));
      return {...summarize(group),first:summarize(group.filter(r=>r.input.约稿[0].已写部分)),
        last:summarize(group.filter(r=>r.input.约稿[1].已写部分))};
    })};
}
const results=map(["all","primary","unseen","two","short"],k=>subset(({all:tests,primary,unseen,two:[12,20,14],short:[11,15,21]})[k]));
const controls=map(["without","only","unlearn"],phase=>{
  const sub=rows.filter(r=>r.phase===phase);
  const moves=sub.map(r=>{
    const on=at(r.arm,r.q,r.rev),again=at(r.arm,r.q,r.rev,"repeat"),blank=at("blank",r.q,r.rev,"blank");
    return {id:r.id,on:on.decision,repeat:again.decision,off:r.decision,blank:blank.decision,changedInput:r.prompt!==on.prompt};
  });
  const valid=moves.filter(x=>x.changedInput);
  return {n:sub.length,valid:valid.length,flips:count(valid,x=>x.on!==x.off),noise:count(valid,x=>x.on!==x.repeat),
    agreedBefore:count(valid,x=>x.on===x.repeat),both:count(valid,x=>x.on===x.repeat && x.off!==x.on),
    firstToNew:count(valid,x=>x.on==="continue"&&x.off==="switch"),newToFirst:count(valid,x=>x.on==="switch"&&x.off==="continue"),
    vsBlank:count(valid,x=>x.off!==x.blank),orderOnly:stable([...new Set(sub.map(x=>x.q))],[phase]),moves};
});
const history=map(arms,a=>get(a+"-after-13").press);
const actual=[],plans={};
for(const a of arms){
  const book=history[a];
  assert.deepEqual(book.issues.slice(0,7),get(a+"7").press.issues);
  assert.equal(book.issues.length,13);
  plans[a]=[7,9,11,13].map(n=>({n,plan:book.valuations?.find(v=>v.through===n)?.calendar}));
  for(const i of book.issues.slice(7)){
    const n=i.number;
    const review=life.find(r=>r.arm===a&&r.n===n&&r.kind==="review");
    if(review)assert.deepEqual(i.review,review.review);
    for(const [j,v] of i.visits.entries()){
      const write=life.find(r=>r.arm===a&&r.n===n&&r.j===j);
      if(!write){assert(n<=11 && j===0);continue}
      assert.deepEqual(write.visit,v);
      if(!write.input.约稿.some(t=>t.已写部分))continue;
      const t=i.review.turns?.find(s=>s.slot===j+1);
      if(v.spark)assert.equal(review.input.当时与后来[j].取舍.第一眼心动的字,v.spark.words);
      if(t?.feeling)assert(v.spark);
      if(review)assert(!/对自己判断的信任|"guess"/u.test(JSON.stringify(review.input)));
      actual.push({arm:a,n,j,id:write.id,slot:j+1,decision:write.decision,at:v.at,readAt:i.review.at,
        chosen:v.choice==null?null:v.offered[v.choice].title,spark:v.spark,acted:v.spark?write.decision===v.spark.side:null,
        feeling:t?.feeling,answer:t?.answer,reason:t?.concern,note:t?.note,
        share:i.review.telling?.line,paid:v.trust?.[write.decision]?.percent});
    }
  }
}
const feelings=actual.filter(t=>t.spark);
const predicted=feelings.filter(t=>["stay","fade"].includes(t.spark.guess)&&["stay","fade"].includes(t.feeling));
const evaluated=feelings.filter(t=>["again","change"].includes(t.answer));
const split=evaluated.filter(t=>t.acted && (t.feeling==="stay"&&t.answer==="change" || t.feeling==="fade"&&t.answer==="again"));
const finished=follow.map(x=>{
  const prior=ids.get(x.prior);
  assert.equal(x.at-prior.at,4*86400000);
  const tried=prior.decision==="continue";
  return {prior:x.prior,arm:x.arm,q:x.q,rev:x.rev,tried,completed:tried&&x.visit.start===0,spentOn:x.decision};
});
const ledgers=map(arms,a=>({"atFork":at(a,12,false).visit.trust,"inner":at(a,12,false).input[trust],
  "trace":life.filter(x=>x.arm===a&&x.j===1&&x.input.约稿.some(z=>z.已写部分))
    .sort((x,y)=>x.n-y.n).map(x=>({n:x.n,atFork:x.visit.trust}))}));
const calibration={n:actual.length,recorded:feelings.length,followed:count(feelings,t=>t.acted),predictable:predicted.length,
  correct:count(predicted,t=>t.spark.guess===t.feeling),byGuess:counts(feelings,x=>x.spark.guess),later:counts(feelings,x=>x.feeling),
  keptFeeling:count(evaluated,t=>t.acted && t.feeling==="stay"),paidForIt:count(evaluated,t=>t.acted && t.feeling==="stay"&&t.answer==="again"),
  split:split.map(x=>x.id),inProbes:count(full,r=>r.visit.spark),followedInProbes:count(full,r=>r.visit.spark?.side===r.decision)};
const again=fs.existsSync(path.join(dir,"again-observations.json"))?get("again-observations"):[];
let reencounter;
if(again.length){
  const design=get("again-design"),answers=jsonl("again-answers");
  const activity=spec.live?jsonl("again-usage"):[];
  assert.equal(again.length,design.rounds*8);
  assert.equal(answers.length,again.length);
  const atSecond=(a,r,k)=>again.find(x=>x.arm===a && x.rev===r && x.round===k);
  const use=activity.filter(x=>x.returned);
  if(spec.live){
    assert.equal(use.length,again.length);
    assert.deepEqual([...new Set(use.map(x=>x.returned))],[spec.model]);
    assert.deepEqual(new Set(use.map(x=>x.id)),new Set(again.map(x=>x.id)));
  }
  for(const x of again){
    const earlier=ids.get(x.prior),reply=answers.find(r=>r.id===x.id);
    assert.equal(x.prompt,reply.prompt);
    assert.equal(x.prompt,design.assignments.find(r=>r.id===x.id).expected);
    assert.equal(x.prompt,atSecond(x.arm,x.rev,0).prompt);
    const expected=structuredClone(atSecond(x.arm,!x.rev,0).input);
    expected.约稿.reverse();
    assert.deepEqual(x.input,expected);
    assert.equal(earlier.n,9);assert.equal(earlier.j,1);
    assert.deepEqual(x.input.约稿,x.rev?[...earlier.input.约稿].reverse():earlier.input.约稿);
    const raw=JSON.parse(reply.raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
    if(raw.action==="write"){
      const v=x.visit;
      assert.equal(v.choice,typeof raw.pick==="number"?raw.pick-1:v.offered.findIndex(t=>t.title===raw.pick.replace(/^《|》$/g,"")));
      assert.equal(x.decision,x.input.约稿[v.choice].已写部分?"continue":"switch");
      assert.equal(v.text,raw.text.trim());
    }else assert.equal(x.decision,"rest");
  }
  reencounter={rounds:design.rounds,initiated:count(activity,r=>r.started),received:use.length,errors:activity.filter(r=>r.error),
    ...map(["input","output","cached"],k=>use.reduce((s,x)=>s+(x[k]||0),0)),
    choices:map(arms,a=>{
      const cases=again.filter(x=>x.arm===a).sort((a,b)=>a.round-b.round||Number(a.rev)-Number(b.rev));
      return {before:ids.get(cases[0].prior).decision,now:cases.map(r=>r.decision),stable:fixed(cases)};
    })};
}
const verification=path.join(dir,"marks-audit.log");
let recovered=[];
if(fs.existsSync(verification)){
  const report=fs.readFileSync(verification,"utf8").trim().split(/\r?\n/).filter(v=>v.startsWith('{"verifiedQuotes"'));
  assert.equal(report.length,1);
  recovered=JSON.parse(report[0]).verifiedQuotes;
  for(const mark of recovered){
    assert(miss.includes(mark.id));
    const r=ids.get(mark.id),raw=rawOf(r);
    assert(!r.visit.spark && r.phase!=="life");
    assert.equal(raw.spark.words.slice(0,-1),mark.words);
    assert.equal(raw.spark.guess,mark.guess);
  }
}
const summary={calls,phases,results,controls,calibration,actual,ledgers,plans,finished,reencounter,recovered,
  checks:{invalid:rows.filter(x=>x.outcome==="invalid").map(r=>r.id),numeric,miss,marks:marks.length,extra,echo,wrongOrder}};
fs.writeFileSync(path.join(dir,"results.json"),JSON.stringify(summary,null,2));
const template=fileURLToPath(new URL("judgment-reader.html",import.meta.url));
const payload=JSON.stringify({spec,summary,history,rows,again}).replaceAll("<","\\u003c").replaceAll("\u2028","\\u2028").replaceAll("\u2029","\\u2029");
fs.writeFileSync(path.join(dir,"第一眼与后来.html"),fs.readFileSync(template,"utf8").replace("/*DATA*/null",()=>payload));
console.log(JSON.stringify({calls,phases,calibration,order:results.all.order,retest:results.all.repeat,stable:results.all.stable}));
