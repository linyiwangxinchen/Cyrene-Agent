import {IssuePage} from "./NotebookPages";
import { useState } from "react";
import { Button, Select } from "antd";
import { bindingNames, pressFacts, pressCommitments, printableTelling, pressFork, nextPressFork, pageOutcomes, pressParagraphs,
  priorDetail, costlyReturn, calendarRecord, calendarUse, type PressBook, type PressExpectations, type PressIssue,
  type PressEstimate, type PressTrust } from "../../../../shared/little-press";

const when = (at:number)=>new Date(at).toLocaleDateString("zh-CN",{month:"short",day:"numeric",year:"numeric"});
const verdict = {keep:"觉得值得",regret:"有点遗憾",mixed:"还说不清",pass:"这次没有留话"};
const hindsight = {again:"还愿意这样过",change:"想换个安排",unsure:"仍然拿不准"};
const paths = {continue:"接着写",switch:"换了新题",rest:"留白"};
const firstLook = {stay:"以为还会惦记",fade:"以为会淡去",unsure:"当时说不准"};
const laterLook = {stay:"还在意",fade:"已经淡了",unsure:"仍然拿不准"};

function Trust({trust,book,select}:{trust:PressTrust;book:PressBook;select:(n:number)=>void}) {
  const rows:[string,PressEstimate|undefined][]=[
    ["给后文腾出这一天，后来还愿意",trust.continue],["把这一天留给新题，后来还愿意",trust.switch],
    ...(["stay","fade"] as const).flatMap((k):[string,PressEstimate|undefined][]=>[
      [firstLook[k]+"，后来还在意",trust[k]?.feeling],[firstLook[k]+"，跟着心动去做后还愿意",trust[k]?.worth],
    ]),
  ];
  return <details>
    <summary>那时，她有多信自己的判断</summary>
    {rows.map(([label,e])=>e && <div key={label}>
      <p>{label}　<strong>{e.percent}%</strong></p>
      <small>当时有 {e.sources.length} 期可对照，其中 {e.hits} 期如此。点期号看她的私签。</small>
      <div className="cy-life__parts">{e.sources.map(n=><Button size="small" key={n}
        disabled={!book.issues.some(i=>i.number===n)} onClick={()=>select(n)}>第 {n} 期</Button>)}</div>
    </div>)}
    <small>每一项每期至多记一回。样本少时估计会向一半靠拢。没试过的结果仍然未知。</small>
  </details>;
}
const bindings = {thread:"最长的连续一篇，同长时留下最早的一篇",loose:"每件作品只收开头",all:"写下的都收入了"};

const forecasts = {
  together:"一篇的开头与后文能一起读到",
  separate:"能读到不止一篇的开头",
  missNew:"为续写错过新题，后来想换个安排",
  missEnding:"为新题放下未完稿，后来想换个安排",
};

function Forecast({book,issue,slot,select}:{book:PressBook;issue:PressIssue;slot:number;select:(n:number)=>void}) {
  const view=issue.visits[slot-1].outlook;
  const fork=pressFork(issue,slot);
  if(!view || !fork)return null;
  const pages=pageOutcomes(issue);
  const sources=new Set<number>();
  function observed(key:keyof PressExpectations) {
    if(!issue.edition)return "尚未成刊";
    if(key==="together" || key==="separate"){
      if(pages[key]===undefined)return "这期没试";
      return pages[key]?"确实读到了":"没有同时读到";
    }
    if(fork!.action!==(key==="missNew"?"continue":"switch"))return "没走这条路";
    if(!issue.review)return "尚未回看";
    return fork!.review?hindsight[fork!.review.answer]:"没有留私签";
  }
  return <details>
    <summary>动笔前的预感，后来准吗</summary>
    {(Object.keys(forecasts) as (keyof PressExpectations)[]).map(k=>{
      const estimate=view[k];
      if(!estimate)return null;
      estimate.sources.forEach(n=>sources.add(n));
      return <p key={k}><strong>{estimate.percent}%</strong>　{forecasts[k]}<br/>
        <small>当时 {estimate.sources.length} 期里有 {estimate.hits} 期如此 · {observed(k)}</small></p>;
    })}
    <small>每项单独估计。两种结果都可能出现。样本少时，估计会更靠近一半。</small>
    <div className="cy-life__parts">{[...sources].sort((a,b)=>a-b).map(n=>
      <Button size="small" disabled={!book.issues.some(i=>i.number===n)} onClick={()=>select(n)} key={n}>依据 · 第 {n} 期</Button>)}</div>
  </details>;
}

function CalendarHistory({book,select}:{book:PressBook;select:(n:number)=>void}){
  const periods=book.issues.flatMap(issue=>{
    const actual=calendarRecord(issue);
    if(!issue.calendar||!actual)return [];
    return [{number:issue.number,plan:issue.calendar,actual}];
  });
  if(!periods.length)return null;
  const spent=periods.flatMap(p=>p.actual.uses.filter(u=>u.kept!=null));
  const changed=spent.filter(u=>u.kept===false);
  const pledged=periods.flatMap(p=>p.plan.mode==="promise"?p.actual.uses.filter(u=>u.kept!=null):[]);
  const recognized=pledged.filter(u=>u.exception);
  const count=(answer:"again"|"change")=>changed.filter(u=>u.answer===answer).length;
  return <details>
    <summary>原来留的时间，后来怎么花了</summary>
    <p>有 {spent.length} 回，她既有安排，也真的在两道题之间动了笔。{spent.length-changed.length} 回照原样过，{changed.length} 回改了主意。</p>
    {changed.length>0&&<p>改过的日子里，{count("again")} 回她还愿意这样过，{count("change")} 回她想重新安排。其余没留明确的私签。</p>}
    {pledged.length>0&&<p>其中有 {pledged.length} 回是她事先答应自己的，兑现了 {pledged.filter(u=>u.kept).length} 回。
      另有 {recognized.length} 回她指出了让自己破例的地方，后来仍然愿意的有 {recognized.filter(u=>u.answer==="again").length} 回，
      想重新安排的有 {recognized.filter(u=>u.answer==="change").length} 回。</p>}
    <small>还没遇到新题就写完了，或当天留白，都不算破例。下方只数开篇用去的时间。</small>
    <div className="cy-life__parts">{periods.reverse().map(p=>
      <Button key={p.number} size="small" onClick={()=>select(p.number)}>
        第 {p.number} 期 · 原留 {p.plan.first} 回 · 实用 {p.actual.first} 回
        {p.actual.uses.some(u=>u.kept===false)?" · 改过安排":""}
      </Button>)}</div>
  </details>;
}

function SparkHistory({book,select}:{book:PressBook;select:(n:number)=>void}){
  const events=book.issues.flatMap(i=>i.visits.flatMap((v,index)=>{
    const f=pressFork(i,index+1);
    if(!v.spark || !f || f.action==="rest")return [];
    return [{n:i.number,slot:f.slot,mark:v.spark,acted:v.spark.side===f.action,answer:f.review?.answer,
      feeling:f.review?.feeling}];
  }));
  if(!events.length)return null;
  const judged=events.filter(x=>x.feeling && x.feeling!=="unsure" && x.mark.guess!=="unsure");
  const paid=events.filter(x=>x.acted && x.feeling==="stay" && x.answer && x.answer!=="unsure");
  return <details>
    <summary>第一眼与后来</summary>
    <p>有 {events.length} 次，她在动笔时留了第一印象。{judged.length} 次前后都有明确的回答，
      其中 {judged.filter(x=>x.feeling===x.mark.guess).length} 次和起初想的一样。</p>
    {judged.length>0 && new Set(judged.map(x=>x.feeling)).size===1 &&
      <small>目前的明确回答都落在同一边，还看不出她能否分辨哪一种心动会淡去。</small>}
    {paid.length>0 && <p>顺着心动去做，后来依然在意那几个字的日子里，
      {paid.filter(x=>x.answer==="again").length} 回她还愿意这样花时间，
      {paid.filter(x=>x.answer==="change").length} 回她却想换个安排。只统计留了明确私签的日子。</p>}
    <div className="cy-life__parts">{events.reverse().map(x=>
      <Button key={x.n+"-"+x.slot} size="small" onClick={()=>select(x.n)}>第 {x.n} 期第 {x.slot} 回 · {x.feeling?laterLook[x.feeling]:"未记"}
        {x.answer?" · "+hindsight[x.answer]:""}</Button>)}</div>
  </details>;
}

export function PressNotebook({book,clear,disabled,paused}:{
  book:PressBook; clear:()=>void; disabled:boolean; paused:boolean;
}) {
  const [selected,select] = useState<number>();
  const issue = book.issues.find(b=>b.number===selected)??book.issues.at(-1);
  if (!issue) return null;
  const {visits,edition,review}=issue;
  const paragraphs=pressParagraphs(issue);
  const facts=pressFacts(issue);
  const index=book.issues.indexOf(issue);
  const history=pressCommitments(book.issues);
  const time=calendarRecord(issue);
  const forks=book.issues.flatMap(i=>[2,3].flatMap(slot=>{
    const f=pressFork(i,slot);
    return f?.review?[{...f,number:i.number,answer:f.review.answer}]:[];
  }));
  return <details className="cy-life__press">
    <summary>三日小刊 · 第 {book.issues.at(-1)!.number} 期{paused?" · 已暂停":""}</summary>
    <div className="cy-life__group">
      {history.issues>0 && <div className="cy-life__note">
        最近成刊 {history.issues} 期，写过 {history.started} 件需要多次动笔的作品，完成 {history.finished} 件。
        有 {history.returns} 次，她为了接着写而错过了当时的新题。
        <CalendarHistory book={book} select={select}/>
        <SparkHistory book={book} select={select}/>
        {history.paid.length>0 && <details>
          <summary>后来还觉得值得吗</summary>
          <p>这些期里，回看时觉得值得的有 {history.endorsed} 期，拿不准的有 {history.uncertain} 期，有遗憾的有 {history.regretted} 期。感受针对整期，未回看和没留话的单列。</p>
          <div className="cy-life__bar">{history.paid.map(r=><Button size="small" key={r.number}
            onClick={()=>select(r.number)}>第 {r.number} 期 · {r.verdict?verdict[r.verdict]:"还没回看"}</Button>)}</div>
        </details>}
        {forks.length>0 && <details>
          <summary>如果再给她那一天</summary>
          <p>她为 {forks.length} 次取舍留了私签，其中 {forks.filter(f=>f.answer==="change").length} 次想换个安排。点开当期，可以对照动笔时的心愿和后来读到的样子。</p>
          <div className="cy-life__parts">{forks.slice().reverse().map(f=><Button key={f.number+"-"+f.slot} size="small"
            onClick={()=>select(f.number)}>第 {f.number} 期第 {f.slot} 回 · {paths[f.action]} · {hindsight[f.answer]}</Button>)}</div>
        </details>}
      </div>}
      <div className="cy-life__bar">
        <Button size="small" disabled={!index} onClick={()=>select(book.issues[index-1].number)}>上一期</Button>
        <Select aria-label="翻看小刊" value={issue.number} onChange={select}
          options={book.issues.map(b=>({value:b.number,label:"第 "+b.number+" 期 · "+when(b.visits[0].at)})).reverse()}/>
        <Button size="small" disabled={index===book.issues.length-1} onClick={()=>select(book.issues[index+1].number)}>下一期</Button>
        {selected && <Button size="small" onClick={()=>select(undefined)}>最新一期</Button>}
      </div>
      <IssuePage key={issue.number} issue={issue}/>
      <strong>{edition?bindingNames[edition.binding]+" · "+bindings[edition.binding]:"还剩 "+(3-visits.length)+" 次机会"}</strong>
      {issue.calendar && time && <div className="cy-life__note">
        <strong>这期开始前，她给开篇留了 {issue.calendar.first} 回</strong>
        <p>另外留了 {3-issue.calendar.first} 回。到现在，开篇用了 {time.first} 回，其他题用了 {time.other} 回，留白 {time.blank} 回。</p>
        {issue.calendar.wish && <p>她当时的心愿　{issue.calendar.wish}</p>}
        {issue.calendar.mode==="promise" && <p><strong>她愿意守住这份安排</strong><br/>{issue.calendar.occasion?
          "愿意为之破例的情形　"+issue.calendar.occasion:"她没有预先定下例外。"}</p>}
        <small>在第 {issue.calendar.through} 期之后定下。早些写完，剩余时间可以另用。</small>
      </div>}
      <div className="cy-life__folio">
        {visits.map((v,i)=>{
          const task=v.choice!==null?v.offered[v.choice]:undefined;
          const fork=pressFork(issue,i+1);
          const later=nextPressFork(book,issue,i+1);
          const detail=priorDetail(issue,i+1);
          const costly=costlyReturn(issue,i+1);
          const use=calendarUse(issue,i+1);
          return <section key={v.at} data-kept={edition?.printed.includes(i)}>
            <small>第 {i+1} 回　{when(v.at)}{v.text && edition && (edition.printed.includes(i)?" · 收入成刊":" · 只留原稿")}</small>
            <strong>{task && v.start!=null?"《"+task.title+"》 "+(i-v.start+1)+" / "+task.cost:"留白"}</strong>
            {v.text && <div>{paragraphs[i]}</div>}
            {paragraphs[i]!==v.text && <details><summary>查看含前文的原稿</summary>{v.text}</details>}
            {v.jewel && <small>还没见到下一份约稿，她圈出了「{v.jewel}」</small>}
            <small>错过了 {v.offered.filter(t=>t!==task).map(t=>"《"+t.title+"》").join("、")}</small>
            {fork && <div className="cy-life__note">
              <small>当时《{fork.old.title}》还差 {fork.remaining} 回，连这天在内还剩 {3-i} 回</small>
              {v.spark && <p>第一眼停在《{v.spark.side==="continue"?fork.old.title:fork.other.title}》的
                「<strong>{v.spark.words}</strong>」，{firstLook[v.spark.guess]}。
                {v.spark.side===fork.action?"她顺着那一瞬动了笔。":"她选了另一篇。"}
                {fork.review?.feeling && <>隔些天再看，{laterLook[fork.review.feeling]}。</>}</p>}
              {v.trust && <Trust book={book} select={select} trust={v.trust}/>}
              {use && <p>这一天原留给{use.reserved?"开篇":"其他机会"}，{use.kept==null?"后来留了白":use.kept?"她照原来的安排过了":"她临时改了安排"}。</p>}
              {issue.calendar?.mode==="promise" && use?.kept===false && <p>{use.exception?
                <>让她破例的是「<strong>{use.exception}</strong>」。</>:"当时没留下可以核对的缘由。"}</p>}
              {detail && <p>她曾圈出「{detail}」，{costly?"虽然估计同篇前后文一起收入的机会不到一半，这天仍接着写了。":"这天"+paths[fork.action]+"。"}</p>}
              {v.hope && <p>动笔时　{v.hope}</p>}
              {fork.review && <p><strong>{hindsight[fork.review.answer]}</strong>　{fork.review.note}</p>}
              {later && <div className="cy-life__parts">
                <small>后来再遇到相同的时间取舍</small>
                <Button size="small" onClick={()=>select(later.number)}>第 {later.number} 期第 {i+1} 回 · {paths[later.action]}</Button>
              </div>}
            </div>}
            <Forecast book={book} issue={issue} slot={i+1} select={select}/>
            <details><summary>当时的两份约稿</summary>
              {v.offered.map(t=><p key={t.title}>《{t.title}》共需 {t.cost} 次。{t.seed}</p>)}
            </details>
          </section>;
        })}
      </div>
      <small>这期动笔 {facts.written} 次，接着写 {facts.returns} 次，完成 {facts.finished} 件。按实际独处机会计算。</small>
      {review && <div className="cy-life__group">
        <strong>{when(review.at)} · {verdict[review.verdict]}</strong>
        {review.thought && <div>{review.thought}</div>}
        {review.echo && <small>只给自己　{review.echo}</small>}
        {review.telling && <div className="cy-life__note">{!printableTelling(review.telling.line)?"含未核实的动作，留在手记":review.telling.reach==="talk"?"问起愿意聊":"想主动聊"}　{review.telling.line}</div>}
      </div>}
      {[...book.insights,...(book.valuations??[])].sort((a,b)=>b.at-a.at).map(e=><details key={e.at}>
        <summary>{when(e.at)} · {book.valuations?.includes(e)?"这些时间花得值吗":"几期放在一起再看"}</summary>
        {e.calendar && <div className="cy-life__note">
          <strong>{e.calendar.renewed?"又一次这样安排":"她给往后几期留的时间"}</strong>
          <p>开篇 {e.calendar.first} 回，其他机会 {3-e.calendar.first} 回。碰到特别在乎的事仍可以改。</p>
          {e.calendar.mode==="promise" && <p>她答应自己照此安排。{e.calendar.occasion && "愿意为这样的时刻破例　"+e.calendar.occasion}</p>}
          {e.calendar.wish && <p>{e.calendar.wish}</p>}
          <div className="cy-life__parts">{e.calendar.sources.map(n=><Button key={n} size="small"
            disabled={issue.number===n} onClick={()=>select(n)}>依据 · 第 {n} 期</Button>)}</div>
        </div>}
        {(e.line || (!e.horizons?.length&&!e.calendar)) && <p>{e.line??"没有留下新的感受。"}</p>}
        {e.horizons?.map(h=><div key={h.remaining} className="cy-life__note">
          <small>离收尾还差 {h.remaining} 回时，盼着合上小刊的那一刻</small>
          <p>{h.picture}</p>
          <div className="cy-life__parts">{h.sources.map(n=><Button size="small" key={n} disabled={issue.number===n}
            onClick={()=>select(n)}>回看第 {n} 期的私签</Button>)}</div>
        </div>)}
        <div className="cy-life__bar">{[...new Set([...e.sources,...(e.doubt?[e.doubt]:[])])].map(n=>
          <Button size="small" key={n} disabled={issue.number===n} onClick={()=>select(n)}>第 {n} 期{e.doubt===n?" · 仍有疑问":""}</Button>)}</div>
      </details>)}
      <Button size="small" danger disabled={disabled} onClick={clear}>清除小刊和回看记录</Button>
    </div>
  </details>;
}
