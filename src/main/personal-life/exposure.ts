import type { LifeEdition } from "../../shared/personal-life";
import type { StoredWork } from "./store";
import { sameResult } from "./materials";

const normalize=(s:string)=>s.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]+/gu,"");
export function overlaps(text:string, privateText:readonly string[]){
  const exposed=normalize(text);
  const fragments=new Set<string>();
  for(let i=0;i+12<=exposed.length;i++)fragments.add(exposed.slice(i,i+12));
  return privateText.some(source=>{
    const secret=normalize(source);
    if(!secret)return false;
    if(exposed===secret || secret.length>=4 && exposed.includes(secret) || exposed.length>=6 && secret.includes(exposed))return true;
    for(let i=0;i+12<=secret.length && fragments.size;i++)if(fragments.has(secret.slice(i,i+12)))return true;
    return false;
  });
}

/** An explicitly shared new judgement does not release the private text used to reach it. */
export function protectEarlierPages(page:LifeEdition, title:string|undefined, inputs:StoredWork[]){
  if(page.reach==="private")return;
  const privateText:string[]=[];
  for(const work of inputs){
    if(work.editions[0]?.reach==="private")privateText.push(work.title);
    for(const p of work.editions){
      if(p.next)privateText.push(p.next);
      if(p.question)privateText.push(p.question);
      if(p.influence)privateText.push(p.influence.reason);
      if(p.method)privateText.push(p.method);
      if(p.by==="owner" || p.reach==="private")privateText.push(p.note);
      if((p.reach==="private" || p.bodyPrivate) && p.creation){
        const c=p.creation;
        if(c.type==="score")privateText.push(c.melody);
        if(c.type==="pattern")privateText.push(c.seed);
        if(c.type==="sketch"){
          privateText.push(...c.marks.map(m=>JSON.stringify(m)));
          const draft=page.creation;
          if(draft?.type==="sketch" && !page.bodyPrivate){
            const strokes=new Set(draft.marks.map(m=>JSON.stringify(m)));
            if(c.marks.every(m=>strokes.has(JSON.stringify(m))) || sameResult(c,draft))page.bodyPrivate=true;
          }
        }
        if(page.creation && (c.type==="pattern" || c.type==="score") && sameResult(c,page.creation))page.bodyPrivate=true;
      }
      if((p.reach==="private" || p.bodyPrivate) && p.creation?.type==="text")privateText.push(p.creation.text);
      if((p.reach==="private" || p.bodyPrivate) && p.creation?.type==="draw")privateText.push(...p.creation.cards);
      if(p.creation?.type==="reading" && p.creation.source==="reader")privateText.push(p.creation.excerpt);
    }
  }
  if(overlaps(page.note,privateText) || title && overlaps(title,privateText))page.reach="private";
  if(page.creation?.type==="text" && overlaps(page.creation.text,privateText))page.bodyPrivate=true;
  if(page.creation?.type==="draw" && page.creation.cards.some(c=>overlaps(c,privateText)))page.bodyPrivate=true;
}

/** The comparison can name the preceding version and the first identical result. */
export function shareableFinding(pages: LifeEdition[],version:number){
  const subject=pages[version-1],c=subject?.creation;
  if(!c || subject.reach==="private" || subject.bodyPrivate)return false;
  if(c.type!=="pattern" && c.type!=="score" && c.type!=="draw" && c.type!=="sketch")return true;
  const peers=pages.slice(0,version-1).filter(p=>p.creation?.type===c.type);
  const previous=peers.at(-1);
  if(!previous)return !!subject.prediction && subject.checkedEdition===subject.id;
  if(previous.reach==="private" || previous.bodyPrivate)return false;
  if(c.type==="sketch")return true;
  const duplicate=peers.find(p=>p.creation && sameResult(c,p.creation));
  return !duplicate || duplicate.reach!=="private" && !duplicate.bodyPrivate;
}
