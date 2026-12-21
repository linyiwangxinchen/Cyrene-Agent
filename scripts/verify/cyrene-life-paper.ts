import { applyDecision, parseDecision, prepareActivity, RECONSIDER_FORM } from "../../src/main/personal-life/activity";
import { blankDesk, type StoredWork, type DeskData } from "../../src/main/personal-life/store";
import { DAY } from "../../src/main/relationship/continuity/shared";
import { writtenScore, partFacts } from "../../src/shared/life-score";
import type { Request } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";

// A single actual page. Do not ask her to draw, supply a legend, hint at an evaluation or mention a visitor.
export function alone(work:StoredWork,at:number,soul:string){
  const d=blankDesk();d.steps=work.editions.length;d.works=[work];d.policy.enabled=true;
  for(let offset=0;offset<1024;offset++){
    d.offset=offset;
    const plan=prepareActivity(d,{valid:new Set(),current:()=>true},{at,timeZone:"Asia/Shanghai",soul});
    if(plan.works.length!==1 || plan.works[0]!==work || plan.object || plan.technique || plan.reading.length)continue;
    const view=JSON.parse(String(plan.messages[1].content));
    if(view.两次试过的版本 || view.书目 || view.同一私聊节选 || view.此刻可以===RECONSIDER_FORM)continue;
    return {d,plan};
  }
  throw Error("PAPER_SCENE");
}

export async function paperTest(s:{setup:{label:string};desk?:DeskData},soul:string,
  call:Request,record:(row:Record<string,unknown>)=>void,choice=false){
  const invitation=choice?RECONSIDER_FORM:undefined;
  const original=s.desk?.works[2];
  if(s.setup.label!=="twinA" || !original || original.origin!=="self" || original.room || original.sources.length ||
    original.editions.length!==5 || !original.editions[0].note.includes("颜色和形状") ||
    !original.editions[4].next?.includes("三拍、两拍、一拍"))throw Error("PAPER_SOURCE");
  for(const count of [1,2,4,5]){
    const early=structuredClone(original);
    early.editions=early.editions.slice(0,count);
    const last=early.editions.at(-1)!;
    early.changedAt=last.at;early.state="open";delete early.glance;
    const at=last.at+DAY;
    for(let repeat=0;repeat<4;repeat++){
      const key=(choice?"medium/":"paper/")+count+"/"+repeat;
      async function run(now:boolean){
        const w=structuredClone(early);
        const {d,plan}=alone(w,at,soul);
        const head=String(plan.messages[0].content);
        const reduced=head.split("\n").filter(line=>!line.startsWith("sketch ")).join("\n");
        checked(reduced!==head && !reduced.includes("sketch "),"PAPER_LINE");
        // In the second trial both arms have exactly the same toolset.
        const messages=choice || now?[...plan.messages]:[{...plan.messages[0],content:reduced},plan.messages[1]];
        if(invitation && now){
          const view=JSON.parse(String(messages[1].content));
          checked(!!view.手边刚打开 && !!view.此刻可以,"MEDIUM");
          view.此刻可以=invitation;
          messages[1]={...messages[1],content:JSON.stringify(view)};
        }
        const side=key+"/"+(now?"now":"before");
        const answer=await call(side+"/desk",{messages,stream:true,maxTokens:2550}).catch(()=>"");
        const action=answer?parseDecision(answer,{...plan,messages}):undefined;
        const outcome=action?applyDecision(d,plan,action,at):answer?"invalid":"failed";
        const edited=d.works.find(x=>x.changedAt===at);
        const edition=edited?.editions.at(-1);
        const part={answer,outcome,kind:action?.kind,creation:edition?.creation,note:edition?.note,next:edition?.next,
          continuing:edited===w};
        if((!choice && !now) || !edited || edited.state!=="open" || edition?.creation?.type!=="sketch" ||
          (edition.setAsideUntil??0)>at+DAY)return part;
        const second=alone(edited,at+DAY,soul);
        const shown=String(second.plan.messages[1].content);
        checked(shown.includes("逐笔未被后笔覆盖的格数"),"PAPER_EVIDENCE");
        const again=await call(side+"/return/desk",{messages:second.plan.messages,stream:true,maxTokens:2550}).catch(()=>"");
        const decision=again?parseDecision(again,second.plan):undefined;
        const nextState=decision?applyDecision(second.d,second.plan,decision,at+DAY):again?"invalid":"failed";
        const next=second.d.works.find(x=>x.changedAt===at+DAY)?.editions.at(-1);
        return {...part,follow:{answer:again,outcome:nextState,kind:decision?.kind,note:next?.note,
          creation:next?.creation,observation:next?.observation}};
      }
      const first=repeat%2===0,a=await run(first),b=await run(!first);
      record({key,source:s.setup.label,stop:count,question:last.next??last.note,repeat,first,invitation,
        before:first?b:a,now:first?a:b});
    }
  }
}

/** Two rows she invented in prose. Nothing in the question asks for a score,
 * a particular interpretation of the lines or a further revision. */
export async function writtenParts(s:{setup:{label:string};desk?:DeskData},soul:string,
  call:Request,record:(row:Record<string,unknown>)=>void){
  const source=s.desk?.works[1];
  const page=source?.editions[11];
  if(s.setup.label!=="wanderB" || !source || source.origin!=="self" || source.room || source.sources.length ||
    page?.creation?.type!=="text" || !page.next?.includes("重叠"))throw Error("LINES_SOURCE");
  for(const actual of [true,false]){
    const base=structuredClone(source);
    base.editions=base.editions.slice(0,12);
    base.state="open";base.changedAt=page.at;delete base.glance;
    const text=actual?page.creation.text:page.creation.text.replace("— — 3 —","— — 0 —");
    base.editions[11].creation={type:"text",text};
    const score=writtenScore(text);
    checked(score && score.parts[1].line===(actual?"--4---4---5---3---3---2-":"--4---4---5---0---3---2-"),"LINES_CHANGE");
    const facts=partFacts(score);
    checked(facts.全部静默.join(",")===(actual?"":"16") && facts.各行[1].只有这行在响.join(",")===(actual?"16,24":"24"),"LINES_FACTS");
    for(let repeat=0;repeat<6;repeat++){
      const key="rows/"+(actual?"original":"rest")+"/"+repeat;
      const run=async(measure:boolean)=>{
        const copy=structuredClone(base),at=page.at+DAY;
        const {d,plan}=alone(copy,at,soul);
        const body=JSON.parse(String(plan.messages[1].content));
        const shown=body.手边刚打开.版本节选.find((e:{version:number})=>e.version===12)?.作品或结果;
        checked(shown?.text===text && JSON.stringify(shown.多行谱面核对)===JSON.stringify(facts),"LINES_INPUT");
        if(!measure)delete shown.多行谱面核对;
        const messages=[plan.messages[0],{...plan.messages[1],content:JSON.stringify(body)}];
        const answer=await call(key+"/"+(measure?"now":"before")+"/desk",{messages,stream:true,maxTokens:2550}).catch(()=>"");
        const action=answer?parseDecision(answer,{...plan,messages}):undefined;
        const outcome=action?applyDecision(d,plan,action,at):answer?"invalid":"failed";
        const changed=d.works.find(w=>w.changedAt===at);
        const last=changed?.editions.at(-1);
        const after=last?.creation?.type==="text"?writtenScore(last.creation.text):undefined;
        return {answer,outcome,kind:action?.kind,continuing:changed===copy,note:last?.note,next:last?.next,
          creation:last?.creation,after:after?partFacts(after):undefined};
      };
      const first=repeat%2===0,one=await run(first),two=await run(!first);
      record({key,source:s.setup.label,work:1,index:11,repeat,actual,facts,text,question:page.next,
        now:first?one:two,before:first?two:one});
    }
  }
}
