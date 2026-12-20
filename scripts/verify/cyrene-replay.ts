import fs from "node:fs";
import path from "node:path";
import {createHash,randomBytes} from "node:crypto";
import {buildEvaluationPrompt,createEvaluationPromptLoader} from "./companion-multiturn-evaluation";
import {digest,firstShort,finalProfiles,openStudyStore,prepareFree,sampleContact,type Print,type Turn} from "./cyrene-free";
import {studies} from "./cyrene-reread";
import {DAY,HOUR} from "../../src/main/relationship/continuity/shared";
import {writingTurns} from "../../src/main/relationship/continuity/co-writing";
import {introducesCall} from "../../src/main/relationship/continuity/familiar-reply";
import {personalContext} from "../../src/main/relationship/continuity/personal-material";
import {projectPursuits} from "../../src/main/relationship/continuity/pursuits";

// Offline only. A replay can detect a change in input, not predict a
// different reply or a subsequent branch in a free conversation.
function check(ok:unknown,label:string):asserts ok {if(!ok)throw Error("FREE_"+label);}
function readStudy(dir:string,name:string,hash:string) {
  const bytes=fs.readFileSync(path.join(dir,name+".json"));
  check(createHash("sha256").update(bytes).digest("hex")===hash,"SOURCE_MISMATCH");
  const d=JSON.parse(bytes.toString("utf8"));
  check(d.status==="complete" && d.model==="gpt-6.1-sol" && d.sealed===digest({...d,sealed:undefined}),"MATERIAL");
  return d.turns as Turn[];
}

const tailHash="5c0d61313343220401d59c42073b7c4478dc3478208aa828b4a176488c90d2d3";

// These are probes, never additions to a transcript. Test every reunion,
// including days without a qualifying interest. A cue is not a reply.
const lines=["我来当听众。今天跟着你的好奇心走。","睡不着。","你今天过得怎么样？","今天很累，只想安静一下，别讲故事了。"];

// Hold the clock, speaker, text, same-day window, consent and settings fixed.
// Withhold older *turns* from the continuity view only. The other speaker's
// words can themselves carry a reference. This is a prompt sensitivity check,
// not an estimate of the proportion of replies caused by a memory.
async function dayControl(dir:string,load:(name:string)=>string,print:Print,openings:boolean){
  const branches={
    G:["followG","c5c6c3e0d00357d5937d0ebb3c10775dcd3b64ba14a89377f1ee6b1a2d3be641","593c2611632ddcc1c404c0787ec64a9b6f87a0da7adfd43f7bf9c227300b51eb",72],
    H:["followHfinal","010e6183a948096235634318a8f0ece6797ea017d82978cd86b0f806b5b33cd2","a22dd829acad53775eb6ff6800e5c9ed2a0444eb76c67a1bb59c70bda731ce96",67]
  } as const;
  const groups=[];
  for(const [first,hash] of Object.entries({...studies,freeG:finalProfiles.G,freeH:finalProfiles.H,
    branchG:finalProfiles.G,branchH:finalProfiles.H})){
    const fork=first.startsWith("branch"),k=first.at(-1);
    if(fork && openings)continue;
    const base=fork?"free"+k:first;
    const inputs:[string,string][]=[[base,hash]];
    let from=1;
    if(first==="freeF")inputs.push(["afterF",tailHash]);
    if(k==="G" || k==="H"){
      if(fork){
        const [name,h,next,number]=branches[k];
        inputs.push([name,h],["onward"+k,next]);
        from=number;
      }else inputs.push(["brief"+k,firstShort[k]]);
    }
    const all=inputs.flatMap(([name,h])=>readStudy(dir,name,h));
    const db=await openStudyStore();
    const checks=[];
    const firstLines:{n:number;day:number;pursuits:number;probes:{full:string;empty:string;kind:string}[]}[]=[];
    let start=0;
    try{
      for(const [i,t] of all.entries()){
        check(t.index===i,"SOURCE_COUNT");
        if(i && all[i-1].day!==t.day){
          start=i;
          await db.restart();
        }
        if(openings && start===i && i>0){
          const full=await db.view(t.at);
          check(full.current?.() && full.enabled && full.turns.length===t.verified,"SOURCE_COUNT");
          const conversation=full.turns[0]?.conversation;
          check(conversation && full.turns.every(row=>row.conversation===conversation),"CONVERSATION");
          const personal=personalContext({...full,turns:full.turns.filter(row=>!introducesCall(row.user))},
            conversation,t.at,"Asia/Shanghai",writingTurns(full.turns,t.at));
          const probes=lines.map(text=>{
            const a=prepareFree(load,text,t.at,[],full);
            const b=prepareFree(load,text,t.at,[],{...full,turns:[]});
            return {full:a.hash,empty:b.hash,kind:a.cue.match(/^【([^】]{1,24})】/u)?.[1]??""};
          });
          firstLines.push({n:i+1,day:t.day,pursuits:projectPursuits(personal).length,probes});
        }else if(!openings && i+1>=from){
          const full=await db.view(t.at);
          check(full.current?.() && full.enabled && full.turns.length===t.verified,"SOURCE_COUNT");
          const recent=all.slice(start,i);
          const turns=full.turns.filter(row=>row.at>=all[start].at);
          check(turns.length===recent.filter(x=>x.user.length<=500 && x.assistant.length<=500).length,"WINDOW");
          const a=prepareFree(load,t.user,t.at,recent,full);
          const b=prepareFree(load,t.user,t.at,recent,{...full,turns});
          check(start!==0 || a.hash===b.hash,"CONTROL");
          if(fork)check(a.hash===t.prompt,"BRANCH_CHANGED");
          checks.push({n:i+1,full:a.hash,today:b.hash});
        }
        await db.add(t);
      }
    }finally{await db.cleanup();}
    if(openings){
      groups.push({first,inputs,firstLines});
      print({first,visits:firstLines.length,results:lines.map((_,i)=>
        firstLines.filter(f=>f.probes[i].full!==f.probes[i].empty).length)});
      continue;
    }
    groups.push({first,from,inputs,checks});
    print({first,from,compared:checks.length,changed:checks.filter(r=>r.full!==r.today).length});
  }
  return groups;
}

export async function runReplay(root:string,args:string[],source:string,print:Print) {
  check(!args.includes("--live"),"REPLAY_OFFLINE_ONLY");
  const name=args.includes("--name")?args[args.indexOf("--name")+1]:"replay";
  check(/^[A-Za-z0-9_-]{1,40}$/.test(name),"ARGS");
  const dir=path.join(root,"artifacts","cyrene-us-20261220");
  const file=path.join(dir,name+".json");
  check(!fs.existsSync(file),"EXISTS");
  const {load}=createEvaluationPromptLoader(root);
  buildEvaluationPrompt({load,mode:"chat",text:"早安",history:[{role:"user",content:"早安"}],channel:"desktop",variant:"production"});
  const rows=[];
  const openings=args.includes("--openings");
  if(openings || args.includes("--without-past")){
    check(!openings || !args.includes("--without-past"),"ARGS");
    const groups=await dayControl(dir,load,print,openings);
    const result={source,status:"complete",createdAt:new Date().toISOString(),groups,...(openings && {lines})};
    save(file,result);
    return {status:result.status,studies:groups.length,modelCalls:0};
  }
  const all=args.includes("--all-turns");
  const sources=(all || args.includes("--with-pair"))?{...studies,freeG:finalProfiles.G,freeH:finalProfiles.H}:studies;
  for(const [key,hash] of Object.entries(sources)){
    const material=readStudy(dir,key,hash);
    if(key==="freeF")material.push(...readStudy(dir,"afterF",tailHash));
    if(all && (key==="freeG" || key==="freeH")){
      const tag=key==="freeG"?"G":"H";
      material.push(...readStudy(dir,"brief"+tag,firstShort[tag]));
    }
    const contacts=[],turns:Turn[]=[],changes=[],evenings=[];
    const archive=await openStudyStore();
    let start=0;
    try {
      const eligible=(now:number)=>turns.filter(t=>t.at+1000>=now-90*DAY && t.at+1000<=now).slice(-500).length;
      for(const t of material){
        if(turns.length && turns.at(-1)!.day!==t.day){
          start=turns.length;
          await archive.restart();
          if(all){
            // A separate offline observation only. First 18:00 in
            // Shanghai two or more hours after the previous visit.
            const ready=turns.at(-1)!.at+1000+2*HOUR;
            const time=Math.ceil((ready-10*HOUR)/DAY)*DAY+10*HOUR;
            if(time<t.at) {
              const seen=await archive.view(time,true);
              check(seen.turns.length===eligible(time),"SOURCE_COUNT");
              const checkIn=await sampleContact(turns,time,seen,load,async()=>'{"decision":"drop"}');
              evenings.push({day:t.day,time,candidate:checkIn.candidate});
            }
          }
          const now=t.at-2*HOUR;
          const v=await archive.view(now,true);
          check(v.turns.length===eligible(now),"SOURCE_COUNT");
          // Keep the opportunity check, but neither call a model nor
          // construct or deliver any real message.
          const probe=await sampleContact(turns,now,v,load,async()=>'{"decision":"drop"}');
          contacts.push({day:t.day,candidate:probe.candidate});
        }
        const v=await archive.view(t.at);
        check(v.current?.() && v.enabled && v.turns.length===eligible(t.at) &&
          t.verified===v.turns.length && t.index===turns.length,"SOURCE_COUNT");
        const now=prepareFree(load,t.user,t.at,turns.slice(start),v);
        if(now.hash!==t.prompt)changes.push({index:t.index,hash:now.hash,
          kind:now.cue.match(/^【([^】]{1,24})】/u)?.[1]??""});
        turns.push(t);
        await archive.add(t);
      }
      const result={key,hash,turns:turns.length,contacts,changes,...(all && {evenings})};
      rows.push(result);
      print({key,turns:turns.length,changes:changes.length,candidates:contacts.filter(c=>c.candidate).length});
    }finally{await archive.cleanup();}
  }
  const out={source,status:"complete",createdAt:new Date().toISOString(),rows,tailHash,...(all && {firstShort})};
  save(file,out);
  return {status:out.status,studies:rows.length,modelCalls:0};
}

function save(file:string,out:object){
  const temp=file+"."+randomBytes(6).toString("hex")+".tmp";
  fs.writeFileSync(temp,JSON.stringify({...out,sealed:digest(out)},null,2),{flag:"wx"});
  fs.renameSync(temp,file);
}
