import { useState } from "react";
import { Button, Select } from "antd";
import { flowerMap, type TideGarden, type Pond } from "../../../../shared/tide-garden";

const colors={杏:"#ffa774",蓝:"#79c2f0",白:"#f6fff1"};
const changed={begin:"刚有点想法",hold:"依然认同",revise:"想法变了",unsure:"还拿不准",release:"放下了"};
const visibility={private:"只留给自己",talk:"聊到时愿意说",offer:"想主动分享"};
const when=(at:number)=>new Date(at).toLocaleDateString("zh-CN",{year:"numeric",month:"short",day:"numeric"});

export function PondView({pond}:{pond:Pond}){
  return <svg className="cy-life__pond" viewBox="-136 -132 272 264" role="img" aria-label={flowerMap(pond)}>
    <circle r="130" fill="#183641"/>
    {[40,66,84,106].map(r=><circle key={r} r={r} fill="none" stroke="#d8f7ff" strokeOpacity=".13"/>)}
    <text y="-3" fill="#f2f8f2" textAnchor="middle" fontSize="21">{pond.filter(Boolean).length}</text>
    <text y="16" fill="#adcfd6" textAnchor="middle" fontSize="11">仍在发光</text>
    {pond.map((b,i)=>{
      const a=i*2*Math.PI/9;
      return <g key={i}>
        <text x={Math.sin(a)*115} y={4-Math.cos(a)*115} fontSize="12" textAnchor="middle" fill="#def3fc">{i+1}</text>
        <g transform={`translate(${Math.sin(a)*84} ${-Math.cos(a)*84})`}>
          {b?<g opacity={1-.104*b.age} fill={colors[b.color]}>
            <circle r={21-b.age} opacity=".14"/>
            {[0,72,144,216,288].map(r=><ellipse key={r} transform={`rotate(${r})`} rx="5.2" ry="8.5" cy="-7"/>)}
            <circle r="3.5" fill="#ffe388" stroke="#744826" strokeWidth=".7"/>
          </g>:<circle r="7" fill="#30515e" stroke="#859fa6" strokeDasharray="2 3"/>}
        </g>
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
        options={visits.map((v,i)=>({value:v.id,label:when(v.at)+" · 第 "+(i+1)+" 次"})).reverse()}/>
      <div className="cy-life__garden-view">
        <PondView pond={current.pond}/>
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
          return i>=0 && <Button size="small" key={id} disabled={i===index} onClick={()=>select(id)}>第 {i+1} 次</Button>;
        })}</div>
      </details>)}
      <Button danger size="small" disabled={disabled} onClick={clear}>清除花圃和回看记录</Button>
    </div>
  </details>;
}
