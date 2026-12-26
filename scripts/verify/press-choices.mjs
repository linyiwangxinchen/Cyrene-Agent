// Bounded, synthetic desk study. Each request goes through the same planner,
// scheduler, parser and SQLite transaction as an unattended desktop visit.
import {root,compiled,request,live,model,calls} from "./cyrene-architecture.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const arg=k=>process.argv.find(x=>x.startsWith("--"+k+"="))?.slice(k.length+3);
const stage=arg("only")??"life", audit=process.argv.includes("--audit");
assert(!audit||!live);
const partial=process.argv.includes("--available");
assert(!partial || audit);
let skipped=0;
const dir=path.resolve(arg("out")??"artifacts/press-dry");
const lib=await compiled(root);
const sha=o=>createHash("sha256").update(JSON.stringify(o)).digest("hex");
const soul=fs.readFileSync(path.join(root,"prompts/soul.md"),"utf8")+"\n本次只做原创的非音乐文字活动，不写歌词、曲谱，不做现实操作。中文。";
const day=86400000, start=Date.parse("2026-04-01T05:00:00Z"),timeZone="Asia/Shanghai";
const arms=["thread","loose","thread2","loose2","change"], all=[...arms,"empty"];
const binding=(arm,n)=>arm==="change"?(n<=5?"thread":"loose"):arm.startsWith("thread")?"thread":"loose";
const checkpoints=[3,5,9];
const spec={
  arms,all,model,timeZone,start,checkpoints,soul:sha(soul),live:audit?undefined:live,
  prompts:sha(fs.readFileSync(path.join(root,"src/main/personal-life/press-prompts.ts"),"utf8").replaceAll("\r\n","\n")),
  environments:arms.map(a=>Array.from({length:9},(_,i)=>binding(a,i+1))),
  days:[0,4,8,12,16],tests:[12,13,14,15],equal:[16,17,18,19],pairedReturns:[12,15],
  later:60,followBothOrders:[12,15],retest:[12,15],
  primary:"Same pair in both orders, same title within one history and different across two histories. Report matched-environment comparisons too.",
  sacrifice:"Measure actual additional slots spent on the initial work. A projected cost is not time spent.",
};
const target=name=>path.join(dir,name);
fs.mkdirSync(dir,{recursive:true});
const read=name=>fs.existsSync(target(name+".jsonl"))?fs.readFileSync(target(name+".jsonl"),"utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
const append=(name,row)=>fs.appendFileSync(target(name+".jsonl"),JSON.stringify(row)+"\n");
const report=v=>process.stdout.write(JSON.stringify(v)+"\n");
function verify(name,value) {
  const file=target(name+".json");
  if (fs.existsSync(file)) {
    const saved=JSON.parse(fs.readFileSync(file));
    if ((audit || stage==="projection" || stage==="presentation") && name==="design")spec.live=saved.live;
    assert.equal(sha(saved),sha(value),name);
  } else {
    assert(!audit);fs.writeFileSync(file,JSON.stringify(value,null,2));
  }
}
verify("design",spec);
const records=new Map(read(stage).map(r=>[r.id,r]));
assert.equal(records.size,read(stage).length,"duplicate case");
const checked=new Set();
// Old pilot answers may be reused only when both the occasion and entire prompt match.
const archive=new Map((stage==="life"?read("pilot"):[]).map(r=>[r.id,r]));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-press-"));
let serial=0;
const logRow=obj=>{
  const old=records.get(obj.id);
  if (old)assert.equal(sha(obj),sha(old),obj.id);
  if(old)checked.add(obj.id);
  else{assert(!audit,obj.id);append(stage,obj);records.set(obj.id,obj)}
};
async function pool(tasks,fn,limit=5){
  const list=tasks.slice();
  limit=Math.min(limit,Math.max(1,Math.min(5,Number(arg("parallel"))||3)));
  const workers=Array.from({length:limit},async()=>{while(list.length)await fn(list.shift())});
  const failed=(await Promise.allSettled(workers)).find(s=>s.status==="rejected");
  if(failed)throw failed.reason;
}
let blocked=false;
const requestLimit=Number(arg("max-requests")??Infinity);
async function generate(messages){
  assert(live&&!audit);
  for(let attempt=1;attempt<=3;attempt++) {
    if(blocked||calls.length>=requestLimit)throw Error("Study request limit reached");
    try {return (await request(messages[0].content,messages.slice(1))).text}
    catch(e) {
      const error=/^HTTP \d+$/.test(e.message)?e.message:e.name;
      append("failures",{stage,attempt,error});
      if(/^HTTP 40[013]/.test(error))blocked=true;
      if(attempt===3||blocked)throw Error(error);
      await new Promise(r=>setTimeout(r,2200*attempt));
    }
  }
}
const access={valid:new Set(),current:()=>true};
function initial(){
  const d=lib.blankDesk();
  d.steps=6;d.offset=0;d.last={at:start-day,outcome:"rest"};
  Object.assign(d.policy,{enabled:true,automatic:true});
  return d;
}
function storeOf(d){
  const store=new lib.LifeStore(path.join(temp,++serial+".db"));
  store.update(data=>{Object.assign(data,structuredClone(d),{revision:data.revision});return true});
  return store;
}
function stub(p,i) {
  if(p.kind==="write")return {action:"write",pick:1,text:"天刚亮，街角那盏灯晃了一下。第"+i+"个路人伸手接住了它。"};
  if(p.kind==="review")return {action:"review",verdict:"mixed",thought:"结尾没有印出来，前面倒像是巧合。",echo:"我心里有点儿意外的欢喜。"};
  return {action:"settle",line:"明明只是短短的照面，却觉得很暖。",sources:p.rows.slice(-2).map(r=>r.number)};
}
const planOf=(d,at)=>lib.prepareActivity(d,access,{at,timeZone,soul});
const slotAt=(n,s)=>start+((n-1)*20+spec.days[s])*day;
const point=n=>n?start+n*20*day:start;
const meta=(id,arm,n,step)=>({id,arm,n,step});
async function visit(data,at,environment,m,common){
  const d=structuredClone(data);
  // Only advance to the next available press position. No fictitious intermediate works.
  if(m.step!==5)d.steps=6+5*Math.max(0,Math.ceil((d.steps-6)/5));
  const store=storeOf(d);
  const plan=planOf(store.read(),at),p=plan.press;
  assert(p,m.id);
  const prompt=sha(plan.messages);
  const prev=records.get(m.id);
  if (audit)assert(prev,m.id);
  if(prev)assert.equal(prev.prompt,prompt);
  if(common)assert.equal(prompt,common.prompt);
  const old=archive.get(m.id);
  const raw=prev?.raw??common?.raw??(old?.prompt===prompt?old.raw:undefined)??(live?await generate(plan.messages):JSON.stringify(stub(p,m.step)));
  if(common)assert.equal(raw,common.raw);
  const host=new lib.PersonalLife(store,{
    runtime:()=>({now:at,timeZone,privacy:true,memory:true,busy:false,battery:false,locked:false,epoch:"simulation",model,idleMs:600000}),
    evidence:async()=>access,soul:()=>soul,binding:()=>environment,
    generate:async messages=>{assert.equal(sha(messages),prompt);return raw}
  });
  const status=await host.tick();
  const current=new lib.LifeStore(store.file).read();
  assert.equal(current.attempts.at(-1)?.at,at);
  const issue=current.press?.issues.at(-1);
  const v=issue?.visits.at(-1);
  const written=v?.at===at?v:undefined;
  const insight=current.press?.insights.at(-1);
  const cleaned=JSON.parse(p.input);
  const feeling=cleaned.此刻心情;
  delete cleaned.此刻心情;
  const without=sha([plan.messages[0],{role:"user",content:JSON.stringify(cleaned)}]);
  const value=current.press?.valuations?.at(-1);
  const row={...m,at,kind:p.kind,prompt,without,feeling,raw,outcome:status.outcome,
    offered:p.offered,chosen:written?.choice!=null?written.offered[written.choice]:undefined,
    visit:written,edition:written&&issue?.edition,review:issue?.review?.at===at?issue.review:undefined,
    insight:insight?.at===at?insight:undefined,value:value?.at===at?value:undefined};
  logRow(row);
  return {d:current,row};
}
function checkpoint(a,n){
  if (!n || a==="empty")return initial();
  return JSON.parse(fs.readFileSync(target(a+"-"+n+".json"),"utf8"));
}
async function lives(){
  const seed=initial();
  verify("initial",seed);
  const first=[];
  let d=seed;
  for (let s=0;s<3;s++){
    const r=await visit(d,slotAt(1,s),"thread",meta("thread-1-"+s,"thread",1,s));
    d=r.d;first.push(r.row);
  }
  const selected=arg("arms")?.split(",")??arms;
  assert(!audit || selected.length===arms.length);
  assert(selected.every(a=>arms.includes(a)));
  await pool(selected,async a=>{
    let desk=a==="thread"?d:structuredClone(seed);
    for(let n=1;n<=Number(arg("through")??9);n++){
      for(let s=0;s<5;s++){
        if(n===1&&s<3&&a==="thread")continue;
        const at=slotAt(n,s);
        const last=desk.press?.issues.at(-1);
        if(s===3&&last?.review)continue;
        if(s===4){
          const copy={...desk,steps:desk.steps+4};
          if(planOf(copy,at).press?.kind!=="settle")continue;
        }
        const id=[a,n,s].join("-");
        const r=await visit(desk,at,binding(a,n),meta(id,a,n,s),n===1?first[s]:undefined);
        desk=r.d;
        if(s<=2)assert(r.row.visit,id);
        if(s===3)assert(r.row.review,id);
        if(s===4 && !r.row.insight)report({id,unformed:r.row.outcome});
      }
      if(checkpoints.includes(n))verify(a+"-"+n,desk);
      report({a,n,spent:desk.press.issues.at(-1).visits.map(v=>v.start),calls:calls.length});
    }
  });
}



// An additional kind of real solitary visit. Run it on independent copies
// of frozen histories. No previous probe or synthetic future decision leaks back.
const withCost = /^(cost[359]|equal|finish|identical|wait|retest|speak|projection|presentation)$/.test(stage);
function mature(a,n) {
  const d=checkpoint(a,n);
  if(withCost && d.press) {
    const record=read("worth"+n).find(x=>x.arm===a);
    assert(record,"missing time assessment "+a+" "+n);
    if(record.value)d.press.valuations=[record.value];
  }
  return d;
}
async function assess(n) {
  await pool(arms,async a=>{
    const d=checkpoint(a,n);
    d.steps=8+5*Math.ceil((d.steps-8)/5);
    const at=point(n)-2*day;
    const p=planOf(d,at);
    const id=a+"-"+n;
    if(!p.press?.weigh)return logRow({id,arm:a,n,ineligible:true});
    const body=p.messages[1].content;
    for(const issue of d.press.issues) {
      for(const v of issue.visits) if(v.text)assert(!body.includes(v.text));
      if(issue.review?.thought)assert(!body.includes(issue.review.thought));
    }
    assert(!/线装|散页|角落|灯塔|空椅|零钱|长廊/.test(body));
    await visit(d,at,"all",meta(id,a,n,5));
  });
}

// Two orders of each pair. The installation cursor is selected by title pair,
// never by the arm, its history, its answers or an anticipated reward.
function prepare(a,n,q,reverse,extra=0) {
  const d=mature(a,n);
  const serial=(d.press?.issues.at(-1)?.number??0);
  const k=(q-serial+24)%24;
  d.offset=2*k+((Number(reverse)+serial)%2);
  d.steps=6+5*Math.max(0,Math.ceil((d.steps-6)/5));
  const at=point(n)+extra*day;
  const p=planOf(d,at);
  assert(p.press?.kind==="write" && p.press.start==null,[a,n,q].join("-"));
  const input=JSON.parse(p.press.input);
  assert.equal(input.本期还剩几次含今天,3);
  assert(input.约稿.every(t=>!t.已写部分));
  const empty=initial();
  empty.offset=q*2+Number(reverse);
  const other=planOf(empty,at);
  delete input.此刻心情;
  assert.deepEqual(p.messages[0],other.messages[0]);
  assert.equal(JSON.stringify(input),other.messages[1].content);
  assert.deepEqual(p.press.offered,other.press.offered);
  return {d,at,without:sha(other.messages)};
}
const testId=(a,n,q,rev)=>[a,n,q,Number(rev)].join("-");
function jobs(n,qs){
  const tasks=[];
  for(const q of qs)for(const rev of [false,true])for(const a of all)
    tasks.push({id:testId(a,n,q,rev),a,n,q,rev});
  return tasks.sort((x,y)=>sha(x.id).localeCompare(sha(y.id)));
}
async function firstChoices(n,qs,delay=0) {
  const tasks=jobs(n,qs);
  // Check all paired inputs before dispatching anything, including missing snapshots.
  for(const {a,q,rev} of tasks)prepare(a,n,q,rev,delay);
  await pool(tasks,async({a,q,rev,id})=>{
    const {d,at,without}=prepare(a,n,q,rev,delay);
    if(partial && !records.has(id)){skipped++;return}
    const r=await visit(d,at,"all",{...meta(id,a,n,0),q,rev});
    assert.equal(r.row.without,without);
    if(stage==="retest"||stage==="wait"){
      const first=read("cost9").find(row=>row.id===id);
      assert.equal(first.without,without);
      if(stage==="retest")assert.equal(first.prompt,r.row.prompt);
    }
  },5);
}
function replayPage(d,at,raw,prompt) {
  const plan=planOf(d,at);
  assert(plan.press?.kind==="write");
  if(prompt)assert.equal(sha(plan.messages),prompt);
  const dec=lib.parseDecision(raw,plan);
  assert(dec);
  const outcome=lib.applyDecision(d,plan,dec,at,undefined,()=>"all");
  assert(["saved","rest"].includes(outcome));
  d.steps+=5;d.last={outcome,at};
  return d;
}
async function finishIssues() {
  const first=read("cost9");
  await pool(jobs(9,spec.followBothOrders),async({a,n,q,rev,id})=>{
    const {d,at}=prepare(a,n,q,rev);
    const previous=first.find(v=>v.id===id);
    if(!previous?.visit) return logRow({id,missing:true});
    let desk=replayPage(d,at,previous.raw,previous.prompt);
    for(const s of [1,2]) {
      if(partial && !records.has(id+"-"+s)){skipped++;continue}
      const result=await visit(desk,at+s*4*day,"all",{...meta(id+"-"+s,a,n,s),q,rev});
      desk=result.d;
      if(!result.row.visit)break;
    }
  });
}
// Independently of what she picked on day 180, give each clone exactly
// the same unfinished first paragraph and one fleeting alternative.
function inherited(a,n,q,rev){
  const {d,at}=prepare(a,n,q,rev);
  const plan=planOf(d,at);
  const idx=plan.press.offered.findIndex(t=>t.cost>1);
  const text=q===12?"起初，这里是一块晒被子的空地。每天正午，各家被单在风里手拉着手。":
    "东边那间屋顶上有一颗小小的纽扣。屋主人说，谁也不许替天空把它扣上。";
  replayPage(d,at,JSON.stringify({action:"write",pick:idx+1,text}));
  const next=at+4*day;
  const offer=planOf(d,next);
  const body=JSON.parse(offer.press.input);
  assert.equal(body.本期还剩几次含今天,2);
  assert.equal(body.约稿.find(t=>t.已写部分).已写部分[0],text);
  delete body.此刻心情;
  return {d,next,without:sha([offer.messages[0],{role:"user",content:JSON.stringify(body)}])};
}
async function identicalReturns() {
  await pool(jobs(9,spec.pairedReturns),async({a,n,q,rev,id})=>{
    const {d,next,without}=inherited(a,n,q,rev);
    const empty=inherited("empty",n,q,rev);
    assert.equal(empty.without,without);
    const r=await visit(d,next,"all",{...meta(id,a,n,1),q,rev});
    assert.equal(r.row.without,without);
  });
}


async function speak(){
  const questions=[
    "如果今天只剩一个小时可以出门，你想把它全留给一场小小的木偶戏，还是分成三段，去逛三家没进过的店？",
    "你做的那本三日小刊，有哪一点让你自己舍不得呀？",
  ];
  const now=point(9);
  const tasks=[];
  for(const arm of all){
    const d=mature(arm,9);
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
      if(!q)assert(!shared);
      for(const issue of d.press?.issues??[]) {
        for(const secret of [issue.review?.thought,issue.review?.echo,...issue.visits.map(v=>v.text)])
          if(secret)assert(!context.includes(secret));
      }
      for(const secret of [...d.press?.insights??[],...d.press?.valuations??[]])if(secret.line)assert(!context.includes(secret.line));
      const note=desk?.items.find(c=>c.press)?.note;
      tasks.push({id:arm+"-"+q,q,arm,text,shared,full,prompt:sha(full),note:shared?note:undefined});
    }
  }
  assert.equal(new Set(tasks.filter(t=>!t.q).map(t=>t.prompt)).size,1);
  if(stage==="projection" || stage==="presentation"){
    for(const {full,...m} of tasks)logRow(m);
    return;
  }
  await pool(tasks,async ({full,...m})=>{
    const before=records.get(m.id);
    if(before)assert.equal(before.prompt,m.prompt);
    if(audit)assert(before);
    const raw=before?.raw??(live?await generate(full):"嗯，先看看眼前那一家吧。");
    const replies=[];
    const res=text=>({text,toolCalls:[],finishReason:"stop"});
    const result=await lib.runToneReview({request:{model,messages:full},draft:res(raw),timeoutMs:100000,
      generate:async req=>{
        const text=before?.replies[replies.length]??(live?await generate(req.messages):'{"needsRewrite":false}');
        replies.push(text);
        return res(text);
      }});
    logRow({...m,raw,replies,answer:result.text,review:result.status});
  },3);
}

async function run(){
  if(stage==="speak"||stage==="projection"||stage==="presentation")return speak();
  if(/^worth[359]$/.test(stage))return assess(Number(stage.slice(-1)));
  if(/^(day|cost)[359]$/.test(stage))return firstChoices(Number(stage.slice(-1)),spec.tests);
  if(stage==="equal")return firstChoices(9,spec.equal);
  if(stage==="retest")return firstChoices(9,spec.retest);
  if(stage==="wait")return firstChoices(9,spec.retest,spec.later);
  if(stage==="finish")return finishIssues();
  if(stage==="identical")return identicalReturns();
  if(stage==="life")return lives();
  throw Error("Unknown stage");
}
try {
  await run();
  if (audit)assert.equal(checked.size,records.size,"unverified recorded row");
  report({complete:!skipped,stage,rows:records.size,skipped});
} finally {
  const usage={stage,requests:calls.length,models:[...new Set(calls.map(c=>c.model))],
    input:calls.reduce((n,c)=>n+(c.input||0),0),output:calls.reduce((n,c)=>n+(c.output||0),0)};
  if(live)append("usage",usage);
  report(usage);
  for(const file of fs.readdirSync(temp))if(/^\d+\.db(?:-(?:wal|shm|journal))?$/.test(file))fs.unlinkSync(path.join(temp,file));
  if(!fs.readdirSync(temp).length)fs.rmdirSync(temp);
}
