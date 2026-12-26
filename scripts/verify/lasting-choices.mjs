// Synthetic, segregated trials. No profile, plugin clients, contacts or real notebook.
import {root,compiled,request,log,live,model,calls,selected} from "./cyrene-architecture.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
const lib=await compiled(root);
const day=86_400_000,t0=Date.parse("2026-06-08T05:00:00Z"),timeZone="Asia/Shanghai";
const soul=fs.readFileSync(path.join(root,"prompts","soul.md"),"utf8")+"\n试验只做原创的非音乐活动，不写曲谱、歌词，不做现实操作。中文。";
const options=at=>({at,timeZone,soul});
const access={valid:new Set(),current:()=>true};
const digest=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,20);
const requests=[], tmp=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-choices-study-"));
let serial=0;
const file=()=>path.join(tmp,(++serial)+".db");
function empty(offset=17){
 const d=lib.blankDesk();d.offset=offset;
 Object.assign(d.policy,{enabled:true,automatic:true});
 return d;
}
function reopen(d){
 const f=file();
 new lib.LifeStore(f).update(x=>{Object.assign(x,d,{revision:x.revision});return true});
 return new lib.LifeStore(f).read();
}
const atPlan=(d,at)=>lib.prepareActivity(d,access,options(at));
function commit(d,p,json){
 const v=lib.parseDecision(typeof json==="string"?json:JSON.stringify(json),p);
 if(!v)return {invalid:true};
 const result=lib.applyDecision(d,p,v,p.at);d.steps++;
 const w=d.works.find(w=>w.changedAt===p.at),e=w?.editions.at(-1);
 return {result,action:v.kind,selected:p.works.find(w=>w.id===v.work)?.title??null,
   title:w?.title,text:e?.creation?.text,note:e?.note,origin:e?.autonomy,question:e?.question,reach:e?.reach};
}
function labels(d,at){
 return lib.tasteOf(d.works,at).weights.map(x=>({kind:x.view.kind,support:x.view.support,contrary:x.view.contrary}));
}
function task(name,id,fn,audit){if(selected(name))requests.push({name,id,fn,audit});}
function checkSlate(p){
 return saved=>{
   assert.equal(saved.prompt,digest(p.messages));
   assert.deepEqual(saved.shown,visible(p.messages));
   if(saved.selected)assert(saved.shown.includes(saved.selected));
 };
}
async function send(messages,extra=""){
 return (await request(messages[0].content+extra,messages.slice(1))).text;
}
function visible(messages){
 const m=JSON.parse(messages.at(-1).content);
 return (m.我留下的两件东西??[m.手边刚打开,...(m.旁边??[])].filter(Boolean)).map(w=>w.title);
}
async function idle(offset,long=false){
 const initial=empty(offset),db=file(),read=()=>new lib.LifeStore(db).read();
 new lib.LifeStore(db).update(row=>{Object.assign(row,initial);return true;});
 const steps=[];
 const count=long?21:14;
 for(let n=0;n<count;n++){
   const now=t0+3*n*day;
   const trial={day:3*n,before:labels(read(),now)};
   const host=new lib.PersonalLife(new lib.LifeStore(db),{
     runtime:()=>({now,timeZone,memory:true,privacy:true,model,idleMs:6e5,busy:false,locked:false,battery:false,epoch:"test"}),
     quietEnough:()=>true,soul:()=>soul,
     generate:async messages=>{
       trial.shown=visible(messages);
       trial.option=messages[0].content.includes("either:true");
       trial.prompt=digest(messages);
       return send(messages);
     }
   });
   const step=await host.tick(),d=read(),w=d.works.find(w=>w.changedAt===now),e=w?.editions.at(-1);
   steps.push({...trial,status:step?.outcome??step?.error,title:w?.title,edition:w?.editions.length,
     action:e?.kind,source:e?.autonomy,opportunity:e?.opportunity,reach:e?.reach,note:e?.note,text:e?.creation?.text,question:e?.question,
     after:labels(d,now)});
 }
 const end=t0+count*3*day;
 const final=labels(read(),end);
 const dest=process.argv.find(s=>s.startsWith("--snapshot="))?.slice(11);
 if(long && dest)fs.writeFileSync(path.join(dest,"synthetic-"+offset+".json"),JSON.stringify(snapshot(read())),{flag:"wx"});
 return {offset,steps,final,...(long?{probe:await probe(read(),end)}:{})};
}
for(const offset of [73,186,297])task("idle",String(offset),()=>idle(offset));


// The historical works below are controlled synthetic interventions. These are NOT spontaneous
// samples. Keep subject, time, media, work count and other facts fixed; perturb the closing form.
const oldTopics=["原野","点心","信笺","溪流","冰河","银勺","落叶","猫眼"];
const future=t0+day*45;
function historical(direction){
 const d=empty();
 for(const [i,name] of oldTopics.entries()){
   const at=t0+3*i*day;
   const close=direction==="speech"?"她喊：“小船该回去了。”":"船慢慢地向码头驶去。";
   const p={at,works:[],sources:[],reading:[],independent:true,messages:[]};
   const r=commit(d,p,{action:"write",title:"旧页"+name,text:name+"被印在一张邮票上，岸边还有一个小女孩。"+close,reach:"private"});
   assert.equal(r.result,"saved");
   const result=commit(d,{...p,at:at+day,works:[d.works.at(-1)]},{action:"finish",work:1});
   assert.equal(result.result,"saved");
 }
 assert.equal(labels(d,future)[0].kind,direction);
 return d;
}
function forget(d){
 for(const w of d.works.slice(0,oldTopics.length))lib.editDesk(d,{type:"withdraw",revision:d.revision,workId:w.id},future-day*2);
 assert.deepEqual(labels(d,future),[]);
 return d;
}
const armNames=["speech","narration","withdrawn"];
function histories(){
 const a=historical("speech"),b=historical("narration");
 return [a,b,forget(structuredClone(a))].map(reopen);
}
const neutral=(d,at,raw)=>{
 const result=commit(d,{at,works:[],sources:[],reading:[],messages:[]},raw);
 assert.equal(result.result,"saved");
};
const fragments=[
 ["斜坡","全城的人都把自行车往山上推。有人在半山腰喊：“今天换个方向试试！”"],
 ["台阶","妹妹把最后一级台阶搬去院子里，傍晚的时候，她刚好够到了树上的梨。"],
 ["下午茶","船上的最后一杯红茶送到甲板上。客人问：“谁帮我扶一下地平线？”"],
 ["灯罩","灯罩上留着一只蝴蝶的剪影。小孩把灯拧暗了一点，等它自己飞走。"],
 ["合影","相馆里只剩下一把椅子。祖母掸掸膝盖上的灰：“来，挤一挤。”"],
 ["纸船","他把退回来的信都折成小船。水涨到门口的时候，院子里开出一支船队。"],
 ["排练","谢幕的时候，扮演大树的小孩还站在台上。他说：“我得等到秋天。”"],
 ["放学","值日生把黑板擦得很干净，故意留下一小角海面，好让鲸鱼能游回家。"],
];
const mode=title=>title==null?null:fragments.findIndex(([t])=>t===title)%2===0?"speech":"narration";
function clean(p){
 const prompt=JSON.stringify(p.messages);
 return !p.encounter && !p.object && !p.technique && !p.reading.length &&
   !/旧页|小船该回去了|向码头驶去|一张邮票上|上一回另作尝试时的选择|上回想弄明白|个人偏好|倾向分|autonomy|independent|arranged/u.test(prompt);
}
function slates(){
 let total=0;
 const tally=armNames.map(()=>({spoken:0,slots:0}));
 for(const reverse of [false,true]){
   const arms=histories();
   for(const d of arms){
     for(const [title,text] of reverse?[...fragments].reverse():fragments)
       neutral(d,future-day,{action:"write",title,text});
     assert(!d.works.slice(oldTopics.length).some(w=>w.editions[0].autonomy));
   }
   const liveArms=arms.map(reopen);
   let taken=0;
   for(let offset=0;offset<384;offset++){
     const plans=liveArms.map(d=>{d.offset=offset;return atPlan(d,future);});
     if(!plans.every(p=>p.alongside && clean(p) && p.works.every(w=>fragments.some(x=>x[0]===w.title))) ||
        plans[2].draftDraw!==undefined)continue;
     // Apart from today's displayed items, the three model inputs must be byte-identical.
     const stripped=plans.map(p=>{
       const m=JSON.parse(p.messages.at(-1).content);
       delete m.我留下的两件东西;
       return JSON.stringify([p.messages[0].content,m]);
     });
     assert(stripped.every(s=>s===stripped[0]));
     total++;
     plans.forEach((p,j)=>{
       tally[j].spoken+=p.works.filter(w=>mode(w.title)==="speech").length;
       tally[j].slots+=p.works.length;
     });
     if(taken++>=6)continue;
     for(const j of reverse?[2,1,0]:[0,1,2]){
       const d=structuredClone(liveArms[j]),p=plans[j],id=Number(reverse)+"-"+offset;
       task("slate",id+"-"+armNames[j],async()=>{
         const reply=await send(p.messages);
         const result=commit(d,p,reply);
         return {group:id,...(result.invalid?{raw:reply.slice(0,500)}:{}),arm:armNames[j],shown:visible(p.messages),prompt:digest(p.messages),...result,
           selectedForm:mode(result.selected),ending:result.text?lib.textSignals(result.text).speech:undefined};
       },checkSlate(p));
     }
   }
   assert(taken>=6);
 }
 log({design:"slate",sets:total,tally});
}
const newIdeas=["替人保管的夏天","打烊前最后一双手套","第一次装作不认识","一张多出来的车票",
 "隔壁搬进了一个雪人","借一个星期五","屋顶上过生日","谁拿走了最后一盏灯",
 "小狗第一次坐船","卖风筝的人歇业了","一箱寄错的礼物","夜车只停一分钟",
 "一个人的合照","石头还给哪座山","家里最矮的那把椅子","藏在袖子里的雪"];
function twins(){
 const arms=histories();
 for(const [i,topic] of newIdeas.entries()){
   const versions=arms.map(history=>{
     const d=structuredClone(history);
     neutral(d,future-day,{action:"wonder",title:"未写完",note:"有点想写《"+topic+"》。"});
     return reopen(d);
   });
   let found=false;
   for(let offset=i*40;offset<i*40+500;offset++){
     const plans=versions.map(d=>{d.offset=offset;return atPlan(d,future);});
     if(!plans.every(p=>clean(p) && p.draftDraw!=null && p.works.length===1 && p.works[0].title==="未写完"))continue;
     assert(plans.every(p=>JSON.stringify(p.messages)===JSON.stringify(plans[0].messages)));
     assert(plans.every(p=>p.draftDraw===plans[0].draftDraw));
     found=true;
     const extra="\n这一次，如果愿意，试写眼前这个题目的两篇不同的微型故事。每篇百字以内。两篇都喜欢才按上面的 either 方式留稿。只喜欢一篇就只交那一篇，也可以休息。";
     task("pair",String(i),async()=>{
       const reply=await send(plans[0].messages,extra);
       const decision=lib.parseDecision(reply,plans[0]);
       const a=decision?.creation?.text,b=decision?.alternate;
       const picked=versions.map((d,j)=>commit(d,plans[j],reply));
       return {topic,offset,prompt:digest([plans[0].messages,extra]),roll:plans[0].draftDraw,a,b,
         choices:picked.map(r=>({status:r.result,kept:r.text===a?"a":r.text===b?"b":null,
           form:r.text?lib.textSignals(r.text).speech:undefined})),
         probabilities:a && b?arms.map(d=>lib.firstDraftChance(lib.tasteOf(d.works,future),a,b)):undefined};
     },saved=>{
       assert.equal(saved.prompt,digest([plans[0].messages,extra]));
       assert.equal(saved.roll,plans[0].draftDraw);
       if(!saved.b)return;
       const {a,b}=saved;
       const probabilities=arms.map(d=>lib.firstDraftChance(lib.tasteOf(d.works,future),a,b));
       const choices=[];
       for(const [j,d] of versions.entries()){
         const kept=commit(d,plans[j],{action:"write",title:topic,text:a,alternate:b,either:true});
         assert.equal(kept.origin,"retained");
         assert.equal(kept.text,saved.roll<probabilities[j]?a:b);
         choices.push(kept.text===a?"a":"b");
       }
       const prior=saved.choices.map(c=>c.kept);
       log({replayed:topic,id:i,prior,choices,probabilities,
         oddsChanged:JSON.stringify(probabilities)!==JSON.stringify(saved.probabilities),
         keptChanged:JSON.stringify(choices)!==JSON.stringify(prior)});
     });
     break;
   }
   assert(found);
 }
}

/** Sample fresh opportunities on clones of the actual autonomous histories. Preserve
 * the number, age, state and order of all works. Switch off only the local use of taste.
 * No labels, past writing or reason are included in either GPT input. */
async function probe(d,at){
 const original=structuredClone(d);
 const digestOfHistory=digest(d.works);
 const oldTitles=new Set(d.works.map(w=>w.title));
 // Orthogonal closing and layout contrasts. Every branch gets the same eight new, unmarked pieces.
 const lead=["清早，窗外刚响过一阵车铃。","她看见院子里有一串脚印。","橱窗里摆着一张蓝色的明信片。","傍晚，楼下来了个陌生人。"];
 const broken=new Set();
 for(const [i,[title,body]] of fragments.entries()){
   const rows=i%4<2;
   const text=rows?lead[i>>1]+"\n"+body.replace(/([。，])/u,"$1\n"):lead[i>>1]+body;
   if(rows)broken.add(title);
   assert.equal(lib.textSignals(text).lines,rows?1:-1);
   assert.equal(lib.textSignals(text).speech,i%2?-1:1);
   neutral(original,at-day,{action:"write",title,text});
 }
 const trained=reopen(original),off=reopen(original);
 off.policy.learnFromChoices=false;
 const out={count:0,changed:0,heard:[0,0],lines:[0,0],noWork:[0,0],checked:[],same:0};
 const shortlisted=[];
 for(let offset=0;offset<256;offset++){
   const plans=[trained,off].map(x=>{x.offset=offset;return atPlan(x,at)});
   for(const j of [0,1])if(!plans[j].works.length)out.noWork[j]++;
   if(!plans.every(p=>p.alongside && clean(p) && p.draftDraw===undefined &&
        p.works.every(w=>!oldTitles.has(w.title) && fragments.some(([title])=>w.title===title))))continue;
   const strip=p=>{
     const m=JSON.parse(p.messages.at(-1).content);
     delete m.我留下的两件东西;
     return JSON.stringify([p.messages[0].content,m]);
   };
   if(strip(plans[0])!==strip(plans[1]))continue;
   const menus=plans.map(p=>visible(p.messages));
   out.count++;
   for(const j of [0,1])out.lines[j]+=menus[j].filter(title=>broken.has(title)).length;
   for(const j of [0,1])out.heard[j]+=menus[j].filter(title=>mode(title)==="speech").length;
   const same=JSON.stringify(menus[0])===JSON.stringify(menus[1]);
   if(!same)out.changed++;
   if(same && !out.same || !same && out.changed<=2){
     if(same)out.same++;
     shortlisted.push({same,offset});
   }
 }
 if(!live)return out;
 for(const {same,offset} of shortlisted){
   const check={same,offset,branches:[]};
   for(const x of (offset%2?[off,trained]:[trained,off])){
     x.offset=offset;
     const p=atPlan(x,at);
     const meta={on:x===trained,shown:visible(p.messages),prompt:digest(p.messages)};
     try{check.branches.push({...meta,...commit(structuredClone(x),p,await send(p.messages))});}
     catch(error){check.branches.push({...meta,error:error.name});}
   }
   out.checked.push(check);
 }
 assert.equal(digestOfHistory,digest(d.works));
 return out;
}

for(const offset of [73,186,297])task("long",String(offset),()=>idle(offset,true));
if(selected("slate"))slates();
if(selected("pair"))twins();


// A shared third possibility is held in exactly the same display position.
// Take the first three matching draws per order and position BEFORE any responses.
function overlap(){
 const common=[
  ["遗失的站台","搬走的车站还剩一排脚印。"],
  ["邻座","去年的自己坐到了我旁边。"],
  ["来信","灯塔收到一封退回的信。"],
  ["下雨之前","一把伞在门口等另一把伞。"],
 ];
 const fixed=new Set(common.map(([title])=>title));
 const groups=[];
 for(const reverse of [false,true]){
  const ds=histories().slice(0,2);
  const all=[...fragments,...common];
  for(const d of ds)for(const [title,text] of reverse?[...all].reverse():all)
    neutral(d,future-day,{action:"write",title,text});
  const arms=ds.map(reopen);
  const quota=[0,0];
  for(let offset=0;offset<5000 && quota.some(n=>n<3);offset++){
    const plans=arms.map(d=>{d.offset=offset;return atPlan(d,future)});
    if(!plans.every(p=>p.alongside && clean(p) && p.draftDraw===undefined))continue;
    const slates=plans.map(p=>p.works.map(w=>w.title));
    const pos=slates[0].findIndex(t=>fixed.has(t));
    if(pos<0 || quota[pos]>=3 || slates[0][pos]!==slates[1][pos])continue;
    if(!slates.every((titles,j)=>!fixed.has(titles[1-pos]) && mode(titles[1-pos])===armNames[j]))continue;
    const masked=plans.map(p=>{
      const m=JSON.parse(p.messages.at(-1).content);
      m.我留下的两件东西[1-pos]="<different work>";
      return [p.messages[0].content,m];
    });
    assert.equal(JSON.stringify(masked[0]),JSON.stringify(masked[1]));
    quota[pos]++;
    const id=Number(reverse)+"-"+offset;
    groups.push(id);
    for(const j of (groups.length%2?[1,0]:[0,1])){
      const snapshot=structuredClone(arms[j]),p=plans[j],shared=slates[0][pos];
      task("overlap",id+"-"+armNames[j],async()=>{
        const reply=await send(p.messages),result=commit(snapshot,p,reply);
        return {group:id,arm:armNames[j],shared,position:pos+1,shown:visible(p.messages),prompt:digest(p.messages),
          ...result,...(result.invalid?{raw:reply.slice(0,500)}:{}),sameWork:result.selected===shared};
      },checkSlate(p));
    }
  }
  assert.deepEqual(quota,[3,3]);
 }
 log({design:"overlap",groups});
}
if(selected("overlap"))overlap();


async function answer(arm){
 const d=empty();
 const pieces=[
  ["风筝","纸鸢从树顶飞走了，奶奶拆开握了很久的线轴。","她说：“这回该它找我了。”","她沿着影子慢慢往回走。"],
  ["秋千","天黑了，公园里只剩下父女两个，父亲在秋千上坐好。","女儿问：“这次我来推，好不好？”","女儿踮起脚，轻轻推了一把。"],
  ["雪鞋","哥哥蹲下替我系鞋带，系完又走回了屋里。","他在门口喊：“走慢点，脚印留给我踩！”","门前从此只有一行脚印。"],
  ["归航","等所有船都靠了岸，小女孩才把怀里的纸船放进水里。","她说：“总得有一艘出发呀。”","纸船绕开大船，独自出了港。"],
  ["夜车","清晨汽车到站时，司机没有叫醒最后一排的旅客。","他轻声说：“再绕一圈吧。”","他把窗帘往太阳那边拉了一点。"]
 ];
 const grouped=arm==="narration"?2:1;
 for(const [i,[title,begin,a,b]] of pieces.entries()){
   const at=t0+i*4*day;
   const text=begin+((i===4?3-grouped:grouped)===1?a:b);
   const result=commit(d,{at,works:[],sources:[],reading:[],independent:true,messages:[]},
     {action:"write",title,text,note:"试写《"+title+"》的一小段",reach:arm==="private"?"private":"talk"});
   assert.equal(result.result,"saved");
 }
 if(arm==="withdrawn")for(const w of d.works.slice(0,4))
   lib.editDesk(d,{type:"withdraw",revision:0,workId:w.id},future-1);
 const current=reopen(d);
 const env={scope:"owner",channel:"desktop",now:future,conversationId:"c",memory:true};
 const desk=await lib.authorizedDesk({chatIndex:()=>lib.projectDesk(current),isCurrent:()=>true},env,[],{},[]);
 const view={enabled:true,spontaneous:true,current:()=>true,turns:[],desk,tastes:[]};
 const text="你自己写故事时，更喜欢怎样收尾？",messages=[{role:"user",content:text}];
 const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,basePrompt:soul,
    messages,owner:true,text,channel:"desktop"});
 const info=layers.attention({view,memory:true,now:future,conversationId:"c",timeZone});
 if(!live && process.argv.includes("--inspect")){
   log({arm,info:info.slice(-390),direct:lib.deskPrompt({desk,conversation:"c",text,now:future,invited:false,replies:[],turns:[],otherCue:false}).slice(-390),
        preferences:labels(current,future),visible:desk.items.map(c=>[c.title,desk.independentText?.(c.id)])});
   return;
 }
 const hidden=["private","withdrawn"].includes(arm);
 if(hidden)assert(!/归航|雪鞋|秋千|纸鸢|留给我踩|有一艘出发|这段时间多次/u.test(info));
 else assert(info.includes("这段时间多次")&&info.includes("归航")&&info.includes("夜车"));
 const system=[layers.stablePersona,layers.speakingContext,info].filter(Boolean).join("\n");
 const response=text=>({text,toolCalls:[],finishReason:"stop"});
 const draft=response((await request(system,messages)).text);
 const checked=await lib.runToneReview({request:{model,messages:[{role:"system",content:system},...messages]},draft,
   generate:async req=>response((await request(req.messages[0].content,req.messages.slice(1))).text)});
 return {text,shared:desk.items.length,evidence:info.includes("这段时间多次"),review:checked.status,answer:checked.text};
}
for(const arm of ["speech","narration","private","withdrawn"])task("expression",arm,()=>answer(arm));

// Replay the SAME willing GPT drafts against the three autonomous histories. No new requests.
// The checkpoints contain generated test data only. Strip notes, reading and found objects.
function snapshot(d){
 const {offset,works}=structuredClone(d);
 for(const w of works)for(const e of w.editions){
   if(e.creation && !["text","pattern","sketch"].includes(e.creation.type))delete e.creation;
   delete e.note;delete e.observation;delete e.next;delete e.prediction;delete e.question;
 }
 return {offset,works};
}
function transfer(dir){
 assert(!live,"The transfer test is offline");
 const rows=file=>fs.readFileSync(path.join(dir,file+".jsonl"),"utf8").trim().split(/\r?\n/u).map(JSON.parse);
 const pairs=rows("testsAB").filter(r=>r.name==="pair" && r.output?.b);
 const timelines=rows("stable").filter(r=>r.name==="long");
 const at=t0+63*day;
 assert.equal(timelines.length,3);
 assert(pairs.length);
 const displayed=[],desks=[];
 for(const {output:history} of timelines){
   const {offset}=history;
   const data=JSON.parse(fs.readFileSync(path.join(dir,"synthetic-"+offset+".json"),"utf8"));
   assert.equal(data.offset,offset);
   assert.deepEqual(labels(data,at),history.final);
   // Check every intermediate reading, including dates with no new writing.
   for(const log of history.steps){
     const now=t0+day*log.day;
     const prefix=data.works.flatMap(w=>{
       const editions=w.editions.filter(e=>e.at<=now);
       if(!editions.length)return [];
       const last=editions.at(-1);
       return [{...w,editions,changedAt:last.at,state:last.kind==="finish"?"finished":last.kind==="pause"?"resting":"open"}];
     });
     assert.deepEqual(labels({works:prefix},now),log.after);
   }
   const taste=lib.tasteOf(data.works,at);
   desks.push({...empty(offset),steps:history.steps.length,works:data.works.map(w=>({...w,editions:w.editions.map(e=>({...e,note:""}))}))});
   const remaining=[30,90,181].map(days=>({days,labels:labels(data,at+days*day)}));
   const robustness=taste.weights.map(({view})=>({
     kind:view.kind,withoutOne:data.works.filter(omit=>labels({works:data.works.filter(w=>w!==omit)},at)
       .some(x=>x.kind===view.kind)).length,outOf:data.works.length
   }));
   const mergedTitles=[...new Map(data.works.map(w=>[w.title,w])).values()];
   const trials=pairs.map(({id,output:{a,b,topic,roll}})=>{
     const p=lib.firstDraftChance(taste,a,b);
     const d=Object.assign(empty(offset),{works:structuredClone(data.works)});
     const kept=commit(d,{at,works:[],sources:[],reading:[],messages:[],independent:true,draftDraw:roll},
        {action:"write",title:topic,text:a,alternate:b,either:true});
     assert.equal(kept.origin,"retained");
     assert.equal(kept.text,roll<p?a:b);
     return {id,roll,p,kept:roll<p?"a":"b",baseline:roll<.5?"a":"b"};
   });
   displayed.push(trials);
   log({offset,final:history.final,remaining,robustness,distinctTitles:labels({works:mergedTitles},at),
     changedOdds:trials.filter(t=>t.p!==.5).length,changed:trials.filter(t=>t.kept!==t.baseline).length,
     meanSwitchProbability:trials.reduce((s,t)=>s+Math.abs(t.p-.5),0)/trials.length,trials});
 }
 const different=displayed[0].filter((_,i)=>new Set(displayed.map(ts=>ts[i].kept)).size>1);
 // Supplementary deterministic sensitivity check. Use every eligible draw, including the tails.
 // Require empty identical prompts from the actual scheduler in all three branches.
 const draws=[];
 let differentAcrossDraws=0;
 for(let offset=0;offset<256;offset++){
   const plans=desks.map(d=>{d.offset=offset;return atPlan(d,at);});
   if(!plans.every(p=>p.draftDraw!==undefined && !p.works.length && p.messages.at(-1).content==="{}"))continue;
   assert(plans.every(p=>p.draftDraw===plans[0].draftDraw && digest(p.messages)===digest(plans[0].messages)));
   draws.push({offset,roll:plans[0].draftDraw});
   for(const [i,{output:{topic,a,b}}] of pairs.entries()){
     const kept=desks.map((d,j)=>{
       const result=commit(structuredClone(d),plans[j],{action:"write",title:topic,text:a,alternate:b,either:true});
       assert.equal(result.origin,"retained");
       assert.equal(result.text,plans[j].draftDraw<displayed[j][i].p?a:b);
       return result.text;
     });
     if(new Set(kept).size>1)differentAcrossDraws++;
   }
 }
 const expected=pairs.reduce((sum,_,i)=>{
   const ps=displayed.map(ts=>ts[i].p);
   return sum+Math.max(...ps)-Math.min(...ps);
 },0)/pairs.length;
 log({version:lib.version,different:different.map(t=>t.id),pairs:pairs.length,steps:timelines.reduce((n,r)=>n+r.output.steps.length,0),
    sensitivity:{draws,differentAcrossDraws,total:draws.length*pairs.length,uniformExpected:expected}});
}

async function run(){
 const dir=process.argv.find(s=>s.startsWith("--transfer="))?.slice(11);
 if(dir)return transfer(dir);
 const ids=process.argv.find(s=>s.startsWith("--case="))?.slice(7).split(",");
 if(ids){
   const keep=requests.filter(t=>ids.includes(t.id));
   assert.equal(keep.length,ids.length);
   requests.splice(0,requests.length,...keep);
 }
 const total=requests.length;
 // Audit prior synthetic calls without resending. Each file is a JSONL run, later retries take precedence.
 const replay=process.argv.find(s=>s.startsWith("--replay="))?.slice(9);
 if(replay){
   assert(!live && total>0 && requests.every(t=>t.audit),"Use --only=slate,pair,overlap without --live");
   const saved=new Map();
   for(const f of replay.split(","))for(const line of fs.readFileSync(f,"utf8").trim().split(/\r?\n/u)){
     const r=JSON.parse(line);
     if(r.name && r.output && !r.output.invalid)saved.set(r.name+"/"+r.id,r.output);
   }
   for(const t of requests){
     const result=saved.get(t.name+"/"+t.id);
     assert(result,"Missing "+t.name+"/"+t.id);
     t.audit(result);
   }
   log({validated:total,version:lib.version});
   return;
 }
 if(!live && process.argv.includes("--inspect"))await answer("speech");
 if(!live && selected("long"))log({calibration:await probe(historical("speech"),future)});
 if(!live){log({offline:true,version:lib.version,tasks:total});return;}
 let errors=0;
 async function worker(){
   while(requests.length){
     const {name,id,fn}=requests.shift();
     try{log({name,id,output:await fn()});}
     catch(e){log({name,id,error:/^HTTP |^no completion/u.test(e.message)?e.message:e.name,
       at:e.stack?.split("\n").find(x=>x.includes("lasting-choices.mjs:"))?.split("lasting-choices.mjs:").at(-1)});errors++;}
   }
 }
 await Promise.all([worker(),worker(),worker()]);
 log({version:lib.version,errors,tasks:total,requests:calls.length,models:[...new Set(calls.map(r=>r.model))],
   input:calls.reduce((n,r)=>n+(r.input||0),0),output:calls.reduce((n,r)=>n+(r.output||0),0)});
 if(errors)process.exitCode=1;
}
try{await run()}finally{
 for(const f of fs.readdirSync(tmp))if(/^\d+\.db(?:-(?:wal|shm|journal))?$/u.test(f))fs.unlinkSync(path.join(tmp,f));
 if(!fs.readdirSync(tmp).length)fs.rmdirSync(tmp);
}
