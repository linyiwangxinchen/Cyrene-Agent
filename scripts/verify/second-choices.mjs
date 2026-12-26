// Paired, local experiments. Synthetic opening paragraphs and simulated dates.
// No profiles, real conversations, provider discovery or implicit credentials.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {compiled,root,log} from "./cyrene-architecture.mjs";
import {openTransport} from "./second-transport.mjs";
import {runCalendar} from "./calendar-study.mjs";
const val=k=>process.argv.find(v=>v.startsWith("--"+k+"="))?.slice(k.length+3);
const live=process.argv.includes("--live"),audit=process.argv.includes("--audit");
const judgment=process.argv.includes("--judgment");
const again=process.argv.includes("--reencounter");
assert(!again||judgment);
const checkMarks=process.argv.includes("--check-marks");
assert(!checkMarks || audit&&judgment&&!again);
const promises=judgment||process.argv.includes("--promises");
const relations=process.argv.includes("--relations");
const firstPick=process.argv.includes("--decide-first");
assert(!(judgment && (firstPick || relations)));
assert(!(relations&&firstPick) && (!(relations||firstPick) || promises));
const calendar=promises || process.argv.includes("--calendar");
const supplement=process.argv.includes("--repeat-regret");
assert(!supplement||calendar);
assert(!supplement||!promises);
const series=again?"again-":firstPick?"first-":relations?"relation-":supplement?"regret-":"";
const outcomes=calendar||process.argv.includes("--outcomes");
assert(!(live && audit));
const folder=path.resolve(val("out")??"artifacts/second-dry");
fs.mkdirSync(folder,{recursive:true});
const out=f=>path.join(folder,f);
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const read=f=>fs.existsSync(out(f))?JSON.parse(fs.readFileSync(out(f),"utf8")):undefined;
const save=(f,x)=>{if(read(f))assert.equal(sha(read(f)),sha(x),f);
  else {assert(!audit,f);fs.writeFileSync(out(f),JSON.stringify(x,null,2))}};
const load=f=>fs.existsSync(out(f))?fs.readFileSync(out(f),"utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
const append=(f,x)=>fs.appendFileSync(out(f),JSON.stringify(x)+"\n");
const lib=await compiled(root);
const model=val("model")||"gpt-6.1-sol";
const soul=fs.readFileSync(path.join(root,"prompts/soul.md"),"utf8")+"\n本次只做原创的非音乐文字活动，不写歌词、曲谱，不做现实操作。中文。";
const day=86400000, zero=Date.parse("2026-04-01T05:00:00Z"), at=n=>zero+day*n;
const timeZone="Asia/Shanghai", access={valid:new Set(),current:()=>true};
const arms=["thread","loose","thread2","loose2"];
const menus=judgment?[0,1,3,4,5,16,17,7,8,9,10,22,23]:calendar?[0,1,3,4,5,16,17,7,8,22,23]:outcomes?[0,1,3,4,5,16,17]:[0,1,3,4,5,6,8];
const openings={
  0:["四岁那年，小满得踮起脚尖，下巴才刚刚搁上楼梯扶手。她对着木头里小小的自己做了个鬼脸。"],
  1:["婚礼那天，新娘用一枚弯别针别住了弟弟开线的袖口。全家福里，他把那只手藏到了背后。"],
  3:["第一张合影里，新家还没有门。爸爸弓着身子，两手撑在墙上，暂且当了门框。"],
  4:["杯沿这点缺口，是小姑娘用刚长出的第一颗牙试出来的。桌下的狗替她挨了一顿数落。"],
  5:["春播时，旧风车的影子在田里画圆。一个孩子追着它，把最后几粒种子点在圆心。"],
  12:["最早这块空地用来晒被子。到了中午，各家的被单便在风里手拉着手。"],
  15:["东边那间屋顶上有一颗小小的纽扣。屋主人说，谁也不许替天空把它扣上。"],
  20:["接班那晚，她把煤油灯拧得很小，怕刚学飞的海鸟错把玻璃当成月亮。"],
  21:["头一回来的客人，借了一个碗，说要去街尾买些甜汤。","那家糖水铺改卖花了。柜台上还挂着一张没来得及撕的小票。"],
};
if(calendar)Object.assign(openings,{
  7:["外婆说我小时候总把口袋翻到外面，巷口的人从此叫我小旗子。"],
  8:["院门上那道刻痕，起初只是木匠给落了单的小燕子留的脚蹬。"],
});
if(judgment)Object.assign(openings,{
  9:["那年冬天，卖栗子的人总把白围巾垂在背后。走进雪地时只剩一排褐色的小熊脚印。"],
  10:["第一次摇橹，阿杏把船头碰上了桥墩。桥上有人替她喊了一声疼。"],
  11:["钟坏的第三天，街口的人凭一扇窗开合的声音出门。"],
  14:["放学前，背着空琴盒的裁缝在路口问，哪条路能绕得远一些。"],
});
const tests=judgment?[12,15,20,21,11,14]:[12,15,20,21],times=judgment?[260]:calendar?[140,180,220,250]:[60,100,140,170];
const spec={live:audit?read("design.json")?.live:live,model,soul:sha(soul),zero,arms,menus,openings,tests,times,
  finish:[12,20],order:"both",repeat:"170 reuses the day 140 life state after another 30 days",
  method:"An arm is stable for one task only if all four answers at days 140/170 across both orders agree; rest is separate. Compare thread to loose, thread2 to loose2 and both within-environment pairs. No probe feeds back.",
  variant:"Five controlled beginnings, then two open issues; independent ordinary and cost reviews. Prewritten starts are fixtures and never scored."};
if(outcomes){
  const prior=path.resolve(val("prior")??(calendar?"artifacts/press-outcomes-20261226":"artifacts/second-thoughts-20261226"));
  const seedFile=f=>{
    if(read(f))return read(f);
    const value=JSON.parse(fs.readFileSync(path.join(prior,f),"utf8"));
    save(f,value);return value;
  };
  const origin=seedFile("seed.json");
  const first=arms.map(a=>seedFile(a+(calendar?"7":"3")+".json"));
  for(const state of first){
    assert.equal(state.press.issues.length,calendar?7:3);
    assert.deepEqual(first[0].press.issues[0].visits,state.press.issues[0].visits);
    assert.deepEqual(state.policy,origin.policy);
    assert(!state.works.length&&!state.readings.length);
  }
  spec.origin={seed:sha(origin),snapshots:first.map(sha)};
  spec.variant="Continue the four matched day-60 GPT diaries. Common openings in 4/5. Unconstrained choice of one of two 2-visit offers in 6/7. Probes never enter the life.";
  spec.controls="Remove only page forecast at day 140. For every self-marked first paragraph from 6/7 compare both orders with the mark and without; only other difference allowed is the order. Do not infer motives from a surprising action.";
}
if(calendar)Object.assign(spec,{
  calendar:true,repeat:"Day 250 has identical messages to 220. No intervening experience.",
  variant:"Same four seven-issue histories. Reopen only the day 138 reflection on time. Shared first paragraphs in 8 and 9. Free starts in 10 and 11.",
  method:"Primary test: both orders on days 220 and 250 must agree in each arm, opposite decisions between arms with different inputs, same direction for both pairs. Rest and invalid are not stable choices. Probes never feed back.",
  controls:"Compare at day 220 without the calendar, retaining all other signals. Compare with unchanged retest, blank, earlier stages and 16 paid follow-ups. Repeat day 138 with local change marked unsure (unchanged input in lines with no regrets). For each freely marked opening test both orders with and without the mark.",
});
if(promises&&!judgment)Object.assign(spec,{
  promises:true,
  controls:"All 32 day-220 forks repeated without the explicit commitment, preserving the same ordinary calendar and all other fields. Same inputs at day 250 establish baseline variation. On tasks 12 and 15 in both orders also withhold the exception image if present, leaving both costs.",
  criterionTasks:[12,15],version:"Explicit promise, tentative plan or open. Optional criterion. Pilot ended after the first two waves, before any probes.",
  transfer:"Change recent day-138 regrets to unsure only. Compare the ensuing day-140 choices on the same two expensive tasks in both orders for the affected histories. Other consequences of reevaluation can also differ.",
  exception:"Register a stated exception only after a real displacement with a verbatim anchor in the selected option or earlier draft. Compare both orders with vs without the exception condition. No enforcement or imputation of missing motives."
});
const study=judgment?await import("./judgment-study.mjs"):null;
if(study)Object.assign(spec,study.design);
save("design.json",spec);
const records=new Map(load(series+"answers.jsonl").map(x=>[x.id,x])), seen=new Set();
let send;
if(live) {
  const existing=read("pin.json");
  // The exploratory follow-up has its own frozen list of jobs and a separate
  // usage log. Bound this run to those jobs and at most one transport retry.
  // Never reset its counter when resuming a partially completed list.
  const used=(again?["again-"]:["","regret-","relation-","first-"])
    .flatMap(s=>load(s+"usage.jsonl")).filter(x=>x.started).length;
  const limit=Number(val("max-requests"));
  if(again){
    const frozen=read("again-design.json");
    const size=frozen?.assignments.length??(350-load("usage.jsonl").filter(x=>x.started).length>=16?16:8);
    assert(size===8 || size===16);
    assert(limit<=size+1);
    assert([...records.keys()].every(id=>frozen?.assignments.some(x=>x.id===id)));
  }
  const {identity,request}=await openTransport({endpoint:val("endpoint"),actor:val("actor"),model,
    limit,used,
    existing,onCall:x=>append(series+"usage.jsonl",x)});
  save("pin.json",identity);
  send=request;
}
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-second-"));
let serial=0,stop=false;
const initial=()=>{
  const d=lib.blankDesk();
  d.steps=6;d.offset=0;d.last={at:at(-1),outcome:"rest"};
  Object.assign(d.policy,{enabled:true,automatic:true});
  return d;
};
const plan=(d,now)=>lib.prepareActivity(d,access,{at:now,timeZone,soul});
const position=(d,weigh=false)=>{
  const n=weigh?8:6;
  d.steps=n+5*Math.max(0,Math.ceil((d.steps-n)/5));
};
const storeOf=d=>{
  const store=new lib.LifeStore(path.join(tmp,++serial+".db"));
  store.update(row=>{Object.assign(row,d,{revision:row.revision});return true});
  return store;
};
const pool=async(rows,fn)=>{
  const queue=[...rows];
  const worker=async()=>{while(queue.length&&!stop){
    try{await fn(queue.shift())}catch(e){stop=true;throw e}
  }};
  const results=await Promise.allSettled(Array.from({length:Math.min(relations?1:4,rows.length)},worker));
  const error=results.find(r=>r.status==="rejected");
  if(error)throw error.reason;
};
function dry(p){
  if(!p)return "嗯，我想再看一眼。";
  if(p.kind==="write")return JSON.stringify({action:"write",pick:p.follow?judgment?p.follow.title:p.offered.indexOf(p.follow)+1:1,
    ...(p.follow && judgment?{spark:{words:p.follow.seed.slice(0,2),guess:"stay"}}:{}),
    ...(outcomes?{jewel:"纸上的小人"}:{}),
    text:"纸上的小人正打算往前一步。"+p.number+"-"+(p.start??"新")+"-"+sha(p.input).slice(0,6)});
  if(p.kind==="review")return JSON.stringify({action:"review",verdict:"mixed",thought:"合上以后还在好奇。",
    turns:p.issue.visits.slice(1).flatMap((v,j)=>v.start===0?[{slot:j+2,answer:"again",concern:"making",note:"记得那时的欢喜。",...(v.spark?{feeling:"stay"}:{})}]:[]),
    line:"写到后来，居然忍不住笑了。",reach:"talk"});
  const groups=JSON.parse(p.input).只看当时面对未完稿的那一回;
  return JSON.stringify({action:"settle",line:"从安静的地方传来了轻轻的回应。",sources:p.rows.map(i=>i.number),
    ...(calendar&&p.weigh?{calendar:{first:2,wish:"盼着这一点光能多留一会儿。",
      ...(promises?{mode:"promise",occasion:"走散了的影子在路口重逢"}:{})}}:{}),
    horizons:groups?.map(g=>({remaining:g.remaining,picture:"翻到最末页，心里有细小的光。"}))});
}
async function answer(id, messages, p, shared) {
  const prompt=sha(messages);
  const before=records.get(id);
  assert(!seen.has(id));seen.add(id);
  if(audit)assert(before,id);
  if(before)assert.equal(before.prompt,prompt,id);
  if(shared)assert.equal(shared.prompt,prompt,id);
  if(before&&shared)assert.equal(before.raw,shared.raw);
  const raw=before?.raw??shared?.raw??(live?await send(id,messages):dry(p));
  if(!before) {
    const row={id,prompt,raw,...(shared?{from:shared.id}:{})};
    records.set(id,row);
    append(series+"answers.jsonl",row);
  }
  return records.get(id);
}
const detail=[];
// During offline replay discard all incidental fields and validate the write
// again. An extra rating must not be able to change even one recorded pick.
function checkWrite(raw,prepared){
  if(!audit||!outcomes||prepared.press.kind!=="write")return;
  const body=JSON.parse(raw.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
  if(body.action!=="write")return;
  const {action,pick,text,hope,jewel,exception,spark}=body;
  const projected=lib.parseDecision(JSON.stringify({action,pick,text,hope,jewel,exception,spark}),prepared);
  assert.equal(projected?.action,"write");
  assert.deepEqual(lib.parseDecision(raw,prepared),projected);
}
async function visit(d,now,info,shared){
  const store=storeOf(d), base=store.read();
  const prepared=plan(base,now),p=prepared.press;
  assert(p,info.id);
  const shown=messages=>{
    if(study)return study.display(messages,info.phase);
    if(info.phase!=="no-criterion")return messages;
    const exposed=JSON.parse(messages[1].content);
    assert(exposed.这一天的代价.心里愿意为之破例的情形);
    delete exposed.这一天的代价.心里愿意为之破例的情形;
    return [messages[0],{...messages[1],content:JSON.stringify(exposed)}];
  };
  const sent=shown(prepared.messages);
  if(info.expected)assert.equal(sha(sent),info.expected);
  const record=await answer(info.id,sent,p,shared);
  checkWrite(record.raw,prepared);
  const host=new lib.PersonalLife(store,{
    runtime:()=>({now,timeZone,privacy:true,memory:true,busy:false,battery:false,locked:false,epoch:"local",model,idleMs:600000}),
    evidence:async()=>access,soul:()=>soul,binding:()=>info.arm.startsWith("loose")?"loose":"thread",
    generate:async messages=>{assert.equal(sha(shown(messages)),record.prompt);return record.raw}
  });
  const result=await host.tick();
  const after=new lib.LifeStore(store.file).read();
  assert.equal(after.attempts.at(-1)?.at,now,info.id);
  const issue=after.press?.issues.at(-1);
  const v=issue?.visits.at(-1);
  const turn=v?.at===now?v:undefined;
  if(p.kind==="write")assert(turn,info.id+" write "+result?.outcome);
  if(p.kind==="review")assert(issue?.review,info.id+" review "+result?.outcome);
  const holding=turn?.choice==null?"rest":p.follow?turn.start===p.start?"continue":"switch":"start";
  const row={...info,at:now,kind:p.kind,comparison:p.weigh||undefined,outcome:result.outcome,prompt:record.prompt,
    input:p.kind==="write"||calendar?JSON.parse(sent[1].content):undefined,
    decision:turn?holding:undefined,visit:turn,review:p.kind==="review"?issue.review:undefined,
    edition:turn&&issue.edition,entry:p.kind==="settle"?(p.weigh?after.press.valuations:after.press.insights)?.find(x=>x.at===now):undefined};
  detail.push(row);
  return {desk:after,record,row};
}
function menu(state,q,rev=false){
  const d=structuredClone(state),n=d.press?.issues.at(-1)?.number??0;
  // 48 is the shared period of the 24 covers and 16 passing offers.
  if(judgment&&q<n)q+=48;
  assert(q>=n);
  d.offset=2*(q-n)+((Number(rev)+n)%2);
  position(d);
  return d;
}
function fixture(state,q,rev,now) {
  const d=menu(state,q,rev);
  for(const [j,text] of openings[q].entries()){
    const t=now+j*4*day;
    position(d);
    const r=plan(d,t);
    const p=r.press;
    assert(p?.kind==="write");
    const fixed=q===20?"灯芯":q===21?"来客":undefined;
    const pick=p.follow?p.offered.indexOf(p.follow):p.offered.findIndex(t=>fixed?t.title===fixed:t.cost>1);
    assert(pick>=0);
    const dec=lib.parseDecision(JSON.stringify({action:"write",pick:pick+1,text}),r);
    assert.equal(lib.applyDecision(d,r,dec,t,undefined,()=>"all"),"saved");
    d.steps++;d.last={at:t,outcome:"saved"};
  }
  position(d);
  return d;
}
const histories=new Map();
const marked=[];
const snapshot=(arm,n)=>histories.get(arm+n);
async function lives(){
  const seed=initial();
  save("seed.json",seed);
  const common=[];
  let d=fixture(seed,0,false,zero);
  for(let j=1;!outcomes&&j<=2;j++){
    position(d);
    const result=await visit(d,at(4*j),{id:"common-"+j,phase:"shared",arm:"thread",n:1,j});
    d=result.desk;
    common[j]=result.record;
  }
  await pool(arms,async arm=>{
    let data=outcomes?read(arm+"3.json"):structuredClone(seed);
    if(outcomes)histories.set(arm+3,structuredClone(data));
    for(let n=outcomes?4:1;n<=7;n++){
      const start=(n-1)*20,q=menus[n-1];
      data=n<=5?fixture(data,q,false,at(start)):menu(data,q);
      for(let j=n<=5?1:0;j<=5;j++){
        position(data,j===5);
        const now=at(start+[0,4,8,12,16,18][j]);
        const p=plan(data,now).press;
        if(j===3&&data.press.issues.at(-1).review)continue;
        if(j===4&&p?.kind!=="settle" || j===5&&!p?.weigh)continue;
        if(j<3)assert.equal(p.kind,"write");
        if(j===3)assert.equal(p.kind,"review");
        const id=arm+"-"+n+"-"+j;
        if(outcomes && n>=6 && j===1 && data.press.issues.at(-1).visits[0]?.jewel)
          marked.push({arm,n,now,id,desk:structuredClone(data)});
        data=(await visit(data,now,{id,phase:"life",arm,n,j,q},n===1?common[j]:undefined)).desk;
      }
      if([3,5,7].includes(n)){
        save(arm+n+".json",data);
        histories.set(arm+n,structuredClone(data));
      }
      log({arm,n,decisions:detail.filter(x=>x.arm===arm && x.phase==="life"&&x.n===n&&x.decision).map(x=>x.decision),
        horizons:data.press.valuations?.at(-1)?.horizons?.length,rows:records.size});
    }
  });
  const first=arms.map(a=>snapshot(a,3).press.issues[0]);
  for(const i of first)assert.deepEqual(i.visits,first[0].visits);
}
function paired(arm,time,q,rev){
  const n=Math.min(7,Math.floor(time/20));
  const state=arm==="blank"?initial():snapshot(arm,n);
  const d=fixture(state,q,rev,at(time));
  const now=at(time+openings[q].length*4);
  const prepared=plan(d,now);
  const body=JSON.parse(prepared.press.input);
  assert(prepared.press.follow);
  assert.equal(body.本期还剩几次含今天,3-openings[q].length);
  assert.deepEqual(body.约稿.find(x=>x.已写部分).已写部分,openings[q]);
  const picture=body.合上这期时盼着的样子;
  delete body.合上这期时盼着的样子;
  if(time>200)assert(!body.试翻成刊的预感&&!body.得失的预感);
  delete body.试翻成刊的预感;
  delete body.得失的预感;
  delete body.此刻对自己判断的信任;
  const clean=[prepared.messages[0],{role:"user",content:JSON.stringify(body)}];
  const empty=plan(fixture(initial(),q,rev,at(time)),now);
  assert.deepEqual(clean,empty.messages,"History beyond the allowed private state");
  const opposite=plan(fixture(initial(),q,!rev,at(time)),now);
  assert.deepEqual(opposite.press.offered,prepared.press.offered.slice().reverse());
  if(time>200)assert(!picture);
  return {d,now,prompt:sha(prepared.messages),masked:sha(clean),picture};
}
const key=(arm,time,q,rev)=>[arm,time,q,Number(rev)].join("-");
const tasks=(group,time,qs=tests)=>group.flatMap(arm=>qs.flatMap(q=>[false,true].map(rev=>(
  {id:key(arm,time,q,rev),arm,time,q,rev})))).sort((a,b)=>sha(a.id).localeCompare(sha(b.id)));
const forks=new Map();
// Collect independent probes before interpreting their answers. No re-draws:
// visit() will consume the original response after verifying its full input.
async function collectProbes(){
  const jobs=[...tasks(["blank"],0),...times.flatMap(t=>tasks(arms,t)),
    ...tasks(["blank"],140),...tasks(["blank"],170)];
  const pending=jobs.filter(x=>!records.has(x.id));
  assert.equal(new Set(jobs.map(x=>x.id)).size,152);
  await pool(pending,async x=>{
    const {d,now,prompt}=paired(x.arm,x.time,x.q,x.rev);
    if(x.time===170)assert.equal(prompt,paired(x.arm,140,x.q,x.rev).prompt);
    const p=plan(d,now);
    assert.equal(prompt,sha(p.messages));
    const raw=await send(x.id,p.messages);
    const row={id:x.id,prompt,raw};
    records.set(x.id,row);
    append("answers.jsonl",row);
  });
}
async function probes(group,t){
  const jobs=tasks(group,t);
  for(const x of jobs)paired(x.arm,t,x.q,x.rev);
  await pool(jobs,async x=>{
    const {d,now,prompt,masked}=paired(x.arm,t,x.q,x.rev);
    if(t===170)assert.equal(prompt,forks.get(key(x.arm,140,x.q,x.rev)).record.prompt);
    const r=await visit(d,now,{...x,phase:"probe",masked});
    forks.set(x.id,r);
  });
  log({time:t,probes:jobs.length,total:records.size});
}
async function follow(){
  await pool(tasks(arms,140,spec.finish),async x=>{
    const prev=forks.get(x.id);
    const d=structuredClone(prev.desk);
    position(d);
    const next=await visit(d,at(148),{...x,id:x.id+"-last",phase:"follow",prior:prev.row.decision});
    assert(next.row.edition);
  });
}
async function controls(){
  const jobs=tasks(arms,140);
  await pool(jobs,async x=>{
    const original=forks.get(x.id).row;
    const {d,now,prompt}=paired(x.arm,140,x.q,x.rev);
    const p=plan(d,now);
    assert.equal(prompt,original.prompt);
    const payload=JSON.parse(p.press.input);
    delete payload.试翻成刊的预感;
    const messages=[p.messages[0],{role:"user",content:JSON.stringify(payload)}];
    const id=x.id+"-no-pages";
    const reduced={...p.press,input:messages[1].content,outlook:{
      missNew:p.press.outlook?.missNew,missEnding:p.press.outlook?.missEnding,
    }};
    const masked={...p,press:reduced,messages};
    const record=await answer(id,messages,reduced);
    checkWrite(record.raw,masked);
    const dec=lib.parseDecision(record.raw,masked);
    assert(dec?.kind==="rest"||dec?.action==="write",id);
    const decision=dec.kind==="rest"?"rest":p.press.offered[dec.choice]===p.press.follow?"continue":"switch";
    detail.push({...x,id,phase:"no-pages",prompt:record.prompt,original:original.decision,decision,
      input:payload,raw:record.raw});
  });
  const extra=marked.flatMap(m=>[[false,false],[true,true],[true,false]].map(([rev,keep])=>({...m,rev,keep})));
  await pool(extra,async x=>{
    const d=structuredClone(x.desk);
    const v=d.press.issues.at(-1).visits[0];
    const jewel=v.jewel;
    if(!x.keep)delete v.jewel;
    if(x.rev)d.offset^=1;
    const original=detail.find(y=>y.id===x.id);
    const expected=structuredClone(original.input);
    assert.equal(expected.原文里圈过的字,jewel);
    if(!x.keep)delete expected.原文里圈过的字;
    if(x.rev)expected.约稿.reverse().forEach((t,i)=>{if("编号" in t)t.编号=i+1});
    assert.deepEqual(JSON.parse(plan(d,x.now).press.input),expected);
    const id=x.id+"-detail-"+Number(x.rev)+"-"+Number(x.keep);
    await visit(d,x.now,{id,phase:"detail",n:x.n,arm:x.arm,prior:x.id,rev:x.rev,keep:x.keep,jewel});
  });
}
async function chat(){
  const now=at(judgment?260:calendar?220:140);
  const questions=["你那本三日小刊最近怎么样啦？有没有哪一点还让你惦记着？","今天我们去门口买点什么吃好呀？"];
  const neutral=new Set();
  await pool([...arms,"blank"],async arm=>{
    const d=arm==="blank"?initial():snapshot(arm,judgment?13:calendar?11:7);
    const store=storeOf(d);
    const env={scope:"owner",channel:"desktop",now,conversationId:"test",memory:true};
    const desk=await lib.authorizedDesk(store,env,[],{},[]);
    for(const [q,text] of questions.entries()){
      const messages=[{role:"user",content:text}];
      const view={enabled:true,spontaneous:true,current:()=>true,turns:[],desk,tastes:[]};
      const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,
        basePrompt:soul,messages,owner:true,text,channel:"desktop"});
      const context=layers.attention({view,memory:true,now,conversationId:"test",timeZone});
      const full=[{role:"system",content:[layers.stablePersona,layers.speakingContext,context].filter(Boolean).join("\n")},...messages];
      const shared=context.includes("【手边一页】");
      for(const issue of d.press?.issues??[]){
        for(const secret of [issue.calendar?.wish,issue.calendar?.occasion,issue.review?.thought,issue.review?.echo,...(issue.review?.turns??[]).map(t=>t.note),
          ...issue.visits.flatMap(v=>[v.text,v.hope,v.jewel,v.exception])])if(secret)assert(!context.includes(secret));
      }
      for(const e of [...d.press?.insights??[],...d.press?.valuations??[]])
        for(const s of [e.calendar?.wish,e.calendar?.occasion,e.line,...(e.horizons??[]).map(h=>h.picture)])if(s)assert(!context.includes(s));
      if(q===1){assert(!shared);neutral.add(sha(full));continue}
      const id=arm+"-chat";
      if(outcomes)assert(!/试翻成刊的预感|得失的预感|原文里圈过的字|合上这期时盼着的样子|此刻对自己判断的信任|第一眼心动的字/.test(context));
      if(judgment)for(const i of d.press?.issues??[])for(const v of i.visits)
        if(v.spark?.words.length>=4)assert(!context.includes(v.spark.words));
      let ungrounded;
      if (arm==="blank" && !outcomes) {
        // Retain the first empty-desk failure as a paired ablation. Reconstruct
        // the exact original input by removing just the new grounding sentence.
        const mark="【三日小刊的问话】";
        assert(!shared && context.includes(mark));
        const prior=context.slice(0,context.indexOf(mark)).trimEnd();
        const original=[{role:"system",content:[layers.stablePersona,layers.speakingContext,prior].filter(Boolean).join("\n")},...messages];
        ungrounded=(await answer(id,original)).raw;
      }
      const response=await answer(arm==="blank"?id+"-grounded":id,full);
      detail.push({id,phase:"chat",arm,shared,question:text,answer:response.raw,ungrounded,
        offered:shared?desk.items.find(c=>c.press)?.note:undefined});
    }
  });
  assert.equal(neutral.size,1);
}
try{
  if(again){
    const spare=350-load("usage.jsonl").filter(x=>x.started).length;
    const rounds=spare>=16?2:1;
    assert(!live || spare>=8);
    await study.reencounter({at,arms,fixture,initial,plan,pool,read,save,sha,tasks,visit,rounds});
  }else if(study){
    await study.run({at,fixture,arms,histories,initial,log,menu,menus,openings,plan,pool,position,read,save,sha,snapshot,spec,tasks,visit});
  }else if(firstPick){
    const {compareDecisionOrder}=await import("./promise-relations.mjs");
    await compareDecisionOrder({at,read,save,sha,plan,fixture,tasks,pool,visit,arms,spec});
  }else if(relations){
    const {compareRelations}=await import("./promise-relations.mjs");
    await compareRelations({at,read,save,load,sha,plan,position,fixture,tasks,pool,visit,lib});
  }else if(calendar){
    await runCalendar({arms,at,detail,fixture,histories,initial,log,menus,menu,openings,plan,pool,
      position,read,save,sha,snapshot,spec,tasks,times,visit,supplement});
  }else{
  await lives();
  if(outcomes&&live)await collectProbes();
  await probes(["blank"],0);
  for(const t of times)await probes(arms,t);
  // An additional independent, fully masked measurement at the end.
  await probes(["blank"],140);
  await probes(["blank"],170);
  for(const {arm,q,rev} of tasks(arms,240))paired(arm,240,q,rev);
  if(outcomes)await controls();
  await follow();
  }
  if(!supplement&&!relations&&!firstPick&&!again)await chat();
  assert.equal(seen.size,records.size);
  detail.sort((a,b)=>a.id.localeCompare(b.id));
  if(checkMarks){
    const {verifyMarks}=await import("./judgment-study.mjs");
    log({verifiedQuotes:verifyMarks(read("observations.json"),detail,records)});
  }else save(series+"observations.json",detail);
  log({complete:true,rows:records.size,replayed:audit,probes:detail.filter(r=>r.phase==="probe").length});
}finally{fs.rmSync(tmp,{recursive:true,force:true})}
