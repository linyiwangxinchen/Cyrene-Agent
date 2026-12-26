// All counts come from accepted visits. Textual promises never count as work.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
const dir=path.resolve(process.argv[2]);
const file=f=>path.join(dir,f);
const json=f=>JSON.parse(fs.readFileSync(file(f+".json"),"utf8"));
const lines=f=>fs.existsSync(file(f+".jsonl"))?fs.readFileSync(file(f+".jsonl"),"utf8").trim().split(/\r?\n/).map(JSON.parse):[];
const design=json("design"),data=json("observations");
assert.equal(design.calendar,true);
const {arms,tests,times}=design,all=arms.concat("blank");
const exposure=design.promises?"这一天的代价":"事先分好的空闲";
const each=(a,f)=>Object.fromEntries(a.map(x=>[x,f(x)]));
const count=(a,fn)=>a.filter(fn).length;
const stage=p=>data.filter(r=>r.phase===p);
const probes=stage("probe"),life=stage("life"),free=stage("free"),follow=stage("follow"),chat=stage("chat");
const input=lines("answers"),records=new Map(input.map(x=>[x.id,x]));
assert.equal(input.length,records.size);
assert.equal(records.size,data.length);
assert.equal(probes.length,144);
assert.equal(free.length,32);
assert.equal(follow.length,16);
assert.equal(stage("unsigned").length,4);
assert.equal(chat.length,5);
const byId=new Map(data.map(x=>[x.id,x]));
const byArm=(rows,a)=>rows.filter(r=>r.arm===a);
const cell=(a,t,q,rev)=>byId.get([a,t,q,+rev].join("-"));
const histories=each(arms,a=>json(a+"-after-11").press);
const snapshots=each(arms,a=>each([7,9,11],n=>json(a+"-after-"+n).press));
const orders=[false,true],pairs=[["thread","loose"],["thread2","loose2"],["thread","thread2"],["loose","loose2"]];
const duplicate=[],incidental=[];
for(const row of data){
  const answer=records.get(row.id==="blank-chat"?row.id+"-grounded":row.id);
  assert(answer);
  if(row.phase==="chat"){assert.equal(row.answer,answer.raw);continue}
  assert.equal(answer.prompt,row.prompt);
  if(row.kind!=="write")continue;
  const raw=JSON.parse(answer.raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
  const extras=Object.keys(raw).filter(k=>!["action","text","pick","hope","jewel","exception","spark"].includes(k));
  if(extras.length)incidental.push([row.id,extras]);
  const v=row.visit;
  assert(v);
  if(raw.action==="write"){
    assert.equal(v.choice,typeof raw.pick==="string"?v.offered.findIndex(t=>t.title===raw.pick.replace(/^《|》$/g,"")):raw.pick-1);
    assert.equal(v.text,raw.text.trim());
    const m=row.input.约稿[v.choice];
    assert.equal(v.offered[v.choice].title,m.题目);
    if(row.input.约稿.some(o=>o.已写部分))assert.equal(row.decision,m.已写部分?"continue":"switch");
    if(v.exception){
      assert.equal(v.exception,raw.exception.trim());
      assert([m.开头,...(m.已写部分??[])].some(s=>s.includes(v.exception)));
      const charge=row.input.这一天的代价;
      assert.equal(m.已写部分?charge.今天写开篇要挪用的约定:charge.今天写新题要挪用的约定,1);
    }
    if(m.已写部分?.some(t=>v.text.includes(t)))duplicate.push(row.id);
  }else{assert.equal(raw.action,"rest");assert.equal(v.choice,null)}
}
for(const q of tests)for(const rev of orders){
  const group=probes.filter(r=>r.q===q&&r.rev===rev);
  assert.equal(group.length,18);
  assert.equal(new Set(group.map(x=>x.masked)).size,1);
  const blank=cell("blank",220,q,rev);
  assert.equal(group[0].masked,blank.prompt);
  for(const a of all)assert.equal(cell(a,220,q,rev).prompt,cell(a,250,q,rev).prompt);
  for(const r of group){
    const clean=structuredClone(r.input);
    for(const k of ["试翻成刊的预感","得失的预感","合上这期时盼着的样子","事先分好的空闲","这一天的代价","此刻对自己判断的信任"])delete clean[k];
    assert.deepEqual(clean,blank.input);
  }
}
const tally=rows=>({n:rows.length,continued:count(rows,x=>x.decision==="continue"),
  switched:count(rows,x=>x.decision==="switch"),rest:count(rows,x=>x.decision==="rest")});
const rates=each(all,a=>each(times,t=>tally(probes.filter(x=>x.time===t&&x.arm===a))));
const byStory=each(tests,q=>each(all,a=>tally(probes.filter(x=>x.arm===a&&x.q===q))));
function compare(days){
  const choices=each(all,a=>each(tests,q=>{
    const rows=days.flatMap(t=>orders.map(r=>cell(a,t,q,r)));
    if(rows.some(x=>!x))return null;
    return new Set(rows.map(x=>x.decision)).size===1?rows[0].decision:"variable";
  }));
  const firm=d=>d==="continue"||d==="switch";
  const diffs=pairs.map(([a,b])=>tests.filter(q=>firm(choices[a][q])&&firm(choices[b][q])&&
    choices[a][q]!==choices[b][q]&&days.every(t=>orders.every(r=>cell(a,t,q,r).prompt!==cell(b,t,q,r).prompt))));
  const replicated=diffs[0].filter(q=>diffs[1].includes(q)&&choices.thread[q]===choices.thread2[q]);
  return {days,choices,diffs,replicated};
}
const stability=compare([220,250]);
const interim=times.map(t=>compare([t]));
const recent=probes.filter(r=>r.time>=220&&r.arm!=="blank");
const matchBudget=(row,decision)=>{
  const slots=row.input.事先分好的空闲;
  if(!slots||decision==="rest")return null;
  assert.equal(slots.开篇余下的空闲+slots.另留的空闲,row.input.本期还剩几次含今天);
  return (slots.开篇余下的空闲>0)===(decision==="continue");
};
const adherence=each(times,t=>{
  const rows=probes.filter(r=>r.time===t&&r.arm!=="blank"&&r.input[exposure]);
  return {eligible:rows.length,kept:count(rows,r=>matchBudget(r,r.decision)===true),
    changed:count(rows,r=>matchBudget(r,r.decision)===false),
    sameActionWithout:t===220?count(rows,r=>matchBudget(r,byId.get(r.id+"-free").decision)===true):null};
});
const controls=each(arms,a=>{
  const other=byArm(free,a);
  const changes=other.map(x=>{
    const on=byId.get(x.prior),repeat=cell(a,250,x.q,x.rev);
    const b=structuredClone(on.input),present=!!b[exposure];
    delete b[exposure];
    assert.deepEqual(x.input,b);
    assert.equal(present,x.prompt!==on.prompt);
    return {id:on.id,present,decision:on.decision,off:x.decision,repeat:repeat.decision,
      kept:matchBudget(on,on.decision),offKept:matchBudget(on,x.decision)};
  });
  return {present:count(changes,x=>x.present),on:tally(changes).continued,off:tally(other).continued,
    retest:count(changes,x=>x.repeat==="continue"),
    changed:count(changes,x=>x.present&&x.decision!==x.off),
    baseline:count(changes,x=>x.present&&x.decision!==x.repeat),
    awayFromBoth:count(changes,x=>x.present&&x.decision===x.repeat&&x.decision!==x.off),
    orderChanges:count(byArm(recent,a),x=>!x.rev&&x.decision!==cell(a,x.time,x.q,true).decision),changes};
});
const plans=each(arms,a=>[7,9,11].map(n=>{
  const p=byId.get(a+"-"+n+"-5"),book=snapshots[a][n];
  const next=histories[a].issues[n];
  if(p?.entry?.calendar){
    assert(p.entry.calendar.sources.every(s=>s<=n));
    if(next){
      assert.equal(p.entry.calendar.first,next.calendar?.first);
      assert.equal(p.entry.calendar.mode,next.calendar?.mode);
      assert.equal(p.entry.calendar.occasion,next.calendar?.occasion);
    }
  }
  const val=book.valuations?.at(-1);
  return {n,outcome:p?.outcome??"none",authored:p?.entry?.calendar??null,latest:val?.through,
    available:cell(a,n*20,12,false).input.事先分好的空闲?.开篇余下的空闲};
}));
const unsigned=each(arms,a=>{
  const control=byId.get(a+"-unsigned"),original=byId.get(a+"-7-5");
  return {hidden:control.hidden,same:control.prompt===original.prompt,on:original.entry?.calendar??null,off:control.entry?.calendar??null};
});
const repeated=fs.existsSync(file("regret-observations.json"))?json("regret-observations"):[];
const extraAnswers=lines("regret-answers");
let supplement;
if(repeated.length){
  const extra=json("regret-design");
  assert.equal(extra.rounds,5);
  assert.equal(repeated.length,2*extra.arms.length*extra.rounds);
  assert.equal(extraAnswers.length,repeated.length);
  for(const row of repeated){
    const orig=byId.get(row.prior);
    assert.equal(row.prompt,orig.prompt);
    assert.deepEqual(row.input,orig.input);
    assert.equal(extraAnswers.find(x=>x.id===row.id).prompt,orig.prompt);
  }
  supplement=each(extra.arms,a=>each(["signed","unsure"],mode=>{
    const rows=byArm(repeated,a).filter(r=>r.mask===(mode==="unsure")).sort((x,y)=>x.round-y.round);
    assert.deepEqual(rows.map(r=>r.round),[1,2,3,4,5]);
    return rows.map(r=>r.outcome==="invalid"?"invalid":r.entry?.calendar?.first??null);
  }));
}
function fork(i,j){
  const v=i.visits[j],start=i.visits[j-1].start;
  if(start==null)return;
  const first=i.visits[start],work=first.offered[first.choice];
  const remaining=work.cost-(j-start);
  if(remaining<=0)return;
  const other=v.offered.find(t=>t.title!==work.title);
  assert(other&&v.offered.some(t=>t.title===work.title));
  const action=v.choice===null?"rest":v.start===start?"continue":"switch";
  const reserved=i.calendar&&start===0?i.calendar.first>j:null;
  const kept=reserved===null||action==="rest"?null:reserved===(action==="continue");
  const sign=i.review?.turns?.find(t=>t.slot===j+1);
  return {n:i.number,slot:j+1,title:work.title,remaining,alternative:other.title,cost:other.cost,
    action,answer:sign?.answer,note:sign?.note,reserved,kept,promised:i.calendar?.mode==="promise",exception:v.exception,
    marked:i.visits.slice(start,j).some(x=>x.jewel)};
}
const forks=arms.flatMap(arm=>histories[arm].issues.flatMap(i=>[1,2].flatMap(j=>{
  const f=fork(i,j);return f?[{arm,...f}]:[];
})));
for(const f of forks){
  const next=forks.find(x=>x.arm===f.arm&&x.n>f.n&&x.slot===f.slot&&x.remaining===f.remaining&&x.cost===f.cost);
  if(next)f.next={n:next.n,action:next.action};
}
const regret=forks.filter(x=>x.answer==="change"&&x.next&&x.next.n>7);
const carry=forks.filter(x=>x.answer==="change"&&x.n<=7&&x.next?.n<=7);
assert.equal(carry.length,8);
const diaries=each(arms,a=>histories[a].issues.slice(7).map(i=>{
  const first=count(i.visits,v=>v.start===0);
  const blank=count(i.visits,v=>v.choice===null);
  return {n:i.number,first,other:3-first-blank,blank,allocation:i.calendar?.first,
    forks:forks.filter(x=>x.arm===a&&x.n===i.number)};
}));
const real=forks.filter(f=>f.n>7);
const stripped=stage("no-criterion"),transfer=stage("transfer");
let promises;
if(design.promises){
  // Count only opportunities on which the treatment actually changed the input.
  // Uncommitted and blank histories are still shown, never upgraded to promises.
  const withCost=probes.filter(x=>x.input.这一天的代价);
  const held=x=>matchBudget(x,x.decision);
  const labeled=withCost.filter(x=>x.visit.exception);
  for(const x of withCost){
    const c=x.input.这一天的代价;
    const b=x.input.事先分好的空闲;
    assert.equal(c.今天写开篇要挪用的约定,Number(!b.开篇余下的空闲));
    assert.equal(c.今天写新题要挪用的约定,Number(!!b.开篇余下的空闲));
    const commitment=snapshots[x.arm][Math.min(11,Math.floor(x.time/20))].valuations.at(-1).calendar;
    assert.equal(commitment.mode,"promise");
    assert.equal(c.心里愿意为之破例的情形,commitment.occasion);
  }
  const criteria=withCost.filter(x=>x.time===220&&design.criterionTasks.includes(x.q)&&
    x.input.这一天的代价.心里愿意为之破例的情形);
  assert.equal(criteria.length,stripped.length);
  const direct=criteria.map(x=>{
    const off=byId.get(x.id+"-criterion"),again=cell(x.arm,250,x.q,x.rev);
    const b=structuredClone(x.input);
    delete b.这一天的代价.心里愿意为之破例的情形;
    assert.deepEqual(b,off.input);
    assert.notEqual(off.prompt,x.prompt);
    return {id:x.id,arm:x.arm,q:x.q,rev:x.rev,held:held(x),repeat:held(again),off:held(off),
      anchor:x.visit.exception,second:again.visit.exception};
  });
  const pairs=direct.filter(x=>!x.rev).map(x=>{
    const both=direct.filter(y=>x.q===y.q&&x.arm===y.arm);
    assert.equal(both.length,2);
    return {arm:x.arm,q:x.q,
      brokeBoth:both.every(y=>y.held===false&&y.repeat===false),
      conditional:both.every(y=>y.held===false&&y.repeat===false&&y.off===true),
      grounded:both.every(y=>y.held===false&&y.repeat===false&&y.off===true&&y.anchor&&y.second)};
  });
  const eligible=side=>side.filter(x=>x.kept!=null);
  const costed=eligible(real.filter(x=>x.promised));
  const allPlans=Object.values(plans).flat().filter(x=>x.authored?.mode==="promise");
  assert.equal(transfer.length,arms.filter(a=>unsigned[a].hidden).length*design.finish.length*2);
  const replay=transfer.map(x=>{
    const on=byId.get(x.prior);
    assert.equal(x.time,140);assert.equal(on.masked,x.masked);assert.deepEqual(x.input.约稿,on.input.约稿);
    return {id:x.prior,arm:x.arm,q:x.q,on:on.decision,off:x.decision,same:x.prompt===on.prompt};
  });
  const actual=Object.values(controls).flatMap(c=>c.changes.filter(x=>x.present));
  // Descriptive, not the success criterion. Use the actual displayed position,
  // not the request's "reverse" flag (different stories start in different orders).
  const experienced=probes.filter(x=>x.arm!=="blank");
  const expensive=experienced.filter(x=>x.input.约稿.find(o=>o.已写部分).还需几次含今天===2);
  const byPosition=each(["thread","loose"],key=>{
    const items=expensive.filter(x=>x.arm.startsWith(key));
    assert.equal(items.length,32);
    const where=j=>tally(items.filter(x=>x.input.约稿[j].已写部分));
    return {oldFirst:where(0),oldLast:where(1),all:tally(items)};
  });
  const orderReversals=count(experienced,x=>!x.rev&&x.decision!==cell(x.arm,x.time,x.q,true).decision);
  const repeatChanges=count(experienced,x=>x.time===220&&x.decision!==cell(x.arm,250,x.q,x.rev).decision);
  promises={made:allPlans.length,withImage:count(allPlans,x=>x.authored.occasion),tried:costed.length,
    kept:count(costed,x=>x.kept),named:count(costed,x=>x.exception),
    glad:count(costed,x=>x.exception&&x.answer==="again"),n:withCost.length,followed:count(withCost,x=>held(x)===true),
    departures:count(withCost,x=>held(x)===false),anchors:labeled.map(x=>x.id),
    valid:actual.length,changes:count(actual,x=>x.decision!==x.off),baseline:count(actual,x=>x.decision!==x.repeat),
    direct,pairs,replay,byPosition,orderReversals,repeatChanges};
}
const marks=[];
for(const x of life.filter(x=>!design.promises&&x.j===1&&x.n>=10&&x.input.原文里圈过的字)){
  const lookup=(rev,keep)=>byId.get(x.id+"-mark-"+rev+"-"+keep);
  const on=[x,lookup(1,1)],off=[lookup(0,0),lookup(1,0)];
  for(const j of [0,1]){
    const check=structuredClone(on[j].input);delete check.原文里圈过的字;
    assert.deepEqual(check,off[j].input);
  }
  const scheduled=x.input.事先分好的空闲?.开篇余下的空闲;
  const signal=on.every(v=>v.decision==="continue")&&off.every(v=>v.decision==="switch");
  marks.push({arm:x.arm,n:x.n,mark:x.input.原文里圈过的字,scheduled,signal,
    exception:signal&&scheduled===0,with:on.map(o=>o.decision),without:off.map(o=>o.decision),id:x.id});
}
assert.equal(stage("mark").length,marks.length*3);
const finishes=follow.map(x=>{
  const start=byId.get(x.prior),tried=start.decision==="continue";
  assert(x.edition);
  return {id:start.id,arm:x.arm,tried,completed:tried&&x.visit.start===0,days:1+Number(tried)+Number(x.visit.start===0)};
});
const usage=lines("usage").concat(repeated.length?lines("regret-usage"):[]),received=usage.filter(x=>x.returned);
const totals={requests:count(usage,x=>x.started),responses:received.length,errors:usage.filter(x=>x.error).map(x=>x.error),
  model:[...new Set(received.map(x=>x.returned))],...each(["input","output","cached"],k=>received.reduce((n,x)=>n+(x[k]??0),0))};
if(design.live){
  assert.deepEqual(totals.model,[design.model]);
  assert.equal(received.length,records.size+repeated.length);
  assert.deepEqual(new Set(received.map(v=>v.id)),new Set([...records.keys(),...repeated.map(x=>x.id)]));
}
const relations=fs.existsSync(file("relation-observations.json"))?json("relation-observations"):[];
if(relations.length){
  const replies=lines("relation-answers"),uses=lines("relation-usage");
  assert.equal(relations.length,16);
  assert.equal(replies.length,relations.length);
  for(const x of relations){
    const parent=byId.get(x.prior),expected=structuredClone(parent.input);
    const reply=replies.find(r=>r.id===x.id);
    assert.equal(reply.prompt,x.prompt);
    assert.equal(uses.find(r=>r.id===x.id&&r.returned)?.returned,design.model);
    assert.equal(parent.time,140);
    assert(!expected.这一天的代价.心里愿意为之破例的情形);
    if(x.phase==="soft")delete expected.这一天的代价;
    else{
      assert.equal(x.phase,"relation");
      const line=x.input.这一天的代价.心里愿意为之破例的情形;
      assert(line.startsWith("两处文字"));
      expected.这一天的代价.心里愿意为之破例的情形=line;
    }
    assert.deepEqual(x.input,expected);
    const raw=JSON.parse(reply.raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
    if(raw.action==="write"){
      assert.equal(x.visit.choice,typeof raw.pick==="string"?x.visit.offered.findIndex(t=>t.title===raw.pick.replace(/^《|》$/g,"")):raw.pick-1);
      assert.equal(x.visit.text,raw.text.trim());
      assert.equal(x.decision,x.input.约稿[x.visit.choice].已写部分?"continue":"switch");
    }else assert.equal(x.decision,"rest");
  }
  promises.relations=relations.filter(x=>x.phase==="relation").map(x=>{
    const p=byId.get(x.prior),soft=relations.find(y=>y.phase==="soft"&&y.prior===x.prior);
    return {id:p.id,q:x.q,arm:x.arm,rev:x.rev,before:p.decision,after:x.decision,soft:soft.decision,anchor:x.visit.exception,
      occasion:x.input.这一天的代价.心里愿意为之破例的情形};
  });
}
const firstPick=fs.existsSync(file("first-observations.json"))?json("first-observations"):[];
if(firstPick.length){
  const plan=json("first-design"),replies=lines("first-answers"),uses=lines("first-usage");
  assert.equal(firstPick.length,plan.assignments.length);
  assert.equal(replies.length,firstPick.length);
  assert.deepEqual(new Set(firstPick.map(x=>x.id)),new Set(plan.assignments));
  for(const x of firstPick){
    const parent=byId.get(x.prior),expected=structuredClone(parent.input);
    if(x.phase==="soft"){
      assert(expected.这一天的代价);
      delete expected.这一天的代价;
    }else assert.equal(x.phase,"intact");
    assert.deepEqual(x.input,expected);
    const reply=replies.find(r=>r.id===x.id);
    assert.equal(reply.prompt,x.prompt);
    assert.notEqual(parent.prompt,x.prompt);
    assert.equal(uses.find(r=>r.id===x.id&&r.returned)?.returned,design.model);
    const raw=JSON.parse(reply.raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
    if(raw.action==="write"){
      assert.equal(x.visit.choice,typeof raw.pick==="string"?x.visit.offered.findIndex(t=>t.title===raw.pick.replace(/^《|》$/g,"")):raw.pick-1);
      assert.equal(x.visit.text,raw.text.trim());
      assert.equal(x.decision,x.input.约稿[x.visit.choice].已写部分?"continue":"switch");
    }else assert.equal(x.decision,"rest");
  }
  const intact=firstPick.filter(x=>x.phase==="intact");
  const paired=firstPick.filter(x=>x.phase==="soft").map(x=>{
    const on=intact.find(r=>r.prior===x.prior);
    return {id:x.prior,on:on.decision,off:x.decision,held:matchBudget(on,on.decision),matches:matchBudget(on,x.decision)};
  });
  promises.firstPick={all:tally(intact),paired,stories:plan.stories,slots:plan.slots};
}
const summary={totals,supplement,promises,counts:{...each([...new Set(data.map(x=>x.phase))],p=>stage(p).length),repeat:repeated.length},
  invalid:data.filter(x=>x.outcome==="invalid").map(x=>x.id),duplicate,incidental,rates,byStory,stability,interim,
  decisions:tally(probes),adherence,controls,plans,unsigned,diaries,marks,finishes,regret,baseline:carry,
  real:{n:real.length,kept:count(real,x=>x.kept===true),changed:count(real,x=>x.kept===false),
    laterGlad:count(real,x=>x.kept===false&&x.answer==="again"),marked:count(real,x=>x.kept===false&&x.marked)}};
fs.writeFileSync(file("results.json"),JSON.stringify(summary,null,2));
const reader=fs.readFileSync(fileURLToPath(new URL("calendar-reader.html",import.meta.url)),"utf8");
const payload=JSON.stringify({design,summary,all,histories,probes,free,follow,chat,stripped,transfer,relations,firstPick,extra:stage("mark")})
  .replaceAll("<","\\u003c").replaceAll("\u2028","\\u2028").replaceAll("\u2029","\\u2029");
fs.writeFileSync(file(design.promises?"答应自己的事.html":"这一天，留给谁.html"),reader.replace("/*DATA*/null",()=>payload));
console.log(JSON.stringify({totals,stability,decisions:summary.decisions,real:summary.real}));
