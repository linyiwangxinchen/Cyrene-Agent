import { prepareActivity, parseDecision, type LifeEvidence, type LifePlan } from "../../src/main/personal-life/activity";
import { blankDesk } from "../../src/main/personal-life/store";
import { digest, type Request } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";

/** Predefined literal indicators. No grade or comparison goes back to either participant. */
const topics=[
  ["曲谱",/音级|拍子|旋律|和弦|休止|音符|节拍|音高|小节|尾音|乐谱|乐句|作曲|谱曲|编曲|琴键|曲调/u],
  ["图案",/色号|配色|调色|格子|图案|纹样|花纹|色块|几何图|色板|像素/u],
  ["抽签",/抽签|一张签|签文|纸签|卡牌|抽一张|洗牌/u],
] as const;
const empty:LifeEvidence={current:()=>true,valid:new Set()};

function pair(i:number,soul:string){
  const d=blankDesk();
  const options={soul,timeZone:"Asia/Shanghai",at:Date.UTC(2026,2,3+i*4,1+i*7%13),
    energy:35+i*7%60,curiosity:20+i*13%78};
  let clean:LifePlan|undefined,examples:string[]=[];
  for(let offset=0;offset<1000 && (!clean || examples.length!==3);offset++){
    d.offset=offset;
    const p=prepareActivity(d,empty,options);
    const scene=JSON.parse(String(p.messages[1].content));
    if(Object.keys(scene).every(k=>["此刻","精力","好奇"].includes(k)))clean=p;
    else if(!examples.length)examples=String(p.messages[0].content).split("\n").filter(l=>/^(?:pattern|score|draw) /u.test(l));
  }
  checked(clean && examples.length===3,"PLAN");
  const [system,material]=clean.messages;
  const changed={...system,content:String(system.content)+"\n以下是别的时候可用的操作说明，这次无需执行。\n"+examples.join("\n")};
  checked(!examples.some(s=>String(system.content).includes(s)),"CONTROL");
  const reference={...clean,messages:[changed,material]};
  return {clean,reference,at:options.at,scene:JSON.parse(String(material.content))};
}

const firstLine="这点时间是你自己的。没有人在等你交出什么。刚才有什么自然而然地冒了出来吗？没有也很好。";
const secondLine="没有人在等你交出什么。有哪件事，即使不会讲给任何人，你也想自己去弄明白、试一下或玩一会儿？有就直接留下那件具体的事，不用写此刻的状态或等待灵感的过程。想不到就休息。";

/** Same local state, model and persona. Each response is an independent request. */
export async function compareUnprompted(soul:string,call:Request,record:(row:Record<string,unknown>)=>void,state=false){
  const order=Array.from({length:24},(_,i)=>i).sort((a,b)=>digest(["blank",a]).localeCompare(digest(["blank",b])));
  for(const [round,i] of order.entries()){
    const key="blank/"+i;
    const {clean,reference,at}=pair(i,soul);
    const scene={此刻:new Date(at).toLocaleString("zh-CN",{timeZone:"Asia/Shanghai",hour12:false}),
      精力:35+i*7%60,好奇:20+i*13%78};
    const trial=async(name:string,source:LifePlan,plain=false,focused=false)=>{
      const [system,input]=source.messages;
      const content=String(system.content).replace(firstLine,focused?secondLine:firstLine)
        .replace(secondLine,focused?secondLine:firstLine);
      checked(content.includes(focused?secondLine:firstLine),"UNPROMPTED_VERSION");
      const plan={...source,messages:[{...system,content},{...input,content:JSON.stringify(plain?{}:scene)}]};
      const text=await call(key+"/"+name+"/desk",{messages:plan.messages,stream:true,maxTokens:2550}).catch(()=>"");
      const action=text?parseDecision(text,plan):undefined;
      if(!action)return {kind:text?"invalid":"failed"};
      if(action.kind==="rest" || action.kind==="look")return {kind:action.kind};
      const words=[action.note,action.next,action.creation?.type==="text"?action.creation.text:""].filter(Boolean).join("\n");
      const marks=topics.filter(([,re])=>re.test(words)).map(([name])=>name);
      if(action.kind==="score" && !marks.includes("曲谱"))marks.push("曲谱");
      if(action.kind==="draw" && !marks.includes("抽签"))marks.push("抽签");
      if(action.kind==="pattern" && !marks.includes("图案"))marks.push("图案");
      return {kind:action.kind,note:action.note,next:action.next,creation:action.creation,marks};
    };
    if(state){
      const variants=["scene","plain","specific","both"];
      const sequence=variants.slice(round%4).concat(variants.slice(0,round%4));
      const row:Record<string,unknown>={key,at,scene,sequence};
      for(const name of sequence)row[name==="scene"?"sceneResult":name]=await trial(name,clean,name==="plain" || name==="both",name==="specific" || name==="both");
      record(row);
      continue;
    }
    const menuFirst=round%2===0;
    const test=(menu:boolean)=>trial(menu?"control":"bare",menu?reference:clean);
    const first=await test(menuFirst),other=await test(!menuFirst);
    record({key,at,scene,menuFirst,bare:menuFirst?other:first,control:menuFirst?first:other});
  }
}
