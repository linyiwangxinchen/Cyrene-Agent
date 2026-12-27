import {Origin,OwnerDesk,Volumes} from "./NotebookPages";
import { useEffect, useState } from "react";
import { PressNotebook } from "./PressNotebook";
import { GardenNotebook } from "./GardenNotebook";
import { Button, Input, Select, Tag } from "antd";
import type { LifeDeskCommand, LifeDeskView, LifeEdition, LifeWork } from "../../../../shared/personal-life";
import { LifeCreationView, SketchChanges } from "./LifeCreationView";
import { expressionLabel, LIFE_LIMITS } from "../../../../shared/personal-life";

type WithoutRevision<T> = T extends unknown ? Omit<T,"revision"> : never;
export type DeskAction = WithoutRevision<LifeDeskCommand>;
export const dateLabel = (at:number)=>new Date(at).toLocaleString("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
const stateLabel={open:"还在手边",resting:"先放一放",finished:"已收笔"};
const originLabel={self:"自己开始",conversation:"来自一段私聊",reader:"有你的一笔或材料",story:"往事旁的批注"};
const visibility={private:"只留在这里",talk:"聊到时可以说",offer:"愿意主动分享"};
const actions:Record<LifeEdition["kind"],string>={
  wonder:"念头",write:"写下",read:"翻开",score:"谱子",pattern:"图案",revisit:"回看",pause:"放下",finish:"收笔",reply:"添笔",
  keep:"收下样本",reread:"重读",draw:"抽签",sketch:"画纸",
};
type Props={
  change(action:DeskAction):Promise<boolean>;
  requestConfirmation(action:DeskAction,message:string):void;
  disabled:boolean;
  enabled:boolean;
  canInvite:boolean;
};

function Pages({work,change,requestConfirmation,disabled,enabled,canInvite,all,go,chosen,atLimit}:{
  work:LifeWork;all:LifeWork[];go:(id:string,edition?:string)=>void;chosen?:string;atLimit:boolean;
}&Props) {
  const setChosen=(edition?:string)=>go(work.id,edition);
  const [drafts,setDrafts]=useState<Record<string,string>>({});
  const pages=work.editions;
  const full=pages.length>=LIFE_LIMITS.editions;
  const replyFull=work.origin==="self"?atLimit:pages.length>=LIFE_LIMITS.editions-1;
  const page=pages.find(p=>p.id===chosen)??pages.at(-1)!;
  const reply=drafts[page.id]??"";
  const n=pages.indexOf(page);
  const from=pages.findIndex(p=>p.id===page.basedOn);
  const checked=pages.findIndex(p=>p.id===page.checkedEdition);
  const source=page.trial && all.find(w=>w.editions.some(e=>e.id===page.trial?.from));
  const earlier=page.influence && all.find(w=>w.editions.some(e=>e.id===page.influence?.from));
  const technique=source?.editions.find(e=>e.id===page.trial?.from)?.method;
  const margin=work.rereading;
  const parent=margin && all.find(w=>w.id===margin.workId);
  const reference=work.responseTo;
  const original=reference && all.find(w=>w.id===reference.workId);
  const branches=all.filter(w=>w.responseTo?.workId===work.id && w.responseTo.editionId===page.id);
  const fromOwner=work.origin==="reader" && !!reference;
  const starting=original?.editions.find(p=>p.id===reference?.editionId);
  const [compare,setCompare]=useState(false);
  const old=pages.slice(0,n).reverse().find(p=>p.creation) ?? (starting?.creation?starting:undefined);
  return <article className="cy-life__work">
    <header><h4>{work.title}</h4><Tag>{originLabel[work.origin]}</Tag><Tag>{work.withdrawn?"已收起":stateLabel[work.state]}</Tag></header>
    {page.originRef&&<Origin key={page.id} source={page.originRef}/>}
    {work.glance && <small>{dateLabel(work.glance.at)} · 又翻过一次第 {pages.findIndex(e=>e.id===work.glance?.editionId)+1} 版，没改动</small>}
    <div className="cy-life__bar">
      <Button aria-label="上一版" disabled={n===0} onClick={()=>setChosen(pages[n-1].id)}>‹</Button>
      <Select aria-label="选择版本" value={page.id} onChange={setChosen} options={pages.map((p,i)=>({
        value:p.id,label:`第 ${i+1} 版 · ${p.by==="owner"?"你":"昔涟"} · ${actions[p.kind]} · ${dateLabel(p.at)}`,
      })).reverse()}/>
      <Button aria-label="下一版" disabled={n+1===pages.length} onClick={()=>setChosen(pages[n+1].id)}>›</Button>
    </div>
    <div className="cy-life__byline"><span>{page.by==="owner"?"你的添笔":page.bodyPrivate && page.reach!=="private"?"只谈新想法，原文不带入聊天":visibility[page.reach]}</span>
      {from>=0 && <Button type="link" size="small" onClick={()=>setChosen(pages[from].id)}>回看相关的第 {from+1} 版</Button>}
      {old && page.creation && <Button type="link" size="small" onClick={()=>setCompare(!compare)}>{compare?"收起对照":"和上次并排看"}</Button>}
    </div>
    <div className="cy-life__editions">
      {old?.creation && compare && page.creation && <div><small>{old===starting?"原稿第 "+(original!.editions.indexOf(old)+1):"第 "+(pages.indexOf(old)+1)} 版</small>
        <LifeCreationView key={old.id} creation={old.creation}/></div>}
      {page.creation && <div>{old && compare && <small>第 {n+1} 版</small>}
        <LifeCreationView key={page.id} creation={page.creation}/></div>}
    </div>
    {compare && old?.creation?.type==="sketch" && page.creation?.type==="sketch" &&
      <SketchChanges before={old.creation} after={page.creation}/>}
    {original && reference && <div className="cy-life__prose">
      <small>{fromOwner?"你的添笔和她接下来在这里写的东西另存一份。她也可以单独回到原稿。":"私聊谈到这一稿后另留的一份。原稿没变。"}</small>
      <Button type="link" size="small" onClick={()=>go(original.id,reference.editionId)}>
        回看《{original.title}》第 {original.editions.findIndex(e=>e.id===reference.editionId)+1} 版
      </Button>
    </div>}
    {branches.length>0 && <div className="cy-life__bar">
      {branches.map((w,i)=><Button key={w.id} size="small" type="link" disabled={!!reply.trim()}
        onClick={()=>go(w.id)}>打开{w.origin==="reader"?"添笔":"私聊"}另稿 {i+1}{w.withdrawn?" · 已收起":""}</Button>)}
    </div>}
    {margin && <div className="cy-life__prose">
      <b>《{margin.title}》 · {margin.perspective}</b>
      <small> 第 {margin.page} 页 · 第 {margin.lines} 行</small>
      <p>这是她后来再读时的想法。过去发生的事仍照原著。</p>
      {parent && <Button type="link" size="small" onClick={()=>go(parent.id,margin.editions[1])}>
        读这段时对照了《{parent.title}》第 {margin.editions.map(id=>parent.editions.findIndex(e=>e.id===id)+1).join("、")} 版
      </Button>}
    </div>}
    {page.note ? <div className="cy-life__note">{page.note}</div> : page.creation && <small>这一版只留了作品。</small>}
    {page.setAsideUntil && <small>她当时想先放到 {dateLabel(page.setAsideUntil)}，之后再看要不要继续。</small>}
    {page.observation && <div className="cy-life__prose"><strong>{page.observation.label}</strong>
      {checked>=0 && <small> · 核对第 {checked+1} 版</small>}
      <div>{page.observation.text}</div></div>}
    {page.exercise && <small>私下试笔 · {page.exercise==="tieba-garden"?"贴吧公开帖":"B 站文字材料"}里的接话方式</small>}
    {page.autonomy==="considered" && <small>这次她心里还有个没想完的问题。选的是她自己交回的这一稿，手记不会拿它反复印证旧偏好。</small>}
    {page.autonomy==="retained" && <small>她留下两份都可以的写法，本地手记从中保留了这一版。它不会再给偏好增加权重。</small>}
    {page.autonomy==="arranged" && <small>以往的选择影响了这次翻到的内容，这次不重复计入偏好。</small>}
    {page.question && <div className="cy-life__prose"><strong>留给自己的问题</strong><p>{page.question}</p></div>}
    {page.influence && earlier && <div className="cy-life__note">
      <strong>{{keep:"沿用",adapt:"换个做法",leave:"这次放下"}[page.influence.choice]}</strong>
      <p>{page.influence.reason}</p>
      <Button size="small" type="link" onClick={()=>go(earlier.id,page.influence?.from)}>回看当时的《{earlier.title}》</Button>
    </div>}
    {page.next && <p>还没试过 · {page.next}</p>}
    {page.method && <p>想在别处试试看 · {page.method}</p>}
    {page.trial && source && technique && <div className="cy-life__note">
      <p>{{used:"她说这次试了",changed:"她改了个用法",declined:"她觉得这次不合适"}[page.trial.response]} · {technique}</p>
      <Button size="small" type="link" onClick={()=>go(source.id,page.trial?.from)}>回看《{source.title}》</Button>
    </div>}
    {full && !work.withdrawn && <small>这件手记已满 {LIFE_LIMITS.editions} 版，仍可查看和导出。</small>}
    {enabled && !page.exercise && !margin && !work.withdrawn && page.by==="her" && !replyFull && <div className="cy-life__group">
      <Input.TextArea value={reply} onChange={e=>{
        const value=e.target.value;
        setChosen(page.id);setDrafts(old=>({...old,[page.id]:value}));
      }} disabled={disabled} aria-label="添一笔" maxLength={800}
        placeholder="给这一版添一句，原稿仍会保留" autoSize={{minRows:2,maxRows:5}}/>
      <div className="cy-life__bar">
        <Button disabled={disabled || !reply.trim()} onClick={async()=>{
          if(await change({type:"reply",workId:work.id,editionId:page.id,text:reply})){
            setDrafts(old=>({...old,[page.id]:""}));setChosen(work.origin==="self"?page.id:undefined);
          }
        }}>添在第 {n+1} 版旁边</Button>
        <small>{work.origin==="self"?"另存一份。删除这份另稿时，原稿会保留。":"下次独处时她可以接着做，也可以不接。"}</small>
      </div>
    </div>}
    <div className="cy-life__bar">
      {enabled && !page.exercise && !work.withdrawn && !full && <Button disabled={!canInvite || !!reply.trim()} onClick={async()=>{
        if(await change({type:"step",invitation:{workId:work.id,editionId:page.id}}))setChosen(undefined);
      }}>把第 {n+1} 版递给她 · 1 次</Button>}
      {!work.withdrawn && <Button size="small" disabled={disabled} onClick={()=>requestConfirmation({type:"withdraw",workId:work.id},
        "仍能在这里查看。她会停止使用这件手记，也会收起采用过它的做法或添笔的其他手记。此操作不可恢复。")}>收起不给她用</Button>}
      <Button danger size="small" disabled={disabled} onClick={()=>requestConfirmation({type:"remove",id:work.id},
        (fromOwner?"原稿会保留。":"")+"这件手记的全部版本、添笔和依赖它的其他手记都会删除。已经发出的聊天内容会保留。")}>删除这件</Button>
    </div>
  </article>;
}

export function LifeNotebook({view,...props}:Props&{view:LifeDeskView}){
  const [selected,setSelected]=useState<string>();
  const [target,setTarget]=useState<string>();
  const go=(id:string,edition?:string)=>{setSelected(id);setTarget(edition);};
  const [title,setTitle]=useState("");
  const [body,setBody]=useState("");
  const [error,setError]=useState(false);
  const works=view.works??[],readings=view.readings??[];
  const atLimit=view.workCount>=LIFE_LIMITS.works;
  const active=works.find(w=>w.id===selected)??works[0];
  useEffect(()=>{if(selected && selected!==active?.id)setSelected(undefined);},[active?.id,selected]);
  function download(){
    try {
      const blob=new Blob([JSON.stringify({exportedAt:new Date().toISOString(),works,readings,garden:view.garden,press:view.press},null,2)],{type:"application/json"});
      const href=URL.createObjectURL(blob);
      const a=document.createElement("a");
      a.href=href;a.download="昔涟的手记-"+new Date().toISOString().slice(0,10)+".json";a.click();
      window.setTimeout(()=>URL.revokeObjectURL(href),30_000);
    } catch { setError(true); }
  }
  return <OwnerDesk.Provider value={view}><div className="cy-life__notebook">
    {!!view.storage?.archived && <Volumes revision={view.revision}/>}
    <div className="cy-life__bar">
      <h4>她留下的东西</h4>
      <Button size="small" disabled={props.disabled || !works.length && !readings.length && !view.garden && !view.press} onClick={download}>导出全部可见版本与材料</Button>
    </div>
    {error && <p role="alert">导出失败，请检查下载权限。</p>}
    {view.workCount>works.length && <p>部分私聊来源暂时无法核验，相关内容已隐藏。</p>}
    {atLimit && <p role="status">已有 {LIFE_LIMITS.works} 件手记。可以接着改未满的手记，暂时不能另起一件或另存添笔。你可以先导出，再决定是否整理。</p>}
    {view.press && <PressNotebook book={view.press} disabled={props.disabled}
      paused={!view.policy.automatic || !view.policy.enabled || view.policy.learnFromChoices===false || view.policy.littlePress===false}
      clear={()=>props.requestConfirmation({type:"clear_press"},"清除全部小刊、未完原稿、错过的约稿和回看感受。已有聊天保留，不退回独处次数。")}/>}
    {view.garden && <GardenNotebook garden={view.garden} disabled={props.disabled}
      paused={!view.policy.automatic || !view.policy.enabled || view.policy.learnFromChoices===false || view.policy.tideGarden===false}
      clear={()=>props.requestConfirmation({type:"clear_garden"},"清除所有泊位、花圃经历和由此产生的看法。已发送的消息和独立作品会保留。不会退回已用额度。")}/>}
    {view.inquiry && <details>
      <summary>她还在琢磨的事 · {dateLabel(view.inquiry.at)}</summary>
      <p className="cy-life__prose">{view.inquiry.question}</p>
      {view.inquiry.focus?<><strong>隔了一阵，还牵挂的是</strong><p className="cy-life__prose">{view.inquiry.focus}</p></>:
        <p>她先把这件事放一放。过几天再想，也可以就此放下。</p>}
      <p>只有隔了一阵还牵挂的部分才可能影响她在两件新作之间的取舍。这里的话不进入聊天。收起或删除任一来源会让它失效。</p>
      <div className="cy-life__bar">{view.inquiry.from.map(ref=>{
        const source=works.find(w=>w.id===ref.workId);
        const index=source?.editions.findIndex(e=>e.id===ref.editionId)??-1;
        return source && index>=0 && <Button key={ref.editionId} size="small" onClick={()=>go(source.id,ref.editionId)}>
          {source.title} · 第 {index+1} 版
        </Button>;
      })}</div>
    </details>}
    {!!view.tendencies?.length && <details>
      <summary>近来反复做过的选择 · {view.tendencies.length}</summary>
      <p>每种习惯至少在三个不同的日子出现过。每件按最近能看出这一点的版本计一次，时间越久分量越轻。这里包括私稿，聊天只能参考她愿意谈的作品。</p>
      {view.tendencies.map(t=><div key={t.kind} className="cy-life__prose">
        <strong>{expressionLabel[t.kind]}</strong>
        <p>在 {t.support} 件作品里这样做过{t.contrary ? "，也有 "+t.contrary+" 件选了相反的做法" : ""}。</p>
        <div className="cy-life__bar">{t.examples.map(e=>{
          const source=works.find(w=>w.id===e.workId);
          const edition=source?.editions.findIndex(p=>p.id===e.editionId)??-1;
          return source && edition>=0 && <Button key={e.editionId} size="small" onClick={()=>go(source.id,e.editionId)}>
            {source.title} · 第 {edition+1} 版
          </Button>;
        })}</div>
      </div>)}
    </details>}
    {active ? <>
      <Select aria-label="选择手记" showSearch={{optionFilterProp:"label"}} value={active.id} onChange={id=>go(id)}
        options={works.map(w=>({value:w.id,label:`${w.title}${w.responseTo?(w.origin==="reader"?" · 添笔另稿 ":" · 私聊另稿 ")+dateLabel(w.createdAt):w.origin==="story" || w.title==="未题名"?" · "+dateLabel(w.createdAt):""} · ${w.editions.length} 版${w.withdrawn?" · 已收起":""}`}))}/>
      {active.origin==="story" ? <details key={active.id}>
        <summary>{dateLabel(active.changedAt)} · 重读往事，展开可能含原著剧透</summary>
        <Pages work={active} all={works} go={go} chosen={target} atLimit={atLimit} {...props} canInvite={props.canInvite && !!view.storyRecall}/>
      </details> : <Pages key={active.id} work={active} all={works} go={go} chosen={target} atLimit={atLimit} {...props}/>}
    </> : <p>这里还是空的。她可以只休息，也可以从任何一个念头开始。</p>}
    {(props.enabled || !!readings.length) && <details>
      <summary>{props.enabled?"给她放一段可读的文字":"管理阅读材料"} · {readings.length}/{LIFE_LIMITS.readings}</summary>
      <div className="cy-life__group">
        {props.enabled && <>
        <p>仅限你愿意交给当前模型的文字。不会打开链接或电脑里的文件。</p>
        <Input aria-label="短文标题" maxLength={48} value={title} placeholder="标题" onChange={e=>setTitle(e.target.value)}/>
        <Input.TextArea aria-label="短文原文" maxLength={1800} value={body} placeholder="最多 1800 字"
          autoSize={{minRows:3,maxRows:7}} onChange={e=>setBody(e.target.value)}/>
        <Button disabled={props.disabled || readings.length>=LIFE_LIMITS.readings || !title.trim() || !body.trim()} onClick={async()=>{
          if(await props.change({type:"add_reading",title,text:body})){setTitle("");setBody("");}
        }}>放到手边</Button>
        </>}
        {readings.map(r=><details key={r.id}><summary>{r.title}</summary>
          <div className="cy-life__prose">{r.text}</div>
          {props.enabled && <Button size="small" disabled={!props.canInvite || atLimit} onClick={()=>void props.change({
            type:"step",invitation:{readingId:r.id},
          })}>把这篇递给她 · 1 次</Button>}
          <Button size="small" danger disabled={props.disabled} onClick={()=>props.requestConfirmation({type:"remove",id:r.id},
            "删除这段文字和依赖它的所有版本。")}>移除材料</Button>
        </details>)}
      </div>
    </details>}
  </div></OwnerDesk.Provider>;
}
