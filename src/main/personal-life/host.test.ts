import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IPC } from "../../shared/ipc-channels";
import type { IpcScope } from "../application/ipc-scope";
import type { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { setMemoryMode } from "../memory/memory-mode";
import { RelationshipLogStore } from "../relationship/relationship-log-core";
import type { GeneralSettings } from "../settings/general-settings";
import type { SavedModelProfile } from "../settings/model-catalog";
import type { LifeDeskCommand, LifeDeskResult, LifeDeskView } from "../../shared/personal-life";

const host=vi.hoisted(()=>({
  profiles:[] as SavedModelProfile[],
  userData:"",model:"test-profile", owner:null as unknown as RelationshipLogStore,
  generate:vi.fn(), send:vi.fn(), usage:vi.fn(), request:vi.fn(),
  power:null as unknown as EventEmitter & {getSystemIdleTime:()=>number;isOnBatteryPower:()=>boolean},
}));
vi.mock("electron",()=>({app:{getPath:()=>host.userData,getAppPath:()=>process.cwd()},get powerMonitor(){return host.power;}}));
vi.mock("../chats/chats-store",()=>({listSessions:async()=>[],getSessionRecord:async()=>null,getOrCreateSessionByPurpose:async()=>({id:"unused"})}));
vi.mock("../chats/chats-ipc",()=>({broadcastChatsChanged:vi.fn()}));
vi.mock("../channels/init",()=>({setChannelsConversationLifecycle:vi.fn()}));
vi.mock("../channels/manager",()=>({channelManager:{}}));
vi.mock("../channels/proactive-delivery",()=>({getProactiveChannelAvailability:()=>({available:false}),sendProactiveChannelMessage:host.send}));
vi.mock("../orchestrator",()=>({buildAlwaysOnContext:async()=>"",buildMemoryInjection:async()=>""}));
vi.mock("../prompts/prompt-loader",()=>({loadPromptFile:(name:string)=>"fixture "+name}));
vi.mock("../settings/model-settings",async original=>({
  ...await original<typeof import("../settings/model-settings")>(),
  loadModelSettings:()=>({model:host.model,provider:"OpenAI",baseUrl:"https://example.test/v1",apiKey:"fixture",
    contextWindowTokens:1000000,explicitTransport:"responses",responsesClient:{mode:"codex",version:"0.177.4"},
    imageGeneration:{apiKey:"image-only"},memoryMode:"vector",modelProfiles:host.profiles}),
}));
vi.mock("../settings-store",()=>({loadUserProfile:()=>({timezone:"Asia/Shanghai"})}));
vi.mock("../token-usage-store",()=>({recordUsage:host.usage,recordRequest:host.request}));
vi.mock("../relationship/relationship-log",()=>({getRelationshipStore:()=>host.owner,
  buildRelationshipContext:async()=>"",recordCompanionEvent:vi.fn()}));
vi.mock("./model",()=>({runLifeModel:host.generate}));

import { createProactiveLifecycle, type ProactiveLifecycle } from "../proactive/proactive-lifecycle";
import { registerCompanionIpc } from "../persona/companion-ipc";

let lifecycle:ProactiveLifecycle;
let get:(event:unknown,open?:unknown)=>Promise<LifeDeskView>;
let change:(event:unknown,cmd:LifeDeskCommand)=>Promise<LifeDeskResult>;
const next=()=>change(null,{type:"step",revision:host.owner.lifeStore.read().revision});
const result=JSON.stringify({action:"write",title:"影子",text:"影子把人留在人行道上",note:"调换了主语",reach:"offer"});

beforeEach(async()=>{
  vi.clearAllMocks();vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-04-18T13:00:00+08:00"));
  host.userData=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-personal-"));
  host.power=Object.assign(new EventEmitter(),{getSystemIdleTime:()=>3600,isOnBatteryPower:()=>false});
  host.model="test-profile";
  host.profiles=[];
  host.owner=new RelationshipLogStore(path.join(host.userData,"relationship.json"));
  await host.owner.updatePreferences({innerLifeEnabled:true,proactiveLifeEnabled:false,relationshipMode:"friend",
    paused:false,recordHistory:true,conversationContinuity:"conversation"});
  host.generate.mockImplementation(async(config,_messages,_signal,used)=>{
    used(config.model,{input:124,output:37,cachedInput:12});
    return result;
  });
  lifecycle=createProactiveLifecycle({loadGeneralSettings:()=>({proactiveChatMode:"off",proactiveDeliveryTarget:"local"} as GeneralSettings),
    conversationJournal:{} as ConversationJournalService});
  lifecycle.initializeProactiveChatService();
  lifecycle.startWorld();
  const handlers=new Map();
  registerCompanionIpc({handle:(channel:string,fn:unknown)=>handlers.set(channel,fn)} as unknown as IpcScope,host.owner,lifecycle);
  get=handlers.get(IPC.COMPANION_LIFE_GET);change=handlers.get(IPC.COMPANION_LIFE_CHANGE);
  const ready=await change(null,{type:"configure",patch:{enabled:true,automatic:true},revision:0});
  expect(ready.error).toBeUndefined();
});
afterEach(()=>{
  lifecycle?.stopWorld();
  lifecycle?.stopProactiveTrigger();
  setMemoryMode("vector");
  vi.useRealTimers();
  if(host.userData && path.dirname(host.userData)===os.tmpdir() && path.basename(host.userData).startsWith("cyrene-personal-"))
    fs.rmSync(host.userData,{recursive:true,force:true});
});

it("runs with chat delivery off, counts text usage, and returns drafts only on an explicit open",async()=>{
  expect((await next()).outcome).toBe("saved");
  const [text,messages]=host.generate.mock.calls[0];
  expect(text).toMatchObject({model:"test-profile",apiKey:"fixture",explicitTransport:"responses",
    responsesClient:{mode:"codex",version:"0.177.4"},contextWindowTokens:1000000});
  expect(JSON.stringify(text)).not.toContain("image-only");
  expect(messages[0].content).toContain("fixture soul.md");
  const scene=JSON.parse(messages[1].content);
  if(scene.此刻可以)expect(scene).toMatchObject({精力:expect.any(Number),好奇:expect.any(Number),相处方式:"朋友"});
  else expect(scene).toEqual({});
  expect(host.request).toHaveBeenCalledWith("test-profile");
  expect(host.usage).toHaveBeenCalledWith(124,37,1,12,"test-profile",undefined);
  for(const open of [undefined,"true",1,{open:true},false])expect((await get(null,open)).works).toBeUndefined();
  expect((await get(null,true)).works?.[0]?.title).toBe("影子");
  expect(host.send).not.toHaveBeenCalled();
});

it("自动独处只用指定的文字模型，改聊天默认不影响独处，移除该模型后保留原稿和次数",async()=>{
  const selected={profileId:"quiet",modelId:"mini"};
  host.profiles=[
    {id:"chat",provider:"OpenAI",model:"large",apiKey:"chat-key",baseUrl:"https://chat.example/v1"},
    {id:"quiet",provider:"custom",model:"normal",models:["normal","mini"],explicitTransport:"responses",
      multimodal:false,apiKey:"desk-key",baseUrl:"https://quiet.example/v1"},
  ];
  const configured=await change(null,{type:"configure",patch:{modelSelection:selected},revision:(await get(null)).revision});
  expect(configured.view.model).toBe("mini");
  expect(JSON.stringify(configured)).not.toMatch(/chat-key|desk-key|quiet\.example/);
  host.profiles[0].model="large-v2";
  vi.setSystemTime(Date.now()+301000);
  expect((await lifecycle.personalLife!.tick())?.outcome).toBe("saved");
  const [config,messages]=host.generate.mock.calls[0];
  expect(config).toMatchObject({model:"mini",apiKey:"desk-key",baseUrl:"https://quiet.example/v1",explicitTransport:"responses"});
  expect(JSON.stringify([config,messages])).not.toMatch(/chat-key|image-only|large-v2|modelSelection/);
  expect(host.usage).toHaveBeenCalledWith(124,37,1,12,"mini",undefined);
  host.profiles[1].models=["normal"];
  vi.setSystemTime(Date.now()+121*60000);
  expect(await lifecycle.personalLife!.tick()).toMatchObject({error:"no_model",view:{today:1,workCount:1}});
  expect((await next()).error).toBe("no_model");
  expect(host.generate).toHaveBeenCalledTimes(1);
});

it("does not return the notebook contents or accept additions while the host is locked",async()=>{
  await next();
  const visible=await get(null,true);
  expect(visible.works?.[0].title).toBe("影子");
  host.power.emit("lock-screen");
  const locked=await get(null,true);
  expect(locked.blocked).toBe("locked");
  expect(locked.works).toBeUndefined();
  expect((await change(null,{revision:locked.revision,type:"add_reading",title:"门牌",text:"锁屏时不能加"})).error).toBe("locked");
  host.power.emit("unlock-screen");
  expect((await get(null,true)).works).toEqual(visible.works);
});

it.each(["lock-screen","suspend","on-battery","foreground","memory","shutdown"])("interrupts an actual in-flight host request on %s",async reason=>{
  let start!:(signal:AbortSignal)=>void;
  const started=new Promise<AbortSignal>(resolve=>{start=resolve;});
  host.generate.mockImplementationOnce((_c,_m,signal)=>new Promise(()=>start(signal)));
  const pending=next();
  const signal=await started;
  if(reason==="foreground")lifecycle.proactiveConversationLifecycle.onConversationStarted();
  else if(reason==="memory")setMemoryMode("off");
  else if(reason==="shutdown")lifecycle.stopWorld();
  else host.power.emit(reason);
  expect(signal.aborted).toBe(true);
  expect((await pending).outcome).toBe("interrupted");
  expect(host.owner.lifeStore.read().works).toEqual([]);
  expect(host.owner.lifeStore.read().attempts).toHaveLength(1);
  expect(host.send).not.toHaveBeenCalled();
});

it("waits for an unlocked idle interval and yields when power or conversation state changes",async()=>{
  const desk=lifecycle.personalLife!;
  expect(await desk.tick()).toBeUndefined();
  host.power.emit("lock-screen");
  vi.setSystemTime(Date.now()+360000);
  expect(await desk.tick()).toBeUndefined();
  host.power.emit("unlock-screen");
  vi.setSystemTime(Date.now()+360000);
  host.power.isOnBatteryPower=()=>true;
  expect((await desk.tick())?.error).toBe("battery");
  host.power.isOnBatteryPower=()=>false;
  host.power.getSystemIdleTime=()=>28;
  expect((await desk.tick())?.error).toBe("waiting");
  lifecycle.proactiveConversationLifecycle.onConversationStarted();
  expect((await next()).error).toBe("busy");
  lifecycle.proactiveConversationLifecycle.onConversationEnded();
  lifecycle.proactiveConversationLifecycle.onUserMessage();
  host.power.getSystemIdleTime=()=>500;
  expect(await desk.tick()).toBeUndefined();
  vi.setSystemTime(Date.now()+301000);
  expect((await desk.tick())?.outcome).toBe("saved");
  expect(host.generate).toHaveBeenCalledTimes(1);
});

it("discards an otherwise valid generation if the owner has switched models",async()=>{
  host.generate.mockImplementationOnce(async()=>{host.model="other";return result;});
  expect((await next()).outcome).toBe("interrupted");
  expect(host.owner.lifeStore.read().works).toEqual([]);
});
