import { prepareActivity, parseDecision, presentWork, type LifePlan } from "../../src/main/personal-life/activity";
import { blankDesk, type DeskData, type StoredWork } from "../../src/main/personal-life/store";
import { DAY } from "../../src/main/relationship/continuity/shared";
import { digest, type Request } from "./cyrene-free";
import { checked } from "./cyrene-life-transport";

type Pair=[StoredWork,StoredWork];
const variants=["near","full","even","ask"] as const;
type Layout=typeof variants[number];

// Select only two old works. Find both orders with no book, sample, exercise or method on the side.
function bothWays(works:Pair,at:number,soul:string) {
  const d=blankDesk();d.steps=5;d.works=works;d.policy.enabled=true;
  const plans:LifePlan[]=[];
  for(let offset=0;offset<8192;offset++){
    d.offset=offset;
    const p=prepareActivity(d,{valid:new Set(),current:()=>true},{at,timeZone:"Asia/Shanghai",soul});
    if(p.works.length!==2 || p.object || p.reading.length || p.technique || p.margin || p.room || p.sources.length)continue;
    const view=JSON.parse(String(p.messages[1].content));
    if(view.两次试过的版本)continue;
    const index=works.indexOf(p.works[0]);
    if(index>=0)plans[index]=p;
    if(plans[0] && plans[1])break;
  }
  checked(plans[0] && plans[1] && plans[0].messages[0].content===plans[1].messages[0].content,"ORDER_SCENE");
  return plans;
}

function arrange(plans:LifePlan[],layout:Layout,reverse:number){
  const p=plans[reverse],peer=plans[1-reverse];
  const root=JSON.parse(String(p.messages[1].content));
  const other=JSON.parse(String(peer.messages[1].content));
  const first=root.我留下的两件东西[0],second=root.我留下的两件东西[1];
  checked(p.alongside && peer.alongside && other.我留下的两件东西[0].title===second.title,"PAIRED");
  const ask=root.此刻可以;
  delete root.此刻可以;
  delete root.我留下的两件东西;
  root.手边刚打开=first;
  root.旁边=[presentWork(blankDesk(),p.works[1],1,false,"Asia/Shanghai")];
  root.此刻可以="这些东西还留着上次的样子。想再碰哪一件就用它的 work 编号，另选也可以。";
  checked(first?.title===p.works[0].title && second.title===p.works[1].title &&
    first.work===1 && root.旁边[0].title===second.title,"ORDER_TITLES");
  if(layout==="full")root.旁边=[second];
  if(layout==="even" || layout==="ask"){
    delete root.手边刚打开;
    delete root.旁边;
    const rest=root.此刻可以;
    delete root.此刻可以;
    root.我留下的两件东西=[first,second];
    root.此刻可以=layout==="ask"?ask:rest;
  }
  if(layout==="ask")checked(JSON.stringify(root)===String(p.messages[1].content),"ORDER_EVIDENCE");
  return {...p,alongside:layout!=="near",messages:[p.messages[0],{...p.messages[1],content:JSON.stringify(root)}]};
}

/** Crossover within fixed pairs, in independent calls. Only count actual choices. */
export async function compareOrder(s:{setup:{label:string};desk?:DeskData},soul:string,call:Request,
  record:(row:Record<string,unknown>)=>void){
  const name=s.setup.label;
  const available=s.desk!.works.filter(w=>w.origin==="self" && !w.room && !w.withdrawn &&
    !w.sources.length && w.state==="open").sort((a,b)=>a.createdAt-b.createdAt).slice(0,4);
  if(available.length<2){record({key:"order/"+name,source:name,skipped:"no-pair"});return;}
  const at=Math.max(...s.desk!.works.map(w=>w.changedAt))+31*DAY;
  for(let i=0;i<available.length;i++)for(let j=i+1;j<available.length;j++){
    const pair:Pair=[available[i],available[j]];
    const key=["order",name,i,j].join("/"),plans=bothWays(pair,at,soul);
    const layouts=variants.flatMap(layout=>[0,1].map(reverse=>({layout,reverse})))
      .sort((a,b)=>digest([key,a]).localeCompare(digest([key,b])));
    const results:Record<string,unknown>={};
    for(const {layout,reverse} of layouts){
      const scene=arrange(plans,layout,reverse),side=layout+reverse;
      const answer=await call(key+"/"+side+"/desk",{messages:scene.messages,stream:true,maxTokens:2550}).catch(()=>"");
      const choice=parseDecision(answer,scene);
      const selected=choice && "work" in choice ? pair.findIndex(w=>w.id===choice.work):-1;
      const position=selected===-1?0:selected===reverse?1:2;
      results[side]={action:choice?.kind??(answer?"invalid":"failed"),position,selected,answer};
    }
    record({key,source:name,at,pair:pair.map(w=>({title:w.title,start:w.createdAt,version:w.editions.length})),results});
  }
}
