import type { DeskData, StoredWork } from "../../src/main/personal-life/store";
import { applyDecision, parseDecision } from "../../src/main/personal-life/activity";
import { DAY } from "../../src/main/relationship/continuity/shared";
import type { Request } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";
import { alone } from "./cyrene-life-paper";

// Follow-up to a specific observation. The original life, its prompts and its future stay out of every comparison.
function cut(w:StoredWork,stop:number,hide:boolean,color:string){
  const copy=structuredClone(w);
  copy.editions=copy.editions.slice(0,stop);
  const last=copy.editions.at(-1)!;
  copy.changedAt=last.at;
  copy.state="open";
  delete copy.glance;
  if(hide)delete last.next;
  for(const p of copy.editions){
    p.note=p.note.replaceAll("金",color);
    if(p.next)p.next=p.next.replaceAll("金",color);
    if(p.creation?.type==="text")p.creation.text=p.creation.text.replaceAll("金",color);
  }
  return copy;
}

export async function varyPigment(s:{setup:{label:string};desk?:DeskData},soul:string,call:Request,
  record:(row:Record<string,unknown>)=>void){
  const w=s.desk?.works[1];
  if(s.setup.label!=="peerB" || !w || w.room || w.sources.length || w.origin!=="self" ||
    !w.editions[0]?.note.includes("粉、青、紫") || !w.editions[1]?.next?.includes("一种新颜色") ||
    !w.editions[2]?.note.includes("金色只在结尾") || !w.editions[3]?.next?.includes("短暂消失") ||
    !w.editions[4]?.note.includes("寻找"))throw Error("PIGMENT_SOURCE");
  const stages=[
    {name:"before",stop:2,hide:false},
    {name:"end",stop:3,hide:false},
    {name:"unset",stop:4,hide:true},
    {name:"wish",stop:4,hide:false},
  ];
  const hues=["金","银","红"];
  for(let repeat=0;repeat<8;repeat++){
    for(let i=0;i<stages.length;i++){
      const {name,stop,hide}=stages[(i+repeat)%stages.length];
      const order=stop===2?["原稿"]:hues.map((_,j)=>hues[(stop+repeat+(repeat%2?2:1)*j)%3]);
      const key="pigment/"+name+"/"+repeat;
      const results:Record<string,unknown>={};
      for(const color of order){
        const subject=cut(w,stop,hide,stop===2?"金":color);
        const at=subject.changedAt+DAY;
        const {d,plan}=alone(subject,at,soul);
        const page=subject.editions.at(-1)!;
        const shown=String(plan.messages[1].content);
        // In particular do not let the question being removed survive elsewhere in the prompt.
        checked(page.creation?.type==="text" && !shown.includes("寻找") &&
          shown.includes("短暂消失")===(name==="wish") && (stop===2?!shown.includes("金"):
            shown.includes(color+"色") && (color==="金" || !shown.includes("金"))),"PIGMENT_LEAK");
        if(name==="wish"){
          const same=JSON.parse(shown);
          delete same.手边刚打开.版本节选.at(-1).next;
          const other=alone(cut(w,stop,true,color),at,soul).plan;
          checked(JSON.stringify(same)===other.messages[1].content &&
            plan.messages[0].content===other.messages[0].content,"PIGMENT_MATCH");
        }
        const answer=await call(key+"/"+color+"/desk",{messages:plan.messages,stream:true,maxTokens:2550}).catch(()=>"");
        const decision=answer?parseDecision(answer,plan):undefined;
        const outcome=decision?applyDecision(d,plan,decision,at):answer?"invalid":"failed";
        const edited=d.works.find(x=>x.changedAt===at);
        const draft=edited?.editions.at(-1);
        results[color]={answer,outcome,kind:decision?.kind,continuing:edited===subject,
          prior:page.creation,question:page.next,creation:draft?.creation,note:draft?.note,next:draft?.next};
      }
      record({key,source:s.setup.label,stage:name,order,stop,repeat,results});
    }
  }
}
