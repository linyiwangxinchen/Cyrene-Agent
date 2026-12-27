import type { LifeCue } from "./chat";
import { pressEnabled } from "./press";
import { pressFacts, printableTelling } from "../../shared/little-press";
import { grows, innerWeather } from "./growth";
import { disposition } from "./outlook";
import { gardenCadences } from "./phrasing";
import { LIFE_LIMITS } from "../../shared/personal-life";
import { textChange, trialHistory } from "./experience";
import { latestFinding } from "./materials";
import { shareableFinding } from "./exposure";
import { currentEpisode } from "./rereading";
import type { DeskData } from "./store";

import type { DeskStatusSnapshot } from "../../shared/personal-life";

type Counts=Pick<DeskStatusSnapshot,"sketch"|"garden"|"press">;
export function deskCounts(d:DeskData):Counts {
  if(!d.policy.enabled)return {};
  const counts:Counts={};
  let latest=-Infinity;
  for(const w of d.works){
    if(w.withdrawn || w.state==="finished" || w.origin!=="self" || w.room || w.sources.length)continue;
    for(const e of w.editions){
      if(e.by==="her" && e.creation?.type==="sketch" && e.at>latest){
        latest=e.at;
        counts.sketch={marks:e.creation.marks.length};
      }
    }
  }
  const pond=grows(d.policy) && d.garden?.visits.at(-1)?.pond;
  if(pond){
    const remaining=pond.flatMap(b=>b?[6-b.age]:[]);
    counts.garden={flowers:remaining.length,...(remaining.length?{remaining:Math.min(...remaining)}:{})};
  }
  const issue=pressEnabled(d.policy) && d.press?.issues.at(-1);
  if(issue && !issue.edition && issue.visits.length>0 && issue.visits.length<3)
    counts.press={remaining:3-issue.visits.length};
  return counts;
}

export type DeskStatus=Pick<DeskData,"revision"|"policy"|"last"|"attempts"|"inFlight"> & {
  storage?:import("../../shared/personal-life").LifeDeskView["storage"];counts?:Counts;workCount:number;readingCount:number;full?:boolean;hasGarden?:boolean;hasPress?:boolean;
};
export function statusOf(d:DeskData):DeskStatus{
  return {counts:deskCounts(d),revision:d.revision,policy:d.policy,last:d.last,attempts:d.attempts,inFlight:d.inFlight,
    workCount:d.works.length,readingCount:d.readings.length,...(d.garden?{hasGarden:true}:{}),...(d.press?{hasPress:true}:{}),
    full:d.works.length>=LIFE_LIMITS.works && d.works.every(w=>w.withdrawn || w.editions.length>=LIFE_LIMITS.editions)};
}

export type DeskProjection=Pick<DeskData,"revision"|"references"|"conversationsFrom"|"policy"> & {
  items:{room?:string;sources:string[];cue:LifeCue;workId:string;parentId?:string;independentText?:true;influence?:{from:string;choice:"keep"|"adapt"|"leave"}}[];
  /** Visible editions for local refusal matching only. Never append old bodies to chat. */
  released:{workId:string;room?:string;sources:string[];title?:string;pages:Pick<LifeCue,"at"|"note"|"creation">[]}[];
  margins:{episode:string;cue:LifeCue}[];
  feeling?:{at:number;line:string;lasting?:boolean};
  rhythm?:ReturnType<typeof gardenCadences>;
};
/** An in-process index of eligible pages only. Recheck each room and source at every use. */
export function projectDesk(data:DeskData):DeskProjection{
  const items:DeskProjection["items"]=[];
  const released:DeskProjection["released"]=[];
  const margins:DeskProjection["margins"]=[];
  for(const w of data.works) {
    if(w.withdrawn || w.editions.some(e=>e.originRef))continue;
    const first=w.editions[0];
    const title=first && first.reach!=="private"?w.title:undefined;
    if(w.origin!=="story"){
      const pages=w.editions.flatMap(e=>e.by==="her" && (e.reach==="talk" || e.reach==="offer")?
        [{at:e.at,note:e.note,creation:!e.bodyPrivate && e.creation?.type!=="reading"?e.creation:undefined}]:[]);
      if(pages.length)released.push({workId:w.id,room:w.room,sources:w.sources,title,pages});
    }
    const last=w.editions.at(-1);
    if(!last || last.by!=="her" || (last.reach!=="talk" && last.reach!=="offer"))continue;
    // Spoilers and present-day interpretations never enter ordinary life or proactive candidates.
    if(w.origin==="story"){
      const link=w.rereading;
      const source=data.works.find(v=>v.id===link?.workId && !v.withdrawn && !v.room);
      if(link && source && currentEpisode(link) && last.reach==="talk" && last.kind==="reread" &&
        link.editions.every(id=>source.editions.some(e=>e.id===id && e.by==="her" && e.reach!=="private" && !e.bodyPrivate)))
        margins.push({episode:link.episode,cue:{id:last.id,at:last.at,kind:last.kind,note:last.note,self:true,offer:false}});
      continue;
    }
    // A hidden turn in between can reverse a decision. Never stitch two nonconsecutive
    // notes into an apparent cause and effect, or describe the private medium as public.
    const adjacent=w.editions.at(-2);
    const prior=adjacent?.by==="her" && adjacent.reach!=="private" && !adjacent.bodyPrivate?adjacent:undefined;
    const artifact=w.editions.slice().reverse().find(e=>e.by==="her" && !!e.creation);
    const medium=artifact && artifact.reach!=="private" && !artifact.bodyPrivate?artifact.creation?.type:undefined;
    const visible=artifact && (artifact.reach==="talk" || artifact.reach==="offer") && !artifact.bodyPrivate && medium!=="reading";
    const checked=latestFinding(w.editions);
    items.push({room:w.room,sources:w.sources,workId:w.id,parentId:w.responseTo?.workId,
      ...(data.policy.learnFromChoices!==false && visible && medium==="text" && artifact?.kind==="write" &&
        w.origin==="self" && !w.room && !w.sources.length && w.state!=="resting" &&
        (artifact.autonomy==="free" || artifact.autonomy==="authored") && !artifact.basedOn && !artifact.influence && !artifact.trial &&
        w.editions.every(e=>e.by==="her" && !e.studySource &&
          e.reach!=="private" && !e.bodyPrivate) ? {independentText:true as const}:{}),
      influence:visible && artifact===last && last.influence ? {from:last.influence.from,choice:last.influence.choice}:undefined,
      cue:{id:last.id,at:last.at,self:w.origin==="self",offer:last.reach==="offer",
      title,kind:last.kind,note:last.note,offshoot:!!w.responseTo,
      ...(last.tookUp && visible && artifact===last && title && !w.room && w.origin==="self" &&
        data.policy.learnFromChoices!==false?{tookUp:true as const}:{}),
      medium,adaptation:!!visible && w.editions.some(e=>e.kind==="read") && w.editions.some(e=>e.kind==="write"),
      found:!!visible && w.editions.some(e=>e.kind==="keep"),creation:visible?artifact.creation:undefined,created:visible?artifact.at:undefined,
      observed:checked && checked.found.reach!=="private" && (visible || checked.found===last && medium==="reading") &&
        shareableFinding(w.editions,checked.version)?
        checked.result:undefined,
      trials:visible && artifact===last ? trialHistory(w.editions) : undefined,
      change:visible && artifact===last ? textChange(prior,last) : undefined,
      previous:prior ? {at:prior.at,note:prior.note} : undefined}});
  }
  if (pressEnabled(data.policy) && data.press) {
    const pages=data.press.issues.flatMap(issue=>{
      const review=issue.review;
      const told=review?.telling;
      if (!review || !told || !printableTelling(told.line) || !issue.edition || issue.visits.length!==3 ||
          review.at<issue.visits[2].at || !["talk","offer"].includes(told.reach)) return [];
      const {written,returns}=pressFacts(issue);
      return [{id:"press-"+issue.number+"-"+review.at,at:review.at,kind:"revisit" as const,self:true,
        title:"三日小刊",offer:told.reach==="offer",note:told.line,press:{written,returns}}];
    });
    const cue=pages.at(-1);
    if (cue) {
      items.push({workId:"little-press",sources:[],cue});
      released.push({workId:"little-press",sources:[],title:cue.title,pages:pages.map(p=>({at:p.at,note:p.note}))});
    }
  }
  let feeling:DeskProjection["feeling"];
  if(grows(data.policy) && data.garden){
    const {visits,outlooks}=data.garden;
    const at=outlooks.at(-1)?.at;
    const line=at && innerWeather(data.garden,at,true);
    const formed=data.garden.dispositions?.at(-1)?.at;
    const lasting=formed && disposition(data.garden,Math.max(formed,at??0),true);
    if(lasting)feeling={line:lasting,at:formed!,lasting:true};
    else if(line)feeling={line,at:at!};
    // At most one current telling. A private later response never exposes
    // the earlier intention, history, or the result of the current turn.
    const pages=visits.flatMap((v,i)=>{
      const r=v.response,prior=visits[i-1];
      if(!r || !(r.reach==="talk" || r.reach==="offer") || !prior?.result ||
         r.to!==prior.id || prior.at>=v.at)return [];
      return [{id:v.id,at:v.at,note:r.line,self:true,offer:r.reach==="offer",title:"潮汐花圃",
        kind:"revisit" as const,garden:{at:prior.at,result:prior.result}}];
    });
    const cue=pages.at(-1);
    if(cue){
      items.push({workId:"tide-garden",sources:[],cue});
      released.push({workId:"tide-garden",sources:[],title:cue.title,pages:pages.map(p=>({at:p.at,note:p.note}))});
    }
  }
  const rhythm=grows(data.policy) && data.garden?gardenCadences(data.garden.visits):undefined;
  return {revision:data.revision,policy:data.policy,conversationsFrom:data.conversationsFrom,references:data.references,items,margins,released,
    ...(feeling?{feeling}:{}),...(rhythm?.length?{rhythm}:{})};
}
