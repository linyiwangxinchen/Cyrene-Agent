import type { LifeCue } from "./chat";
import { LIFE_LIMITS } from "../../shared/personal-life";
import { latestFinding } from "./materials";
import { shareableFinding } from "./exposure";
import { currentEpisode } from "./rereading";
import type { DeskData } from "./store";

export type DeskStatus=Pick<DeskData,"revision"|"policy"|"last"|"attempts"|"inFlight"> & {
  workCount:number;readingCount:number;full?:boolean;
};
export function statusOf(d:DeskData):DeskStatus{
  return {revision:d.revision,policy:d.policy,last:d.last,attempts:d.attempts,inFlight:d.inFlight,
    workCount:d.works.length,readingCount:d.readings.length,
    full:d.works.length>=LIFE_LIMITS.works && d.works.every(w=>w.withdrawn || w.editions.length>=LIFE_LIMITS.editions)};
}

export type DeskProjection=Pick<DeskData,"revision"|"references"|"conversationsFrom"|"policy"> & {
  items:{room?:string;sources:string[];cue:LifeCue;workId:string;parentId?:string}[];
  /** Visible editions for local refusal matching only. Never append old bodies to chat. */
  released:{workId:string;room?:string;sources:string[];title?:string;pages:Pick<LifeCue,"at"|"note"|"creation">[]}[];
  margins:{episode:string;cue:LifeCue}[];
};
/** An in-process index of eligible pages only. Recheck each room and source at every use. */
export function projectDesk(data:DeskData):DeskProjection{
  const items:DeskProjection["items"]=[];
  const released:DeskProjection["released"]=[];
  const margins:DeskProjection["margins"]=[];
  for(const w of data.works) {
    if(w.withdrawn)continue;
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
    items.push({room:w.room,sources:w.sources,workId:w.id,parentId:w.responseTo?.workId,cue:{id:last.id,at:last.at,self:w.origin==="self",offer:last.reach==="offer",
      title,kind:last.kind,note:last.note,offshoot:!!w.responseTo,
      medium,adaptation:!!visible && w.editions.some(e=>e.kind==="read") && w.editions.some(e=>e.kind==="write"),
      found:!!visible && w.editions.some(e=>e.kind==="keep"),creation:visible?artifact.creation:undefined,created:visible?artifact.at:undefined,
      observed:checked && checked.found.reach!=="private" && (visible || checked.found===last && medium==="reading") &&
        shareableFinding(w.editions,checked.version)?
        checked.result:undefined,
      previous:prior ? {at:prior.at,note:prior.note} : undefined}});
  }
  return {revision:data.revision,policy:data.policy,conversationsFrom:data.conversationsFrom,references:data.references,items,margins,released};
}
