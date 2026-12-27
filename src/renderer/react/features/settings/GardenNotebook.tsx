import { useState } from "react";
import { Button, Select } from "antd";
import {flowerMap,tideNames,type TideGarden,type Pond,type GardenVisit} from "../../../../shared/tide-garden";

const colors={杏:"var(--rb-warning)",蓝:"var(--rb-diff-info-text)",白:"var(--rb-petal-white, var(--rb-pink-50))"};
const changed={begin:"刚有点想法",hold:"依然认同",revise:"想法变了",unsure:"还拿不准",release:"放下了"};
const visibility={private:"只留给自己",talk:"聊到时愿意说",offer:"想主动分享"};
const when=(at:number)=>new Date(at).toLocaleDateString("zh-CN",{year:"numeric",month:"short",day:"numeric"});

export function PondView({pond,visit}:{pond:Pond;visit?:GardenVisit}){
  const [focused,focus]=useState<number>();
  const label=visit?.tide?tideNames[visit.tide]:visit?.end?"停留":"花位";
  const active=focused??visit?.landed??visit?.move?.cell;
  return <svg className="cy-life__pond" viewBox="-146 -146 292 292" role="group" aria-label={flowerMap(pond)}>
    {[58,72,96,116].map(r=><circle key={r} r={r} fill="none" stroke="var(--rb-diff-info-text)" strokeOpacity=".21"/>)}
    <text y="-4" fill="var(--rb-text-primary)" textAnchor="middle" fontSize="20">{label}</text>
    <text y="17" fill="var(--rb-text-secondary)" textAnchor="middle" fontSize="12">{focused?flowerMap([pond[focused-1]]).replace(/^1/,focused+"号 · "):visit?.move?.mode==="moor"?"系住":visit?.move?"松手":pond.filter(Boolean).length+" 株"}</text>
    {pond.map((b,i)=>{
      const angle=i*2*Math.PI/9, selected=i+1===active;
      const cell=(i+1)+"号"+(b?b.color+"色，余光"+(6-b.age)+"/6":"空");
      return <g key={i} tabIndex={0} role="button" aria-label={cell} aria-pressed={selected}
        onClick={()=>focus(i+1)} onFocus={()=>focus(i+1)} onBlur={()=>focus(undefined)}
        onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();focus(i+1)}}}
        transform={"translate("+Math.sin(angle)*96+" "+(-Math.cos(angle)*96)+")"}>
        <title>{cell}</title>
        <text x={Math.sin(angle)*37} y={4-Math.cos(angle)*37} fontSize="11" textAnchor="middle" fill="var(--rb-text-secondary)">{i+1}</text>
        {selected && <circle r="27" stroke="var(--rb-accent)" strokeOpacity=".3" strokeWidth="5" fill="none"/>}
        <circle r="25" fill="var(--rb-surface-soft)" stroke={selected?"var(--rb-accent)":"var(--rb-border-default)"} strokeWidth={selected?3:1}/>
        {b?<g>
          <circle r="21" fill="none" stroke="var(--rb-accent)" strokeWidth="2.5" pathLength="6" strokeDasharray={(6-b.age)+" 6"} transform="rotate(-90)"/>
          {[0,72,144,216,288].map(r=><ellipse key={r} transform={"rotate("+r+")"} rx="5.3" ry="8" cy="-7" fill={colors[b.color]} stroke="var(--rb-text-secondary)" strokeOpacity=".45"/>)}
          <circle r="3.5" fill="var(--rb-warning)" stroke="var(--rb-border-default)"/>
        </g>:<circle r="8" fill="none" stroke="var(--rb-text-disabled)" strokeDasharray="2 3"/>}
      </g>;
    })}
  </svg>;
}

export function GardenNotebook({garden,clear,disabled,paused}:{
  garden:TideGarden; clear:()=>void; disabled:boolean; paused:boolean;
}){
  const [selected,select]=useState<string>();
  const {visits,outlooks}=garden;
  const current=visits.find(v=>v.id===selected)??visits.at(-1);
  if(!current)return null;
  const index=visits.indexOf(current);
  const prior=visits[index-1];
  const response=current.response;
  const end=current.end;
  return <details className="cy-life__garden">
    <summary>潮汐花圃 · {visits.length} 次停留{paused?" · 已暂停":""}</summary>
    <div className="cy-life__group">
      <Select aria-label="翻看花圃" value={current.id} onChange={select}
        options={visits.map((v,i)=>({value:v.id,label:when(v.at)+" · 第 "+(v.number??i+1)+" 次"})).reverse()}/>
      <div className="cy-life__garden-view">
        <PondView key={current.id} visit={current} pond={current.pond}/>
        <div className="cy-pond-history"><strong>过往停留</strong>
          {visits.slice().reverse().map((v,i)=><button type="button" key={v.id} onClick={()=>select(v.id)} aria-pressed={current===v}>
            <small>{when(v.at)} · 第 {v.number??visits.length-i} 次</small>
            <span>{v.result??(v.end==="pause"?"先放一放":v.end==="leave"?"松手":"收尾")}</span>
          </button>)}
        </div>
      </div>
      <div>
        <div className="cy-life__group">
          <strong>{current.aim}</strong>
          <div>{current.intention}</div>
          <div className="cy-life__note">{current.result??(end==="pause"?"先放一放":end==="done"?"收尾了":"决定不再做了")}</div>
          <small>{flowerMap(current.pond)}。每放一朵旧花的余光减一，余光用尽就消失。</small>
        </div>
      </div>
      {response && prior?.id===response.to && <div>
        <small>她回看上一次 · {visibility[response.reach]}</small>
        <p>{prior.result}</p><div className="cy-life__prose">{response.line}</div>
      </div>}
      <div className="cy-life__bar">
        <Button size="small" disabled={!prior} onClick={()=>select(prior.id)}>上一次</Button>
        <Button size="small" disabled={index===visits.length-1} onClick={()=>select(visits[index+1].id)}>下一次</Button>
        {selected && <Button size="small" onClick={()=>select(undefined)}>回到最新</Button>}
      </div>
      {garden.dispositions?.slice().reverse().map(d=><details key={d.at}>
        <summary>{when(d.at)} · 放在一起再看</summary>
        <p>{d.line??"这回没留下新的想法。"}</p>
        {d.line && <small>{d.forChat?"愿意带进闲聊":"只留给自己"} · {d.from.map(t=>when(t)+(d.doubt===t?"（仍有疑问）":"")).join("、")}</small>}
      </details>)}
      {outlooks.slice().reverse().map(o=><details key={o.at}>
        <summary>{when(o.at)} · {changed[o.change]}</summary>
        <p>{o.reading}</p>
        {o.exception && <p>还说不准的地方　{o.exception}</p>}
        {o.feeling && <p>{o.feeling} <small>{o.forChat?"愿意带进私聊的心情":"只留给自己"}</small></p>}
        <div className="cy-life__bar">{o.from.map(id=>{
          const i=visits.findIndex(v=>v.id===id);
          return i>=0 && <Button size="small" key={id} disabled={i===index} onClick={()=>select(id)}>第 {visits[i].number??i+1} 次</Button>;
        })}</div>
      </details>)}
      <Button danger size="small" disabled={disabled} onClick={clear}>清除花圃和回看记录</Button>
    </div>
  </details>;
}
