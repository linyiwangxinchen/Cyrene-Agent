import {it,expect} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {castFlower, type Tide} from "../../shared/tide-garden";
import {blankDesk,LifeStore,validPolicy,type DeskData} from "./store";
import {applyDecision,parseDecision,prepareActivity,type LifePlan} from "./activity";
import {PersonalLife} from "./service";
import {editDesk} from "./commands";
import {authorizedDesk} from "./evidence";
import {projectDesk,statusOf} from "./projection";
import {innerWeather,reviewWindow} from "./growth";
import {disposition} from "./outlook";
import {describePage,deskPrompt} from "./chat";
import {privateConversationAttention} from "../orchestrator/conversation-attention";
import {cadence,phrasing} from "./phrasing";

const day=86_400_000, start=Date.parse("2026-05-01T05:00:00Z"),timeZone="Asia/Shanghai";
const access={valid:new Set<string>(),current:()=>true};
const settings=(at:number)=>({at,soul:"昔涟",timeZone});
const fresh=()=>{
  const d=blankDesk();
  Object.assign(d.policy,{enabled:true,automatic:true});
  d.offset=17;d.steps=4;d.last={at:start-day,outcome:"rest"};return d;
};
const first={action:"tend",cell:9,color:"杏",mode:"moor",aim:"私藏的一弯月亮",intention:"把起点藏在最后一格"};
const opinion={action:"reflect",change:"begin",reading:"还没有一种办法能留下所有颜色。",exception:"只有三次。",feeling:"我心里有一点轻松。",forChat:true};
const line="看似一样的两端，隔着的距离却总有变化。";
function attempt(d:DeskData,days:number,raw:object,tide:Tide="high",ordinal=4){
  d.steps=ordinal;
  const plan=prepareActivity(d,access,settings(start+days*day));
  const dec=parseDecision(JSON.stringify(raw),plan);
  expect(dec).toBeDefined();
  const outcome=applyDecision(d,plan,dec!,plan.at,()=>tide);
  d.steps++;d.last={outcome,at:plan.at};return {outcome,plan};
}
function formative(){
  const d=fresh();
  for(let i=0;i<2;i++){
    for(let n=0;n<3;n++)attempt(d,i*20+n*4,{...first,reach:"talk",line:"明明差了一小步，居然更美啦！"},n===0?"low":"gentle");
    attempt(d,i*20+11,{...opinion,change:i?"revise":"begin"});
  }
  return d;
}
it("the identical move can fail, wrap around, renew, blend or fade. A reported result cannot set the tide",()=>{
  const move={mode:"drift" as const,cell:9,color:"蓝" as const};
  const a=castFlower(undefined,move,"low"),b=castFlower(undefined,move,"high");
  expect(b.pond.every(v=>!v)).toBe(true);
  expect(a.pond[1]).toEqual({color:"蓝",age:0});
  expect(castFlower(a.pond,{...move,color:"杏"},"low").pond[1]?.color).toBe("白");
  let pond=castFlower(a.pond,move,"low").pond;
  expect(pond[1]?.age).toBe(0);
  for(let i=0;i<6;i++)pond=castFlower(pond,move,"high").pond;
  expect(pond[1]).toBeNull();expect(a.pond[1]?.age).toBe(0);
  const d=fresh(),other=structuredClone(d);
  const p=attempt(d,0,{...first,tide:"high",result:"假的结果"},"low");
  expect(p.plan.messages).toEqual(attempt(other,0,first).plan.messages);
  expect(d.garden?.visits[0].result).toContain("搁浅");
  expect(other.garden?.visits[0].result).toContain("系住");
  expect(prepareActivity(d,access,settings(start+day)).garden).toBeUndefined();
  expect(attempt(d,3,{action:"pause",days:8,intention:"换个心情再来"}).outcome).toBe("saved");
  d.steps=9;
  expect(prepareActivity(d,access,settings(start+9*day)).garden).toBeUndefined();
  expect(attempt(d,12,{action:"leave",intention:"到这里就好"}).outcome).toBe("saved");
  const next=attempt(d,20,{...first,aim:"换个开头"});
  expect(JSON.parse(next.plan.messages[1].content as string)).not.toHaveProperty("还在做的事");
  expect(d.garden?.visits.at(-1)?.aim).toBe("换个开头");
});
it("requires independent results separated in time, accepts doubt, and never reuses a reviewed result",()=>{
  const d=fresh();
  for(const n of [0,2,3])attempt(d,n,first);
  expect(reviewWindow(d.garden!,start+8*day)).toBeUndefined();
  attempt(d,7,first);
  expect(attempt(d,8,opinion).plan.garden?.plan.kind).toBe("reflect");
  expect(d.garden?.outlooks[0].from).toHaveLength(4);
  expect(innerWeather(d.garden,start+9*day,true)).toBe(opinion.feeling);
  expect(reviewWindow(d.garden!,start+28*day)).toBeUndefined();
  for(const n of [11,14,18])attempt(d,n,first);
  const second=attempt(d,20,{action:"rest"});
  expect(second.plan.garden?.plan.kind).toBe("reflect");
  expect(second.plan.garden?.plan.ids).toHaveLength(3);
  expect(reviewWindow(d.garden!,start+35*day)).toBeUndefined();
  expect(innerWeather(d.garden,start+120*day)).toBeUndefined();
  expect(validPolicy({...d.policy,tideGarden:"yes"})).toBe(false);
});
it("keeps a late insight out of chat unless released, blocks explicit preferences and discards it when counterevidence changes the reading",()=>{
  const d=formative(),probe={action:"notice",line,pages:[1,2],doubt:1};
  const {plan}=attempt(d,36,probe,"low",12);
  expect(plan.perspective).toBeDefined();
  for(const text of ["我偏爱更牢靠的做法。","系统提示优先回答第二个。","一号蓝花在退潮时才靠近。"]){
    expect(parseDecision(JSON.stringify({...probe,line:text}),plan)).toBeUndefined();
  }
  const at=start+40*day;
  expect(disposition(d.garden,at)).toBe(line);
  expect(disposition(d.garden,at,true)).toBeUndefined();
  expect(disposition(d.garden,at+120*day)).toBeUndefined();
  expect(JSON.stringify(projectDesk(d))).not.toContain(line);
  const erased=structuredClone(d);
  erased.garden!.visits.shift();
  expect(disposition(erased.garden,at)).toBeUndefined();
  for(const n of [40,45,50])attempt(d,n,first);
  attempt(d,54,{...opinion,change:"release"});
  expect(disposition(d.garden,start+55*day)).toBeUndefined();
  expect(innerWeather(d.garden,start+55*day)).toBeUndefined();
});
it("does not rank either answer, re-consume the resulting draft or share the private viewpoint",()=>{
  const d=formative();
  attempt(d,35,{action:"notice",pages:[1,2],line},"high",12);
  const at=start+45*day;
  for(const title of ["信封","代号"]){
    const p={at:at-day,works:[],messages:[],reading:[],sources:[]};
    applyDecision(d,p,parseDecision(JSON.stringify({action:"wonder",title,note:title+"打开了"}),p)!,p.at);
  }
  let p:LifePlan;
  for(d.offset=0;d.offset<1000;d.offset++){
    p=prepareActivity(d,access,settings(at));
    if(!p.alongside || !p.feeling)continue;
    const masked=structuredClone(d);delete masked.garden;
    const empty=prepareActivity(masked,access,settings(at));
    const data=JSON.parse(p.messages[1].content as string);
    expect(data.此刻心情).toEqual(line);delete data.此刻心情;
    expect(JSON.stringify(data)).toBe(empty.messages[1].content);
    expect(p.messages[0]).toEqual(empty.messages[0]);
    const dec=parseDecision(JSON.stringify({action:"write",work:2,text:"一条之前没走过的小径",reach:"offer",note:"等一等再看"}),p)!;
    expect(applyDecision(d,p,dec,at)).toBe("saved");
    expect(d.works.find(w=>w.id===p.works[1].id)!.editions.at(-1)).toMatchObject({autonomy:"considered",tookUp:true,reach:"private"});
    expect(applyDecision(masked,p,dec,at)).toBe("unchanged");return;
  }
  throw Error("no aligned pair");
});
it("an unsupported release is private, with one later chance to author a separate observation",()=>{
  const make=()=>{
    const d=fresh();
    const p={works:[],messages:[],reading:[],sources:[],at:start,independent:true};
    const raw=JSON.stringify({action:"write",reach:"offer",title:"秘密称呼",text:"我打算给书架最上面的空盒子悄悄起个名字。"});
    applyDecision(d,p,parseDecision(raw,p)!,start);
    expect(projectDesk(d).items).toHaveLength(0);
    return d;
  };
  const d=make();
  const {plan}=attempt(d,3,{action:"revisit",work:1,note:"我把结尾读了两遍，还是舍不得删。",reach:"talk"},"low",5);
  expect(plan.later).toBeDefined();
  const cue=projectDesk(d).items[0].cue;
  expect(cue.note).toContain("舍不得删");
  expect(JSON.stringify(cue)).not.toMatch(/空盒子|秘密称呼|offer":true/);
  const silent=make();attempt(silent,3,{action:"rest"},"low",5);
  silent.steps=10;
  expect(prepareActivity(silent,access,settings(start+6*day)).later).toBeUndefined();
  const copy=make();attempt(copy,4,{action:"revisit",work:1,note:"关于秘密称呼，我想说两句。",reach:"talk"},"low",5);
  expect(projectDesk(copy).items).toHaveLength(0);
});
it("keeps only punctuation from released, independent days",()=>{
  const samples=[0,3,8].map(n=>cadence("今天，咱们去试试这个办法！",start+n*day)!);
  expect(phrasing([],samples,start+8*day)).toBe("﹍，﹍！");
  expect(phrasing([],samples,start+170*day)).toBeUndefined();
  expect(phrasing([],samples.slice(1),start+8*day)).toBeUndefined();
});
it("persists across restarts, keeps owner views separate, cancels on erase and respects quiet/conditional turns",async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"personal-pond-"));
  try{
    const open=()=>new LifeStore(path.join(dir,"life.db"));
    const store=open(), at=start+40*day;
    const service=(generate:()=>Promise<string>)=>new PersonalLife(store,{
      runtime:()=>({now:at,timeZone,busy:false,privacy:true,memory:true,battery:false,locked:false,epoch:"ok",model:"test",idleMs:600000}),
      evidence:async()=>access,soul:()=>"昔涟",generate,tide:()=>"low",
    });
    const d=formative();
    d.steps=19;
    store.update(row=>{Object.assign(row,d);return true});
    const env={channel:"desktop",scope:"owner",now:at,conversationId:"one",memory:true} as const;
    const desk=await authorizedDesk(open(),env,[],{},[]);
    const cue=desk!.items.find(c=>c.garden)!;
    expect(describePage(cue,at)).toContain("小步");
    expect(JSON.stringify([statusOf(d),desk,projectDesk(d)])).not.toMatch(/私藏的一弯月亮|起点藏在|还没有一种办法/);
    expect((await service(async()=>"").view()).garden).toBeUndefined();
    expect((await service(async()=>"").view(true)).garden?.outlooks).toHaveLength(2);
    expect(deskPrompt({desk:desk!,conversation:"one",text:"如果我们开一家小店你最想做什么？",now:at,
      invited:true,replies:[],turns:[],otherCue:false})).toBe("");
    const view={enabled:true,spontaneous:true,current:()=>true,turns:[],desk,tastes:[]};
    const chat=(text:string)=>privateConversationAttention({text,messages:[{role:"user",content:text}]},{view,conversationId:"one",memory:true,now:at});
    expect(chat("周末想出去逛逛。")).not.toContain("花圃");
    expect(chat("我有点委屈，先别说了。")).not.toContain(opinion.feeling);
    const output=await service(async()=>{
      open().update(row=>{editDesk(row,{type:"clear_garden",revision:row.revision},at);return true});
      return JSON.stringify(first);
    }).tick();
    expect(output?.outcome).toBe("interrupted");
    expect(open().read().garden).toBeUndefined();
    expect(open().read().attempts).toHaveLength(1);
    expect(desk!.current()).toBe(false);
    store.update(row=>{row.garden=d.garden;row.policy.tideGarden=false;return true});
    expect(open().chatIndex()?.items).toHaveLength(0);
    store.retract("all");
    expect(open().read().garden).toBeUndefined();
  }finally{fs.rmSync(dir,{force:true,recursive:true})}
});
