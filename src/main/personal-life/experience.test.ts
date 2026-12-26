import { expect, it } from "vitest";
import { blankDesk, type StoredWork } from "./store";
import { projectDesk } from "./projection";
import { presentWork } from "./activity";
import { deskPrompt, type LifeCue } from "./chat";
import type { SharedTurn } from "../relationship/continuity/shared";

const now=Date.parse("2026-05-02T10:00:00Z");
const day=86400000;
const local:SharedTurn={id:"u1",conversation:"one",at:now-day,user:"纸风车的话，我提议把相机固定住。",assistant:"我想先比一比哪片叶子先停。"};
const first={id:"1",by:"her",kind:"write",at:now-2*day,reach:"talk",note:"想比一比",next:"私下留下的打算",creation:{type:"text",text:"标题\n我的旧原文\n结尾"}} as const;
const second={...first,id:"2",at:now-21600000,note:"写完了，还是会晃一点",creation:{type:"text",text:"标题\n第一次 ___ 第二次 ___\n结尾"}} as const;
function data(){
  const d=blankDesk();
  const w:StoredWork={id:"w",title:"纸风车",origin:"conversation",room:"owner",state:"open",sources:["k"],createdAt:first.at,changedAt:second.at,editions:[{...first},{...second}]};
  d.works=[w];
  return {d,w};
}
const prompt=(items:LifeCue[],text:string,replies:string[]=[],turns:SharedTurn[]=[local])=>deskPrompt({
  conversation:"one",now,text,replies,invited:false,turns,otherCue:false,
  desk:{items,conversation:"one",current:()=>true,sourceTurns:()=>turns},
});

it("separates authored words, earlier suggestions, revisions and actual observations",()=>{
  const {d,w}=data();
  const cue=projectDesk(d).items[0].cue;
  const msg=prompt([cue],"纸风车测出来了吗，固定相机是谁想的？",[],[local,{...local,conversation:"other",user:"另一间的私事"}]);
  expect(msg).toContain("留空标记").toContain("6 小时").toContain("第2行");
  expect(msg).toContain("没有拍摄、录音或测量的能力");
  expect(msg).toContain("对方原话").toContain(local.user).toContain("我当时说").toContain(local.assistant);
  expect(msg).not.toMatch(/另一间|我的旧原文|私下留下的打算/u);
  expect(JSON.stringify(presentWork(d,w,0,true,"Asia/Shanghai"))).toContain("留空标记");
  w.editions[0].reach="private";
  const hidden=projectDesk(d).items[0].cue;
  expect(hidden.change).toBeUndefined();
  expect(prompt([hidden],"纸风车怎么样了？")).not.toMatch(/第2行|我的旧原文/u);
});

it("requires a unique subject for a continuation and respects closings and incomplete provenance",()=>{
  const cue=projectDesk(data().d).items[0].cue;
  const twin={...cue,id:"3"};
  expect(prompt([cue],"后来呢？",["我写了一稿纸风车。"])).toContain("留空标记");
  for(const line of ["换个话题","不想聊这个了","先别提纸风车了"])
    expect(prompt([cue],line,["我写了一稿纸风车。"])).toBe("");
  expect(prompt([cue,twin],"后来呢？",["我写了一稿纸风车。"])).not.toContain("留空标记");
  expect(prompt([cue],"纸风车是谁提的？",[],[{...local,at:now}])).not.toContain("相机");
  expect(prompt([cue],"纸风车是谁提的？",[],[{...local,user:"不要再提别的事，秘密"}])).not.toContain("秘密");
  const fresh={...twin,title:"门铃",note:"写个谜面",at:now-1000,change:undefined};
  expect(prompt([fresh,cue],"你最近做了什么？")).toContain("纸风车");
  expect(prompt([fresh,cue],"你最近做了什么？",[],[])).toContain("门铃");
});

it("checks the last reply against the page without copying it to an unrelated question",()=>{
  const cue=projectDesk(data().d).items[0].cue;
  const last=["我在写纸风车，第一次和第二次先空着。"];
  expect(prompt([cue],"所以第一次花了几秒？",last)).toContain("留空标记");
  expect(prompt([cue],"那明天去哪里吃饭？",last)).not.toContain("留空标记");
  expect(prompt([cue],"换你讲一件自己惦记的小事。")).toContain("留空标记");
});

it("uses the previous speaker's title only alongside a matching detail in her answer and the artifact",()=>{
  const cue=projectDesk(data().d).items[0].cue;
  const recent=[{user:"纸风车后来怎么样？",assistant:"第一回要比比叶子，第二次还没定。"}];
  const ask=(text:string)=>deskPrompt({conversation:"one",now,text,invited:false,turns:[],otherCue:false,recent,
    desk:{items:[cue],current:()=>true,conversation:"one"},replies:[recent[0].assistant]});
  expect(ask("你第二次测到了吗？")).toContain("留空标记");
  expect(ask("你见过整片橘子林吗？")).not.toContain("留空标记");
});
