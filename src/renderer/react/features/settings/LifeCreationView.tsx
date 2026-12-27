import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import type { LifeCreation } from "../../../../shared/personal-life";
import { patternFacts, scoreFacts } from "../../../../shared/personal-life";
import { writtenScore, partSummary, type WrittenScore } from "../../../../shared/life-score";
import { scheduleScore } from "./life-score-audio";
import { sketchChanges, sketchImage, type LifeSketch } from "../../../../shared/life-sketch";

function Score({ score }: { score:WrittenScore | Extract<LifeCreation,{type:"score"}> }) {
  const figure=useRef<HTMLElement>(null);
  const player=useRef<AudioContext | undefined>(undefined);
  const [playing,setPlaying]=useState<number>();
  const [unavailable,setUnavailable]=useState(false);
  const [paused,pause]=useState(false);
  const [elapsed,progress]=useState(0);
  useEffect(()=>{
    if(playing===undefined)return;
    const id=setInterval(()=>progress(player.current?.currentTime??0),200);
    return ()=>clearInterval(id);
  },[playing]);
  const bar=playing!==undefined&&<div className="cy-life__bar">
    <small>♩ = {score.bpm}</small><progress aria-label="试听进度" max={60*score.beats/score.bpm} value={elapsed}/>
    <Button size="small" onClick={async()=>{
      const audio=player.current;if(!audio)return;
      try{if(paused)await audio.resume();else await audio.suspend();if(player.current===audio)pause(!paused)}
      catch{close();setPlaying(undefined);setUnavailable(true)}
    }}>{paused?"继续试听":"暂停"}</Button></div>;
  function close(){
    const audio=player.current;
    player.current=undefined;
    if(audio && audio.state!=="closed")void audio.close().catch(()=>{});
  }
  useEffect(()=>{
    const owner=figure.current;
    const conceal=(event:Event)=>{
      if(document.hidden || event.target instanceof HTMLDetailsElement && !event.target.open && owner && event.target.contains(owner)){
        close();setPlaying(undefined);progress(0);pause(false);
      }
    };
    document.addEventListener("toggle",conceal,true);
    document.addEventListener("visibilitychange",conceal);
    return ()=>{document.removeEventListener("toggle",conceal,true);document.removeEventListener("visibilitychange",conceal);close()};
  },[]);
  async function toggle(index:number){
    const stop=!!player.current && playing===index;
    close();setPlaying(undefined);pause(false);progress(0);
    if(stop)return;
    let audio:AudioContext|undefined;
    try {
      audio=new AudioContext();
      player.current=audio;
      setPlaying(index);
      await audio.resume();
      if(player.current!==audio)return;
      const tail=scheduleScore(audio,score,index);
      tail.onended=()=>{if(player.current===audio){close();setPlaying(undefined);}};
    } catch {
      if(player.current!==audio)return;
      close();setPlaying(undefined);setUnavailable(true);
    }
  }
  const play=(label:string,index=-1)=><Button key={index} size="small" disabled={unavailable}
    onClick={()=>void toggle(index)}>{unavailable?"设备不能播放":playing===index?"停止播放":label}</Button>;
  if("parts" in score)return <figure ref={figure} className="cy-life__score">
    <figcaption>按文字稿的 {score.parts.length} 行数字谱试听</figcaption>
    <div className="cy-life__parts">{play("一起听")}{score.parts.map((p,i)=>play("只听"+p.name,i))}</div>
    {bar}
    {partSummary(score).map(line=><small key={line}>{line}</small>)}
  </figure>;
  return <figure ref={figure} className="cy-life__score">
    <div className="cy-life__notes" aria-label="数字谱">{score.melody.match(/.{1,8}/g)?.join(" ")}</div>
    <figcaption>{score.bpm} 拍 / 分钟 · {score.beats} 拍 · 0 表示休止 · 末尾休止 {scoreFacts(score.melody).末尾连续休止拍数} 拍</figcaption>
    {play("播放这版")}{bar}
  </figure>;
}

export function SketchChanges({before,after}:{before:LifeSketch;after:LifeSketch}) {
  const {count,paths,details}=sketchChanges(before,after);
  if(!count)return <small>叠好后，两版每格的颜色都相同。</small>;
  return <figure className="cy-life__pattern">
    <svg role="img" aria-label={count+" 格颜色不同的位置"} viewBox="0 0 96 64"
      shapeRendering="crispEdges" style={{width:480}}>
      {paths.map(({color,d})=><path key={color} fill={color} d={d}/>)}
    </svg>
    <figcaption>叠好后有 {count} 格颜色不同，图中用红色标出。{count>details.length?"下面列出前四格。":""}
      {details.map(line=><div key={line}>{line}</div>)}
    </figcaption>
  </figure>;
}

export function LifeCreationView({creation}:{creation:LifeCreation}) {
  if(creation.type==="sketch"){
    const {facts,paths}=sketchImage(creation);
    return <figure className="cy-life__pattern">
      <svg role="img" aria-label={creation.marks.length+" 笔画出的格纸画"} viewBox="0 0 96 64"
        shapeRendering="crispEdges" style={{width:480}}>
        {paths.map(({color,d})=><path key={color} fill={color} d={d}/>)}
      </svg>
      <figcaption>96 × 64 格 · {creation.marks.length} 笔 · {facts.非纸色格数} 格异于纸色
        <details>
          <summary>查看笔画与遮挡</summary>
          <ol>{creation.marks.map(([k,x,y,u,v,color],i)=><li key={i}>
            {({box:"矩形",oval:"椭圆",line:"线段"})[k]}　({x},{y}) 到 ({u},{v})　{color}　
            {facts.逐笔涂过格数[i]} 格中有 {facts.逐笔未被后笔覆盖的格数[i]} 格未被后笔覆盖
          </li>)}</ol>
        <div className="cy-life__swatches">{Object.entries(facts.最后各色格数).map(([color,count])=>
          <span key={color}><i style={{backgroundColor:color}}/>{color} · {count} 格</span>)}</div>
        </details>
      </figcaption>
    </figure>;
  }
  if(creation.type==="pattern"){
    const n=creation.seed.length;
    const facts=patternFacts(creation);
    return <figure className="cy-life__pattern">
      <svg role="img" aria-label={"规则 "+creation.rule+" 算出的 16 行图案"} viewBox={`0 0 ${n} 16`}
        shapeRendering="crispEdges" style={{width:Math.min(420,16*n)}}>
        {creation.rows.map((row,y)=><g key={y}>{[...row].map((value,x)=>
          <rect key={x} x={x} y={y} width={1} height={1} fill={creation.palette[Number(value)]}/>)}</g>)}
      </svg>
      <figcaption>规则 {creation.rule} · {n} 列 × 16 行
        <details>
          <summary>非底色格数</summary>
          <div>{facts.本版实测非底色}</div>
          <div>从上到下　{facts.按行非底色格数.join(" · ")}</div>
        </details>
        <div className="cy-life__swatches">{creation.palette.map((color,i)=>
          <span key={color}><i style={{backgroundColor:color}}/>{color} · {creation.counts[i]} 格</span>)}</div>
      </figcaption>
    </figure>;
  }
  if(creation.type==="score")return <Score key={creation.melody+"-"+creation.bpm} score={creation}/>;
  if(creation.type==="draw")return <figure className="cy-life__prose">
    <figcaption>写了 {creation.cards.length} 张签 · 依次抽到</figcaption>
    <ol>{creation.picks.map(i=><li key={i}>{creation.cards[i]}</li>)}</ol>
    <details><summary>全部签文</summary><ol>{creation.cards.map((c,i)=><li key={i}>{c}</li>)}</ol></details>
  </figure>;
  if(creation.type==="reading")return <div className="cy-life__prose">
    <strong>{creation.source==="reader"?"你放进来的文字":"本地短篇"} · {creation.title}</strong>
    <div>{creation.excerpt}</div>
  </div>;
  const written=writtenScore(creation.text);
  return <><div className="cy-life__prose">{creation.text}</div>
    {written&&<Score key={creation.text} score={written}/>}</>;
}
