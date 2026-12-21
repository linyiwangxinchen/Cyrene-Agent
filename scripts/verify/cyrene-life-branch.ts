import fs from "node:fs";
import path from "node:path";
import { digest, type Request, type Turn } from "./cyrene-free";
import { checked, type Call } from "./cyrene-life-transport";

export interface Branch {
  source:string;
  turn:number;
  day:number;
  key:string;
  count:number;
  prefix:string;
}

type Conditions={person:string;seed:number;arm:string;full:boolean;optional?:boolean;friend?:boolean;
  live:boolean;days:number;model:string;codex:string;context:number;label:string};

/** Verify the requests leading up to a specific incoming message. Do not load a later
 * reply or a final state into the study. Recreate the database by processing events in order. */
export function replayPrefix(dir:string,source:string,turn:number,here:Conditions,clean:(v:string)=>boolean){
  checked(/^[a-z0-9][a-z0-9_-]{0,47}$/iu.test(source) && source!==here.label && Number.isSafeInteger(turn) && turn>0,"PREFIX");
  const file=path.join(dir,source+".json");
  checked(!fs.lstatSync(file).isSymbolicLink(),"PREFIX");
  const old=JSON.parse(fs.readFileSync(file,"utf8")) as {
    setup:Conditions & {opening?:string;branch?:Branch};calls:Call[];status:string;turns:Turn[];seal?:string;
  };
  const s=old.setup,t=old.turns[turn-1];
  checked((old.status==="running" || old.status==="done" && old.seal===digest({...old,seal:undefined})) &&
    s.label===source && !s.opening && !s.branch && s.seed===here.seed && s.arm===here.arm && s.person===here.person &&
    !!s.friend===!!here.friend && !!s.optional===!!here.optional && !!s.full===here.full &&
    t?.index===turn-1 && t.day<=here.days && here.days<=s.days &&
    (!here.live || s.live && s.model===here.model && s.codex===here.codex && s.context===here.context),"PREFIX_CONDITIONS");
  const local=old.turns.slice(0,turn-1).filter(p=>p.day===t.day).length;
  const key=t.day+"/"+local+"/cyrene",count=old.calls.findIndex(c=>c.key===key);
  checked(count>0,"PREFIX_LENGTH");
  // A snapshot can still be running. Only a fully written incoming turn may anchor
  // a branch. The reader checks this exact prefix against the finished source.
  const prior=old.calls.slice(0,count);
  const steps=prior.filter(c=>c.text || c.failure==="LOSS");
  checked(steps.at(-1)?.key===t.day+"/"+local+"/partner" && steps.at(-1)?.text===t.user &&
    clean(JSON.stringify(prior)),"PREFIX_TARGET");
  const meta:Branch={source,turn,day:t.day,key,count,prefix:digest(prior)};
  let index=0,started=false,invalid=false;
  const wrap=(request:Request):Request=>async(k,body)=>{
    if(!started){
      checked(!invalid,"PREFIX_CHANGED");
      const saved=steps[index];
      if(saved){
        const hash=digest({key:k,model:s.model,version:s.codex,context:s.context,body});
        // Invalid solitary actions may be caught by the app. Latch the failure before throwing.
        if(saved.key!==k || saved.hash!==hash){invalid=true;throw Error("LIFE_PREFIX_CHANGED");}
        index++;
        if(saved.text)return saved.text;
        throw Error("LIFE_LOSS");
      }
      checked(k===key,"PREFIX_FORK");
      started=true;
    }
    return request(k,body);
  };
  return {meta,horizon:s.days,wrap,started:()=>started && !invalid};
}
