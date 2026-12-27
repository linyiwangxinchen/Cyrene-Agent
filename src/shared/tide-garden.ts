/** A small digital garden. A tide is drawn after the move, never supplied by the model. */
export const flowerColors = ["杏", "蓝", "白"] as const;
export type FlowerColor = (typeof flowerColors)[number];
export type Tide = "high" | "low" | "gentle";
export const tideNames = { high:"涨潮", low:"退潮", gentle:"缓流" } as const;
export type FloatChoice = { mode:"moor"|"drift"; cell:number; color:FlowerColor };
export type Bloom = { color:FlowerColor; age:number };
export type Pond = (Bloom|null)[];
export type GardenVisit = {
  number?:number;
  landed?:number;
  id:string;
  at:number;
  /** What she set out to try. Not a statement that it happened. */
  aim:string;
  intention:string;
  move?:FloatChoice;
  end?:"done"|"leave"|"pause";
  until?:number;
  tide?:Tide;
  pond:Pond;
  result?:string;
  /** A later response to a specific receipt, possibly for herself alone. */
  response?:{to:string; line:string; reach:"private"|"talk"|"offer"};
};
export type Outlook = {
  compact?:true;
  at:number;
  from:string[];
  /** Decisions are about an interpretation. Evidence of what happened is never rewritten. */
  change:"begin"|"hold"|"revise"|"release"|"unsure";
  reading:string;
  exception?:string;
  /** A short present-tense feeling. Only this part is eligible for transfer. */
  feeling?:string;
  forChat?:true;
};
export type Disposition = {
  at:number;
  from:number[];
  doubt?:number;
  line?:string;
  forChat?:boolean;
};
export type TideGarden = {
  dispositions?:Disposition[];
  visits:GardenVisit[];
  passedAt?:number;
  pauseAfterRest?:{until:number;count:number};
  outlooks:Outlook[];
};
export function flowerMap(pond:Pond) {
  return pond.map((b,i)=>(i+1)+(b?b.color+"余"+(6-b.age):"空")).join(" ");
}

/** Nine numbered berths in a ring. Hues persist for six turns. A flower landing
 * on a different hue produces the third hue. Nothing happens during shutdown. */
export function castFlower(before:Pond|undefined, move:FloatChoice, tide:Tide) {
  const pond:Pond=Array.from({length:9},(_,i)=>{
    const b=before?.[i];
    return b && b.age<5?{color:b.color,age:b.age+1}:null;
  });
  const lost=move.mode==="moor"?tide==="low":tide==="high";
  const origin=move.cell+"号的"+move.color+"色浮花";
  const start=tideNames[tide]+"，"+origin;
  if(lost)return {pond,result:start+(move.mode==="moor"?"系在原处，退水时搁浅了":"随流漂出了花圃")};
  const index=(move.cell-1+(move.mode==="moor"?0:tide==="gentle"?1:2))%9;
  const prior=pond[index]?.color;
  const crossed=prior && prior!==move.color;
  const color=crossed?flowerColors.find(c=>c!==prior && c!==move.color)!:move.color;
  pond[index]={color,age:0};
  const detail=crossed?"，和原来的"+prior+"色相叠，变成"+color+"色":prior?"，给同色的花续了光":"";
  return {pond,landed:index+1,result:start+(move.mode==="moor"?"系住了":"漂到"+(index+1)+"号")+detail};
}
