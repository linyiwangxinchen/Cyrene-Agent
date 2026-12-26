import type { LifeCreation, LifeEdition, LifePreference } from "../../shared/personal-life";
import type { StoredWork } from "./store";

const DAY=86_400_000;
const horizon=180*DAY;
const halfLife=45*DAY;
const axes=[["speech","narration"],["lines","paragraphs"],["trim","expand"],["words","images"],
  ["dialogue","indirect"],["return","begin"]] as const;
type Axis=typeof axes[number][0];
type Signals=Partial<Record<Axis,1|-1>>;
type Sample={work:string;edition:string;at:number;key:string;signals:Signals;title?:string};
type Weight={axis:Axis;value:number;view:LifePreference};
export type Taste={weights:Weight[]; interests:Map<string,number>};

function size(text:string){return Array.from(text.replace(/\s/gu,"")).length;}

/** Mechanical properties of completed writing. No inference about meaning, mood or why a piece was made. */
export function textSignals(text:string,prior?:string):Signals {
  const result:Signals={};
  const n=size(text);
  if(n<16)return result;
  const lines=text.trim().split(/\n+/u).map(line=>line.trim()).filter(Boolean);
  // Quoted titles, dangling quotation marks and one-word labels are inconclusive.
  const last=lines.at(-1)!;
  if (/(?:“[^“”]{2,}”|「[^「」]{2,}」|"[^"\n]{2,}")[。！？…!?.,]*$/u.test(last)) result.speech=1;
  else if (/[。！？…!?.]$/u.test(last) && !/["”」][。！？…!?.]*$/u.test(last)) result.speech=-1;
  if(n>=32)result.dialogue=/(?:“[^“”\n]{2,}”|「[^「」\n]{2,}」|"[^"\n]{2,}")/u.test(text)?1:-1;
  if(n>=38){
    if(lines.length>=3 && n/lines.length<=28)result.lines=1;
    if(n/lines.length>=38)result.lines=-1;
  }
  if(prior){
    const before=size(prior);
    if(before>=20 && Math.abs(n-before)>=Math.max(8,before*.18))result.trim=n<before?1:-1;
  }
  return result;
}

function visual(c:LifeCreation){return c.type==="pattern" || c.type==="sketch";}
function identity(c:LifeCreation){
  return c.type==="text"?c.text.normalize("NFKC").replace(/[\s\p{P}]/gu,"").toLowerCase():JSON.stringify(c);
}
function medium(c:LifeCreation){return c.type==="text"?1:visual(c)?-1:undefined;}

/** Keep the latest independent measurement of each trait in each work. Revisiting,
 * changing medium or saving a suggested draft neither refreshes nor erases older evidence. */
function independent(w:StoredWork,now:number):Sample[] {
  if(w.origin!=="self" || w.room || w.responseTo || w.sources.length || w.withdrawn ||
    w.changedAt>now || now-w.changedAt>horizon || w.state==="resting" ||
    (w.editions.at(-1)?.setAsideUntil??0)>now)return [];
  const own=(e:LifeEdition)=>!e.basedOn && !e.influence && !e.trial &&
    (e.autonomy==="free" || e.autonomy==="authored" && e.kind==="write");
  const samples:Sample[]=[],seen=new Set<string>();
  const latest=new Map<Axis,Sample>();
  let prior:LifeEdition|undefined;
  for(const e of w.editions){
    if(e.at>now || e.by!=="her" || e.exercise || e.studySource)return [];
    const c=e.creation;
    if(!c)continue;
    const previous=prior;
    prior=undefined;
    if(!medium(c))continue;
    const key=identity(c);
    if(!key || seen.has(key))continue;
    seen.add(key);
    if(!own(e))continue;
    prior=e;
    if(now-e.at>horizon)continue;
    const before=previous?.creation;
    const signals:Signals=c.type==="text"?textSignals(c.text,before?.type==="text"?before.text:undefined):{};
    if(e.autonomy==="free" && e.opportunity)signals.return=e.opportunity==="continue"?1:-1;
    if(previous?.autonomy==="free" && e.autonomy==="free" && e.at-previous.at>=DAY && before && medium(before)===medium(c))
      signals.words=medium(c);
    const row:Sample={work:w.id,edition:e.id,at:e.at,key,signals,title:e===w.editions[0]?w.title:undefined};
    for(const [axis] of axes)if(signals[axis]){
      const older=latest.get(axis);
      if(older)delete older.signals[axis];
      latest.set(axis,row);
    }
    samples.push(row);
  }
  return samples.filter(r=>r.title || Object.keys(r.signals).length);
}

function summarize(rows:Sample[],now:number):Weight[] {
  const out:Weight[]=[];
  for(const [axis,opposite] of axes){
    const days=new Map<number,Sample[]>();
    const unique=new Map<string,Sample>();
    for(const r of rows){
      if(!r.signals[axis] || unique.has(r.key))continue;
      unique.set(r.key,r);
      const day=Math.floor(r.at/DAY);
      const bucket=days.get(day)??[];
      bucket.push(r);days.set(day,bucket);
    }
    let net=0,total=0;
    // Collapse bursts on the same day; contradictory actions dilute one another.
    for(const group of days.values()){
      const weight=2**(-(now-group[0].at)/halfLife);
      net+=weight*group.reduce((n,r)=>n+r.signals[axis]!,0)/group.length;
      total+=weight;
    }
    const direction=net>0?1:-1;
    const support=[...unique.values()].filter(r=>r.signals[axis]===direction);
    const contrary=[...unique.values()].filter(r=>r.signals[axis]===-direction);
    const dates=new Set(support.map(r=>Math.floor(r.at/DAY)));
    if(dates.size<3 || support[0].at-support.at(-1)!.at<2*DAY || Math.abs(net)<1.2 || Math.abs(net)<total*.32)continue;
    // Bounded evidence with a neutral prior, no permanent preference bits.
    const value=net/(total+2)*Math.min(1,Math.abs(net)/3);
    out.push({axis,value,view:{kind:direction>0?axis:opposite,support:support.length,contrary:contrary.length,
      latest:support[0].at,examples:support.slice(0,3).map(r=>({workId:r.work,editionId:r.edition}))}});
  }
  return out.sort((a,b)=>Math.abs(b.value)-Math.abs(a.value));
}

const normalized=(text:string)=>text.normalize("NFKC").toLowerCase().slice(0,72);
function titleFragments(title:string){
  const tokens=new Set<string>();
  for(const word of normalized(title).match(/[\p{Script=Han}]{2,}|[a-z]{4,}/gu)??[]){
    if(/^[a-z]/u.test(word))tokens.add(word);
    else for(let i=1;i<word.length;i++){
      const term=word.slice(i-1,i+1);
      if(!/[的了一和有个第这那我你他她它在是与]/u.test(term) && term!=="题名")tokens.add(term);
    }
  }
  return tokens;
}

/** Rebuild from the current, revocable notebook. Never store a second copy of a topic or prompt it. */
export function tasteOf(works:readonly StoredWork[],now:number):Taste {
  const rows=works.flatMap(w=>independent(w,now)).sort((a,b)=>b.at-a.at);
  const seen=new Set<string>();
  const terms=new Map<string,Map<number,number>>();
  const titles=new Set<string>();
  for(const r of rows){
    if(!r.title || seen.has(r.key) || titles.has(normalized(r.title)))continue;
    seen.add(r.key);
    titles.add(normalized(r.title));
    for(const term of titleFragments(r.title)){
      const days=terms.get(term)??new Map<number,number>();
      days.set(Math.floor(r.at/DAY),r.at);terms.set(term,days);
    }
  }
  const interests=new Map<string,number>();
  for(const [term,days] of terms)if(days.size>=3){
    const weight=[...days.values()].reduce((v,at)=>v+2**(-(now-at)/halfLife),0);
    if(weight>=1.4)interests.set(term,weight/(weight+2));
  }
  return {weights:summarize(rows,now),interests};
}

function affinity(taste:Taste,signals:Signals) {
  let result=0,count=0;
  for(const {axis,value} of taste.weights)if(signals[axis]){
    // Quoted speech at the end is also dialogue. Do not count the same contrast twice.
    if(axis==="dialogue" && signals.speech && taste.weights.some(w=>w.axis==="speech"))continue;
    result+=value*signals[axis]!;count++;
  }
  return count?result/Math.sqrt(count):0;
}

/** Preserve unstructured time and an opportunity to change her mind even after a strong run. */
export function blankChance(taste:Taste){
  const returning=taste.weights.find(w=>w.axis==="return")?.value??0;
  return returning<0 ? .115-.24*returning : .115-.075*returning;
}

/** Return odds only. Private phrases, scores and explanations never enter the messages. */
export function attentionFactor(taste:Taste,w:StoredWork){
  if(w.state!=="open" || w.origin!=="self" || w.room || w.withdrawn || w.sources.length)return 1;
  const page=w.editions.at(-1);
  if(!page || page.by!=="her")return 1;
  const c=page.creation;
  const signals:Signals=c?.type==="text"?textSignals(c.text):{};
  if(c && medium(c))signals.words=medium(c);
  let interest=0;
  if(taste.interests.size)for(const term of titleFragments(w.title))interest=Math.max(interest,taste.interests.get(term)??0);
  return Math.exp(Math.min(1.1,Math.max(-.9,affinity(taste,signals)+interest)));
}

/** Two equally welcome private drafts. No changing the author's single, deliberate choice.
 * Symmetric and bounded: each draft always has at least a one in five chance. */
export function firstDraftChance(taste:Taste,first:string,second:string,prior?:string){
  const a=textSignals(first,prior),b=textSignals(second,prior);
  // Require an actual contrast, not a missing measurement.
  const contrast:Signals={};
  for(const {axis} of taste.weights)if(a[axis] && b[axis] && a[axis]!==b[axis])contrast[axis]=a[axis];
  return .5+.30*Math.max(-1,Math.min(1,affinity(taste,contrast)*1.2));
}

export type ShareableSample={id:string;at:number;creation?:LifeCreation};
export function spokenHabits(visible:readonly ShareableSample[],now:number){
  const seen=new Set<string>();
  const rows:Sample[]=[];
  for(const c of [...visible].sort((a,b)=>b.at-a.at)){
    if(c.at>now || now-c.at>horizon || c.creation?.type!=="text")continue;
    const key=identity(c.creation);
    if(!key || seen.has(key))continue;
    seen.add(key);
    rows.push({work:c.id,edition:c.id,at:c.at,key,signals:textSignals(c.creation.text)});
  }
  return summarize(rows,now).map(({view,axis,value})=>({
    ...view,exception:rows.find(r=>r.signals[axis]===-Math.sign(value))?.edition,
  }));
}
