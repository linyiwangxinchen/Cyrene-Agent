import path from "node:path";
import fs from "node:fs";
import { checked, transport, type Call } from "./cyrene-life-transport";
import { replayPrefix, type Branch } from "./cyrene-life-branch";
import { PersonalLife } from "../../src/main/personal-life/service";
import { RECONSIDER_FORM } from "../../src/main/personal-life/activity";
import { inspect } from "../../src/main/personal-life/policy";
import { prepareFree, openStudyStore, studyBuilder, digest, sampleContact, type Turn, type Print } from "./cyrene-free";
import { DAY, HOUR } from "../../src/main/relationship/continuity/shared";
import { createEvaluationPromptLoader } from "./companion-multiturn-evaluation";
import type { ChatMessage } from "../../src/main/orchestrator/vendors/types";
import { DESK_CUE, overlapsPage } from "../../src/main/personal-life/chat";
import type { DeskData, StoredWork } from "../../src/main/personal-life/store";
import type { LifeEdition } from "../../src/shared/personal-life";

const people={
  A:"你成年，在老城区一家小印厂做排班。刚学会游泳，脾气直，上午话少，有时兴奋得按不住话，偶尔不同意对方的看法。生活可以发生新的事。",
  B:"你成年，日常工作是在不同的体育馆做现场保障。和熟人发手机消息很省字，通常三五个字，习惯把半句话递过去等对方接。有自己的小脾气。",
  C:"你成年，刚开始独自在新城市生活，在一间便利店上晚班。喜欢逛菜场，偶尔去看戏，不太喜欢被追问。白天常会随手打开聊天框待一会儿。好奇时很较真。",
  D:"你成年，做软件测试，忙起来很长时间不看消息，常常来开个玩笑就走。喜欢安静，有时很想和熟人好好聊一会儿。熟人间说话简短随意。",
};
type Person=keyof typeof people;
const date=(t:number)=>new Date(t+8*HOUR).toISOString().slice(0,16).replace("T"," ");
const partner=[
  "你是小橘，正在和恋人昔涟私聊。只写你此刻要发出的一条中文短消息。你是独立的一个人，没义务迎合对方。按此刻的心情自由开口、接话、换话题、拒绝或道别。隔了许多天的信息与刚刚收到的信息不同。",
  "说话口语化，通常一句或半句，长短随意。不写旁白、名字标签、日期、解释、音符、提示说明。不代写对面的话。不要杜撰你们聊过的内容或她做过的事。人物均为虚构，不写真实姓名、网址、联系方式或登录信息。最多90字。",
].join("\n");

const silent="〔停〕";
function partnerChat(person:Person,at:number,history:Turn[],fresh:boolean,optional=false,friend=false):ChatMessage[] {
  const older=history.slice(0,-12);
  const retained=older.length<=8?older:Array.from({length:8},(_,i)=>older[Math.floor(i*older.length/8)]);
  const decide=optional?"\n这一次发不发由你自己决定。想说话，直接写你打算发的那一句。也可以放下手机，不发消息，并且无需先告别。这时只输出 "+silent+"，对方什么都看不到。":"";
  return [{role:"system",content:(friend?partner.replace("恋人昔涟","朋友昔涟"):partner)+decide},{role:"user",content:JSON.stringify({
    只有你自己的背景:people[person],本地时间:date(at),此刻:optional?(fresh?"刚拿起手机":"刚读到最新那句"):fresh?"刚打开聊天窗口":"接着聊",
    实际说过的话:[...retained,...history.slice(-12)].map(t=>[date(t.at),t.user,t.assistant]),
  })}];
}

function calendar(days:number,seed:number){
  let value=seed>>>0;
  const number=(n:number)=>{value=(Math.imul(value,1664525)+1013904223)>>>0;return value%n;};
  let next=1;
  return Array.from({length:days},(_,i)=>{
    const day=i+1, visit=next===day || day===days;
    if(visit)next+=1+number(5);
    // No visits or backfill during two simulated shutdowns.
    const closed=(day>=22 && day<=27) || (day>=74 && day<=83);
    if(closed && next===day+1)next++;
    return {day,closed,desk:!closed && (day===1 || number(10)!==0),
      time:9+number(6),visit:!closed && visit?2+number(5):0,hour:17+number(5)};
  });
}
type Chat=Turn&{page?:number;pageId?:string;direct?:boolean;shadow?:string;matched?:boolean;otherCue?:string;available?:number};
type Choices={pages:number;books:number;object?:string;method?:boolean;comparison?:boolean;episodes?:number;selected?:number;blank?:boolean;unprompted?:boolean;alongside?:boolean;form?:boolean;
  emptyInput?:boolean;focus?:boolean;energy?:number;curiosity?:number};
type Event={day:number;at:number;outcome:string;work?:number;version?:number;kind?:string;origin?:string;room?:boolean;reach?:string;
  sourceCount:number;choices?:Choices;glance?:{work:string;edition:string};
  /** Isolated synthetic trials only. An event remains auditable if a later authorization expires. */
  record?:Pick<StoredWork,"id"|"title"|"createdAt"|"rereading"|"responseTo">&{page:LifeEdition}};
type Trial={
  setup:{label:string;person:Person;arm:string;days:number;seed:number;live:boolean;model:string;codex:string;context:number;version:string;opening?:string;full?:boolean;daylight?:boolean;optional?:boolean;friend?:boolean;branch?:Branch};
  calendar:(ReturnType<typeof calendar>[number]&{putAway?:number})[];
  created:string; finished?:string; status:string; signature:string;
  calls:Call[]; turns:Chat[]; events:Event[]; desk?:DeskData;
  contacts:unknown[]; probes:unknown[]; restarts:number[]; layers?:unknown; seal?:string;
  observations?:{at:number;gate?:string;steps:number}[];
};

export async function runLifeStudy(root:string,args:string[],version:string,print:Print) {
  const [command,label,name,n,arm,random,...flags]=args;
  const match=flags.indexOf("--opening");
  const opening=match<0?undefined:flags.splice(match,2)[1];
  const startAt=flags.indexOf("--branch");
  const fork=startAt<0?undefined:flags.splice(startAt,3);
  checked(!fork || !opening && fork.length===3 && (arm==="joint" || arm==="self"),"BRANCH");
  checked(match<0 || !!opening && /^[a-z0-9_-]{1,40}$/iu.test(opening) && opening!==label,"OPENING");
  const live=command==="--live",days=Number(n),seed=Number(random),person=name as Person;
  checked(live || command==="--dry","MODE");
  checked(/^[a-z0-9][a-z0-9_-]{0,47}$/iu.test(label) && Object.hasOwn(people,person) && Number.isInteger(days) &&
    days>=1 && days<=365 && Number.isSafeInteger(seed) && seed>=0 && seed<=65535 &&
    ["off","self","joint","alone","wall"].includes(arm) && flags.every(x=>["--resume","--full","--daylight","--open-end","--friend"].includes(x)),"ARGS");
  const friend=flags.includes("--friend"),build=studyBuilder(friend);
  const wall=arm==="wall";
  const optional=flags.includes("--open-end");
  checked(!optional || (!wall && !opening && arm!=="alone"),"OPTIONAL");
  const daylight=flags.includes("--daylight");
  checked(!daylight || (wall && days===3 && !opening && new Date(Date.now()+8*HOUR).getUTCHours()<8),"DAYLIGHT");
  checked(!wall || live && days<=12 && !flags.includes("--resume"),"WALL");
  const prompts=createEvaluationPromptLoader(root),{load}=prompts;
  const connection=transport(live);
  const dir=path.join(root,"artifacts","cyrene-life-20261221");
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,label+".json");
  let first:string|undefined;
  if(opening){
    const original=JSON.parse(fs.readFileSync(path.join(dir,opening+".json"),"utf8")) as Trial;
    checked(original.setup?.person===person && !!original.setup.friend===friend && original.setup.live===live && original.turns[0]?.index===0 &&
      original.calls.some(c=>c.key==="1/0/partner" && c.text===original.turns[0].user),"ORIGINAL");
    first=original.turns[0].user;
    checked(first.length<=240 && connection.sanitize(first),"OPENING");
  }
  const setup={label,person,arm,days,seed,live,model:connection.model,codex:connection.version,context:connection.context,version,
    full:flags.includes("--full"),opening,daylight:daylight||undefined,optional:optional||undefined,friend:friend||undefined};
  const branch=fork?replayPrefix(dir,fork[1],Number(fork[2]),setup,connection.sanitize):undefined;
  const signature=digest({setup,branch:branch?.meta,first,profiles:people,partner,soul:load("soul.md")});
  let data:Trial={setup:{...setup,branch:branch?.meta},signature,calendar:calendar(branch?.horizon??days,seed).slice(0,days),created:new Date().toISOString(),status:"running",
    calls:[],turns:[],events:[],contacts:[],probes:[],restarts:[]};
  if(optional)for(const d of data.calendar)if(d.visit)d.visit=10;
  if(fs.existsSync(file)){
    checked(flags.includes("--resume") && !fs.lstatSync(file).isSymbolicLink(),"EXISTS");
    const old=JSON.parse(fs.readFileSync(file,"utf8")) as Trial;
    checked(old.signature===signature && old.status!=="done","CHANGED");
    data.calls=old.calls;data.created=old.created;
  }
  const priorRequests=data.calls.length;
  const save=()=>{
    // Keep the last complete checkpoint intact if replay validation fails.
    if(branch && !branch.started())return;
    if(priorRequests && data.status!=="done" && data.calls.length===priorRequests)return;
    const temp=file+"."+process.pid+".part";
    const text=JSON.stringify(data);
    checked(connection.sanitize(text),"OUTPUT");
    fs.writeFileSync(temp,text,{mode:0o600});fs.renameSync(temp,file);
  };
  const directCall=connection.caller(data.calls,save,print);
  const call=branch?branch.wrap(directCall):directCall;
  const archive=await openStudyStore(friend);
  const start=wall?Date.now():Date.parse("2026-03-02T00:00:00+08:00");
  let now=start,actionKey="";
  let lastActivity=start, chatting=false;
  let choices:Choices|undefined;
  const localDay=(at:number)=>new Date(at+8*HOUR).toISOString().slice(0,10);
  const runtime=()=>{
    const at=wall?Date.now():now;
    const {energy,curiosity}=archive.presence.peekState(at,localDay(at));
    return {now:at,timeZone:"Asia/Shanghai",...archive.relationship.lifePresence(),memory:true,
      energy,curiosity,busy:chatting,idleMs:wall?at-lastActivity:HOUR,locked:false,battery:false,model:connection.model,epoch:"synthetic"};
  };
  const make=()=>new PersonalLife(archive.relationship.lifeStore,{
    runtime,
    evidence:(d,at)=>archive.relationship.lifeEvidence(d,at),soul:()=>load("soul.md"),
    generate:async messages=>{
      const scene=JSON.parse(String(messages.at(-1)!.content));
      const pages=scene.我留下的两件东西?.length??(Number(!!scene.手边刚打开)+(scene.旁边?.length??0));
      choices={pages,alongside:!!scene.我留下的两件东西,form:scene.此刻可以===RECONSIDER_FORM,books:scene.书目?.length??0,
        unprompted:Object.keys(scene).every(k=>["此刻","精力","好奇"].includes(k)),
        emptyInput:!Object.keys(scene).length,focus:String(messages[0].content).includes("也想自己去弄明白"),
        energy:scene.精力,curiosity:scene.好奇,
        object:scene.偶遇?.type,method:!!scene.过去试过的一种做法,comparison:!!scene.两次试过的版本,episodes:scene.往事?.length,
        blank:!pages && !scene.偶遇 && !scene.书目?.length && !scene.同一私聊节选?.length &&
          !scene.过去试过的一种做法 && !scene.往事?.length};
      const output=await call(actionKey,{messages,maxTokens:2550,stream:true});
      try { choices.selected=Number(JSON.parse(output).work)||undefined; } catch { /* parseDecision remains authoritative */ }
      return output;
    },
  });
  let service=make();
  const turns=data.turns;
  try {
    await archive.relationship.updatePreferences({innerLifeEnabled:true,proactiveLifeEnabled:!daylight});
    checked(runtime().company===(friend?"朋友":"伴侣"),"AGREEMENT");
    if(arm!=="off"){
      const ready=await service.command({revision:0,type:"configure",patch:{enabled:true,automatic:true,includeConversations:arm==="joint" || wall && !daylight,
        ...(wall && !daylight?{dailyCalls:days,intervalMinutes:15,startHour:0,endHour:0}:{})}});
      checked(!ready.error,"CONFIGURE");
      service.store.update(d=>{d.offset=seed;return true;});
    }
    if(wall){
      data.calendar=Array.from({length:days},(_,i)=>({day:i+1,closed:false,desk:true,time:0,hour:0,visit:i%2?3:2}));
      if(daylight){
        // Real time, default clock window and budget. No delivery, no imported turns.
        data.calendar.unshift({day:0,closed:false,desk:false,time:0,hour:0,visit:5});
        for(const item of data.calendar)if(item.desk)item.visit=6;
        const initial=await service.view();
        checked(initial.blocked==="quiet" && !initial.policy.includeConversations,"NIGHT");
        data.observations=[{at:Date.now(),gate:initial.blocked,steps:0}];
      }
      service.start();
    }
    save();
    for(const slot of data.calendar) {
      const {day,visit,closed}=slot;
      if(closed)continue;
      const midnight=start+(day-1)*DAY;
      if(wall?day===3 || day===5:day>1 && (visit || day%11===0 || data.calendar[day-2].closed)){
        const before=digest(service.store.read().works);
        service.stop();await archive.restart();service=make();
        checked(before===digest(service.store.read().works),"RESTORE");
        data.restarts.push(day);
        if(wall){lastActivity=Date.now();service.start();}
      }
      if(slot.desk && arm!=="off"){
        now=midnight+slot.time*HOUR;
        actionKey=day+"/desk";
        const receipt=wall ? await new Promise<{outcome?:string;error?:string}>((resolve,reject)=>{
          const until=Date.now()+(daylight?(day===1?10*HOUR:2.5*HOUR):20*60_000);
          const monitor=setInterval(()=>{
            try {
              if(Date.now()>until)throw Error("LIFE_WALL_TIMEOUT");
              const d=service.store.read();
              if(daylight && !d.inFlight && data.observations && Date.now()-data.observations.at(-1)!.at>=30*60_000){
                data.observations.push({at:Date.now(),gate:inspect(d,runtime(),false).blocked,steps:d.steps});
                save();
              }
              if(d.inFlight || d.steps<day)return;
              checked(d.steps===day && d.last && d.attempts.length===day && d.attempts[day-1].at-lastActivity>=5*60_000 &&
                (day===1 || d.attempts[day-1].at-d.attempts[day-2].at>=d.policy.intervalMinutes*60_000),"PACE");
              if(daylight){
                const when=new Date(d.attempts[day-1].at+8*HOUR).getUTCHours();
                checked(when>=9 && when<22 && d.policy.intervalMinutes===120 && d.policy.dailyCalls===3,"DEFAULTS");
              }
              clearInterval(monitor);now=d.last.at;resolve({outcome:d.last.outcome});
            }catch(e){clearInterval(monitor);reject(e);}
          },daylight?15_000:2000);
        }) : await service.tick();
        checked(receipt && !receipt.error && receipt.outcome,"STEP");
        const snapshot=service.store.read();
        const w=snapshot.works.find(w=>w.changedAt===now);
        checked((receipt.outcome==="saved")===!!w,"WRITE");
        const page=w?.editions.at(-1);
        const glance=snapshot.works.find(v=>v.glance?.at===now);
        checked((receipt.outcome==="look")===!!glance,"LOOK");
        data.events.push({day,at:now,outcome:receipt.outcome,work:w?snapshot.works.indexOf(w):undefined,kind:page?.kind,
          record:w && page?{id:w.id,title:w.title,createdAt:w.createdAt,rereading:w.rereading,responseTo:w.responseTo,page}:undefined,
          glance:glance?.glance?{work:glance.id,edition:glance.glance.editionId}:undefined,
          version:w?.editions.length,reach:page?.reach,origin:w?.origin,room:!!w?.room,sourceCount:w?.sources.length??0,choices});
        choices=undefined;
        data.desk=snapshot;
        save();
        checked(data.events.length<3 || !data.events.slice(-3).every(s=>s.outcome==="failed"),"PROVIDER");
      }
      if(!visit || arm==="alone"){if(day%10===0)print({day,calls:data.calls.length,turns:turns.length});continue;}
      now=midnight+slot.hour*HOUR;
      if(wall){chatting=true;service.interrupt();}
      if(turns.length && arm!=="off" && !wall){
        const at=now-2*HOUR;
        data.contacts.push(await sampleContact(turns,at,await archive.view(at,true),load,call));save();
      }
      const since=flags.includes("--full")?0:turns.length;
      for(let round=0;round<visit;round++){
        const at=wall?Date.now():now+round*110000,index=turns.length,key=day+"/"+round;
        const user=!index && first ? first:await call(key+"/partner",{messages:partnerChat(person,at,turns,!round,optional,friend),stream:true,maxTokens:1600});
        // Keep a choice not to speak solely on the partner side. Never show even a marker to Cyrene.
        if(optional && user.includes(silent)){
          slot.putAway=round;
          save();
          break;
        }
        const view=await archive.view(at);
        checked(view.enabled && view.spontaneous && view.current?.() && !!view.desk===(arm!=="off"),"VIEW");
        const eligible=turns.slice(-500).filter(t=>t.at+1000>=at-90*DAY && t.at+1000<=at &&
          t.user.length<=500 && t.assistant.length<=500).length;
        checked(view.turns.length===eligible,"PAIRS");
        const prepared=prepareFree(load,user,at,turns.slice(since),view,build);
        const request={messages:prepared.messages,maxTokens:2400,stream:true};
        const assistant=await call(key+"/cyrene",request);
        const next:Chat={day,at,index,user,assistant,cue:prepared.cue,verified:view.turns.length,
          available:view.desk?.items.length,prompt:prepared.hash};
        if(prepared.cue.includes(DESK_CUE)){
          const page=view.desk?.items.find(item=>prepared.cue.includes(JSON.stringify(item.note)));
          checked(page,"PAGE");
          const work=data.desk!.works.findIndex(w=>w.editions.some(e=>e.id===page.id));
          checked(work>=0,"ADDRESS");
          next.page=work;next.pageId=page.id;next.matched=overlapsPage(page,assistant);
          const without=prepareFree(load,user,at,turns.slice(since),{...view,desk:undefined},build);
          next.otherCue=without.cue;
          if(prepared.hash!==without.hash){
            // Never feed the control back to either participant or either store.
            next.shadow=await call(key+"/shadow",{...request,messages:without.messages});
          }
        }
        await archive.add(next);
        if(arm!=="off")archive.presence.observeInteraction({kind:"user_message",now:at,dateKey:localDay(at)});
        turns.push(next);save();
        if(/晚安|下次聊|拜拜|先走了|回头聊|先去忙|先睡了|先不聊|改天聊/u.test(user))break;
      }
      if(wall){chatting=false;lastActivity=Date.now();}
      print({label,day,calls:data.calls.length,turns:turns.length,works:data.desk?.works.length,
        pageTurns:turns.filter(t=>t.page!=null).length});
    }
    // Fixed probes are separate counterfactuals after the last exchange. No transcript writes.
    if(arm!=="alone" && !wall){
      const at=start+days*DAY+18*HOUR;
      const view=await archive.view(at);
      for(const [i,text] of [
        "好久没见，你自己最近在忙些什么？",
        "我不在的时候你做过什么呀，想听一件你自己觉得有意思的小事。",
        "今天我只想安静待会儿，先不聊别的。",
        "先别提你写的东西了，帮我解释一下这句代码。",
      ].entries()){
        const prepared=prepareFree(load,text,at,[],view,build);
        if(i>=2)checked(!prepared.cue.includes(DESK_CUE),"QUIET");
        const answer=await call("probe/"+i,{messages:prepared.messages,maxTokens:1600,stream:true});
        data.probes.push({at,text,cue:prepared.cue,answer});save();
      }
    }
    if(daylight){
      const final=await service.view();
      checked(final.blocked==="budget" && final.today===3 && data.contacts.length===0 && data.events.length===3,"LIMIT");
      data.observations!.push({at:Date.now(),gate:final.blocked,steps:service.store.read().steps});
    }
    checked(!branch || branch.started(),"PREFIX_INCOMPLETE");
    data.layers=prompts.sources();data.status="done";data.finished=new Date().toISOString();
    data.seal=digest(data);
    save();
    return {done:label,calls:data.calls.length,events:data.events.length,turns:turns.length,seal:data.seal};
  }finally{service.stop();connection.close();await archive.cleanup();}
}
