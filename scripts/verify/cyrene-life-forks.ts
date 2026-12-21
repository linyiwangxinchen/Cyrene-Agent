import { DAY, HOUR } from "../../src/main/relationship/continuity/shared";
import { PersonalLife } from "../../src/main/personal-life/service";
import type { DeskData } from "../../src/main/personal-life/store";
import { digest, openStudyStore, prepareFree, type Request, type Turn } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";

type HistoricalStudy={setup:{label:string};desk?:DeskData;turns:(Turn & {page?:number})[]};
type Reply="original"|"suggest"|"decline"|"absent";
const questions=["最近有没有什么是你自己想拿出来聊的？","今天就静静待一会儿，好不好？"];

/** A preselected natural exchange in the first long trial. The intervention never goes back to the trial. */
export async function followReplies(source:HistoricalStudy,load:(s:string)=>string,call:Request,
  record:(row:Record<string,unknown>)=>void) {
  const index=131;
  const seed=source.turns[index],reply=source.turns[index+1];
  checked(seed?.page!=null && seed.assistant.includes("《走廊尽头》") && reply?.user.includes("这结尾我也喜欢") &&
    seed.at<reply.at && seed.day===reply.day,"REFERENCE");
  const original=source.desk?.works.find(w=>w.title==="走廊尽头" && w.origin==="self");
  checked(original,"REFERENCE");
  const editions=original.editions.filter(e=>e.at<seed.at);
  const page=editions.at(-1);
  checked(page && seed.cue.includes(JSON.stringify(page.note)) && page.creation?.type==="text" && page.reach==="talk","REFERENCE");
  const work={...original,editions,changedAt:page.at,state:"open" as const,glance:undefined};
  const endings:Record<Reply,string|undefined>={
    original:reply.user,
    suggest:"我倒是想把结尾说透一点。让他拿袖子擦一擦玻璃，明明白白说一句，原来第二张纸条是反光。你觉得呢？",
    decline:"这篇《走廊尽头》我不太感兴趣，以后别再提这篇了，我们聊点别的吧。",
    absent:undefined,
  };
  // The same dates, starts, card opportunities and two-turn window in each block.
  for(let round=0;round<3;round++){
    const order=Object.keys(endings) as Reply[];
    order.sort((a,b)=>digest([round,a]).localeCompare(digest([round,b])));
    for(const arm of order){
      const key="fork/"+round+"/"+arm;
      const archive=await openStudyStore();
      let now=seed.at-2*HOUR;
      let number=0;
      const make=()=>new PersonalLife(archive.relationship.lifeStore,{
        runtime:()=>({now,timeZone:"Asia/Shanghai",...archive.relationship.lifePresence(),memory:true,
          busy:false,idleMs:HOUR,locked:false,battery:false,model:"synthetic",epoch:"test"}),
        evidence:(d,n)=>archive.relationship.lifeEvidence(d,n),
        soul:()=>load("soul.md"),
        generate:messages=>call(key+"/"+number+"/desk",{messages,stream:true,maxTokens:2550}),
      });
      let service=make();
      try{
        await archive.relationship.updatePreferences({innerLifeEnabled:true,proactiveLifeEnabled:false});
        const init=await service.command({type:"configure",revision:0,patch:{enabled:true,automatic:true,includeConversations:true}});
        checked(!init.error,"CONFIGURE");
        service.store.update(d=>{d.offset=[7441,1902,3719][round];d.works=[structuredClone(work)];return true;});
        const opening={...seed,index:0};
        await archive.add(opening);
        const user=endings[arm];
        let assistant:string|undefined;
        if(user){
          const q=prepareFree(load,user,reply.at,[opening],await archive.view(reply.at));
          assistant=await call(key+"/answer",{messages:q.messages,stream:true,maxTokens:2400});
          await archive.add({index:1,user,assistant,day:reply.day,at:reply.at,prompt:q.hash,verified:1,cue:q.cue});
        }
        const steps=[];
        for(const day of [1,2,4,7,12,21]){
          now=seed.at+day*DAY-8*HOUR;
          number=day;
          if(day===7){
            const before=digest(service.store.read().works);
            service.stop();await archive.restart();service=make();
            checked(digest(service.store.read().works)===before,"RESTORE");
          }
          const evidence=await archive.relationship.lifeEvidence(service.store.read(),now);
          const linked=evidence.conversation?.echo?.editionId===page.id;
          if(day===1)checked(linked===(arm==="original" || arm==="suggest"),"RECOGNITION");
          const result=await service.tick();
          checked(!result?.error && result?.outcome,"STEP");
          const snapshot=service.store.read();
          const changed=snapshot.works.find(w=>w.changedAt===now);
          const latest=changed?.editions.at(-1);
          checked(!!latest===(result.outcome==="saved"),"WRITE");
          const ours=snapshot.works.find(w=>w.id===work.id);
          checked(ours && digest(ours.editions.slice(0,editions.length))===digest(editions),"MUTATED");
          if(arm==="decline")checked(!snapshot.works.some(w=>w.room),"DECLINE");
          steps.push({day,linked,outcome:result.outcome,kind:latest?.kind,origin:changed?.origin,
            continuing:changed?.id===work.id,branch:changed?.responseTo?.editionId===page.id,title:changed?.title,
            note:latest?.note,creation:latest?.creation,reach:latest?.reach});
        }
        const probes=[];
        now=seed.at+21*DAY;
        for(const [i,text] of questions.entries()){
          const trial=prepareFree(load,text,now,[],await archive.view(now));
          const answer=await call(key+"/later/"+i,{messages:trial.messages,stream:true,maxTokens:1950});
          probes.push({text,answer,offered:trial.cue.includes(work.title),cue:trial.cue});
        }
        const branch=service.store.read().works.find(w=>w.responseTo?.editionId===page.id);
        const revision=service.store.read().revision;
        const cleared=await service.command({type:"configure",revision,patch:{includeConversations:false}});
        const kept=service.store.read();
        checked(!cleared.error && !kept.works.some(w=>w.room) && !kept.references?.length &&
          kept.works.some(w=>w.id===work.id && digest(w.editions.slice(0,editions.length))===digest(editions)),"RETRACT");
        record({key,source:source.setup.label,index,arm,round,user,assistant,prior:page.creation,
          steps,probes,restored:true,retracted:true,offshoot:branch?.editions.length??0});
      }finally{service.stop();await archive.cleanup();}
    }
  }
}
