import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {createHash,randomBytes} from "node:crypto";
import { createCompanionLifeStore } from "../../src/main/proactive/companion-life";
import { createLiveCaller, readExperimentJson } from "./canon-experience";
import { buildEvaluationPrompt, createEvaluationPromptLoader } from "./companion-multiturn-evaluation";
import { getConversationDatabase } from "../../src/main/storage/conversation-database-client";
import { createCompanionSourceAuthority } from "../../src/main/relationship/companion-source-authority";
import { RelationshipLogStore } from "../../src/main/relationship/relationship-log-core";
import { privateConversationAttention } from "../../src/main/orchestrator/conversation-attention";
import type { ContinuityView } from "../../src/main/relationship/continuity/view";
import type { ChatMessage, ChatRequest } from "../../src/main/orchestrator/vendors/types";
import { continuityOpportunity } from "../../src/main/proactive/continuity-opportunity";
import {buildProactiveMessages,buildProactiveComposeMessages,parseProactiveDecision,parseComposedMessage} from "../../src/main/proactive/proactive-prompt";
import { composeModePrompt } from "../../src/main/orchestrator/mode-prompt-profile-core";
import { DAY, HOUR } from "../../src/main/relationship/continuity/shared";

const conversation="synthetic-private",zone="Asia/Shanghai";
export const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
function check(ok:unknown,label:string):asserts ok {if(!ok) throw Error("FREE_"+label);}
const profiles={
  A:"小橘，成年，做互动设计，爱逛夜市、翻旧书、看公共空间里有趣的东西。喜欢即兴乱想，有时不服气，爱打趣。跟亲近的人说话会有长有短，偶尔只想黏一会儿。",
  B:"小橘，成年，做软件测试，换班有点累。休息时骑单车、收集奇怪的环境声音，喜欢听她讲。表达简短，有自己的想法和坏笑话，平时对肉麻话有点害羞。也有兴致特别好的时候。",
  C:"小橘，成年，刚搬到另一个城市，在社区剧场做道具。喜欢热闹和动手摆弄东西，晚上有时很安静。讲话直，有些小倔，觉得无聊会主动打断或转去别处。",
  D:"小橘，成年，后端开发，爱拼装和看展、偶尔做饭，喜欢跟熟人讨论奇怪的发现，碰到有意思的事会较真。说话简单直接，有时候觉得听对方讲更好玩。常常只回几个字。",
  E:"小橘，成年，书店兼职，正在准备换专业，喜欢做手帐、看悬疑片和打羽毛球。对周围的寻常小事很敏感，有点慢热，表达直白。会懒得打字，也会一聊起来就停不下。",
  G:"小橘，成年，在一个独立杂志社做校对，偶尔管版面。平时骑车、拍点街景、淘旧唱片。说话随性，会有不同意见，也会关心恋人过得怎样，常被一个小细节带跑。和别人有聊不尽的时候，也会话少。",
  H:"小橘，成年，在街边的面馆帮家里做事，喜欢看电影和听人讲奇怪的小事。跟亲近的人说话比较直，有点懒，有时会很认真地听或反驳。有自己的麻烦和兴趣，不一定事事都要说。",
  F:"小橘，成年，在博物馆做公众活动，忙完了喜欢散步、折纸、玩桌游，对不寻常的小东西会有收藏欲。平时话少，熟了爱开小玩笑，心里有自己的决定。",
};
type Profile=keyof typeof profiles;
// Only the passage of time and maximum session lengths are fixed. There
// is no script, per-day agenda, prescribed recap, or question for either side.
const visits=[
  [0,20,6],[1,18,5],[3,22,4],[5,12,5],[9,20,5],[13,15,4],[14,21,6],
  [18,19,4],[23,22,5],[27,10,5],[31,20,5],[35,21,4],[40,17,5],[47,22,5],[54,12,4],[62,20,6],
] as const;
const start=Date.parse("2026-09-04T00:00:00+08:00");
const continued={
  G:{name:"followG",sha:"c5c6c3e0d00357d5937d0ebb3c10775dcd3b64ba14a89377f1ee6b1a2d3be641"},
  H:{name:"followHfinal",sha:"010e6183a948096235634318a8f0ece6797ea017d82978cd86b0f806b5b33cd2"}
};
export const firstShort={G:"f5efdbb8cbca5546f5b320837bfdf0d1c0809bfbcd3df2c19aa06fe8d1b5a4cc",H:"90f5071b0bc52c236a9c0a916642e2e1d00fe19bde7096b8e35c05ab3c190af1"};
export const initialF="749accab87392e8bc0d72cfc17bf04bdd147cd3317d21b0586958f1b533adec5";
export const finalProfiles={G:"49f54e4e7c2ab39683e41090cc0adbb70b426ab50ca93cafaedde47031e634a4",H:"67726398b88cbb33e2cde8f45d1860d600531b632644d59fee11d3db9181b31f"};
const further=[
  [66,19,4],[70,15,4],[74,21,4],[78,18,4],[83,11,4],[86,20,4],[89,16,4],
  [93,21,4],[96,19,4],[102,14,4],[107,22,4],[111,21,4],[116,17,4],[120,20,4],
] as const;
const date=(at:number)=>new Date(at+8*HOUR).toISOString().slice(0,16).replace("T"," ");
const partner="你是小橘，正和恋人昔涟私聊。只写一条此刻真的想发出的中文消息。发给她的文字里不出现角色名标签、旁白、日期或测试说明。每次见面可以从生活中任何小事、一个念头或一句极短的招呼开始。跟着眼下的兴趣和情绪自由聊天，没兴趣就不接，可以拒绝、跑题、改变意见、说几句闲话或随时告别。熟人之间不用交代背景，不必总夸她或总提问。你可以主动想起以前的事，也可以好多天都不想起。旧事按给出的私聊记录理解，不捏造你们聊过的内容、现实见面、她做过的事或发图操作。人物生活均为虚构，不发送联系方式、登录信息、网址或现实姓名。短消息为主，最多100个汉字。";
export interface Turn {day:number;at:number;index:number;user:string;assistant:string;cue:string;verified:number;prompt:string;before?:string;after?:string}
interface Receipt {key:string;hash:string;input:number;output:number;text?:string;failure?:string}
interface Data {recovery?:{source:string;file:string;sha:string;calls:number;turns:number};reused?:{key:string;hash:string;origin:string;dataset:string}[];version:number;signature:string;model:string;profile:Profile;status:string;turns:Turn[];calls:Receipt[];checkpoints:number[];
  contacts:Record<string,unknown>[];checks:Record<string,unknown>[];source:string;createdAt:string;sealed?:string}
export type Print=(s:unknown)=>void;
export type Request=(key:string,body:Omit<ChatRequest,"model">)=>Promise<string>;

export async function openStudyStore(friend=false){
  const parent=fs.realpathSync(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(parent,"cyrene-free-chat-"));
  const database=()=>getConversationDatabase(dir);
  const create=()=>new RelationshipLogStore(path.join(dir,"relationship-log.json"),{sourceAuthority:createCompanionSourceAuthority(dir)});
  let store=create();
  try {
    await store.updatePreferences({relationshipMode:friend?"friend":"partner",affection:!friend,userLabel:"小橘",recordHistory:true,
      conversationContinuity:"conversation",learnConversationStyle:true,learnPrivateExpressions:true,proactiveLifeEnabled:true});
  }catch(e){await cleanup();throw e;}
  async function cleanup(){
    await database().close();
    check(path.dirname(dir)===parent && path.basename(dir).startsWith("cyrene-free-chat-") &&
      !fs.lstatSync(dir).isSymbolicLink() && fs.realpathSync(dir)===dir,"CLEANUP");
    fs.rmSync(dir,{recursive:true,force:true});
  }
  return {
    cleanup,
    get presence() { return createCompanionLifeStore(path.join(dir,"companion-life.json")); },
    get relationship() { return store; },
    async restart(){await database().close();store=create();},
    async view(now:number,contact=false){return store.getContinuity({conversationId:conversation,channel:"desktop",scope:"owner",memory:true,now,localOnly:contact});},
    async add(turn:Turn){
      const {index,user,assistant,at}=turn;
      const userId="user-"+index, id="turn-"+index, reply="answer-"+index;
      await database().call("transcript.append",conversation,{id:userId,turnId:id,kind:"user",revision:1,at,payload:{text:user}});
      await database().call("transcript.append",conversation,{id:reply,kind:"assistant",at:at+1000,payload:{role:"assistant",content:assistant}});
      // The test process is isolated and serial. Restore the wall clock before
      // every model request. Production recordTurn timestamps at acceptance.
      const wall=Date.now;
      try {
        Date.now=()=>at+1000;
        const entry=await store.recordTurn({mode:"chat",channel:"desktop",privateContext:true,speechScope:"owner",conversationId:conversation,
          companionTurnId:id,sourceEventId:reply,userText:user,assistantText:assistant,cyreneFeeling:"平静"});
        check(entry,"STORAGE");
      } finally {Date.now=wall;}
    }
  };
}

function partnerMessages(profile:Profile,at:number,history:Turn[],first:boolean):ChatMessage[]{
  const recent=history.slice(-12);
  const earlier=history.slice(0,-12);
  // Equal-size sample spread across the older archive, independent of content.
  const retained=earlier.length<=10?earlier:Array.from({length:10},(_,i)=>earlier[Math.floor(i*earlier.length/10)]);
  return [{role:"system",content:partner},{role:"user",content:JSON.stringify({
    只有你自己的背景:profiles[profile],本地时间:date(at),现在:first?"刚打开私聊，自己开口。":"接着聊天。",
    实际说过的话的节选:[...retained,...recent].map(t=>[date(t.at),t.user,t.assistant])
  })}];
}
export function studyBuilder(friend=false):typeof buildEvaluationPrompt {
  if(!friend)return buildEvaluationPrompt;
  return options=>buildEvaluationPrompt({...options,
    relationshipContext:"【评测合成关系】你是昔涟，对方与你是朋友，昵称是小橘。当前没有工具。只凭合成对话理解语境，不能声称完成现实操作或已写入长期记忆。"});
}
export function prepareFree(load:(name:string)=>string,text:string,at:number,recent:Turn[],view:ContinuityView,
  build=buildEvaluationPrompt,attention=privateConversationAttention){
  const history:ChatMessage[]=recent.flatMap(t=>[{role:"user" as const,content:t.user},{role:"assistant" as const,content:t.assistant}]);
  history.push({role:"user",content:text});
  const options={view,conversationId:conversation,now:at,memory:true,timeZone:zone};
  const cue=attention({text,messages:history},options);
  const body=build({load,mode:"chat",text,history,day:date(at)+" 北京时间",variant:"production",channel:"desktop",attention:options});
  check(!cue || body.messages.some(m=>typeof m.content==="string" && m.content.includes(cue)),"PROMPT_DISAGREEMENT");
  return {cue,hash:body.promptSha256,messages:body.messages,metadata:body.metadata};
}
export function checkOpportunity(turns:Turn[],now:number,view:ContinuityView) {
  // Match the desktop history projection: 16 individual messages and up to 500 source IDs.
  const ordinary=turns.slice(-8).flatMap(t=>[{role:"user" as const,messageId:"user-"+t.index,at:t.at,content:t.user},
    {role:"model" as const,at:t.at+1000,content:t.assistant,replyComplete:true}]);
  const h={conversationId:conversation,careAllowed:true,ordinary,proactive:[],visibleUserIds:turns.slice(-500).map(t=>"user-"+t.index)};
  const chosen=continuityOpportunity({history:h,now,timeZone:zone,scope:"owner",channel:"desktop",localHour:(new Date(now).getUTCHours()+8)%24,view});
  return {chosen,ordinary};
}
export async function sampleContact(turns:Turn[],now:number,view:ContinuityView,load:(n:string)=>string,request:Request) {
  const {chosen,ordinary}=checkOpportunity(turns,now,view);
  if(!chosen) return {now,candidate:false};
  const {context,opportunity}=chosen;
  const basePersona=composeModePrompt("chat",load);
  const common={localNow:new Date(now),timezone:zone,replyBurden:opportunity.replyBurden};
  const plan=buildProactiveMessages({...common,basePersona,ordinaryHistory:ordinary.slice(-10),proactiveHistory:[],
    sceneId:opportunity.sceneId!,momentContext:context,idleSec:Math.max(0,Math.floor((now-ordinary.at(-1)!.at)/1000)),unansweredCount:0});
  const key="contact/"+now;
  const result=parseProactiveDecision(await request(key+"/plan",{messages:plan,maxTokens:2400,stream:true}));
  const record={now,candidate:true,motive:opportunity.motive,decision:result.kind,context};
  if(result.kind!=="send") return record;
  const compose=buildProactiveComposeMessages({...common,persona:basePersona,history:ordinary.slice(-10),plan:result.text,sourceContext:context,continuity:true});
  const message=parseComposedMessage(await request(key+"/compose",{messages:compose,maxTokens:2000,stream:true}));
  return {...record,compose:message.kind,...(message.kind==="send"?{text:message.text}:{})};
}
export const valid=(s:string,limit:number)=>!!s.trim() && s.length<=limit &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|https?:\/\/|(?:[a-z0-9_+-]{28,})|(?:\d[ -]?){9}|<\|(?:system|user)|(?:sk|pk)-[a-z\d]{12}/iu.test(s);

export function studyConnection(model:string){
  const settings=path.join(process.env.APPDATA??path.join(os.homedir(),".config"),"Cyrene/model-settings.json");
  const profiles=readExperimentJson(settings).modelProfiles as {id:string;model:string;models?:string[];explicitTransport?:string}[];
  const selected=profiles.find(x=>x.explicitTransport==="responses" && (x.models?.includes(model)||x.model===model));
  check(selected,"NO_PROFILE");
  return createLiveCaller(settings,selected.id,100000,4096,model,"codex");
}

export async function runFreeStudy(root:string,args:string[],version:string,print:Print){
  const input=(key:string,otherwise="")=>args.includes(key)?args[args.indexOf(key)+1]:otherwise;
  const live=args.includes("--live");
  const profile=input("--profile","A") as Profile;
  const name=input("--name","preview-"+profile);
  const model=input("--model","gpt-6.1-sol");
  const limit=Number(input("--max-calls","0"));
  const extend=args.includes("--extend");
  const brief=args.includes("--short");
  const follow=args.includes("--follow");
  check(!follow || brief && live,"ARGS");
  const onward=args.includes("--onward");
  check(!onward || brief && extend && !follow,"ARGS");
  const schedule=onward?further.slice(8):brief?further.slice(0,8):extend?further:visits;
  const prologueHash=brief && (profile==="G" || profile==="H")?finalProfiles[profile]:initialF;
  const n=Number(input("--visits",String(schedule.length)));
  check(/^[ABCDEFGH]$/.test(profile) && /^[A-Za-z0-9_-]{1,40}$/.test(name) && /^gpt-[0-9][a-z0-9.-]{0,50}$/.test(model) &&
    (brief?extend && (profile==="G" || profile==="H"):!extend || profile==="F") && Number.isInteger(n) && n>0 && n<=schedule.length &&
    (!live || Number.isInteger(limit) && limit>0 && limit<=260),"ARGS");
  const loader=createEvaluationPromptLoader(root);
  const load=loader.load;
  const build=buildEvaluationPrompt;
  build({load,mode:"chat",text:"早安",history:[{role:"user",content:"早安"}],channel:"desktop",variant:"production"});
  const dir=path.join(root,"artifacts","cyrene-us-20261220");
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,name+".json");
  const separateLife=!brief && profile!=="A" && profile!=="B";
  const selected=schedule.slice(0,n).map(([day,hour,steps])=>[day,hour,["D","F","G","H"].includes(profile)?Math.min(4,steps):steps] as const);
  let prologue:Data|undefined;
  if(extend){
    const bytes=fs.readFileSync(path.join(dir,"free"+profile+".json"));
    check(createHash("sha256").update(bytes).digest("hex")===prologueHash,"SOURCE_MISMATCH");
    prologue=JSON.parse(bytes.toString("utf8")) as Data;
    check(prologue.status==="complete" && prologue.profile===profile && prologue.model===model &&
      digest({...prologue,sealed:undefined})===prologue.sealed && prologue.turns.every((t,i)=>t.verified===i && t.index===i),"PROLOGUE");
  }
  // Matched continuation. Reuse only the exact unchanged prefix, including
  // the incoming message at the fork. After her input changes once, neither
  // actor can take any later text from the earlier branch.
  let continuation:Data|undefined;
  if(onward && prologue && (profile==="G" || profile==="H")){
    const {name,sha}=continued[profile];
    const bytes=fs.readFileSync(path.join(dir,name+".json"));
    check(createHash("sha256").update(bytes).digest("hex")===sha,"BRANCH_MISMATCH");
    continuation=JSON.parse(bytes.toString("utf8")) as Data;
    check(continuation.status==="complete" && continuation.model===model &&
      continuation.profile===profile && continuation.sealed===digest({...continuation,sealed:undefined}) &&
      continuation.turns[0].index===prologue.turns.length && continuation.turns.at(-1)!.day===93,"BRANCH");
  }
  let paired:Data|undefined;
  if(follow && (profile==="G" || profile==="H")) {
    const raw=fs.readFileSync(path.join(dir,"brief"+profile+".json"));
    check(createHash("sha256").update(raw).digest("hex")===firstShort[profile],"SOURCE_MISMATCH");
    paired=JSON.parse(raw.toString("utf8")) as Data;
    check(paired.status==="complete" && paired.model===model && paired.profile===profile &&
      paired.sealed===digest({...paired,sealed:undefined}),"PREFIX");
  }
  let forked=false;
  const caller=live?studyConnection(model):undefined;
  const fixtureOnly=args.includes("--no-contact");
  const signatureFor=(version:string)=>digest({version,model,profile,selected,sources:loader.sources(),fingerprint:caller?.modelFingerprint,live,fixtureOnly,
    ...(prologue && {prologue:prologueHash}),brief,...(paired && {prefix:paired.sealed}),...(continuation && {continuation:continuation.sealed})});
  const signature=signatureFor(version);
  const empty:Data={version:1,signature,model:live?model:"offline",profile,status:"running",turns:[],calls:[],checkpoints:[],checks:[],contacts:[],
    source:version,createdAt:new Date().toISOString(),...(paired && {reused:[]})};
  const resume=args.includes("--resume");
  const carry=input("--carry","");
  const sha=input("--carry-sha","");
  check(!carry || !resume && live && /^[A-Za-z0-9_-]{1,40}$/u.test(carry) && /^[a-f0-9]{64}$/u.test(sha) && carry!==name,"CARRY");
  const data:Data=resume?readExperimentJson(file):empty;
  // The old file stays intact. A new worker may repair an offline
  // assertion, but it must replay every old reply and request byte-for-byte.
  if(carry) {
    const raw=fs.readFileSync(path.join(dir,carry+".json"));
    check(createHash("sha256").update(raw).digest("hex")===sha,"SOURCE_MISMATCH");
    const previous=JSON.parse(raw.toString("utf8")) as Data;
    check(previous.status==="interrupted" && !previous.recovery && previous.model===model &&
      previous.profile===profile && previous.sealed===digest({...previous,sealed:undefined}) &&
      previous.signature===signatureFor(previous.source) && previous.calls.every(r=>!!r.text) &&
      new Set(previous.calls.map(r=>r.key)).size===previous.calls.length,"CARRY");
    data.recovery={source:previous.source,file:carry,sha,calls:previous.calls.length,turns:previous.turns.length};
    data.turns=previous.turns;
    data.calls=previous.calls;
    data.reused=previous.reused;
    data.checkpoints=previous.checkpoints;
    data.contacts=previous.contacts;
  }
  const carried=new Set(data.calls.slice(0,data.recovery?.calls??0).map(c=>c.key).filter(k=>!k.startsWith("contact/")));
  function seal(){return digest({...data,sealed:undefined});}
  check(!resume || data.signature===signature && data.sealed===seal(),"RESUME_MISMATCH");
  data.status="running";
  check(resume || !fs.existsSync(file),"EXISTS");
  const save=()=>{
    data.sealed=seal();
    const tmp=file+"."+randomBytes(6).toString("hex")+".tmp";
    fs.writeFileSync(tmp,JSON.stringify(data,null,2),{flag:"wx"});
    fs.renameSync(tmp,file);
  };
  const request:Request=async(key,body)=>{
    const hash=digest(body);
    if(paired && !forked && /\/(?:partner|cyrene)$/u.test(key)) {
      const original=paired.calls.find(c=>c.key===key && c.text);
      if(original?.text && original.hash===hash) {
        const existing=data.reused!.find(c=>c.key===key);
        if(existing)check(existing.hash===hash && existing.dataset==="brief"+profile,"PREFIX");
        else data.reused!.push({key,hash,origin:key,dataset:"brief"+profile});
        return original.text;
      }
      check(!!original && key.endsWith("/cyrene"),"PREFIX_MISMATCH");
      forked=true;
    }
    const previous=data.calls.find(r=>r.key===key && r.text);
    if(previous?.text) {check(previous.hash===hash,"REPLAY");carried.delete(key);return previous.text;}
    check(!carried.size,"REPLAY_INCOMPLETE");
    for(let attempt=0;attempt<3;attempt++){
      check(!live || data.calls.length<limit,"BUDGET");
      const receipt:Receipt={key,hash,input:0,output:0};
      data.calls.push(receipt);
      save();
      if(!caller){
        const txt=key.endsWith("partner")?"在忙什么呀？":key.endsWith("plan")?'{"decision":"drop"}':"嗯，我想学做陶杯。";
        receipt.text=txt;return txt;
      }
      try {
        const answer=await caller.call({...body,model,stream:true});
        receipt.input=answer.usage?.input??0;
        receipt.output=answer.usage?.output??0;
        const text=answer.text.trim();
        if(!valid(text,key.endsWith("partner")?200:1600)) throw Error("FREE_INVALID");
        receipt.text=text;
        save();
        return text;
      }catch(e){
        const issue=caller.failure() as {category?:string;httpStatus?:number}|undefined;
        receipt.failure=e instanceof Error && e.message==="FREE_INVALID"?"INVALID_TEXT":
          String(issue?.httpStatus??"")+"_"+String(issue?.category??"FAILED").replace(/[^A-Z_]/gu,"").slice(0,40);
        save();print({key,attempt,failure:receipt.failure});
        if(attempt>=2 || [401,402,403].includes(issue?.httpStatus??0)) throw Error("FREE_PROVIDER");
        await new Promise(r=>setTimeout(r,(attempt+1)*4000));
      }
    }
    throw Error("FREE_PROVIDER");
  };

  const archive=await openStudyStore();
  const turns:Turn[]=[...(prologue?.turns??[]),...(continuation?.turns??[])];
  const offset=turns.length;
  // The active conversation can hold longer pieces. The relationship
  // view admits only complete pairs up to 500 characters per side.
  const eligible=(at:number)=>turns.slice(-500).filter(t=>t.at+1000>=at-90*DAY && t.at+1000<=at &&
    t.user.length<=500 && t.assistant.length<=500).length;
  try{
    // Rebuild only the completed synthetic exchanges. New answers never see
    // the prologue in the visible window or in an auxiliary summary.
    if(continuation) {
      let start=0;
      // Compare every previous input under the final program. The prior
      // response always remains in the history, including long creative work.
      for(let i=0;i<offset;i++){
        const t=turns[i];
        if(i && t.day!==turns[i-1].day) {await archive.restart();start=i;}
        const v=await archive.view(t.at);
        check(v.current?.() && v.turns.length===t.verified && t.index===i,"SOURCE_COUNT");
        const body=prepareFree(load,t.user,t.at,turns.slice(start,i),v,build);
        const observation={index:i,hash:body.hash,equal:body.hash===t.prompt};
        if(i<data.checks.length)check(digest(data.checks[i])===digest(observation),"PREFIX_CHANGED");
        else data.checks.push(observation);
        await archive.add(t);
      }
      print({verified:offset,changed:data.checks.filter(c=>!c.equal).length});
    }else{
      for(const turn of turns)await archive.add(turn);
    }
    for(const [day,hour,steps] of selected) {
      const now=start+day*DAY+hour*HOUR;
      if(turns.length) await archive.restart();
      const since=turns.length;
      // The partner has fresh experiences outside the chat. Generate the
      // material privately, without revealing Cyrene, the transcript or the rubric.
      const life=separateLife ? await request(day+"/life",{maxTokens:1200,stream:true,messages:[
        {role:"system",content:"为一个虚构成年人写一条今天普通生活里的片段，不超过60字。不写爱情、网聊、对话或建议，不含联系方式、真实姓名和网址。今天可以很无聊，不必有寓意。"},
        {role:"user",content:JSON.stringify({人:profiles[profile],本地时间:date(now),
          过去几次的生活片段:[...(prologue?.calls??[]),...data.calls].filter(c=>c.key.endsWith("/life") &&
            Number(c.key.split("/")[0])<day && c.text).slice(-4).map(c=>c.text)})},
      ]}):"";
      if(!fixtureOnly && since>0 && !data.contacts.some(s=>s.now===now-2*HOUR)) {
        const at=now-2*HOUR;
        data.contacts.push(await sampleContact(turns,at,await archive.view(at,true),load,request));save();
      }
      for(let i=0;i<steps;i++) {
        const at=now+i*120000,index=turns.length;
        const key=day+"/"+i;
        const input=partnerMessages(profile,at,turns,i===0);
        if(life){
          input[0].content+="\n你有自己的生活和说话习惯。你不是昔涟，不模仿她的语气、音符或排比。说口头会说的话，不写动作旁白。不要把前几天的最后半句话当作她刚说的。自己决定要不要分享今天的事，想聊什么取决于你。两人都可以有自己的话题。";
          input[1].content=JSON.stringify({...JSON.parse(input[1].content as string),今天你的日常背景:life,
            今天已经聊过的轮数:i});
          if(["E","F","G","H"].includes(profile)) {
            input[0].content+="\n用手机发消息，通常一句或几个字，最多45字。说自己的事时始终用第一人称，不代写对面的话。想开口就开口，没话说时可以简短回应、换个方向或者先走。";
          }
        }
        if(brief){
          // Supply neither a daily scene nor a line of dialogue. Reducing
          // the actor's verbosity is the only intervention in this arm.
          input[0].content+="\n这是手机上的短聊。现在懒得打字，消息通常只有几个字，偶尔十来个字，一条不超过16个汉字。别交代一整天的经过，别写旁白和音符。你有自己的心思，可以只打个招呼、说半句话或听她说。旧消息隔了几天，不是刚刚说的。谁先起话题、想不想接都由你。";
        }
        const user=await request(key+"/partner",{messages:input,maxTokens:1600,stream:true});
        const view=await archive.view(at);
        check(view.enabled && view.spontaneous && view.habits && view.current?.(),"INACTIVE");
        check(view.turns.length===eligible(at),"SOURCE_COUNT");
        const prepared=prepareFree(load,user,at,turns.slice(since),view,build);
        const assistant=await request(key+"/cyrene",{messages:prepared.messages,promptLayers:prepared.metadata,maxTokens:2700,stream:true});
        const turn={day,at,index,user,assistant,cue:prepared.cue,verified:view.turns.length,prompt:prepared.hash};
        if(index-offset<data.turns.length) check(digest(turn)===digest(data.turns[index-offset]),"ANSWER_CHANGED");
        else data.turns.push(turn);
        turns.push(turn);
        await archive.add(turn);
        save();
        if(i>=1 && /晚安|下次聊|先去忙|回头聊|拜拜|我先走了|我去睡了|我睡了|不聊了|先聊到这/u.test(user)) break;
      }
      const count=(await archive.view(now+HOUR)).turns.length;
      check(count===eligible(now+HOUR) && count>0,"NO_PAIRS");
      if(!data.checkpoints.includes(day)) data.checkpoints.push(day);
      print({profile,day,turns:turns.length,verified:count,calls:data.calls.length,
        cues:turns.slice(since).map(t=>t.cue.match(/^【([^】]{1,14})】/u)?.[1]??"-")});
      save();
    }
    check(!carried.size,"REPLAY_INCOMPLETE");
    data.status="complete";save();
    return {status:data.status,file:name+".json",turns:data.turns.length,previous:offset,calls:data.calls.length,days:data.checkpoints,
      contacts:data.contacts.filter(c=>c.candidate).length};
  }catch(e){data.status="interrupted";save();throw e;}
  finally{await archive.cleanup();}
}
