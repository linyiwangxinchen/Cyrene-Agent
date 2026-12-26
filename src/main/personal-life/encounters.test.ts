import {it,expect} from "vitest";
import {blankDesk, type DeskData} from "./store";
import {prepareActivity,applyDecision,prepareInvitation,parseDecision,type LifePlan} from "./activity";
import {editDesk} from "./commands";
import {encounters,questionWeight} from "./encounters";
import {authorizedDesk} from "./evidence";
import {deskPrompt} from "./chat";
import type {LifeStore} from "./store";
import {projectDesk} from "./projection";
const start=Date.parse("2026-05-01T04:00:00Z"),day=86400000;
const options=(n=7)=>({at:start+n*day,timeZone:"Asia/Shanghai",soul:"昔涟"});
const empty={valid:new Set<string>(),current:()=>true};
const plan=(d:DeskData,n:number)=>({...prepareActivity(d,empty,options(n)),works:[...d.works],encounter:undefined});
function put(d:DeskData,p:LifePlan,x:object){
 const parsed=parseDecision(JSON.stringify(x),p)!;
 expect(parsed).toBeTruthy();
 const status=applyDecision(d,p,parsed,p.at);d.steps++;
 return status;
}
function example(guess:number){
 const d=blankDesk();d.offset=0;
 put(d,plan(d,0),{action:"write",title:"两字",text:"离岸",note:"先试着短一点",reach:"talk",
   question:"先不告诉别人这一个疑问",guess:{metric:"length",value:guess}});
 return d;
}
it("returns to a discrepancy only while the author wants to, respecting quiet periods",()=>{
 const a=example(8),b=example(2);
 const weight=(d:DeskData)=>questionWeight(d.works[0],start+day);
 expect(weight(a)).toBeGreaterThan(weight(b));
 expect(questionWeight(a.works[0],start+15*day)).toBe(1);
 a.works[0].editions[0].setAsideUntil=start+3*day;
 expect(encounters(a.works,[],start+day)).toEqual([]);
 expect(prepareActivity(a,empty,options(1)).works).toEqual([]);
 expect(JSON.stringify(projectDesk(a))).not.toContain("疑问");
 a.works[0].glance={at:start+day,count:1,editionId:a.works[0].editions[0].id};
 expect(weight(a)).toBe(1);
});
function find(d:DeskData){
 const source=d.works[0];
 source.glance={at:start+7*day-1,editionId:source.editions.at(-1)!.id,count:1};
 for(let i=0;i<500;i++){
   d.offset=i;const p=prepareActivity(d,empty,options());
   if(p.encounter)return p;
 }
 throw Error("no opportunity");
}
it("carries a specific experience, not a claim from the model, and retires derived copies on deletion",()=>{
 const d=example(8),p=find(d);
 expect(JSON.stringify(p.messages)).toContain("实际 2");
 expect(put(d,p,{action:"write",title:"新笺",text:"船来。",note:"只留抵达。",reach:"talk",
    carry:{choice:"adapt",from:"invented",reason:"新的判断留给自己"}})).toBe("saved");
 expect(d.works[1].editions[0].influence?.from).toBe(d.works[0].editions[0].id);
 expect(JSON.stringify(projectDesk(d))).not.toContain("判断留给自己");
 const old=d.works[0].id;
 editDesk(d,{revision:0,type:"remove",id:old},start+9*day);
 expect(d.works).toHaveLength(0);
});
it("rejects late decisions after withdrawal and keeps unrelated tasks out of explicit invitations",()=>{
 const d=example(8),p=find(d);
 const w=d.works[0],input={workId:w.id,editionId:w.editions[0].id};
 expect(prepareInvitation(d,empty,options(),input)?.encounter).toBeUndefined();
 editDesk(d,{type:"withdraw",workId:w.id,revision:d.revision},start+5*day);
 expect(put(d,p,{action:"write",text:"迟到的一页"})).toBe("unchanged");
 expect(encounters(d.works,[],start+10*day)).toEqual([]);
});
it("uses the private closing judgement of a real revision only in private practice",()=>{
 const d=blankDesk();
 put(d,plan(d,0),{action:"write",text:"风掠过树梢。",title:"没有说出口的标题"});
 put(d,plan(d,1),{action:"write",text:"最后一片叶落在窗台。",work:1});
 put(d,plan(d,2),{action:"finish",work:1,note:"收尾那一下不必解释。"});
 const p=find(d);
 expect(p.encounter?.privateStudy).toBe(true);
 expect(JSON.stringify(p.messages)).not.toMatch(/风掠过|窗台|没有说出口/);
 put(d,p,{action:"write",text:"新的试笔",reach:"offer",note:"试一下"});
 expect(projectDesk(d).items).toEqual([]);
 editDesk(d,{revision:d.revision,type:"withdraw",workId:d.works[0].id},start+9*day);
 expect(d.works.every(w=>w.withdrawn)).toBe(true);
});
it("keeps public reading exercise separate, revocable and never shared",()=>{
 const d=blankDesk();d.steps=3;
 const visit=()=>prepareActivity(d,empty,{...options(),lesson:{key:"a",owner:"tieba-garden",occasion:"询问感想",move:"先说一个印象",avoid:"请人办事"}});
 expect(visit().lesson).toBeUndefined();
 d.policy.studyReading=true;
 const p=visit();
 expect(p.lesson).toBeTruthy();
 put(d,p,{action:"write",text:"只做练习",note:"自己读",reach:"offer"});
 expect(projectDesk(d).items).toHaveLength(0);
 const w=d.works[0];
 expect(prepareInvitation(d,empty,options(8),{workId:w.id,editionId:w.editions[0].id})).toBeUndefined();
 expect(prepareActivity(d,empty,options(9)).works).toHaveLength(0);
 editDesk(d,{revision:0,type:"configure",patch:{studyReading:false}},start+9*day);
 expect(d.works).toHaveLength(0);
});

it("answers about a real choice only while both exact pages are authorized, without the private rationale",async()=>{
 const d=example(8),p=find(d);
 put(d,p,{action:"write",title:"新笺",text:"船来。",note:"只留抵达。",reach:"talk",
    carry:{choice:"adapt",reason:"新的判断留给自己"}});
 const now=start+9*day;
 const get=()=>authorizedDesk({chatIndex:()=>projectDesk(d),isCurrent:()=>true} as unknown as LifeStore,
    {channel:"desktop",scope:"owner",conversationId:"one",memory:true,now},[],{},[]);
 const ask=async(text:string)=>deskPrompt({desk:(await get())!,conversation:"one",text,now,
    invited:false,replies:[],turns:[],otherCue:false});
 const q="《新笺》为什么这么写？";
 expect(await ask(q)).toContain("两字").toContain("变通").not.toContain("判断留给自己");
 expect(await ask("把《新笺》读给我")).not.toContain("变通");
 d.works[0].editions[0].reach="private";
 expect(await ask(q)).not.toMatch(/两字|变通/);
});

it("does not remove a separate creation when an idea she declined is deleted",()=>{
 const d=example(8),p=find(d);
 put(d,p,{action:"write",title:"新笺",text:"船来。",note:"只留抵达。",reach:"talk",
    carry:{choice:"leave",reason:"这次不想这么写了"}});
 expect(d.works[1].editions[0].influence?.choice).toBe("leave");
 editDesk(d,{revision:d.revision,type:"remove",id:d.works[0].id},start+9*day);
 expect(d.works.map(w=>w.title)).toEqual(["新笺"]);
 expect(d.works[0].editions[0].influence).toBeUndefined();
});
