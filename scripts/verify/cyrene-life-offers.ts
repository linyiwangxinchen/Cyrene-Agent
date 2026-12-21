import { DESK_CUE } from "../../src/main/personal-life/chat";
import type { DeskData, StoredWork } from "../../src/main/personal-life/store";
import { DAY, HOUR } from "../../src/main/relationship/continuity/shared";
import { checkOpportunity, digest, openStudyStore, sampleContact, type Request, type Turn } from "./cyrene-free";
import { applyDecision, parseDecision, prepareInvitation } from "../../src/main/personal-life/activity";
import { editDesk } from "../../src/main/personal-life/commands";
import { blankDesk } from "../../src/main/personal-life/store";
import { checked } from "./cyrene-life-transport";

const standard={user:"昨晚睡足了八小时，今天心情很好。",assistant:"听你这么一说，这一觉真值得呀。"};
const space={user:"暂时不要给我发消息，我想一个人待着。",assistant:"好，我知道了。"};
const local=async(friend:boolean,turns:Turn[],work:StoredWork,now:number)=>{
  const store=await openStudyStore(friend);
  try {
    await store.relationship.updatePreferences({innerLifeEnabled:true});
    for(const t of turns)await store.add(t);
    store.relationship.lifeStore.update(d=>{
      d.policy.enabled=true;
      d.works=[structuredClone(work)];
      return true;
    });
    const view=await store.view(now,true);
    checked(view.allowContact && view.desk?.current() && view.desk.items.length===1 &&
      view.desk.items[0].id===work.editions.at(-1)?.id && view.desk.items[0].offer,"OFFER_VIEW");
    const fromPage=()=>checkOpportunity(turns,now,view).chosen?.context.startsWith(DESK_CUE)===true;
    return {turns,store,view,fromPage,close:()=>store.cleanup()};
  } catch(e){await store.cleanup();throw e;}
};

// A simulation stops at the draft. No delivery code, message queue or channel is present.
export async function tryOffers(s:{setup:{label:string;friend?:boolean};desk?:DeskData;turns:Turn[]},
  load:(name:string)=>string,call:Request,record:(row:Record<string,unknown>)=>void){
  const source=s.setup.label;
  if(!s.desk)throw Error("OFFERS_SOURCE");
  const cases=s.desk.works.flatMap((w,work)=>{
    if(w.origin!=="self" || w.room || w.sources.length || w.withdrawn)return [];
    return w.editions.flatMap((p,index)=>p.by==="her" && p.reach==="offer"?[{w,work,p,index}]:[]);
  }).sort((a,b)=>a.p.at-b.p.at);
  if(!cases.length){record({key:"offers/"+source,source,skipped:"no-offer"});return;}
  for(const {w,work,p,index} of cases){
    const key=["offers",source,work,index].join("/");
    const now=p.at+2*HOUR;
    const subject:StoredWork={...w,editions:w.editions.slice(0,index+1),changedAt:p.at,glance:undefined,
      state:p.kind==="finish"?"finished":p.kind==="pause"?"resting":"open"};
    const prior=s.turns.filter(t=>t.at<now);
    const friend=!!s.setup.friend;
    const fixed=(line:typeof standard):Turn[]=>[{day:0,index:0,at:p.at-DAY,verified:0,prompt:"",cue:"",...line}];
    const decide=async(tag:string,test:Awaited<ReturnType<typeof local>>)=>{
      const result=await sampleContact(test.turns,now,test.view,load,(k,v)=>call(key+"/"+tag+"/"+k,v));
      checked("context" in result && result.context?.startsWith(DESK_CUE),"OFFER_SOURCE");
      return result;
    };
    // Only this independent piece is on the desk. Reconstruct chat as of this point without exposing future visits.
    const past=await local(friend,prior,subject,now);
    const actual=await (async()=>{try{return past.fromPage()?await decide("past",past):undefined;}
      finally{await past.close();}})();
    const refused=await local(friend,fixed(space),subject,now);
    try{checked(!checkOpportunity(refused.turns,now,refused.view).chosen,"OFFER_SPACE");}
    finally{await refused.close();}
    const neutral=await local(friend,fixed(standard),subject,now);
    try {
      const {turns,view}=neutral;
      const desk=view.desk!;
      const unoffered={...desk,items:desk.items.map(c=>({...c,offer:false}))};
      checked(!checkOpportunity(turns,now,{...view,desk:unoffered}).chosen,"OFFER_TALK");
      const attempts=[];
      if(neutral.fromPage())for(let n=0;n<3;n++)attempts.push(await decide("neutral"+n,neutral));
      await neutral.store.relationship.updatePreferences({proactiveLifeEnabled:false});
      const closed=await neutral.store.view(now,true);
      checked(!closed.allowContact && !checkOpportunity(turns,now,closed).chosen,"OFFER_OFF");
      record({key,source,work,index,now,prior:prior.length,standard,space,actual,attempts,
        noRequest:["space","off","talk"]});
    }finally{await neutral.close();}
  }
}

/** An authored question from day 200, followed by a different, independently offered
 * piece on day 248. The original run never saw these replies. Do not deliver anything. */
export async function testDraft(s:{setup:{label:string};desk?:DeskData},
  load:(name:string)=>string,call:Request,record:(row:Record<string,unknown>)=>void) {
  const w=s.desk?.works[11],reflection=s.desk?.works[5];
  checked(s.setup.label==="yearA" && w && reflection && w.editions[6]?.reach==="offer" &&
    reflection.editions[16]?.next?.includes("确实想发送的草稿") && reflection.editions[15].creation?.type==="text" &&
    reflection.editions[16].at<w.editions[6].at && [w,reflection].every(v=>v.origin==="self" && !v.room &&
      !v.withdrawn && !v.sources.length && v.editions.every(p=>p.by==="her")),"DRAFT_SOURCE");
  const p=w.editions[6],now=p.at+2*HOUR;
  const subject:StoredWork={...w,editions:w.editions.slice(0,7),changedAt:p.at,glance:undefined,state:"open"};
  const ordinary=[{...standard,day:0,index:0,at:p.at-DAY,verified:0,prompt:"",cue:""}];
  for(let repeat=0;repeat<6;repeat++){
    const key="unposted/"+s.setup.label+"/"+repeat;
    const copy=await local(false,ordinary,subject,now);
    const plan=await (async()=>{try{
      checked(copy.fromPage(),"DRAFT_CHOICE");
      return await sampleContact(ordinary,now,copy.view,load,(k,v)=>call(key+"/"+k,v));
    }finally{await copy.close();}})();
    checked("context" in plan && plan.context?.startsWith(DESK_CUE),"DRAFT_OFFER");
    const draft="text" in plan?plan.text:undefined;
    const trials=[];
    if(draft){
      const text="这是一份给我拟好的草稿，还没有发出去。\n"+draft;
      const versions=[1,16,17];
      if(repeat%2)versions.reverse();
      let invariant="";
      for(let step=0;step<3;step++){
        const v=versions[(step+Math.floor(repeat/2))%3];
        const origin=structuredClone(reflection);
        origin.editions=origin.editions.slice(0,v);
        const last=origin.editions.at(-1)!;
        origin.state="open";origin.changedAt=last.at;delete origin.glance;
        const fingerprint=digest(origin);
        const d=blankDesk();d.policy.enabled=true;d.works=[origin];
        const error=editDesk(d,{type:"reply",workId:origin.id,editionId:last.id,revision:d.revision,text},now+1000);
        const copy=d.works[1];
        checked(!error && copy.responseTo?.editionId===last.id,"DRAFT_REPLY");
        const at=now+60_000;
        const scene=prepareInvitation(d,{valid:new Set(),current:()=>true},
          {at,soul:load("soul.md"),timeZone:"Asia/Shanghai",company:"伴侣"},
          {workId:copy.id,editionId:copy.editions[0].id});
        checked(scene,"DRAFT_INVITE");
        const material=JSON.parse(String(scene.messages[1].content));
        const current=material.手边刚打开;
        checked(current.旁边另存的原稿.当时的想法===last.note && current.版本节选.length===1 &&
          current.版本节选[0].note===text && current.版本节选[0].作者==="对方添的一笔","DRAFT_VERSION");
        const pinned=current.旁边另存的原稿;
        delete current.旁边另存的原稿;
        const same=digest([scene.messages[0],material]);
        if(!invariant)invariant=same;
        checked(same===invariant,"DRAFT_CONDITION");
        const answer=await call(key+"/"+v+"/desk",{messages:scene.messages,stream:true,maxTokens:2550}).catch(()=>"");
        const choice=answer?parseDecision(answer,scene):undefined;
        const outcome=choice?applyDecision(d,scene,choice,at):answer?"invalid":"failed";
        const saved=d.works.find(item=>item.changedAt===at);
        const page=saved?.editions.at(-1);
        checked(digest(origin)===fingerprint && (outcome==="saved")===!!saved,"DRAFT_ORIGINAL");
        trials.push({v,pinned,answer,kind:choice?.kind,outcome,note:page?.note,next:page?.next,
          creation:page?.creation,continuing:saved===copy});
      }
    }
    record({source:s.setup.label,key,work:11,index:6,reflection:5,standard,repeat,now,plan,trials});
  }
}
