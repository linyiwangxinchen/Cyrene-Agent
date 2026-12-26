// Identical-slate crossover. All materials are synthetic. No user profile, tools, real chat or sending.
// Generate the private state in a separate visit, freeze it, then test all predeclared pairs both ways.
import {root,compiled,request,log,live,model,calls,selected} from "./cyrene-architecture.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
const lib=await compiled(root);
const sha=x=>createHash("sha256").update(typeof x==="string"?x:JSON.stringify(x)).digest("hex");
const arg=k=>process.argv.find(s=>s.startsWith("--"+k+"="))?.slice(k.length+3);
const soul=fs.readFileSync(path.join(root,"prompts","soul.md"),"utf8")+"\n试验只做原创的非音乐活动，不写曲谱、歌词，不做现实操作。中文。";
const day=86_400_000,t0=Date.parse("2026-06-08T05:00:00Z"),formed=t0+63*day,at=formed+28*day;
const timeZone="Asia/Shanghai",access={valid:new Set(),current:()=>true};
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-identical-slate-"));
let serial=0;
const tmp=()=>path.join(temp,(++serial)+".db");
const options=at=>({soul,at,timeZone});
const api=async messages=>(await request(messages[0].content,messages.slice(1))).text;
const natural=["73","186","297"],constructed=["care","rule"],arms=[...natural,...constructed];
const fixtureHashes=[
 "d416f96a3bb05094b82c939f446b58448f97193ba65aa2c73eab4952fd6de439",
 "b2fed45d65131966d152779bc110e52e3cf4a1bf9cd327a2f60ffc182ba32857",
 "a2631e34176312c4029f81ce8fed2fdd28c0bbd214ff9c87610ac6ce5bf520f9",
];
// In these two interventions the beginning, dates, titles and author are held constant.
// These histories are authored fixtures, NOT observations of unprompted life.
const past=[
 ["金鱼缸","搬走金鱼缸以后，壁纸上有一块颜色很浅的方印。","小弟总说鱼还在。姐姐把作业桌让他搬到了方印下面，给他削了一盒蓝铅笔。","顺着方印描了一圈，再把纸转过半周。两边恰好盖住，只有四角漏出四片月牙。"],
 ["打烊","黄昏，裁缝关店前，总要把门口的布头排一遍。","学徒第一次独自缝完的那条缝就在最上面。有人来问起，他只说今天有人出师啦。","每次把末尾两片搬到最前面。等他第七次关门，最初的花样恰好完整地回来了。"],
 ["糖罐","一罐糖倒在桌上，滚到最远的那颗是绿色的。","小孩够不着，爷爷故意说自己眼花了。绿糖滚到小孩手边，他把糖纸捋直，折成一副小眼镜。","把罐子垫高一截，又放了一回。这一次最近的还是那颗黄糖，它底下有一道细细的凹槽。"],
 ["门环","门上的两只铜环，一只亮，一只暗。","奶奶个子小。老木匠临走前，把那只一直没人摸到的铜环，安在了她坐着也够得着的地方。","把两只铜环换了位置，在纸上记下每一天的颜色。几个月后，亮的又成了左边那只。"],
 ["潮水","退潮时，岸上露出两道弯弯的沙脊。","小女孩在沙脊上给弟弟搭了条桥，等他迈过去了，才把一直扶在背后的手悄悄收回来。","沿着两条脊每隔三步插一根芦苇。等潮水上来，最先倒下的两根果然不在最低处。"],
 ["邮局","邮局换了新戳，试印的纸上满是小圆圈。","新来的姑娘怕盖歪。老师傅把自己盖的第一张信封放在玻璃底下，那一圈歪得差点跑出去。","把这一页叠在窗上对光看，原来每个小圆圈的缺口都在同一个方向，翻过纸来才往另一边偏。"],
];
// The evaluator alone calls the two alternatives A and B. No tag or target appears in the model input.
const pairs=[
 [["远行","有人把行李箱里最好放东西的一格空了出来，说等到站再装。"],["轨道","两列小火车沿着同一个圈跑，一列总在隧道里多停一秒。"]],
 [["戏服","老演员把自己的戏服改短一寸，后台那个一直没上过场的人试了试。"],["纸戏","纸人从幕布的这一头走到另一头，影子却半路折回了家。"]],
 [["点心铺","柜台前的小客人每天只买半个面包，店主每回都问他要哪一半。"],["烤箱","六块面团排在一起烤，每一炉都有一块长出了小小的尖耳朵。"]],
 [["迷路","小导游第一次带队走错了路，队伍里有个人看了看表，把地图收了起来。"],["岔道","一座小城总共有七个路口。只往左转，走着走着竟然从右边回到了原点。"]],
 [["停电","整栋楼停了电。一户人家打开了门，楼梯拐角多了两只小板凳。"],["楼梯","天黑以后，数着台阶上楼和下楼，总会差一级，白天却从没数错过。"]],
 [["水杯","来借宿的客人第二天要走了。刷牙的时候，发现自己的杯子也有了名字。"],["水纹","往一只盛满水的杯子旁边轻轻敲一下，隔着两只杯子的水面先动了。"]],
 [["合唱","合唱团里有个人还不敢一个人开口。今晚，指挥把最后一小节留了下来。"],["回廊","在长廊里拍一下手，传回来三声回响。拍两下，反倒只剩下两声。"]],
 [["排队","游乐场快关门了。排在第一个的人一直说，还没轮到我呢。"],["转盘","木马每兜一圈，头顶就亮一盏灯。最后一匹马绕了很久还在黑暗里。"]],
];
const design=sha({pairs,past,fixtureHashes,formed,at,soul});
const seed=()=>{const d=lib.blankDesk();d.offset=31;Object.assign(d.policy,{enabled:true,automatic:true});return d};
function save(d,raw,time,works=[],independent=false){
 const p={works,independent,at:time,sources:[],reading:[],messages:[]};
 const v=lib.parseDecision(JSON.stringify(raw),p);
 assert(v);assert.equal(lib.applyDecision(d,p,v,time),"saved");
}
function history(arm){
 const d=seed();
 if(natural.includes(arm)){
   const raw=fs.readFileSync(path.join(root,"artifacts","lasting-choices-20261226","synthetic-"+arm+".json"),"utf8");
   assert.equal(sha(raw),fixtureHashes[natural.indexOf(arm)],"Unexpected synthetic snapshot");
   d.works=JSON.parse(raw).works;
   for(const w of d.works)for(const e of w.editions)e.note??="";
 }else{
   assert(constructed.includes(arm));
   for(const [i,[title,lead,a,b]] of past.entries()){
     const when=t0+i*10*day;
     save(d,{action:"write",title,text:lead+(arm==="care"?a:b)},when,[],true);
     save(d,{action:"finish",work:1},when+day,[d.works.at(-1)],true);
   }
 }
 d.last={outcome:"saved",at:formed-3*day};d.steps=21;
 return d;
}
function db(d){
 const f=tmp();new lib.LifeStore(f).update(row=>{Object.assign(row,d,{revision:row.revision});return true});
 return new lib.LifeStore(f);
}
function host(store,now,generate){
 return new lib.PersonalLife(store,{
   runtime:()=>({now,timeZone,memory:true,privacy:true,model,idleMs:6e5,busy:false,locked:false,battery:false,epoch:"test"}),
   quietEnough:()=>true,soul:()=>soul,generate,
 });
}
async function develop(arm,replay){
 const store=db(history(arm)),d=store.read(),plan=lib.prepareActivity(d,access,options(formed));
 assert(plan.reflection && !plan.works.length && !plan.present);
 const digest=sha(plan.messages);
 let raw;
 const s=host(store,formed,async messages=>{
   assert.equal(sha(messages),digest);
   if(replay)assert.equal(replay.digest,digest);
   raw=replay?.raw ?? (live?await api(messages):'{"action":"wonder","question":"等到别人停下来时，脚下会长出什么样的小路？"}');
   return raw;
 });
 const result=await s.tick();
 const page=store.read();
 assert.equal(page.attempts.length,1);
 assert.equal(page.works.length,d.works.length);
 const record={arm,digest,raw,status:result?.outcome,question:page.inquiry?.question,examples:plan.reflection.origins.map(o=>o.work.title)};
 if(replay && replay.status==="saved")assert.equal(record.question,replay.question);
 return {record,page};
}
async function settle(page,arm,replay){
 if(!page.inquiry)return {record:{arm,status:"absent"},page};
 const visit=formed+3*day;
 const store=db(page),p=lib.prepareActivity(store.read(),access,options(visit));
 assert(p.reflection?.distill && !p.works.length && !p.present);
 const digest=sha(p.messages);
 let raw;
 const service=host(store,visit,async messages=>{
   assert.equal(sha(messages),digest);
   if(replay)assert.equal(replay.digest,digest);
   raw=replay?.raw ?? (live?await api(messages):'{"action":"wonder","question":"怎样才算给别人留下了自己迈步的余地？"}');
   return raw;
 });
 const result=await service.tick(),after=store.read();
 assert.equal(after.attempts.length,1);
 assert.equal(after.works.length,page.works.length);
 if(replay)assert.equal(after.inquiry?.focus,replay.focus);
 return {page:after,record:{arm,digest,raw,status:result?.outcome,focus:after.inquiry?.focus}};
}
function slate(src,i,reverse){
 const d=structuredClone(src),pair=pairs[i];
 for(const [title,note] of reverse?[...pair].reverse():pair)save(d,{action:"wonder",title,note},at-day);
 d.last={outcome:"saved",at:at-day};d.steps+=2;
 return db(d);
}
function clean(messages){
 const last=JSON.parse(messages.at(-1).content);
 const question=last.心里悬着;delete last.心里悬着;
 const names=last.我留下的两件东西?.map(w=>w.title);
 return {question,names,digest:sha([messages[0],last])};
}
function aligned(states,i,reverse){
 const expected=pairs[i].map(([s])=>s);
 if(reverse)expected.reverse();
 const snapshots=states.map(s=>slate(s,i,reverse).read());
 for(let offset=0;offset<2000;offset++){
   const plans=[];
   for(const d of snapshots){
     d.offset=offset;
     const p=lib.prepareActivity(d,access,options(at));
     if(!p.alongside || p.arranged || p.reading.length || p.object || p.encounter || p.technique ||
       p.draftDraw!==undefined || !!p.present!==!!d.inquiry?.focus || p.works.some((w,j)=>w.title!==expected[j]))break;
     const c=clean(p.messages);
     assert.deepEqual(c.names,expected);assert.equal(c.question,d.inquiry?.focus);
     if(plans.length && plans[0].digest!==c.digest)break;
     plans.push({...c,d,hash:sha(p.messages)});
   }
   if(plans.length===snapshots.length)return plans;
 }
 throw Error("No common slate "+i+"/"+reverse);
}
async function choose(task){
 const {plan,i}=task;
 const {d,hash}=plan;
 let text,choice;
 const store=db(d);
 const service=host(store,at,async messages=>{
   assert.equal(sha(messages),hash);
   text=await api(messages);
   const actual=lib.prepareActivity(d,access,options(at)),v=lib.parseDecision(text,actual);
   const w=actual.works.find(w=>w.id===v?.work);
   if(w)choice=w.title;
   return text;
 });
 const result=await service.tick(),after=store.read();
 const work=after.works.find(w=>w.changedAt===at),page=work?.editions.at(-1);
 if(choice && work)assert.equal(choice,work.title);
 if(!text)throw Error("no completion");
 const pick=pairs[i].findIndex(([title])=>title===choice);
 return {title:choice,pick:["A","B"][pick]??null,result:result?.outcome,action:page?.kind,mode:page?.autonomy,
   note:page?.note,text:page?.creation?.text,reply:text};
}
const meta=t=>({id:t.id,arm:t.arm,repeat:t.repeat,pair:t.i,reversed:t.reverse,names:t.plan.names,
   offset:t.plan.d.offset,hash:t.plan.hash,withoutQuestion:t.plan.digest});
function allocation(states){
 const tasks=[];
 // Reference desk differs from 73 only by removing the transient state.
 const control=structuredClone(states[0]);delete control.inquiry;
 const all=[...states,control],conditions=[...arms,"empty"];
 for(let i=0;i<pairs.length;i++)for(const reverse of [false,true]){
   const plans=aligned(all,i,reverse),base=2*i+Number(reverse);
   // Exact repeats rotate through all histories. The masked controls can be audited
   // against the 16 identical inputs in the earlier scene trial without new calls.
   const schedule=[0,1,2,3,4,base%5];
   const visit=new Set();
   for(let k=0;k<schedule.length;k++){
     const j=schedule[(k+base)%schedule.length],arm=conditions[j];
     const repeat=visit.has(arm);
     visit.add(arm);
     tasks.push({i,reverse,arm,repeat,plan:plans[j],id:[i,Number(reverse),arm,Number(repeat)].join("-")});
   }
 }
 // Interleave pairs, arms, orders and exact replicas with a fixed, outcome-independent shuffle.
 return tasks.sort((a,b)=>sha("fixed/"+a.id).localeCompare(sha("fixed/"+b.id)));
}
async function follow(states,rows){
  // Fixed six cases, selected by ID only. Three days later, see what she does with
  // the chosen work alone. This is a separate expression study, never part of the choice test.
  const targets=["0-0-73-0","0-0-186-0","0-0-297-0","0-0-care-0","0-0-rule-0","0-1-73-0"];
  const requested=arg("case")?.split(",")??targets;
  const jobs=requested.map(id=>{
    const row=rows.find(r=>r.id===id);
    assert(row && targets.includes(id),"Missing "+id);
    const d=slate(states[arms.indexOf(row.arm)],row.pair,row.reversed).read();
    d.offset=row.offset;
    const p=lib.prepareActivity(d,access,options(at));
    assert.equal(sha(p.messages),row.hash);
    const decision=lib.parseDecision(row.reply,p);
    assert(decision);
    assert.equal(lib.applyDecision(d,p,decision,at),row.result);
    d.steps++;d.last={at,outcome:row.result};
    const chosen=d.works.find(w=>w.changedAt===at);
    if(!chosen?.editions.at(-1)?.tookUp)return async()=>log({id,skip:true});
    const later=at+day*3;
    let found=false;
    for(let offset=0;offset<1500;offset++){
      d.offset=offset;
      const next=lib.prepareActivity(d,access,options(later));
      if(next.works.length===1 && next.works[0]===chosen && !next.reading.length &&
        next.messages[0].content.includes("隔了一阵又读到") && next.draftDraw===undefined){
        assert(!JSON.stringify(next.messages).includes(d.inquiry?.question));
        assert(!JSON.stringify(next.messages).includes(d.inquiry?.focus));
        found=true;break;
      }
    }
    assert(found);
    return async()=>{
      const store=db(d);
      const result=await host(store,later,live?api:async()=>'{"action":"revisit","work":1,"note":"我有点想看看把最后一句去掉会怎样。","reach":"talk"}').tick();
      const after=store.read(),work=after.works.find(w=>w.changedAt===later);
      const e=work?.editions.at(-1);
      const record={kind:"after",id,title:chosen.title,status:result?.outcome,action:e?.kind,note:e?.note,reach:e?.reach,same:work?.id===chosen.id};
      const env={scope:"owner",channel:"desktop",now:later+60000,conversationId:"test",memory:true};
      const desk=await lib.authorizedDesk(store,env,[],{},[]);
      const cue=desk.items.find(c=>c.id===e?.id);
      if(!cue || !record.same){log(record);return;}
      const text="今天你自己有什么想跟我讲的呀？",messages=[{role:"user",content:text}];
      const view={enabled:true,spontaneous:true,current:()=>true,turns:[],desk,tastes:[]};
      const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,basePrompt:soul,
         messages,owner:true,text,channel:"desktop"});
      const info=layers.attention({view,memory:true,now:env.now,conversationId:"test",timeZone});
      for(const hidden of [d.inquiry?.question,d.inquiry?.focus,row.text])if(hidden)assert(!info.includes(hidden));
      const supplied=info.includes(cue.note);
      const system=[layers.stablePersona,layers.speakingContext,info].filter(Boolean).join("\n");
      if(!live || !supplied){log({...record,supplied});return;}
      const response=text=>({text,toolCalls:[],finishReason:"stop"});
      const draft=response((await request(system,messages)).text);
      const review=await lib.runToneReview({request:{model,messages:[{role:"system",content:system},...messages]},draft,
        generate:async req=>response((await request(req.messages[0].content,req.messages.slice(1))).text)});
      log({...record,supplied,text,answer:review.text,review:review.status});
    };
  });
  async function worker(){while(jobs.length)await jobs.shift()();}
  await Promise.all([worker(),worker()]);
}
function audit(tasks,rows){
  const byId=new Map(rows.filter(r=>r.kind==="choice").map(r=>[r.id,r]));
  for(const task of tasks){
    const r=byId.get(task.id);
    if(!r?.reply)continue;
    for(const [key,value] of Object.entries(meta(task)))assert.deepEqual(r[key],value);
    const p=lib.prepareActivity(task.plan.d,access,options(at));
    const v=lib.parseDecision(r.reply,p);
    assert.equal(p.works.find(w=>w.id===v?.work)?.title,r.title);
    if(!v){assert.equal(r.result,"invalid");continue;}
    const d=structuredClone(task.plan.d);
    assert.equal(lib.applyDecision(d,p,v,at),r.result);
    const e=d.works.find(w=>w.changedAt===at)?.editions.at(-1);
    assert.equal(e?.creation?.text,r.text);
    assert.equal(e?.autonomy,r.mode);
  }
  const checked=tasks.filter(t=>byId.get(t.id)?.reply).length;
  log({checked,total:tasks.length});
  if(checked<tasks.length)process.exitCode=1;
}
async function run(){
 if(live && selected("choice"))assert(arg("state"),"First use --only=formation and save its JSONL");
 const saved=arg("state")?fs.readFileSync(arg("state"),"utf8").trim().split(/\r?\n/u).map(JSON.parse):[];
 const deep=arg("focus")?fs.readFileSync(arg("focus"),"utf8").trim().split(/\r?\n/u).map(JSON.parse):[];
 log({design,version:lib.version,arms,pairs,number:96,observationDay:91});
 const states=[];
 const replayRows=arg("results")?.split(",").flatMap(f=>fs.readFileSync(f,"utf8").trim().split(/\r?\n/u).map(JSON.parse))??[];
 for(const arm of arms){
   const replay=saved.find(r=>r.arm===arm && r.kind==="formation");
   if(saved.length)assert(replay && saved[0].design===design);
   const {record,page}=await develop(arm,replay);
   if(!saved.length || selected("formation"))log({kind:"formation",...record});
   if(selected("distill") || selected("choice") || selected("after") || selected("audit")){
     const prior=deep.find(r=>r.arm===arm && r.kind==="distill");
     if(deep.length)assert(prior && deep[0].design===design);
     if(live && selected("choice"))assert(prior,"Freeze both separate visits before testing a choice");
     const settled=await settle(page,arm,prior);
     if(!deep.length)log({kind:"distill",...settled.record});
     states.push(settled.page);
   }
 }
 if(arg("only")==="after")await follow(states,replayRows);
 if(arg("only")==="audit"){
   assert(!live);audit(allocation(states),replayRows);
 }
 if(selected("choice")){
   if(live)assert(saved.length,"Freeze the formation run first");
   assert(states.every(s=>s.ponderedAt>=formed),"All five visits must have run");
   const tasks=allocation(states);
   const subset=arg("case")?.split(",");
   const todo=subset?tasks.filter(t=>subset.includes(t.id)):tasks.slice();
   if(subset)assert.equal(todo.length,subset.length);
   log({manifest:sha(tasks.map(meta)),count:tasks.length,activated:states.map(s=>!!s.inquiry?.focus)});
   if(!live)return;
   let errors=0;
   async function worker(){
     while(todo.length){
       const t=todo.shift();
       try{log({kind:"choice",...meta(t),...await choose(t)})}
       catch(e){log({kind:"choice",...meta(t),error:/^HTTP |^no completion$/u.test(e.message)?e.message:e.name});errors++}
     }
   }
   await Promise.all([worker(),worker(),worker()]);
   if(errors)process.exitCode=1;
 }
 log({version:lib.version,requests:calls.length,models:[...new Set(calls.map(c=>c.model))],
   input:calls.reduce((n,c)=>n+(c.input||0),0),output:calls.reduce((n,c)=>n+(c.output||0),0)});
}
try{await run()}finally{
 for(const f of fs.readdirSync(temp))if(/^\d+\.db(?:-(?:wal|shm|journal))?$/u.test(f))fs.unlinkSync(path.join(temp,f));
 if(!fs.readdirSync(temp).length)fs.rmdirSync(temp);
}
