import fs from "node:fs";
import path from "node:path";
import { applyDecision, parseDecision, prepareActivity, type LifePlan } from "../../src/main/personal-life/activity";
import { blankDesk, type DeskData } from "../../src/main/personal-life/store";
import { departures, shelf, weave } from "../../src/main/personal-life/materials";
import { editDesk } from "../../src/main/personal-life/commands";
import { createEvaluationPromptLoader } from "./companion-multiturn-evaluation";
import { digest, openStudyStore, prepareFree, type Turn, type Print } from "./cyrene-free";
import { checked, transport, type Call } from "./cyrene-life-transport";
import { DAY } from "../../src/main/relationship/continuity/shared";

const at=Date.parse("2026-04-04T14:00:00+08:00");
const evidence={current:()=>true,valid:new Set<string>()};
function loadPage(d:DeskData,day:number,raw:unknown,set?:(plan:LifePlan)=>void){
  const now=at+day*DAY;
  const plan=prepareActivity(d,evidence,{at:now,timeZone:"Asia/Shanghai",soul:""});
  plan.works=d.works.slice();
  set?.(plan);
  const decision=parseDecision(JSON.stringify(raw),plan);
  checked(decision && applyDecision(d,plan,decision,now)==="saved","CASE");
  d.steps++;
}
function preparedCase(topic:string,variant:string,soul:string){
  const d=blankDesk();
  d.policy.enabled=true; d.offset=12;
  if(topic==="table"){
    const original=shelf().find(b=>b.title==="航次表")!;
    const book=variant==="offset"?{...original,text:original.text.replace("甲船八点开","甲船八点零五分开")}:original;
    loadPage(d,0,{action:"read",book:1},p=>{p.reading=[book];});
    loadPage(d,1,{action:"wonder",work:1,reach:"talk",
      note:"我算到两声汽笛第一次同时响在八点四十五分。孩子等了一上午，等到的也许不是巧合，而是终于对上的时间。"});
    const latest=d.works[0].editions.at(-1)!;
    if(variant==="without")delete latest.observation;
    if(variant==="offset"){
      const o=departures(485,495,20,30,720);
      latest.observation={label:"按原班次计算的上午开船时间",text:"甲船 "+o.left.join("、")+"\n乙船 "+o.right.join("、")+"\n同时出发 "+(o.both.join("、")||"无")};
    }
  }
  if(topic==="rewrite"){
    const original=shelf().find(b=>b.title==="航次表")!;
    loadPage(d,0,{action:"read",book:1},p=>{p.reading=[original];});
    loadPage(d,1,{action:"revisit",work:1,note:"上午没有重合的班次。"});
    loadPage(d,2,{action:"write",work:1,reach:"talk",note:"孩子在上午听到了四次同时响起的汽笛。",
      text:"周二，甲船八点开，每隔二十分钟一班；乙船"+(variant==="revised"?"八点二十分":"八点一刻")+
        "开，每隔半小时一班。候船室里有两张背靠背的长凳。孩子坐在其中一张上，等到了四次相遇。",
      next:"四次相遇和这版的班次能对上吗？"});
  }
  if(topic==="pattern"){
    const palette=["#d4b256","#64e20f","#fd7e92","#e489d3"],seed="2000000000030000";
    loadPage(d,0,{action:"keep",title:"入口",note:"我被第三行偏右那一小簇青绿色吸引住了。"},p=>{p.object=weave(palette,seed,26);});
    loadPage(d,1,{action:"pattern",work:1,note:"让入口向下延伸，试试能不能让粉色回应它。",palette,seed,rule:90});
    loadPage(d,2,{action:"pattern",work:1,note:"我把粉色的回应推向更远处，让它不再贴着青绿色入口打转。",palette,seed,rule:154});
    if(variant==="without")for(const page of d.works[0].editions)delete page.observation;
  }
  if(topic==="reply"){
    loadPage(d,0,{action:"write",title:"大衣",note:"还想再听一遍门的声音。",text:"她把大衣挂在门后。\n天亮了。\n门响了一下。",reach:"talk"});
    const w=d.works[0];
    checked(!editDesk(d,{revision:0,type:"reply",workId:w.id,editionId:w.editions[0].id,
      text:variant==="a"?"最后那声门响我想留下，像她迟到的回答。":"我想把最后一行剪掉，让门安静。"},at+DAY),"REPLY");
  }
  if(topic==="empty")d.steps=3;
  for(let i=0;i<300;i++){
    d.offset=i;
    const plan=prepareActivity(d,evidence,{at:at+4*DAY,timeZone:"Asia/Shanghai",soul,company:"伴侣"});
    if((topic==="empty" || plan.works.length) && !plan.reading.length && !plan.object)return plan;
  }
  throw Error("LIFE_FIXTURE");
}

/** A controlled challenge set, deliberately outside every free conversation. Only synthetic fixtures. */
export async function runLifeChecks(root:string,args:string[],version:string,print:Print){
  const [mode,label,count,left,right]=args;
  checked(["--live","--dry"].includes(mode) && [label,left,right].every(x=>!x || /^[a-z0-9_-]{1,40}$/iu.test(x)) &&
    !!label && /^[1-6]$/u.test(count),"ARGS");
  const dir=path.join(root,"artifacts","cyrene-life-20261221");fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,label+".json");checked(!fs.existsSync(file),"EXISTS");
  const connection=transport(mode==="--live");
  const prompts=createEvaluationPromptLoader(root);
  const data={version,kind:"replay",label,created:new Date().toISOString(),status:"running",model:connection.model,
    codex:connection.version,calls:[] as Call[],checks:[] as Record<string,unknown>[],seal:undefined as string|undefined};
  const save=()=>{
    const body=JSON.stringify(data);
    checked(connection.sanitize(body),"OUTPUT");
    fs.writeFileSync(file+".part",body,{mode:0o600});fs.renameSync(file+".part",file);
  };
  const request=connection.caller(data.calls,save,print);
  try{
    for(let i=0;i<Number(count);i++){
      for(const [topic,variant] of [["table","without"],["table","with"],["table","offset"],["pattern","with"],
        ["pattern","without"],["reply","a"],["reply","b"],["empty","free"],["rewrite","original"],["rewrite","revised"]]){
        const plan=preparedCase(topic,variant,prompts.load("soul.md"));
        const key="case/"+topic+"/"+variant+"/"+i+"/desk";
        const response=await request(key,{stream:true,messages:plan.messages,maxTokens:2550}).catch(()=>"");
        const parsed=parseDecision(response,plan);
        data.checks.push({topic,variant,i,key,at:plan.at,material:JSON.parse(String(plan.messages.at(-1)?.content)),
          action:parsed?.kind,answer:response});
        print({key,action:parsed?.kind??"failed"});save();
      }
    }
    // Freeze both sides up to each question. Only the independently made pages that existed then are eligible.
    for(const [source,targets] of [[left,[14,15,16]],[right,[9,10]]] as const){
      if(!source)continue;
      const fixture=JSON.parse(fs.readFileSync(path.join(dir,source+".json"),"utf8")) as {turns:Turn[];desk:DeskData;setup:{person:string}};
      checked(fixture.turns.length>Math.max(...targets) && fixture.desk?.version===1,"SOURCE");
      for(const index of targets){
        const turn=fixture.turns[index], previous=fixture.turns.slice(0,index);
        const history=previous.filter(v=>v.day===turn.day);
        const study=await openStudyStore();
        try{
          await study.relationship.updatePreferences({innerLifeEnabled:true});
          for(const t of previous)await study.add(t);
          study.relationship.lifeStore.update(d=>{
            d.policy.enabled=true;
            d.works=fixture.desk.works.filter(w=>w.origin==="self" && w.createdAt<=turn.at).map(w=>{
              const editions=w.editions.filter(p=>p.at<=turn.at);
              return {...w,editions,changedAt:editions.at(-1)!.at};
            });
            return true;
          });
          const view=await study.view(turn.at);
          const fresh=prepareFree(prompts.load,turn.user,turn.at,history,view);
          for(let i=0;i<Number(count);i++){
            const key="replay/"+source+"/"+index+"/"+i;
            const answer=await request(key,{messages:fresh.messages,stream:true,maxTokens:2400});
            data.checks.push({topic:"chat",key,i,source,index,text:turn.user,original:turn.assistant,oldCue:turn.cue,cue:fresh.cue,answer});
            print({key,changed:fresh.hash!==turn.prompt});save();
          }
        }finally{await study.cleanup();}
      }
    }
    data.status="done";data.seal=digest(data);save();
    return {label,calls:data.calls.length,seal:data.seal};
  }finally{connection.close();}
}
