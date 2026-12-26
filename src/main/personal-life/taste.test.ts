import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyDecision, parseDecision, prepareActivity, prepareInvitation, type LifePlan } from "./activity";
import { blankDesk, LifeStore, type DeskData } from "./store";
import { editDesk } from "./commands";
import { attentionFactor, firstDraftChance, tasteOf, textSignals } from "./taste";
import { authorizedDesk } from "./evidence";
import { deskPrompt } from "./chat";
import { PersonalLife } from "./service";
import { projectDesk } from "./projection";

const day=86_400_000, start=Date.parse("2026-04-01T04:00:00Z"), later=start+20*day;
const options=(at:number)=>({at,timeZone:"Asia/Shanghai",soul:"昔涟"});
const access={valid:new Set<string>(),current:()=>true};
const free=(at:number,works:LifePlan["works"]=[]):LifePlan=>({at,works,independent:true,reading:[],sources:[],messages:[]});
function blank(){
  const d=blankDesk();d.offset=4;d.policy.enabled=true;d.policy.automatic=true;
  return d;
}
function save(d:DeskData,p:LifePlan,raw:object){
  const v=parseDecision(JSON.stringify(raw),p)!;
  expect(v).toBeDefined();
  const result=applyDecision(d,p,v,p.at);
  expect(result).toBe("saved");d.steps++;
  return d.works.find(w=>w.changedAt===p.at)!.editions.at(-1)!;
}
const body=(i:number,talk=true)=>"从旧车站往北走了"+i+"里，路边有一只蓝色的信箱。"+(talk?"她问：“信里写的什么？”":"她抬起手来，轻轻把信封投了进去。");
function series(talk=true,n=6,reach="private"){
  const d=blank();
  for(let i=0;i<n;i++)save(d,free(start+day*i*2),{action:"write",title:"候鸟的第"+i+"封信",text:body(i,talk),note:"自己的短笺"+i,reach});
  return d;
}
const speech=(d:DeskData,at=later)=>tasteOf(d.works,at).weights.find(w=>w.axis==="speech");
const chance=(d:DeskData)=>firstDraftChance(tasteOf(d.works,later),body(31),body(32,false));

it("requires independent days and works; copied output, retrospective labels and a single burst add no votes",()=>{
  const d=series();
  expect(speech(series(true,2))).toBeUndefined();
  expect(speech(d)?.view).toMatchObject({kind:"speech",support:6,contrary:0});
  expect(chance(d)).toBeGreaterThan(.6);
  const burst=structuredClone(d);
  for(const w of burst.works)w.editions[0].at=start;
  expect(speech(burst)).toBeUndefined();
  for(const w of d.works)w.editions[0].creation={type:"text",text:body(0)};
  expect(speech(d)).toBeUndefined();
  expect(textSignals("她说：“拿到车票了。”")).toEqual({});
  expect(textSignals(body(0))).toMatchObject({speech:1});
  expect(textSignals(body(0,false))).toMatchObject({speech:-1});
});
it("keeps a vote only until a later independent measurement of that same trait, without resetting its age",()=>{
  const d=series(),baseline=speech(d)!;
  const [w]=d.works;
  const original=w.editions[0];
  save(d,{...free(start+12*day,[w]),arranged:true},{action:"write",text:body(65,false),work:1});
  save(d,free(start+13*day,[w]),{action:"write",text:body(0),work:1});
  save(d,free(start+14*day,[w]),{action:"pattern",palette:["#ffffff","#331100"],seed:"0010010",rule:90,work:1});
  expect(speech(d)).toEqual(baseline);
  expect(tasteOf(d.works,later).interests.get("候鸟")).toEqual(tasteOf(series().works,later).interests.get("候鸟"));
  const e=save(d,free(start+15*day,[w]),{action:"write",text:body(55,false),work:1});
  expect(e.autonomy).toBe("free");
  expect(speech(d)?.view).toMatchObject({kind:"speech",support:5,contrary:1});
  expect(speech(d)?.view.examples).not.toContainEqual({workId:w.id,editionId:original.id});
});
it("retains a real opportunity to continue across a later revision without alternatives",()=>{
  const d=series();
  for(const [i,w] of d.works.slice(0,3).entries()){
    const at=start+(11+2*i)*day;
    save(d,free(at,[w]),{action:"write",work:1,text:body(10+i)});
    save(d,{...free(at+day,[w]),independent:false,ownText:true},{action:"write",work:1,text:body(30+i)});
  }
  const traits=tasteOf(d.works,later).weights.map(w=>w.view);
  expect(traits).toContainEqual(expect.objectContaining({kind:"return",support:3}));
  expect(traits).toContainEqual(expect.objectContaining({kind:"words",support:3}));
  expect(speech(d)?.view.support).toBe(6);
  d.works[0].withdrawn=true;
  expect(tasteOf(d.works,later).weights.some(w=>w.axis==="return")).toBe(false);
});
it("fades and reverses with sustained contrary experience, while a single exception is allowed",()=>{
  const d=series();
  expect(speech(d,start+220*day)).toBeUndefined();
  expect(speech(d,start-day)).toBeUndefined();
  save(d,free(later),{action:"write",title:"邮差",text:body(12,false)});
  expect(speech(d)?.view).toMatchObject({kind:"speech",contrary:1});
  for(let i=0;i<7;i++)save(d,free(start+day*(69+i*3)),{action:"write",title:"微光"+i,text:body(40+i,false)});
  expect(speech(d,start+day*90)?.view.kind).toBe("narration");
  const reversed=tasteOf(d.works,start+90*day);
  expect(firstDraftChance(reversed,body(82),body(83,false))).toBeLessThan(.5);
  expect(firstDraftChance(reversed,body(82),body(83,false))+firstDraftChance(reversed,body(83,false),body(82))).toBeCloseTo(1);
});
it("weights familiar subjects but preserves exploration, and does not train on the resulting slate",()=>{
  const d=series();
  const fresh=structuredClone(d.works[0]);
  fresh.title="候鸟的新路线";fresh.editions[0].creation=undefined;
  expect(attentionFactor(tasteOf(d.works,later),fresh)).toBeGreaterThan(1);
  let changed=0,same=0;
  for(let i=0;i<120;i++){
    d.offset=i;
    const p=prepareActivity(d,access,options(later));
    if(p.arranged)changed++;else same++;
    expect(JSON.stringify(p.messages)).not.toMatch(/autonomy|independent|偏好分数|候鸟的新路线/u);
  }
  expect(same).toBeGreaterThan(0);
  expect(changed).toBe(0); // all six have the same relative weight
  const mixed=series(false);
  for(const w of mixed.works){w.title="新稿";w.editions[0].autonomy=undefined;}
  d.works.push(...mixed.works);
  for(let i=0;i<160;i++){
    d.offset=i;
    const p=prepareActivity(d,access,options(later));
    if(p.arranged){
      expect(p.independent).toBeFalsy();
      const edition=save(d,p,{action:"write",text:body(77)});
      expect(edition.autonomy).toBe("arranged");changed++;break;
    }
  }
  expect(changed).toBe(1);
  expect(speech(d)?.view.support).toBe(6);
});
it("same optional pair and same draw diverge without a history prompt, never overriding one choice or teaching itself",()=>{
  for(const direction of [true,false]){
    const d=series(direction);
    const p={...free(later),draftDraw:.5};
    const variant={action:"write",text:body(20),alternate:body(21,false),either:true,title:"岸上"};
    const edition=save(d,p,variant);
    expect(edition.autonomy).toBe("retained");
    expect(edition.creation).toEqual({type:"text",text:direction?variant.text:variant.alternate});
    expect(speech(d)?.view.support).toBe(6);
    expect(JSON.stringify(edition)).not.toContain(direction?variant.alternate:variant.text);
    for(const [i,patch] of [{either:false},{reach:"talk",note:"想给你看看"},{alternate:""},{note:"我选好了"}].entries()){
      const saved=save(d,{...p,at:later+i+1,draftDraw:.99},{...variant,...patch});
      expect(saved.creation).toEqual({type:"text",text:variant.text});
      expect(saved.autonomy).not.toBe("retained");
    }
  }
});
it("applies no private vote to invitations, explicit turns, outside material, copied versions, opt-out or a missing receipt",()=>{
  const d=series();
  const request={workId:d.works[0].id,editionId:d.works[0].editions[0].id};
  const p=prepareInvitation(d,access,options(later),request)!;
  expect(p.independent).toBeUndefined();
  expect(save(d,p,{action:"write",work:1,text:body(999,true),autonomy:"free"}).autonomy).toBeUndefined();
  expect(prepareActivity(d,access,{...options(later),manual:true}).independent).toBeFalsy();
  for(const w of d.works)w.editions[0].autonomy=undefined;
  expect(speech(d)).toBeUndefined();
  const paused=series();
  editDesk(paused,{revision:0,type:"configure",patch:{learnFromChoices:false}},later);
  const manual=prepareActivity(paused,access,options(later));
  expect(manual.independent).toBeFalsy();
  expect(manual.draftDraw).toBeUndefined();
  const e=save(paused,{...free(later),draftDraw:.99},{action:"write",text:body(20),alternate:body(21,false),either:true});
  expect(e.autonomy).toBeUndefined();
  expect(e.creation).toEqual({type:"text",text:body(20)});
  for(const w of d.works){w.editions[0].autonomy="free";w.editions[0].basedOn="copy";}
  expect(speech(d)).toBeUndefined();
});
it("checks reopen, erasure and public speaking against separate evidence, including revoked scopes",async()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),"cy-taste-"));
 try{
   const file=path.join(dir,"life.db"),open=()=>new LifeStore(file);
   const d=series(true,5);
   const request={channel:"desktop" as const,scope:"owner" as const,now:later,conversationId:"one",memory:true};
   const ask=async(query:string)=>{
     const desk=await authorizedDesk(open(),request,[],{},[]);
     return deskPrompt({desk:desk!,conversation:"one",text:query,now:later,invited:false,replies:[],turns:[],otherCue:false});
   };
   const q="你自己写故事时更喜欢怎样收尾？";
   open().update(row=>{Object.assign(row,d);return true;});
   expect(speech(open().read())?.view.support).toBe(5);
   expect(await ask(q)).not.toContain("用引语收尾");
   const service=new PersonalLife(open(),{runtime:()=>({now:later,timeZone:"Asia/Shanghai",privacy:true,memory:true,model:"test",busy:false,battery:false,locked:false,idleMs:800000,epoch:"one"}),
       evidence:async()=>access,soul:()=>"",generate:async()=>""});
   expect((await service.view()).tendencies).toBeUndefined();
   expect((await service.view(true)).tendencies?.[0].support).toBe(5);
   open().update(row=>{for(const w of row.works.slice(0,3))w.editions[0].reach="talk";return true;});
   expect(await ask(q)).toContain("用引语收尾");
   const current=(await authorizedDesk(open(),request,[],{},[]))!;
   const follow=deskPrompt({desk:current,conversation:"one",text:q,now:later,invited:false,
     replies:["我在《候鸟的第2封信》里用过。"],turns:[],otherCue:false});
   expect(follow).toContain("候鸟的第1封信");
   expect(follow).not.toContain("候鸟的第2封信");
   expect(await ask("你更喜欢我写的故事的哪种结尾？")).not.toContain("这段时间多次");
   expect(await ask("今天过得怎么样")).not.toContain("用引语收尾");
   expect(JSON.stringify(projectDesk(open().read()))).not.toContain("自己的短笺4");
   const frozen=await authorizedDesk(open(),request,[],{},[]);
   await service.command({type:"withdraw",workId:d.works[0].id,revision:open().read().revision});
   expect(await ask(q)).not.toContain("用引语收尾");
   expect(frozen!.current()).toBe(false);
   expect(speech(open().read())?.view.support).toBe(4);
   for(const w of d.works.slice(1,3))await service.command({type:"remove",id:w.id,revision:open().read().revision});
   expect(speech(open().read())).toBeUndefined();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
