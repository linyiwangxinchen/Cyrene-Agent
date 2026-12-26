import type {LifeEdition} from "../../shared/personal-life";
import type {StoredWork} from "./store";
import {checkGuess, textChange} from "./experience";
import {portable} from "./practice";

type Encounter={parent:StoredWork;page:LifeEdition;material:ReturnType<typeof observedResult>;privateStudy?:boolean};
const day=86400000;

/** Regenerate the observation from the artifact. No conclusions supplied by a model. */
export function observedResult(page:LifeEdition){
  const c=page.creation;
  if(!c || page.by!=="her")return;
  const attempt=page.prediction && page.checkedEdition===page.id && checkGuess(page.prediction,c);
  if(attempt)return attempt.observation.text;
  if(c.type==="draw" && page.kind==="draw")return "本地抽到的签 "+JSON.stringify(c.picks.slice(0,3).map(i=>c.cards[i]));
  if(c.type==="pattern" && page.kind==="pattern")return "十六行中非底色 "+c.counts.slice(1).reduce((a,b)=>a+b,0)+" 格";
  if(c.type==="text" && page.kind==="write")return "写下 "+[...c.text.replace(/\s/gu,"")].length+" 个非空白字符";
  if(c.type==="sketch")return "在格纸上画了 "+c.marks.length+" 笔";
}

export function questionWeight(work:StoredWork,at:number){
  const last=work.editions.at(-1);
  if(!last || work.state!=="open" || work.origin!=="self" || !last.question ||
      (last.setAsideUntil??0)>at || last.at>at || work.glance && work.glance.at>=last.at)return 1;
  const trial=last.checkedEdition===last.id && checkGuess(last.prediction,last.creation);
  const surprise=trial && trial.result!==trial.prediction.value;
  // A question has a limited lifetime. A surprising result only matters if she cared to ask.
  const elapsed=Math.max(0,at-(last.setAsideUntil??last.at))/day;
  return 1+(surprise?5:2)*Math.max(0,1-elapsed/14);
}

// A closed work can inform private practice without her having filled in any
// special field. A comparison must come from real, consecutive authored pages.
function closingReflection(w:StoredWork){
  const [a,b,closing]=w.editions.slice(-3);
  if(w.state!=="finished" || closing?.kind!=="finish" || !closing.note || a?.by!=="her" ||
      b?.by!=="her" || !b.creation || !a.creation || b.at<=a.at || closing.at<=b.at)return;
  const delta=textChange(a,b);
  if(!delta?.changed)return;
  return "两次实际改稿："+delta.summary+"。收笔时自己的判断："+closing.note.slice(0,140);
}

/** A bounded, optional recollection on a different piece. An invitation, a
 * conversation, private rough work and user submissions are never sources. */
export function encounters(works:StoredWork[],visible:StoredWork[],at:number):Encounter[]{
  const tried=new Map<string,number>();
  for(const w of works)for(const p of w.editions)if(p.influence){
    const id=p.influence.from;
    tried.set(id,p.influence.choice==="leave"?Infinity:(tried.get(id)??0)+1);
  }
  const order=new Map(visible.map(w=>[w.id,w]));
  const out:Encounter[]=[];
  for(const parent of works){
    if(order.has(parent.id)||parent.withdrawn||parent.room||parent.origin!=="self"||parent.sources.length||
       parent.state==="resting")continue;
    const page=parent.editions.at(-1);
    if(!page || page.at>at-6*3600000 || at-page.at>60*day || (page.setAsideUntil??0)>at ||
       (tried.get(page.id)??0)>=2)continue;
    const reflection=!visible.length && closingReflection(parent);
    if(reflection){
      out.push({parent,page,material:reflection,privateStudy:true});
      continue;
    }
    if(page.reach==="private" || page.bodyPrivate || parent.editions[0]?.reach==="private" ||
      !(page.question || page.prediction || page.method || page.creation?.type==="draw"))continue;
    const material=observedResult(page);
    if(material)out.push({parent,page,material});
  }
  return out.sort((a,b)=>b.page.at-a.page.at).slice(0,12);
}

export function encounterMaterial(e:Encounter){
  if(e.privateStudy)return {自己的旧稿:e.material};
  const c=e.page.creation;
  return {当时想试:e.page.note,当时有个问题:e.page.question,实物核对:e.material,
    当时的做法:e.page.method && portable(e.page.method,e.parent)?e.page.method:undefined,
    图案参数:c?.type==="pattern"?{规则:c.rule,第一行:c.seed}:undefined};
}

export type {Encounter};
