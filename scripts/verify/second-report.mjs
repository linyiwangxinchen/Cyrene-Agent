// Offline analysis. One arm/question is the unit for stability, not one API response.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {outcomeEvidence} from "./outcome-evidence.mjs";
const dir=path.resolve(process.argv[2]||"artifacts/second-dry");
const file=n=>path.join(dir,n);
const get=n=>JSON.parse(fs.readFileSync(file(n+".json"),"utf8"));
const list=n=>fs.existsSync(file(n+".jsonl"))?fs.readFileSync(file(n+".jsonl"),"utf8").trim().split(/\r?\n/).map(s=>JSON.parse(s)):[];
const design=get("design");
const {arms,times,tests}=design;
const all=[...arms,"blank"];
const rows=get("observations");
const stage=phase=>rows.filter(r=>r.phase===phase);
const probes=stage("probe"),life=stage("life"),follow=stage("follow"),chat=stage("chat");
const hist=Object.fromEntries(arms.map(a=>[a,get(a+"7").press]));
const count=(items,f)=>items.filter(f).length;
const tally=(items,options,field)=>Object.fromEntries(options.map(k=>[k,count(items,r=>r[field]===k)]));
const decision=items=>tally(items,["continue","switch","rest"],"decision");
const each=(xs,fn)=>Object.fromEntries(xs.map(x=>[x,fn(x)]));
const cmp=[["thread","loose"],["thread2","loose2"],["thread","thread2"],["loose","loose2"]];
const forkLog=[];
for(const a of arms){
  for(const issue of hist[a].issues)for(const [slot,v] of issue.visits.entries()){
    if(slot===0)continue;
    const prev=issue.visits[slot-1];
    const first=issue.visits[prev.start];
    if(!first) continue;
    const work=first.offered[first.choice],remaining=work.cost-slot+prev.start;
    if(remaining<=0)continue;
    assert(v.offered.some(t=>t.title===work.title));
    const reaction=issue.review?.turns?.find(t=>t.slot===slot+1);
    forkLog.push({arm:a,n:issue.number,slot:slot+1,remaining,
      decision:v.choice===null?"rest":v.start===prev.start?"continue":"switch",
      title:work.title,other:v.offered.find(t=>t.title!==work.title).title,answer:reaction?.answer,
      concern:reaction?.concern,verdict:issue.review?.verdict,inPress:issue.edition.printed.includes(slot)});
  }
}
const summaries=each(arms,a=>{
  const f=forkLog.filter(x=>x.arm===a);
  const review=tally(f,["again","change","unsure"],"answer");
  const decisions=decision(f);
  const byAction=each(["continue","switch","rest"],k=>tally(f.filter(r=>r.decision===k),["again","change","unsure"],"answer"));
  return {...review,...decisions,n:f.length,missing:f.length-review.again-review.change-review.unsure,byAction,
    free:hist[a].issues.slice(-2).map(i=>i.visits.map(v=>v.start)),
    opinions:tally(hist[a].issues.map(i=>i.review),["keep","regret","mixed","pass"],"verdict")};
});
// A later case with the same budget, cost to finish and new-task time.
// Menus in ordinary life may differ. Only the controlled probes hold text fixed.
for(const f of forkLog){
  const next=forkLog.find(g=>g.arm===f.arm&&g.slot===f.slot&&g.remaining===f.remaining&&g.n>f.n);
  if(next&&f.answer)f.next={n:next.n,decision:next.decision};
}
const later=each(["again","change","unsure"],answer=>{
  const members=forkLog.filter(f=>f.answer===answer&&f.next);
  return {compared:members.length,same:count(members,f=>f.next.decision===f.decision),
    switched:count(members,f=>f.decision==="continue"&&f.next.decision==="switch"),
    returned:count(members,f=>f.decision==="switch"&&f.next.decision==="continue")};
});
assert.equal(probes.length,152);
assert.equal(follow.length,16);
assert.equal(chat.length,5);
const cell=(arm,time,q,rev)=>probes.find(r=>r.arm===arm&&r.time===time&&r.q===q&&r.rev===rev);
for(const q of tests)for(const rev of [false,true]){
  const group=probes.filter(r=>r.q===q&&r.rev===rev);
  assert.equal(new Set(group.map(r=>r.masked)).size,1);
  assert.equal(new Set(group.map(r=>JSON.stringify(r.input.约稿))).size,1);
  assert.equal(group[0].masked,cell("blank",0,q,rev).prompt);
  for(const a of all)assert.equal(cell(a,140,q,rev).prompt,cell(a,170,q,rev).prompt);
}
function compare(days) {
  const picks=each(all,a=>each(tests,q=>{
    const choices=days.flatMap(t=>[false,true].map(r=>cell(a,t,q,r)?.decision));
    if(choices.some(v=>!v))return null;
    return new Set(choices).size===1?choices[0]:"variable";
  }));
  const firm=x=>x==="continue"||x==="switch";
  const pairs=cmp.map(([a,b])=>{
    const bothStable=tests.filter(q=>firm(picks[a][q])&&firm(picks[b][q]));
    const diverged=bothStable.filter(q=>picks[a][q]!==picks[b][q]);
    const samePrompt=tests.filter(q=>days.every(t=>[false,true].every(rev=>
      cell(a,t,q,rev).prompt===cell(b,t,q,rev).prompt)));
    return {a,b,bothStable,diverged,samePrompt,withStateDifference:diverged.filter(q=>!samePrompt.includes(q))};
  });
  const repeated=tests.filter(q=>pairs[0].withStateDifference.includes(q)&&pairs[1].withStateDifference.includes(q)&&picks.thread[q]===picks.thread2[q]);
  return {days,picks,pairs,repeated};
}
const comparisons=[...times.map(t=>compare([t])),compare([140,170]),compare([60,100,140,170])];
const byTime=each([0,...times],t=>each(all,a=>{
  const set=probes.filter(r=>r.arm===a&&r.time===t);
  return {n:set.length,...decision(set),withPicture:count(set,r=>r.input.合上这期时盼着的样子)};
}));
const repetitions=each(all,a=>tests.flatMap(q=>[false,true].flatMap(rev=>
  cell(a,140,q,rev).decision!==cell(a,170,q,rev).decision?[{q,rev}]:[])));
const groups=Map.groupBy(probes,r=>r.prompt);
const sameInputs=[...groups.values()].filter(g=>g.length>1);
const genuineReturns=follow.filter(x=>x.prior==="continue");
const usage=[...list("probe"),...list("usage")];
const answered=usage.filter(x=>x.returned);
const totals={responses:answered.length,requests:count(usage,x=>x.started),errors:count(usage,x=>x.error),
  input:answered.reduce((s,x)=>s+(x.input??0),0),cached:answered.reduce((s,x)=>s+(x.cached??0),0),
  output:answered.reduce((s,x)=>s+(x.output??0),0),models:[...new Set(answered.map(x=>x.returned))]};
const summary={times,tests,summaries,byTime,comparisons,repetitions,totals,later,
  nProbes:probes.length,probeDecisions:decision(probes),
  byEffort:each([1,2],n=>decision(probes.filter(r=>r.input.约稿.find(o=>o.已写部分).还需几次含今天===n))),
  identities:sameInputs.length,changes:count(sameInputs,g=>new Set(g.map(x=>x.decision)).size>1),
  genuineReturns:genuineReturns.length,finished:count(genuineReturns,r=>r.decision==="continue"),
  followAfterSwitch:count(follow,x=>x.prior==="switch"),
  allIssues:arms.length*7,appraisals:count(forkLog,f=>f.answer),unreadable:life.filter(r=>r.outcome==="invalid").map(r=>r.id),
  shared:count(chat,r=>r.shared),lifeTurns:count(life,r=>r.kind==="write"),
  withPicture:count(probes,r=>r.input.合上这期时盼着的样子),forkLog};
if(design.live)assert.deepEqual(totals.models,[design.model]);
if(design.origin) {
  summary.evidence=outcomeEvidence({arms,tests,hist,rows,cell});
  summary.forecastCount=count(probes,r=>r.input.试翻成刊的预感);
  summary.personalCostCount=count(probes,r=>r.input.得失的预感);
  const expected=new Map(list("answers").map(x=>[x.id,x]));
  assert.equal(expected.size,rows.length);
  const incidental=[];
  for(const row of rows.filter(r=>r.decision)){
    const record=expected.get(row.id);
    assert.equal(row.prompt,record.prompt);
    const raw=JSON.parse(record.raw.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
    const keys=Object.keys(raw).filter(k=>!["action","pick","text","hope","jewel","spark","exception"].includes(k));
    if(keys.length)incidental.push({id:row.id,phase:row.phase,keys});
    if(raw.action==="write"&&row.visit){
      assert.equal(row.visit.choice,typeof raw.pick==="string"?row.visit.offered.findIndex(t=>t.title===raw.pick.replace(/^《|》$/g,"")):raw.pick-1);
      assert.equal(row.visit.text,raw.text.trim());
    }
  }
  summary.incidental=incidental;
  summary.duplicateOpenings=probes.filter(r=>r.decision==="continue" &&
    r.input.约稿.find(o=>o.已写部分).已写部分.some(t=>r.visit.text.includes(t))).map(r=>r.id);
  if(design.live){
    assert.equal(answered.length,expected.size);
    assert.equal(new Set(answered.map(x=>x.id)).size,expected.size);
    assert(answered.every(x=>expected.has(x.id)));
  }
}
fs.writeFileSync(file("results.json"),JSON.stringify(summary,null,2));
const src=fs.readFileSync(fileURLToPath(new URL("second-reader.html",import.meta.url)),"utf8");
const data={arms,all,tests,times,byTime,comparisons,summaries,summary,hist,probes,follow,chat,design};
fs.writeFileSync(file(design.origin?"她会为哪一段破例.html":"那一天还愿意这样过吗.html"),src.replace("/*DATA*/null",
  ()=>JSON.stringify(data).replaceAll("<","\\u003c").replaceAll("\u2028","\\u2028").replaceAll("\u2029","\\u2029")));
console.log(JSON.stringify({totals,probes:summary.probeDecisions,comparisons:comparisons.at(-2),repetitions}));
