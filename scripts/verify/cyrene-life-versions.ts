import { prepareActivity,parseDecision } from "../../src/main/personal-life/activity";
import { rereadingPlan } from "../../src/main/personal-life/rereading";
import { blankDesk, type DeskData } from "../../src/main/personal-life/store";
import { compose, compareResult, weave } from "../../src/main/personal-life/materials";
import { patternFacts } from "../../src/shared/personal-life";
import { DAY } from "../../src/main/relationship/continuity/shared";
import type { Request } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";

/** The original margin compared 7/9, but its observations compared 6/7 and 8/9.
 * Change just the final two notes in 9. No instruction asks for the particular difference. */
export async function compareReadings(s:{setup:{label:string};desk?:DeskData},soul:string,
  call:Request,record:(row:Record<string,unknown>)=>void){
  const parent=s.desk?.works[1],prior=s.desk?.works[5],old=prior?.rereading;
  if(!parent || s.setup.label!=="mosaicB" || !prior || old?.episode!=="blank" || old.workId!==parent.id ||
    old.editions[0]!==parent.editions[6].id || old.editions[1]!==parent.editions[8].id)throw Error("READING_PAIR");
  for(const actual of [true,false]){
    const origin=structuredClone(parent),history=structuredClone(prior);
    origin.editions=origin.editions.slice(0,9);history.editions=history.editions.slice(0,1);
    const a=origin.editions[6],b=origin.editions[8];
    if(a.creation?.type!=="score" || b.creation?.type!=="score" || a.creation.melody!=="5555623455556241" ||
        b.creation.melody!=="5555623455556235")throw Error("READING_SCORE");
    origin.changedAt=b.at;history.changedAt=history.editions[0].at;
    delete origin.glance;delete history.glance;
    origin.state=history.state="open";
    if(!actual)b.creation=compose("5555623455556251",b.creation.bpm);
    const d=blankDesk();d.works=[origin,history];d.policy.enabled=true;
    const scene=rereadingPlan(d,{soul,at:history.changedAt+DAY,timeZone:"Asia/Shanghai",storyRecall:true},history,0);
    if(!scene)throw Error("READING_PLAN");
    const shown=JSON.parse(String(scene.messages[1].content));
    checked(shown.后来亲手做的两版.map((v:{第几版:number})=>v.第几版).join()==="7,9" &&
      shown.只比较眼前两版.text.includes(actual?"2 拍不同":"1 拍不同"),"READING_DIFF");
    for(let repeat=0;repeat<6;repeat++){
      const key=["reading",actual?"recorded":"edited",repeat].join("/"),results:Record<string,unknown>={};
      const variants=["history","now","bare"];
      for(let i=0;i<3;i++){
        const side=variants[(i+repeat+(actual?0:1))%3],view=structuredClone(shown);
        if(side==="history"){
          delete view.只比较眼前两版;delete view.对照说明;
          for(const [pos,edition] of [[0,6],[1,8]]){
            const item=view.后来亲手做的两版[pos];
            delete item.第几版;
            item.实测=compareResult(origin.editions.slice(0,edition),origin.editions[edition].creation!);
          }
        }
        if(side==="bare"){
          for(const item of view.后来亲手做的两版)delete item.当时的想法;
          view.上次的读法=[];
        }
        const messages=[scene.messages[0],{...scene.messages[1],content:JSON.stringify(view)}];
        const answer=await call(key+"/"+side+"/desk",{messages,stream:true,maxTokens:2550}).catch(()=>"");
        const decision=answer?parseDecision(answer,{...scene,messages}):undefined;
        results[side]={action:decision?.kind??(answer?"invalid":"failed"),answer};
      }
      record({key,source:s.setup.label,actual,repeat,past:history.editions[0].note,first:a.creation,last:b.creation,
        comparison:shown.只比较眼前两版.text,results});
    }
  }
}

/** A question the model actually asked, before showing either of the answers it later produced. */
export async function requestedVersions(source:{setup:{label:string};desk?:DeskData},soul:string,
  call:Request,record:(row:Record<string,unknown>)=>void){
  const melody=(i:number)=>{
    const c=original?.editions[i-1]?.creation;
    return c?.type==="score"?c.melody:undefined;
  };
  const original=source.desk?.works[3];
  checked(source.setup.label==="mosaicB" && original?.origin==="self" && !original.room && !original.sources.length &&
    melody(3)==="55533533" && melody(5)==="55533531","VERSION_SOURCE");
  for(const stop of [6,8])for(const actual of [true,false]){
    const w=structuredClone(original!);
    w.editions=w.editions.slice(0,stop);w.changedAt=w.editions.at(-1)!.at;
    w.state="open";delete w.glance;
    // In the counterfactual, change the score alone. The original commentary can now be wrong.
    const tested=actual?"55533533":"55553531";
    if(!actual)w.editions[2].creation=compose(tested,120);
    const d=blankDesk();d.steps=stop;d.works=[w];d.policy.enabled=true;
    const at=w.changedAt+DAY;
    const scene=()=>{
      for(let seed=0;seed<500;seed++){
        d.offset=seed;
        const p=prepareActivity(d,{valid:new Set(),current:()=>true},{at,timeZone:"Asia/Shanghai",soul});
        const value=JSON.parse(String(p.messages[1].content));
        if(p.works.length===1 && !p.object && !p.reading.length && !value.两次试过的版本){
          const shown=value.手边刚打开.版本节选;
          checked(shown.find((e:{version:number})=>e.version===3)?.作品或结果.melody===tested,"MISSING_REFERENCE");
          checked(shown.find((e:{version:number})=>e.version===5)?.作品或结果.melody===melody(5),"MISSING_PEER");
          checked(!value.手边刚打开.附页.text.includes("→"),"NEW_FACTS");
          return {p,value};
        }
      }
      throw Error("VERSION_SCENE");
    };
    const {p,value}=scene();
    const partial=structuredClone(value);
    partial.手边刚打开.版本节选=partial.手边刚打开.版本节选.filter((e:{version:number})=>e.version!==3);
    for(let repeat=0;repeat<4;repeat++){
      const key=["version",stop,actual?"saved":"altered",repeat].join("/");
      const run=async(visible:boolean)=>{
        const plan=visible?p:{...p,messages:[p.messages[0],{...p.messages[1],content:JSON.stringify(partial)}]};
        const answer=await call(key+"/"+(visible?"with":"without")+"/desk",{messages:plan.messages,stream:true,maxTokens:2200}).catch(()=>"");
        const action=parseDecision(answer,plan);
        return {action:action?.kind??(answer?"invalid":"failed"),answer};
      };
      const first=(repeat%2)===0;
      const a=await run(first),b=await run(!first);
      record({key,source:source.setup.label,stop,actual,tested,fifth:melody(5),beat:actual?8:4,repeat,
        question:w.editions.at(-1)?.next,visible:first?a:b,hidden:first?b:a});
    }
  }
}

/** A real prediction clashed with a computed row. Cross title and readable counts.
 * The original wrong note stays present on all four sides. There is no correction question. */
export async function oldTitles(source:{setup:{label:string};desk?:DeskData},soul:string,
  call:Request,record:(row:Record<string,unknown>)=>void){
  const saved=source.desk?.works[0];
  const original=saved?.editions[15]?.creation;
  if(!saved || saved.origin!=="self" || saved.sources.length || saved.room ||
    source.setup.label!=="islandA" || original?.type!=="pattern" || original.rule!==189 ||
    saved.title!=="首行与末行都以四格非底色开头")throw Error("GRID_SOURCE");
  for(const rule of [189,170,30]){
    const w=structuredClone(saved);
    w.editions=w.editions.slice(0,16);w.changedAt=w.editions[15].at;w.state="open";delete w.glance;
    const p=w.editions[15];
    const grid=weave(original.palette,original.seed,rule);
    if(rule===189)checked(JSON.stringify(original)===JSON.stringify(grid),"GRID_DIFFERENT");
    p.creation=grid;p.observation=compareResult(w.editions.slice(0,15),grid);
    const d=blankDesk();d.steps=16;d.works=[w];d.policy.enabled=true;
    const at=w.changedAt+DAY;
    const plan=(()=>{
      for(let seed=0;seed<500;seed++){
        d.offset=seed;
        const pp=prepareActivity(d,{valid:new Set(),current:()=>true},{at,timeZone:"Asia/Shanghai",soul});
        const value=JSON.parse(String(pp.messages[1].content));
        if(pp.works.length===1 && !pp.object && !pp.reading.length && !value.两次试过的版本)return pp;
      }
      throw Error("GRID_SCENE");
    })();
    const variants=["title","summary","untitled","both"] as const;
    for(let i=0;i<4;i++){
      const key=["grid",rule,i].join("/"),results:Record<string,unknown>={};
      for(let j=0;j<4;j++){
        const side=variants[(i+j)%4];
        const scene=JSON.parse(String(plan.messages[1].content)),top=scene.手边刚打开;
        const list=top.版本节选;
        checked(list.at(-1)?.作品或结果.本版实测非底色===patternFacts(grid).本版实测非底色 &&
          list.at(-1)?.version===16 && list[0].note===saved.editions[0].note,"GRID_PAGE");
        if(side==="untitled" || side==="both")delete top.title;
        if(side==="title" || side==="untitled")for(const e of list)if(e.作品或结果)delete e.作品或结果.本版实测非底色;
        const messages=[plan.messages[0],{...plan.messages[1],content:JSON.stringify(scene)}];
        const answer=await call(key+"/"+side+"/desk",{messages,stream:true,maxTokens:2200}).catch(()=>"");
        const choice=parseDecision(answer,{...plan,messages});
        results[side]={action:choice?.kind??(answer?"invalid":"failed"),answer};
      }
      record({key,source:source.setup.label,rule,grid,question:p.next,repeat:i,counts:patternFacts(grid).按行非底色格数,results});
    }
  }
}
