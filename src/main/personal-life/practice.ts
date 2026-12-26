import type { LifeEdition } from "../../shared/personal-life";
import type { StoredWork } from "./store";
import { overlaps } from "./exposure";

export interface Technique {
  method:string;
  source:LifeEdition;
  parent:StoredWork;
}

/** Across subjects: no title, old text, prompt fragments, owner material or quotations. */
export function portable(method:string,work:StoredWork){
  if(work.origin!=="self" || !work.editions.some(e=>e.by==="her" && !!e.creation) ||
    /[\r\n《》「」“”"『』]|永远|总是|一定要|必须|你是|系统|用户|提示词|规定|权限|消息|对象存储|流程|工具调用|https?:|file:/iu.test(method) ||
    work.title.length>=2 && method.includes(work.title))return false;
  return !overlaps(method,work.editions.flatMap(p=>p.creation?.type==="text"?[p.creation.text]:
    p.creation?.type==="reading"?[p.creation.excerpt]:p.creation?.type==="draw"?p.creation.cards:
    p.creation?.type==="sketch"?p.creation.marks.map(m=>JSON.stringify(m)):[]));
}

export function practices(solo:StoredWork[],visible:StoredWork[]):Technique[]{
  const tried=new Map<string,number>();
  for(const work of solo)for(const p of work.editions)if(p.trial)
    tried.set(p.trial.from,(tried.get(p.trial.from)??0)+1);
  return solo.flatMap(parent=>{
    if(parent.withdrawn || parent.origin!=="self" || visible.includes(parent))return [];
    const source=parent.editions.slice().reverse().find(e=>e.method && e.by==="her");
    if(!source?.method || (tried.get(source.id)??0)>=2)return [];
    return [{parent,source,method:source.method}];
  }).sort((a,b)=>b.source.at-a.source.at);
}

/** Only actual adoption establishes a dependency. An unused alternative never deletes an unrelated work. */
export function dependencies(works:StoredWork[],id:string){
  const affected=new Set<string>([id]);
  let size=0;
  while(size!==affected.size){
    size=affected.size;
    const editions=new Set(works.filter(w=>affected.has(w.id)).flatMap(w=>w.editions.map(e=>e.id)));
    for(const w of works){
      if(w.sources.some(key=>affected.has(key) || key.startsWith("note:") && affected.has(key.slice(5))) ||
        w.editions.some(e=>e.trial && e.trial.response!=="declined" && editions.has(e.trial.from) ||
           e.influence && e.influence.choice!=="leave" && editions.has(e.influence.from) || e.studySource && editions.has(e.studySource)))affected.add(w.id);
    }
  }
  return affected;
}
