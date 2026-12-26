import type { GardenVisit } from "../../shared/tide-garden";
import type { LifeCue } from "./chat";

const day=86_400_000;
export type Cadence={at:number;ends:string;pauses:string};
/** Only punctuation from individually released lines, not even word lengths.
 * Quotes, punctuation inside quotations, smileys and direct address do not travel. */
export function cadence(line:string,at:number):Cadence|undefined{
  const text=line.replace(/「[^」]*」|“[^”]*”|『[^』]*』/gu,"").trim();
  if(text.length<8)return;
  const ends=text.match(/[。！？…～♪]+$/u)?.[0]?.slice(-2);
  if(!ends)return;
  return {at,ends,pauses:(text.slice(0,-ends.length).match(/[，。！？、…]/gu)??[]).slice(0,5).join("")};
}
export function gardenCadences(visits:GardenVisit[]){
  return visits.flatMap((v,i)=>{
    const response=v.response;
    if(!response || !["talk","offer"].includes(response.reach) || response.to!==visits[i-1]?.id)return [];
    const c=cadence(response.line,v.at);
    return c?[c]:[];
  }).slice(-16);
}
export function phrasing(visible:LifeCue[],recent:Cadence[],now:number){
  const rows=visible.flatMap(c=>{
    if(c.garden || !c.self || c.offshoot)return [];
    const item=cadence(c.note,c.at);
    return item?[item]:[];
  }).concat(recent).filter(c=>now>=c.at && now-c.at<=120*day).sort((a,b)=>b.at-a.at);
  const samples=Array.from(new Map(rows.slice().reverse().map(c=>[Math.floor(c.at/day),c])).values()).slice(-12);
  if(samples.length<3 || samples.at(-1)!.at-samples[0].at<6*day)return;
  // Recency-weighted typical ending, with a contrary observation allowed.
  const counts=new Map<string,number>();
  let sum=0;
  for(const s of samples){
    const weight=2**(-(now-s.at)/(45*day));
    sum+=weight;
    counts.set(s.ends,(counts.get(s.ends)??0)+weight);
  }
  const [ending,weight]=[...counts].sort((a,b)=>b[1]-a[1])[0];
  const matching=samples.filter(s=>s.ends===ending);
  if(matching.length<2 || weight<sum*.4)return;
  const gestures=matching.slice(-2).map(s=>(s.pauses+s.ends).split("").map(p=>"～♪".includes(p)?p:"﹍"+p).join(""));
  return [...new Set(gestures)].join("　");
}
