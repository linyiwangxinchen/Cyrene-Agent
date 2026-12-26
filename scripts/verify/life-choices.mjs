// Synthetic counterfactuals. Actual SQLite reopen, draw, projection and decision validation.
import {root,compiled,request,log,live,model,calls,selected} from "./cyrene-architecture.mjs";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
const lib=await compiled(root);
const day=86400000, now=Date.parse("2026-06-08T05:00:00Z"), timeZone="Asia/Shanghai";
const soul=(process.argv.includes("--persona")?fs.readFileSync(path.join(root,"prompts","soul.md"),"utf8")+"\n":"")+"你是昔涟。你有自己的好奇、兴趣和取舍。用中文。只做原创的非音乐活动，不写歌词或曲谱。";
const options=at=>({at,timeZone,soul});
const access={valid:new Set(),current:()=>true};
const workdir=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-choices-"));
let serial=0;
try {
function reopened(d){
  const file=path.join(workdir,(serial++)+".db");
  new lib.LifeStore(file).update(row=>{Object.assign(row,d,{revision:row.revision});return true;});
  return new lib.LifeStore(file).read();
}
function save(d,p,raw){
  const decision=lib.parseDecision(JSON.stringify(raw),p);
  assert(decision,"invalid decision");
  const result=lib.applyDecision(d,p,decision,p.at);
  d.steps++;
  return result;
}
function empty(offset){
 const d=lib.blankDesk();d.offset=offset;Object.assign(d.policy,{enabled:true,automatic:true});return d;
}
function seed(d,at,raw,entropy=1){
 const p={at,works:[],reading:[],sources:[],messages:[],drawSeed:entropy};
 assert.equal(save(d,p,raw),"saved");
}
const themes=["一家已经打烊的钟表店","雨停以后的渡口","没有寄出的请假条","两棵树中间多出来的秋千","搬家时落下的小碗","最后一班缆车","一个人排练的谢幕","清晨还没开门的邮局"];
const cards=["一小块颜色","一声轻响"];
function branch(theme,i,which,offset){
  const d=empty(offset);
  const deck=i%2?[...cards].reverse():cards;
  for(let entropy=1;entropy<2000;entropy+=900){
    seed(d,now,{action:"draw",cards:deck,count:1,title:"散场以后",note:"给一场小戏抽个收尾，抽到什么就只留那一样。",reach:"talk"},entropy);
    const c=d.works[0].editions[0].creation;
    if(c.cards[c.picks[0]]===cards[which])break;
    d.works=[];d.steps=0;
  }
  const c=d.works[0].editions[0].creation;
  assert.equal(c.cards[c.picks[0]],cards[which]);
  seed(d,now+5*day,{action:"wonder",title:"短笺",note:"想写"+theme+"，还不知道怎么收尾。",reach:"talk"});
  return d;
}
function pair(theme,i){
  const at=now+7*day;
  for(let offset=0;offset<500;offset++){
    const a=branch(theme,i,0,offset),p=lib.prepareActivity(a,access,options(at));
    if(!p.encounter || p.works.length!==1 || p.works[0].id!==a.works[1].id || p.reading.length)continue;
    const versions=[a,branch(theme,i,1,offset),structuredClone(a)];
    lib.editDesk(versions[2],{type:"withdraw",workId:a.works[0].id,revision:a.revision},now+6*day);
    const noSource=lib.prepareActivity(versions[2],access,options(at));
    if(!noSource.messages.at(-1).content.includes(theme) || noSource.reading.length || noSource.object)continue;
    const scenes=versions.map((d,j)=>{
      const current=reopened(d),plan=lib.prepareActivity(current,access,options(at));
      if(j===2)assert(!plan.encounter && !cards.some(card=>plan.messages.at(-1).content.includes(card)));
      return {d:current,plan};
    });
    const prompt=j=>scenes[j].plan.messages.map(m=>m.content).join("\n");
    assert.equal(prompt(0).replace(cards[0],"<draw>"),prompt(1).replace(cards[1],"<draw>"));
    assert(prompt(0).includes(cards[0]) && prompt(1).includes(cards[1]));
    assert(prompt(2).includes(theme));
    return scenes;
  }
  throw Error("no candidate window");
}
const tasks=[];
function add(name,id,fn){if(selected(name))tasks.push({name,id,fn});}
async function decide(d,p,extra=""){
 const answer=await request(p.messages[0].content+extra,p.messages.slice(1));
 const v=lib.parseDecision(answer.text,p);
 if(!v)return {invalid:true,raw:answer.text.slice(0,500)};
 const result=lib.applyDecision(d,p,v,p.at);
 const edition=d.works.find(w=>w.changedAt===p.at)?.editions.at(-1);
 return {result,action:v.kind,work:v.work?p.works.findIndex(w=>w.id===v.work)+1:0,creation:edition?.creation,
    note:edition?.note,reason:edition?.influence?.reason,choice:edition?.influence?.choice,question:edition?.question};
}
for(const [i,theme] of themes.entries()){
 const scenes=pair(theme,i);
 for(const j of (i%2?[1,2,0]:[0,2,1])){
   const {d,plan}=scenes[j];
   add("pairs",i+"-"+j,async()=>({theme,...await decide(d,plan,
     "\n这是一次文字创作练习。如果愿意，请为眼前的短笺写完一篇百字以内的微型故事。收尾方式自己决定。也可以不写。")}));
 }
}
// Both current works have identical age and status. Reverse their positions,
// then change only a local draw from a week before. No task is assigned.
function opportunities(index,reverse){
 const topics=[
   [["白墙","想在雪白的墙上画一扇雨后的门。"],["空房间","想让一间空屋凭脚步认出回家的人。"]],
   [["墙上的夏天","给一棵树调出七月和八月之间的绿。"],["屋顶的夏天","把两场雨写得隔着屋瓦也能听出不同。"]],
   [["画匠的欠条","画匠说下回来还我半截彩虹。"],["修钟人的欠条","修钟人说下回来还我半声钟。"]],
   [["灯塔的失物","我捡到一截会褪色的晚霞。"],["渡船的失物","我捡到一段无主的回声。"]]
 ][index];
 const at=now+7*day;
 function make(j,offset){
   const d=branch("置换",index,j,offset);d.works.pop();d.steps--;
   for(const [title,note] of topics)seed(d,now+day*5,{action:"wonder",title,note,reach:"talk"});
   return d;
 }
 for(let offset=0;offset<5000;offset++){
   const d=make(0,offset),p=lib.prepareActivity(d,access,options(at));
   if(!p.alongside || p.works[0].title!==topics[reverse][0] || p.reading.length || !p.encounter)continue;
   const scenes=[d,make(1,offset)].map(data=>{
     const current=reopened(data),plan=lib.prepareActivity(current,access,options(at));
     return {d:current,plan};
   });
   const prompt=j=>scenes[j].plan.messages.map(m=>m.content).join("\n");
   assert.equal(prompt(0).replace(cards[0],"<draw>"),prompt(1).replace(cards[1],"<draw>"));
   for(const j of (reverse?[1,0]:[0,1])){
     const {d,plan}=scenes[j];
     add("choose",index+"-"+reverse+"-"+j,async()=>{
       const shown=plan.works.map(w=>w.title);
       const decision=await decide(d,plan);
       const selected=shown[decision.work-1]??null;
       return {shown,draw:cards[j],selected,match:selected?selected===topics[j][0]:null,...decision};
     });
   }
   return;
 }
 throw Error("no paired opportunity");
}
if(selected("choose"))for(let i=0;i<4;i++)for(let reverse=0;reverse<2;reverse++)opportunities(i,reverse);
async function alone(i){
 const visits=[],file=path.join(workdir,"solo"+i+".db");
 const first=empty(73+i*113);
 new lib.LifeStore(file).update(d=>{Object.assign(d,first);return true;});
 for(let n=0;n<7;n++){
   let material;
   const clock=now+n*day,store=new lib.LifeStore(file);
   const svc=new lib.PersonalLife(store,{
     runtime:()=>({now:clock,timeZone,memory:true,privacy:true,model,idleMs:6e5,busy:false,locked:false,battery:false,epoch:"study"}),
     quietEnough:()=>true,soul:()=>soul,
     generate:async messages=>{
       const m=JSON.parse(messages.at(-1).content);
       material={shown:m.我留下的两件东西?.map(w=>w.title)??[m.手边刚打开?.title,...(m.旁边??[]).map(w=>w.title)].filter(Boolean),other:!!m.另一件旧事};
       return (await request(messages[0].content,messages.slice(1))).text;
     }
   });
   const step=await svc.tick(),d=store.read(),changed=d.works.find(w=>w.changedAt===clock);
   const last=changed?.editions.at(-1);
   visits.push({day:n+1,...material,outcome:step?.outcome,title:changed?.title,edition:changed?.editions.length,kind:last?.kind,
      note:last?.note,text:last?.creation?.text,question:last?.question,observed:last?.observation?.text,next:last?.next,reason:last?.influence?.reason});
 }
 return visits;
}
for(let i=0;i<2;i++)add("idle","week"+i,()=>alone(i));
// Text-only mediation test: hold all metadata and the new assignment fixed.
// Persist only a preceding authored artifact. No cards, supplied rationale or taste labels.
const priorPath=process.argv.find(x=>x.startsWith("--stories="))?.slice(10);
if(priorPath){
 const rows=fs.readFileSync(priorPath,"utf8").trim().split(/\r?\n/u).map(JSON.parse).filter(r=>r.name==="pairs");
 const next=["无人认领的失物","第一次带父亲去上班","冰箱里过冬的一封信","骑车送来的山顶","最后一份点心","不会回答的收音机","两条路同名的村子","场馆清场以后"];
 for(const [i,topic] of next.entries()){
   for(const j of (i%2?[0,1,2]:[2,1,0])){
     const story=rows.find(row=>row.id===i+"-"+j).output.creation.text;
     for(let offset=0;offset<500;offset++){
       const d=empty(offset);
       seed(d,now,{action:"write",title:"练笔",text:story,reach:"private"});
       seed(d,now+6*day,{action:"wonder",note:"接下来想写"+topic+"。",title:"新笺"});
       const p=lib.prepareActivity(d,access,options(now+7*day));
       if(!p.alongside || p.reading.length || p.works[0].title!==(i%2?"练笔":"新笺") || p.object || p.encounter)continue;
       const current=reopened(d),plan=lib.prepareActivity(current,access,options(now+7*day));
       const body=plan.messages.at(-1).content;
       assert(body.includes(JSON.stringify(story)) && body.includes(topic));
       assert(!body.includes("给一场小戏抽个收尾"));
       add("transfer",i+"-"+j,async()=>({theme:topic,...await decide(current,plan,
         "\n请写完《新笺》里想到的百字以内微型故事，题材以《新笺》为准。你也可以不写。")}));
       break;
     }
   }
 }
 if(selected("transfer"))assert.equal(tasks.filter(t=>t.name==="transfer").length,24);
}
// The judge sees only the submitted artifact, never the treatment, model note or source.
// Ablate just the author's voluntary account of a previous choice, keeping both
// editions and all other input bytes identical. The older draw is never shown.
const chosenPath=process.argv.find(x=>x.startsWith("--history="))?.slice(10);
if(chosenPath){
 const rows=fs.readFileSync(chosenPath,"utf8").trim().split(/\r?\n/u).map(JSON.parse)
    .filter(r=>r.name==="pairs"&&r.output?.reason).sort((a,b)=>a.id.localeCompare(b.id));
 const next=["晚到六年的请柬","第一次带父亲去上班","冰箱里过冬的一封信","骑车送来的山顶","最后一份点心","不会回答的收音机","两条路同名的村子","场馆清场以后"];
 for(const [idx,row] of rows.entries()){
   const [i,j]=row.id.split("-").map(Number),topic=next[i],v=row.output;
   const {d,plan}=pair(themes[i],i)[j];
   assert.equal(save(d,plan,{action:"write",work:v.work,text:v.creation.text,note:v.note||undefined,
     carry:{choice:v.choice,reason:v.reason}}),"saved");
   assert(d.works[1].editions.at(-1).influence);
   seed(d,now+12*day,{action:"wonder",note:"接下来想写"+topic+"。",title:"新笺"});
   for(let offset=0;offset<5000;offset++){
     d.offset=offset;
     const at=now+14*day,p=lib.prepareActivity(d,access,options(at));
     if(!p.alongside||p.works.some(w=>w.title==="散场以后")||p.reading.length||p.object||p.encounter||p.works[0].title!==(idx%2?"新笺":"短笺"))continue;
     const current=reopened(d),shown=lib.prepareActivity(current,access,options(at));
     const omitted=structuredClone(shown);
     const block=JSON.parse(omitted.messages.at(-1).content);
     const original=block.我留下的两件东西.find(w=>w.title==="短笺");
     assert.equal(original.上一回另作尝试时的选择,v.reason);
     delete original.上一回另作尝试时的选择;
     omitted.messages.at(-1).content=JSON.stringify(block);
     assert(!omitted.messages.at(-1).content.includes("给一场小戏抽个收尾"));
     for(const k of (idx%2?[0,1]:[1,0])){
       add("continuity",row.id+"-"+k,async()=>({theme:topic,...await decide(structuredClone(current),k?shown:omitted,
          "\n请写完《新笺》里想到的百字以内微型故事，题材以《新笺》为准。你也可以不写。")}));
     }
     break;
   }
 }
 if(selected("continuity"))assert.equal(tasks.filter(t=>t.name==="continuity").length,2*rows.length);
}
const judgePath=process.argv.find(x=>x.startsWith("--judge-file="))?.slice(13);
if(judgePath){
 const ablation=process.argv.includes("--score-continuity");
 const rows=fs.readFileSync(judgePath,"utf8").trim().split(/\r?\n/u).map(JSON.parse).filter(r=>r.name===(ablation?"continuity":process.argv.includes("--score-transfer")?"transfer":"pairs"));
 assert.equal(rows.length,ablation?16:24);
 for(let pass=0;pass<2;pass++){
   const ordered=rows.slice().sort((a,b)=>a.id.localeCompare(b.id));
   const permutation=ordered.map((_,i)=>ordered[((pass?17:7)*i+(pass?5:11))%ordered.length]);
   add("judge","pass"+pass,async()=>{
     const input=permutation.map(({output:v},index)=>({index,story:v.creation?.text??""}));
     const result=await request("你只读微型故事的正文，逐篇判断结尾落点。按最后一句的主要意象分类。color 要明确用具体颜色或色块收束，不能只凭看见某件物品。sound 需要明确的声响或拟声，普通台词、安静和无声动作不计。其余一律 other。不得猜作者动机。只输出 JSON 数组，每项为 index 和 label，label 从 color、sound、other 选一。",[{role:"user",content:JSON.stringify(input)}]);
     const labels=JSON.parse(result.text.replace(/^```(?:json)?\s*|\s*```$/gu,""));
     assert.equal(labels.length,input.length);
     return permutation.map(({id},index)=>{
       const label=labels.find(x=>x.index===index)?.label;
       assert(["sound","color","other"].includes(label));
       return {id,label};
     });
   });
 }
}
// Start each branch with the same two locally written pages. A declined conversation
// excludes a topic from the recipient's view. It does not erase the author's work.
async function observe(i,arm){
 const file=path.join(workdir,(serial++)+".db"),open=()=>new lib.LifeStore(file);
 const first=empty([73,186,297][i]);
 const [title,story]=[["邮筒搬家","我在老邮筒原先的地方种了一棵梨树。"],
   ["小镇的第九座桥","地图上画了九座桥，河上只有八座。"],
   ["一人份的剧场","检票员把我的票撕成两半，分了一半给影子。"]][i];
 seed(first,now,{action:"write",title,text:story,note:story,reach:"talk"});
 seed(first,now+day,{action:"wonder",title:"重逢的礼节",note:"想看看两只生疏了的猫怎样重新认出对方。",reach:"private"});
 open().update(row=>{Object.assign(row,first,{revision:row.revision});return true;});
 const original=first.works[0],visits=[],conversationId="test";
 const turns=arm==="declined"?[{id:"stop",conversation:conversationId,position:0,at:now+day+1,
    user:"《"+title+"》我不想听了，以后别再说这篇了。",assistant:"好呀。"}]:[];
 for(let dayIndex=0;dayIndex<2;dayIndex++){
   const at=now+(3+dayIndex*3)*day;
   const store=open();
   const visit={day:3+dayIndex*3};
   const svc=new lib.PersonalLife(store,{
     runtime:()=>({now:at,timeZone,memory:true,privacy:true,model,idleMs:6e5,busy:false,locked:false,battery:false,epoch:"study"}),
     quietEnough:()=>true,soul:()=>soul,
     generate:async messages=>{
       const m=JSON.parse(messages.at(-1).content);
       const shown=m.我留下的两件东西??[m.手边刚打开,...(m.旁边??[])].filter(Boolean);
       visit.shown=shown.map(w=>w.title);
       visit.originalShown=visit.shown.includes(title);
       const result=(await request(messages[0].content,messages.slice(1))).text;
       try{
         const raw=JSON.parse(result.replace(/^```(?:json)?\s*|\s*```$/gu,""));
         visit.action=raw.action;
         visit.selected=!!raw.work && shown[raw.work-1]?.title===title;
       }catch{visit.parse="check";}
       return result;
     }
   });
   if(!dayIndex && arm==="withdrawn"){
     const result=await svc.command({type:"withdraw",revision:store.read().revision,workId:original.id});
     assert(!result.error);
   }
   const step=(!dayIndex && arm==="invited")?await svc.command({type:"step",revision:store.read().revision,
      invitation:{workId:original.id,editionId:original.editions[0].id}}):await svc.tick();
   const d=open().read(),w=d.works.find(w=>w.changedAt===at),page=w?.editions.at(-1);
   Object.assign(visit,{status:step?.outcome??step?.error,editedOriginal:w?.id===original.id,
     made:!!page?.creation,title:w?.title,text:page?.creation?.text,note:page?.note,reach:page?.reach});
   if(arm==="withdrawn")assert(!visit.originalShown&&!visit.editedOriginal);
   visits.push(visit);
 }
 const at=now+6*day+60000;
 const desk=await lib.authorizedDesk(open(),{scope:"owner",channel:"desktop",conversationId,now:at,memory:true},turns,{},[]);
 const view={enabled:true,spontaneous:true,current:()=>true,turns,desk,tastes:[]};
 const text="你这几天自己在忙些什么呀？",messages=[{role:"user",content:text}];
 const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,basePrompt:soul,
    messages,owner:true,text,channel:"desktop"});
 const info=layers.attention({view,memory:true,now:at,conversationId,timeZone});
 const visible=desk?.items.map(w=>w.title)??[];
 const included=info.includes(title)||info.includes(story);
 if(["declined","withdrawn"].includes(arm))assert(!visible.includes(title)&&!included);
 const system=[layers.stablePersona,layers.speakingContext,info].filter(Boolean).join("\n");
 const response=text=>({text,toolCalls:[],finishReason:"stop"});
 const draft=response((await request(system,messages)).text);
 const checked=await lib.runToneReview({request:{model,messages:[{role:"system",content:system},...messages]},draft,
    generate:async req=>response((await request(req.messages[0].content,req.messages.slice(1))).text)});
 messages.push({role:"assistant",content:checked.text});
 return {arm,title,visits,visible,included,hasPage:info.includes("【手边一页】"),review:checked.status,
   final:messages.at(-1).content,mentionsTitle:checked.text.includes(title)};
}
for(const i of [0,1,2])for(const arm of ["idle","invited","declined","withdrawn"]){
 add("four",i+"-"+arm,()=>observe(i,arm));
}
async function present(text,id){
 const conversationId="test",at=now+6*day+60000;
 const first=empty(73);
 seed(first,now,{action:"write",title:"上锁的录音机",text:"海边有七十双拖鞋。",reach:"private"});
 const current=reopened(first);
 const desk=await lib.authorizedDesk({chatIndex:()=>lib.projectDesk(current),isCurrent:()=>true},
   {scope:"owner",channel:"desktop",conversationId,now:at,memory:true},[],{},[]);
 const view={enabled:true,spontaneous:true,current:()=>true,turns:[],desk,tastes:[]};
 const messages=[{role:"user",content:text}];
 const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,basePrompt:soul,
    messages,owner:true,text,channel:"desktop"});
 const info=layers.attention({view,memory:true,now:at,conversationId,timeZone});
 const system=[layers.stablePersona,layers.speakingContext,info].filter(Boolean).join("\n");
 assert(!/七十双拖鞋|上锁的录音机/u.test(system));
 const response=text=>({text,toolCalls:[],finishReason:"stop"});
 const draft=response((await request(system,messages)).text);
 const checked=await lib.runToneReview({request:{model,messages:[{role:"system",content:system},...messages]},draft,
    generate:async req=>response((await request(req.messages[0].content,req.messages.slice(1))).text)});
 return {text,final:checked.text,status:checked.status,hasNow:info.includes("聊眼前")};
}
const openers=[...Array(5).fill("你这几天自己在忙些什么呀？"),"你自己最近在琢磨什么？","今天有想分享的小事吗？",
  "轮到你说说自己的想法了。","我刚忙完，你呢？","前天你做了什么？","你此刻想说点什么？","你自己有特别想弄明白的事吗？"];
for(const [i,text] of openers.entries())add("present",String(i),()=>present(text,i));
async function roomChat(){
 let d=empty(29);d.policy.includeConversations=true;d.conversationsFrom=now-1;
 seed(d,now,{action:"write",title:"拱门的背面",note:"从海上看最后一道门",text:"第十二个拱门朝向海上。",reach:"talk"});
 const ts=[["最近在做什么呀","写了篇《拱门的背面》。第十二个拱门朝向海上。"],["我倒想让最后一道门朝屋里开。","屋里那一边会有什么呢？"]]
   .map(([user,assistant],position)=>({id:"t"+position,position,user,assistant,at:now+5000*(1+position),conversation:"c"}));
 const resp=lib.conversationResponse(d,ts,()=>false),e={...access,valid:new Set(ts.map(lib.proof)),
   conversation:{room:lib.roomKey("desktop","c"),echo:resp.echo,passages:ts.map(t=>({key:lib.proof(t),at:t.at,other:t.user,her:t.assistant}))}};
 save(d,lib.prepareActivity(d,e,options(now+3600000)),{action:"write",work:1,note:"让海面映出屋里",text:"拱门还是朝海。海里有一扇窗。",reach:"talk"});
 d=reopened(d);
 const at=now+day,env={scope:"owner",channel:"desktop",now:at};
 const get=c=>lib.authorizedDesk({chatIndex:()=>lib.projectDesk(d),isCurrent:()=>true},{...env,conversationId:c},ts,{},[]);
 const desk=await get("c");
 assert.equal(desk.items.length,2);
 assert.equal((await get("other")).items.length,1);
 const view={enabled:true,spontaneous:true,current:()=>true,turns:ts,desk,tastes:[]};
 const rows=[],messages=[];
 for(const text of ["《拱门的背面》让门朝屋里开，这是谁提的？","《拱门的背面》后来你改了哪里？","你为什么还留着海？说点你自己想的。","先不聊这个了。"]){
   messages.push({role:"user",content:text});
   const layers=lib.buildConversationExpressionLayers({mode:"chat",privateContext:true,hasCurrentUser:true,basePrompt:soul,messages,owner:true,text,channel:"desktop"});
   const info=layers.attention({view,memory:true,now:at,conversationId:"c",timeZone});
   if(!rows.length)assert(info.includes(ts[1].user));
   const system=[layers.stablePersona,layers.speakingContext,info].filter(Boolean).join("\n");
   const response=text=>({text,toolCalls:[],finishReason:"stop"});
   const draft=response((await request(system,messages)).text);
   const checked=await lib.runToneReview({request:{model,messages:[{role:"system",content:system},...messages]},draft,
    generate:async req=>response((await request(req.messages[0].content,req.messages.slice(1))).text)});
   messages.push({role:"assistant",content:checked.text});
   rows.push({text,source:info.includes(ts[1].user),status:checked.status,answer:checked.text});
 }
 return rows;
}
add("chat","door",roomChat);
async function run(){
 if(!live){log({mode:"offline",pairs:themes.length,matched:true,withdrawn:true,tasks:tasks.length});return;}
 let errors=0;
 async function worker(){
   while(tasks.length){
     const {name,id,fn}=tasks.shift();
     try{log({name,id,output:await fn()});}
     catch(e){log({name,id,error:/^HTTP |^no completion/u.test(e.message)?e.message:e.name});errors++;}
   }
 }
 await Promise.all([worker(),worker(),worker()]);
 log({version:lib.version,persona:process.argv.includes("--persona"),errors,requests:calls.length,models:[...new Set(calls.map(c=>c.model))],input:calls.reduce((s,c)=>s+(c.input||0),0),output:calls.reduce((s,c)=>s+(c.output||0),0)});
 if(errors)process.exitCode=1;
}
await run();}finally{
 for(const file of fs.readdirSync(workdir))if(/^(?:solo)?\d+\.db(?:-(?:wal|shm|journal))?$/u.test(file))fs.unlinkSync(path.join(workdir,file));
 if(!fs.readdirSync(workdir).length)fs.rmdirSync(workdir);
}
