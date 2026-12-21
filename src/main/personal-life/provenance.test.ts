import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { createCompanionSourceAuthority } from "../relationship/companion-source-authority";
import { RelationshipLogStore } from "../relationship/relationship-log-core";
import { PersonalLife } from "./service";
import { DAY,HOUR } from "../relationship/continuity/shared";
import { continuityOpportunity } from "../proactive/continuity-opportunity";
import { memorySourceKey } from "../memory/memory-source-policy";
import { DatabaseSync } from "node:sqlite";

let root:string;
const userText="我想给窗子留一小块空白。";
const assistantText="我想试试在那一角画上露珠。";
const original="灯塔的窗沿";
const db=()=>getConversationDatabase(root);

beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-source-"));});
afterEach(async()=>{
  vi.restoreAllMocks();
  await db().close();
  if(path.dirname(root)!==os.tmpdir() || !path.basename(root).startsWith("cyrene-source-") || fs.lstatSync(root).isSymbolicLink())throw Error();
  fs.rmSync(root,{recursive:true,force:true});
});

it.each(["old","declined","not-allowed","space"] as const)("verifies old contact permissions without importing earlier conversations (%s)",async kind=>{
  let now=Date.parse("2026-01-01T12:00:00+08:00");
  vi.spyOn(Date,"now").mockImplementation(()=>now);
  const authority=createCompanionSourceAuthority(root);
  const rel=new RelationshipLogStore(path.join(root,"relationship.json"),{sourceAuthority:authority});
  await rel.updatePreferences({innerLifeEnabled:true,recordHistory:true,conversationContinuity:"conversation",relationshipMode:"friend",
    proactiveLifeEnabled:kind!=="not-allowed"});
  const service=new PersonalLife(rel.lifeStore,{
    runtime:()=>({now,timeZone:"Asia/Shanghai",...rel.lifePresence(),memory:true,
      busy:false,idleMs:HOUR,locked:false,battery:false,model:"test",epoch:"one"}),
    soul:()=>"test",evidence:(d,t)=>rel.lifeEvidence(d,t),
    generate:async()=>JSON.stringify({action:"write",title:"回到桥头",text:"第一根柱子朝东。",note:"让柱子挡住半块月亮",reach:"offer"}),
  });
  await service.command({revision:0,type:"configure",patch:{enabled:true,includeConversations:false}});
  async function add(i:number,text:string){
    await db().call("transcript.append","thread",{id:"u"+i,turnId:"t"+i,kind:"user",revision:1,at:now,payload:{text}});
    await db().call("transcript.append","thread",{id:"a"+i,kind:"assistant",at:now+500,payload:{role:"assistant",content:assistantText}});
    await rel.recordTurn({mode:"chat",channel:"desktop",conversationId:"thread",speechScope:"owner",privateContext:true,
      companionTurnId:"t"+i,sourceEventId:"a"+i,userText:text,assistantText,cyreneFeeling:"平静"});
  }
  await add(1,kind==="declined"?"以后不要再打扰我了。":kind==="space"?"今天让我一个人吧。":userText);
  now+=114*DAY;
  await rel.updatePreferences({proactiveLifeEnabled:true});
  const question="刚找到一支很顺手的铅笔。";
  await add(2,question);
  const history={conversationId:"thread",careAllowed:true,visibleUserIds:["u1","u2"],ordinary:[
    {role:"user" as const,messageId:"u2",content:question,at:now},
    {role:"model" as const,content:assistantText,at:now+500,replyComplete:true},
  ],proactive:[]};
  now+=HOUR;
  const action=await service.command({type:"step",revision:rel.lifeStore.read().revision});
  expect(action.outcome).toBe("saved");
  now+=2*HOUR;
  const get=async(ids:string[]=history.visibleUserIds)=>{
    const view=await rel.getContinuity({conversationId:"thread",channel:"desktop",scope:"owner",now,memory:true,localOnly:true});
    expect(view.turns.map(t=>t.user)).toEqual([question]);
    expect(JSON.stringify(view)).not.toContain(userText);
    return continuityOpportunity({view,now,channel:"desktop",scope:"owner",localHour:15,timeZone:"Asia/Shanghai",
      history:{...history,visibleUserIds:ids}});
  };
  expect((await get(["u2"]))?.context).toContain("第一根柱子");
  if(kind!=="old"){
    expect(await get()).toBeUndefined();
    return;
  }
  const spy=vi.spyOn(authority,"checkLifeSources");
  expect((await get())?.context).toContain("第一根柱子");
  expect(spy).toHaveBeenCalled();
  expect(JSON.stringify(spy.mock.calls)).not.toContain(userText);
  expect(await get(["missing","u1","u2"])).toBeUndefined();
  spy.mockRejectedValueOnce(new Error("unavailable"));
  expect(await get()).toBeUndefined();
  expect((await get())?.context).toContain("第一根柱子");
  await db().call("transcript.append","thread",{id:"replacement",kind:"turn_rewind",turnId:"t1",revision:2,
    at:now,payload:{anchorUserTurnId:"t1",disposition:"replace_user",reason:"edit",replacementUser:{text:"重来一次"}}});
  const changed=await rel.getContinuity({conversationId:"thread",channel:"desktop",scope:"owner",now,memory:true,localOnly:true});
  expect(continuityOpportunity({view:changed,now,channel:"desktop",scope:"owner",localHour:15,timeZone:"Asia/Shanghai",history})).toBeUndefined();
});

async function pair(){
  let at=Date.parse("2026-01-01T12:00:00+08:00");
  const file=path.join(root,"relationship.json");
  const authority=createCompanionSourceAuthority(root);
  const open=()=>new RelationshipLogStore(file,{sourceAuthority:authority});
  vi.spyOn(Date,"now").mockImplementation(()=>at);
  let rel=open();
  await rel.updatePreferences({innerLifeEnabled:true,recordHistory:true,conversationContinuity:"conversation",relationshipMode:"friend"});
  const calls:string[]=[];
  const make=()=>new PersonalLife(rel.lifeStore,{
    runtime:()=>({now:at,timeZone:"Asia/Shanghai",...rel.lifePresence(),memory:true,
      busy:false,idleMs:HOUR,locked:false,battery:false,model:"test",epoch:"one"}),
    soul:()=>"test",evidence:(d,t)=>rel.lifeEvidence(d,t),
    generate:async messages=>{
      calls.push(String(messages.at(-1)?.content));
      return calls.length===1?JSON.stringify({action:"write",title:original,text:"一角是湿的",note:"让海水留在外面",reach:"talk"}):
        JSON.stringify({action:"revisit",work:1,note:"这里有一小块还没晾干",reach:"talk"});
    },
  });
  let service=make();
  const configure=await service.command({revision:0,type:"configure",patch:{enabled:true,includeConversations:true}});
  expect(configure.error).toBeUndefined();
  at+=HOUR;
  await db().call("transcript.append","thread",{id:"u1",turnId:"t1",kind:"user",revision:1,at,payload:{text:userText}});
  await db().call("transcript.append","thread",{id:"a1",kind:"assistant",at:at+500,payload:{role:"assistant",content:assistantText}});
  await rel.recordTurn({mode:"chat",channel:"desktop",conversationId:"thread",speechScope:"owner",privateContext:true,
    companionTurnId:"t1",sourceEventId:"a1",userText,assistantText,cyreneFeeling:"平静"});
  at+=HOUR;
  expect((await service.command({type:"step",revision:rel.lifeStore.read().revision})).outcome).toBe("saved");
  const d=rel.lifeStore.read(),ref=d.references![0];
  expect(calls[0]).toContain(userText);
  expect(JSON.stringify(d)).not.toContain(assistantText);
  expect(JSON.stringify(d)).not.toContain(userText);
  expect(ref).toMatchObject({conversationId:"thread",userTurnId:"t1",userEntryId:"u1",assistantEntryId:"a1"});
  const view=(conversationId="thread")=>rel.getContinuity({conversationId,channel:"desktop",scope:"owner",now:at,memory:true});
  const restart=async(days:number)=>{
    service.stop();await db().close();
    at+=days*DAY;rel=open();service=make();
  };
  return {get rel(){return rel;},get service(){return service;},file,authority,calls,view,restart,ref,work:d.works[0]};
}
it("preserves the actual work after a year without bringing a single expired utterance back",async()=>{
  const s=await pair();
  await s.restart(365);
  const current=await s.view();
  expect(current.turns).toEqual([]);
  expect(current.desk?.items[0].title).toBe(original);
  expect((await s.view("elsewhere")).desk?.items).toEqual([]);
  expect((await s.service.view(true)).works).toHaveLength(1);
  const visit=await s.service.command({type:"step",revision:s.rel.lifeStore.read().revision,
    invitation:{workId:s.work.id,editionId:s.work.editions[0].id}});
  expect(visit.outcome).toBe("saved");
  expect(s.calls.at(-1)).toContain(original);
  expect(s.calls.at(-1)).not.toContain(userText);
  expect(s.calls.at(-1)).not.toContain(assistantText);
  expect((await s.service.view(true)).works![0].editions).toHaveLength(2);
  expect(await s.authority.checkLifeSources!([s.ref,{...s.ref,key:"0".repeat(64)},{...s.ref,userRevision:2},
    {...s.ref,assistantEntryId:"a2"},{...s.ref,conversationId:"wrong"}])).toEqual([true,false,false,false,false]);
});

it.each(["replacement","forget","truncation","history","switch"] as const)("does not turn a digest into irrevocable consent (%s)",async action=>{
  const s=await pair();
  await s.restart(139);
  if(action==="replacement")await db().call("transcript.append","thread",{id:"replacement",kind:"turn_rewind",turnId:"t1",revision:2,
    at:Date.now(),payload:{anchorUserTurnId:"t1",disposition:"replace_user",reason:"edit",replacementUser:{text:"重来一次"}}});
  if(action==="forget")fs.writeFileSync(path.join(root,"memory.json"),JSON.stringify({forgetting:{sourceKeys:[
    memorySourceKey({conversationId:"thread",messageId:"a1"})]}}));
  if(action==="truncation"){
    // Simulate loss of a place in the short log before the transcript is rewound.
    const database=new DatabaseSync(s.file.replace(/json$/, "sqlite"));
    try{database.exec("UPDATE companion_state SET body=json_set(body,'$.entries',json('[]'))");}finally{database.close();}
    expect((await s.view()).desk?.items).toHaveLength(1);
    s.rel.retainCompanionFeedbackTurns("thread",new Set());
  }
  if(action==="history")await s.rel.forgetConversation("thread");
  if(action==="switch")await s.service.command({type:"configure",revision:s.rel.lifeStore.read().revision,
    patch:{includeConversations:false}});
  expect((await s.view()).desk?.items).toHaveLength(0);
  expect((await s.service.view(true)).works).toHaveLength(0);
  expect(s.rel.lifeStore.read().references).toBeUndefined();
});
it("hides the older branch on an unavailable authority and recovers on the next verified read",async()=>{
  const s=await pair();await s.restart(91);
  const verify=vi.spyOn(s.authority,"checkLifeSources");
  verify.mockRejectedValueOnce(Error()).mockResolvedValueOnce([]);
  expect((await s.service.view(true)).works).toHaveLength(0);
  expect((await s.view()).desk?.items).toHaveLength(0);
  expect(s.rel.lifeStore.read().works).toHaveLength(1);
  expect((await s.service.view(true)).works![0].title).toBe(original);
});
