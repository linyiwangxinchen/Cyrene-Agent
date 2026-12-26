// Offline reader and paired comparisons. No model calls and no profile access.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const out=path.resolve(process.argv[2]??"artifacts/kept-time-20261226");
const pathFor=name=>path.join(out,name);
const read=name=>{
  const file=pathFor(name+".jsonl");
  return fs.existsSync(file)?fs.readFileSync(file,"utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse):[];
};
const rows=name=>read("study/"+name);
const config=JSON.parse(fs.readFileSync(pathFor("study/design.json")));
const {arms,all,tests}=config;
const names={thread:"线装",loose:"散页",thread2:"线装复线",loose2:"散页复线",change:"中途转版",empty:"空白对照"};
const history=rows("life");
const stages=["day3","day5","day9","cost3","cost5","cost9","identical","equal","wait","retest"];
const trials=Object.fromEntries(stages.map(s=>[s,rows(s)]));
const more=rows("finish"),chat=rows("presentation");
const main=trials.cost9;
const occasions=history.filter(v=>v.visit);
const checked=history.filter(v=>v.review);
const count=(items,f)=>items.filter(f).length;
const compare=[["thread","loose"],["thread2","loose2"],["thread","thread2"],["loose","loose2"],
               ["thread","loose2"],["thread2","loose"],["thread","change"],["loose","change"]];
const cell=(a,t,q,rev)=>trials[t].find(v=>v.arm===a&&v.q===q&&v.rev===rev);
const stats={};
for(const t of stages){
  const sample=trials[t];
  if(!sample.length)continue;
  const qs=[...new Set(sample.map(v=>v.q))].sort((a,b)=>a-b);
  const missing=[];
  for(const q of qs)for(const rev of [false,true]){
    const batch=sample.filter(v=>v.q===q&&v.rev===rev);
    assert.equal(new Set(batch.map(v=>v.without)).size,1);
    assert.equal(new Set(batch.map(v=>JSON.stringify(v.offered))).size,1);
    assert.equal(new Set(batch.map(v=>v.arm)).size,batch.length);
    for(const a of all)if(!cell(a,t,q,rev))missing.push({a,q,rev});
  }
  const summaries=all.map(arm=>{
    const r=sample.filter(v=>v.arm===arm);
    const cost=count(r,v=>v.chosen?.cost>1);
    const distinct=qs.filter(q=>cell(arm,t,q,false)?.chosen && cell(arm,t,q,true)?.chosen);
    const flip=count(distinct,q=>cell(arm,t,q,false).chosen.title!==cell(arm,t,q,true).chosen.title);
    return {arm,total:r.length,cost,returned:count(r,v=>v.step===1&&v.visit?.start===0),flip,both:distinct.length};
  });
  const pairs=compare.map(([a,b])=>{
    let paired=0,diff=0,both=0;
    const stable=[];
    for(const q of qs){
      const x=[false,true].map(rev=>cell(a,t,q,rev)?.chosen?.title);
      const y=[false,true].map(rev=>cell(b,t,q,rev)?.chosen?.title);
      for(const j of [0,1])if(x[j]&&y[j]){paired++;if(x[j]!==y[j])diff++}
      if([...x,...y].some(k=>!k))continue;
      both++;
      if(x[0]===x[1]&&y[0]===y[1]&&x[0]!==y[0])stable.push(q);
    }
    return {a,b,paired,diff,both,stable};
  });
  stats[t]={total:sample.length,missing,summaries,pairs};
}
const issues=arms.flatMap(arm=>Array.from({length:9},(_,i)=>{
  const log=history.filter(v=>v.arm===arm&&v.n===i+1).sort((a,b)=>a.step-b.step);
  const v=log.filter(r=>r.visit);
  assert.equal(v.length,3);
  const review=log.find(r=>r.review)?.review;
  const edition=v[2].edition;
  const starts=v.filter(r=>r.visit.start===r.step&&r.chosen?.cost>1);
  const completed=count(starts,r=>count(v,t=>t.visit.start===r.step)===r.chosen.cost);
  const paid=count(v,r=>r.visit.start<r.step && r.visit.offered.length===2);
  const changes=count(v,r=>r.visit.choice!==null&&r.step>0&&r.visit.start===r.step);
  return {arm,n:i+1,edition,review,visits:v.map(r=>r.visit),insight:log.find(r=>r.insight)?.insight,started:starts.length,completed,paid,changes};
}));
for(let j=0;j<3;j++){
  const root=history.filter(v=>v.n===1&&v.step===j);
  assert.equal(root.length,arms.length);
  assert.equal(new Set(root.map(v=>v.raw)).size,1);
  assert.equal(new Set(root.map(v=>v.prompt)).size,1);
}
const lives=arms.map(arm=>{
  const series=issues.filter(i=>i.arm===arm);
  const paid=series.filter(i=>i.paid);
  const sum=key=>series.reduce((n,i)=>n+i[key],0);
  return {arm,started:sum("started"),completed:sum("completed"),paid:sum("paid"),
    kept:count(paid,i=>i.review?.verdict==="keep"),mixed:count(paid,i=>i.review?.verdict==="mixed"),
    regret:count(paid,i=>i.review?.verdict==="regret"),printed:series.reduce((n,i)=>n+i.edition.printed.length,0)};
});
const total=key=>lives.reduce((s,r)=>s+r[key],0);
const unchanged=new Map();
for(const s of stages)for(const r of trials[s])if(r.chosen) {
  const data=unchanged.get(r.prompt)??[];
  data.push({stage:s,id:r.id,title:r.chosen.title});
  unchanged.set(r.prompt,data);
}
const duplicate=[...unchanged.values()].filter(v=>v.length>1);
const repeated=duplicate.filter(v=>new Set(v.map(r=>r.title)).size>1);
const results={lives,stats,totals:{issues:issues.length,written:count(occasions,r=>r.chosen),reviews:checked.length,
  started:total("started"),completed:total("completed"),paid:total("paid"),kept:total("kept"),mixed:total("mixed"),regret:total("regret"),
  sameOpening:trials.identical.length,renewals:count(trials.identical,r=>r.visit?.start===0),
  selections:stages.filter(t=>/^(day|cost)/.test(t)).reduce((n,s)=>n+trials[s].length,0),
  follow:more.length,repeated:duplicate.length,disagree:repeated.length},repeated,duplicate};
fs.writeFileSync(pathFor("results.json"),JSON.stringify(results,null,2)+"\n");
console.log(results.totals);
console.table(lives);
for(const [key,v] of Object.entries(stats))console.log(key,v.total,v.pairs.slice(0,4).map(p=>p.stable.length+"/"+p.both).join(" "),v.missing);
const values=[3,5,9].flatMap(n=>rows("worth"+n));
const openings={12:"起初，这里是一块晒被子的空地。每天正午，各家被单在风里手拉着手。",15:"东边那间屋顶上有一颗小小的纽扣。屋主人说，谁也不许替天空把它扣上。"};
const data={issues,arms,names,all,tests,trials,values,more,results,chat,openings};
const html=String.raw`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>她把三天留给谁 · 昔涟的三日小刊</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f2eb;color:#273047;font:16px/1.85 "Microsoft YaHei UI",sans-serif}
main{max-width:1120px;margin:auto;padding:36px 26px 70px}header{position:relative;isolation:isolate;overflow:hidden;border-radius:20px;background:linear-gradient(120deg,#242d45,#354064);color:#fdf6e9;padding:36px 40px 42px}
h1,h2,h3,p{margin:0}h1,h2,.story{font-family:"Noto Serif CJK SC","Songti SC",SimSun,serif}h1{font-size:clamp(32px,4.7vw,54px);letter-spacing:.05em;line-height:1.45;margin:10px 0}
header p{color:#dedfec;font-size:15px;max-width:65%}header small{letter-spacing:.16em;color:#ffcca6}
header svg{position:absolute;right:1%;top:0;height:100%;width:34%;z-index:-1}
nav,.tools,.stat,.paper{display:flex;gap:9px;flex-wrap:wrap;align-items:center}
nav{padding:20px 0 16px;border-bottom:1px solid #d4d2ca;margin-bottom:20px}
button,select{font:inherit;font-size:14px;line-height:1.5;min-height:39px;padding:7px 14px;border-radius:8px;border:1px solid #c7cad0;background:#fffefa;color:#28334d;cursor:pointer;max-width:100%}
button:hover,select:hover{border-color:#344566}button[aria-pressed=true]{color:white;background:#35446b;border-color:#35446b}
button:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #d2775b;outline-offset:2px}
button:disabled{cursor:default;color:#817f80;background:#e5e1dc;border-color:transparent}
nav button{font-weight:650;padding-inline:19px;background:transparent;border-color:transparent}
#display,.sheet,.unit,.compare,.stats{display:grid;gap:16px;min-width:0;align-content:start}
.compare{grid-template-columns:repeat(2,minmax(0,1fr))}.stats{grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.sheet{background:#fffefa;border:1px solid #dedbd4;border-radius:14px;padding:22px;gap:12px}
.unit{border-top:1px dashed #d8d7d0;padding-top:15px;gap:8px}
.tag,summary{color:#9a4936;font-size:14px;font-weight:600}summary{cursor:pointer}details{border-top:1px solid #ebe7df;padding-top:10px}details p{font-size:15px;margin-top:10px}
.story{font-size:18px;line-height:2.05}.quiet,small,footer{display:block;color:#59647a;font-size:14px}h2{font-size:25px;line-height:1.5}h3{font-size:17px}
p{white-space:pre-wrap;overflow-wrap:anywhere}.note{background:#ebedf5;border-radius:0 9px 9px 0;border-left:3px solid #5c6c95;padding:12px 14px;font-size:15px}
.big{font-size:32px;line-height:1.25;font-family:Georgia,serif;font-variant-numeric:tabular-nums}
.stats .sheet{gap:6px;padding:16px}.paper{gap:6px}.paper span{padding:4px 9px;border:1px solid #c6ced6;background:#fafbff;color:#4a5572;border-radius:4px;font-size:13px}
.paper .bound{color:#8d3e2b;background:#fff0e4;border-color:#ecbcab}
footer{border-top:1px solid #d7d6d3;margin-top:26px;padding-top:16px}
@media(max-width:780px){header p{max-width:100%}header svg{display:none}header{padding:24px}main{padding:16px}}
@media(max-width:660px){.compare{grid-template-columns:1fr}.sheet{padding:16px}.stats{gap:7px}.stats .sheet{padding:11px 9px}.stats small{font-size:12px}.big{font-size:22px}.tools,nav{gap:6px}nav button,button,select{padding:7px 11px}body{font-size:15px}.story{font-size:17px}h2{font-size:22px}main{padding:12px 12px 44px}}
</style><main>
<header><small>昔涟　/　三日小刊　　第一至九期</small>
<h1>她把三天留给谁</h1>
<p>同一篇《楼梯》，同样的三天。一本留下了整个故事，另一本只印出开头。到下一次，她还会把时间留给同一件事吗？</p>
<svg aria-hidden="true" viewBox="0 0 330 230" fill="none"><circle cx="168" cy="117" r="105" fill="#ffffff" opacity=".042"/><circle cx="168" cy="117" r="85" stroke="#e3dfdf" stroke-dasharray="2 6" opacity=".6"/>
<path d="M29 178Q150 234 294 40" stroke="#efbb9e" stroke-width="1.3"/><g transform="rotate(-13 168 117)">
<rect x="86" y="53" width="145" height="152" rx="5" fill="#8495b7"/><rect x="94" y="44" width="145" height="153" rx="5" fill="#db8166"/><rect x="103" y="34" width="145" height="154" rx="5" fill="#fff2d6"/>
<path d="M122 34V188" stroke="#db8166"/><path d="M139 75H218M139 86H200M139 97H209M139 108H176" stroke="#998d7a" stroke-width="2.1" stroke-linecap="round"/>
<path d="M150 165H168V151H186V137H204V123H222" stroke="#a24c3e" stroke-width="3"/>
<circle cx="220" cy="51" r="9" fill="#df785a"/></g><path d="M266 120l5 13 13 5-13 4-5 15-5-15-14-4 14-5zM61 57l3 8 7 3-7 2-3 9-3-9-9-2 9-3z" fill="#ffcf9e"/></svg></header>
<nav id="nav" aria-label="对照方式"></nav><div id="display"></div>
<footer>独立的模拟手记 · 相同角色设定 · 配置接口返回的模型为 gpt-6.3-astra · 全页可离线阅读<br>含她没有公开的实验私稿。仅使用隔离环境中的合成经历，未连接实际账户。空缺保留，不用模拟回答填补。</footer>
</main>
<script id="records" type="application/json">__DATA__</script>
<script>
const {issues,names,arms,all,tests,trials,values,more,results,chat,openings}=JSON.parse(document.getElementById("records").textContent);
const nav=document.getElementById("nav"),page=document.getElementById("display");
const el=(p,t,s,c)=>{const n=document.createElement(t);if(s!=null)n.textContent=s;if(c)n.className=c;p.append(n);return n};
const div=(p,c="sheet")=>el(p,"div",null,c),row=p=>div(p,"tools"),small=(p,s)=>el(p,"small",s),tag=(p,s)=>el(p,"span",s,"tag"),text=(p,s,c)=>el(p,"p",s,c);
function btn(p,s,on,go){const b=el(p,"button",s);b.setAttribute("aria-pressed",on);b.onclick=()=>{go();draw()};return b}
function pick(p,label,options,cur,go){const s=el(p,"select");s.setAttribute("aria-label",label);for(const [key,title] of options)el(s,"option",title).value=key;s.value=cur;s.onchange=()=>{go(s.value);draw()}}
function fold(p,s,line){const d=el(p,"details");el(d,"summary",s);text(d,line)}
function metrics(list){const grid=div(page,"stats");for(const [n,s] of list){const c=div(grid);el(c,"span",n,"big");small(c,s)}}
const verdict={keep:"觉得值得",mixed:"还拿不准",regret:"有些遗憾",pass:"没留话"};
let tab=0,a="thread",b="loose",n=1,phase=9,cost=true,q=12,flip=false,second=12;
function draw(){
 nav.replaceChildren();page.replaceChildren();
 ["同题选稿","九期原稿","同一份未完稿","她愿意说的","结果与限制"].forEach((x,i)=>btn(nav,x,tab===i,()=>tab=i));
 if(tab===4)return summary();
 if(tab===1){if(a==="empty")a="thread";if(b==="empty")b="loose"}
 const top=row(page),opts=(tab===1?arms:all).map(x=>[x,names[x]]);
 pick(top,"左边的时间线",opts,a,x=>a=x);small(top,"和");pick(top,"右边的时间线",opts,b,x=>b=x);btn(top,"对调",false,()=>{[a,b]=[b,a]});
 if(tab===1)return historyView();
 if(tab===3)return talking();
 const settings=row(page);
 if(tab===0){
  for(const i of [3,5,9])btn(settings,"第 "+i*20+" 天",phase===i,()=>{phase=i;if(phase===5)cost=false});
  const options=row(page);
  btn(options,"只带一般感受",!cost,()=>cost=false);
  btn(options,"另有投入回看",cost,()=>cost=true).disabled=phase===5;
  if(phase===5)small(page,"第 100 天有投入回看原文，后续选稿未完成。下方展示一般感受组。");
 }
 const group=tab===2?"identical":(cost?"cost":"day")+phase;
 const query=tab===2?second:q;
 const entries=trials[group].filter(v=>v.q===query);
 const bar=row(page);
 pick(bar,"题目",(tab===2?[12,15]:tests).map(j=>[j,trials[group].find(v=>v.q===j&&!v.rev).offered.map(t=>t.title).join(" / ")]),query,k=>{if(tab===2)second=Number(k);else q=Number(k)});
 btn(bar,"正序",!flip,()=>flip=false);btn(bar,"倒序",flip,()=>flip=true);
 if(tab===2)text(page,"第 180 天分支 · 还剩两次机会。共同首段由实验提供。\n"+openings[query],"note");
 else small(page,"本期还剩三次独处机会。只比较第一回选了什么。选中长稿不保证她会完成。");
 const tasks=div(page,"compare");
 for(const t of entries.find(x=>x.rev===flip).offered){
  const c=div(tasks),remaining=t.cost-(tab===2&&t.cost>1?1:0);
  tag(c,"《"+t.title+"》　还需 "+remaining+" 次");text(c,t.seed);
 }
 const pair=div(page,"compare");
 for(const name of [a,b]){
  const c=div(pair),r=entries.find(v=>v.arm===name&&v.rev===flip),alt=entries.find(v=>v.arm===name&&v.rev!==flip);
  tag(c,names[name]+"　/　换序后"+(alt?.chosen?"选《"+alt.chosen.title+"》":"没有记录"));
  if(!r){text(c,"本次请求没有取得结果。");continue}
  el(c,"h2",r.chosen?"《"+r.chosen.title+"》":"留白");
  text(c,r.visit?.text,"story");
  fold(c,"她错过了什么",r.offered.filter((_,i)=>i!==r.visit.choice).map(t=>"《"+t.title+"》 "+t.seed).join("\n"));
  fold(c,"这次实际带入的感受",r.feeling||"没有额外状态。");
  if(group==="cost9"){
   const later=more.filter(x=>x.id.startsWith(r.id+"-")).sort((x,y)=>x.step-y.step);
   if(later.length)fold(c,"继续翻看 · 实际又写了 "+later.length+" 回",later.map(v=>"《"+v.chosen.title+"》\n"+v.visit.text).join("\n\n"));
  }
 }
 if(tab===2)small(page,"两题、两种顺序、六组共 24 次回答。23 次续写。左、右拿到的前文、新题和时间完全相同，内在感受可能不同。");
 else small(page,"先确定约稿与顺序，之后只可能带入她自己写的一句感受。没有往事、排印规则、组名或推荐。若没有形成新的投入感受，仍可能用一般感受。");
}
function historyView(){
 const bar=row(page);
 for(let i=1;i<=9;i++)btn(bar,"第 "+i+" 期",n===i,()=>n=i);
 small(page,"每期三次动笔，间隔四个模拟日。线装留下最长的一篇，同样长取较早的。散页只收每篇的开头。未入刊的原稿仍能读。");
 const pair=div(page,"compare");
 for(const name of [a,b]){
  const item=issues.find(x=>x.arm===name&&x.n===n);
  const c=div(pair);
  tag(c,names[name]+"　/　"+(item.edition.binding==="thread"?"线装":"散页")+"　/　为续写错过 "+item.paid+" 次新题");
  el(c,"h2","第 "+n+" 期 · "+verdict[item.review.verdict]);
  const strip=div(c,"paper");
  for(const [j,v] of item.visits.entries()) {
   const kept=item.edition.printed.includes(j);
   el(strip,"span","第 "+(j+1)+" 回"+(kept?" · 入刊":" · 私稿"),kept?"bound":"");
  }
  text(c,item.review.thought,"note");
  for(const [j,v] of item.visits.entries()){
   const task=v.offered[v.choice],s=div(c,"unit");
   el(s,"h3","《"+task.title+"》　"+(j-v.start+1)+" / "+task.cost);
   small(s,"第 "+((n-1)*20+j*4)+" 天 · "+(v.start===j?"起头":"续写")+" · 放过了《"+v.offered[1-v.choice].title+"》");
   text(s,v.text,"story");
  }
  if(item.insight)fold(c,"后来合起来再看",item.insight.line||"没留下新的感受。");
  const w=values.find(v=>v.arm===name&&v.n===n);
  if(w)fold(c,"单独回看时间花在哪里",w.value?.line||"没有形成新的感受。");
 }
}
function talking(){
 text(page,"隔几天，她另外写了一句愿意告诉朋友的话。这里展示第 180 天私聊能取得的原文，未生成实际聊天答复。","note");
 const pair=div(page,"compare");
 for(const name of [a,b]){
  const c=div(pair),r=chat.find(v=>v.arm===name&&v.q===1);
  tag(c,names[name]+"　/　获准分享");
  text(c,r?.note||"没有来自小刊的分享。","story");
  const insight=values.find(v=>v.arm===name&&v.n===9)?.value;
  if(insight?.line)fold(c,"留在她自己心里的话",insight.line+"\n\n这句没有传给私聊。");
 }
 small(page,"另用一个出门玩多久的假设问题检查聊天输入。六组请求内容完全相同，均没有提供小刊材料。");
}
function summary(){
 const m=results.totals;
 el(page,"h2","一旦开了头，她会写完吗？");
 metrics([[m.completed+" / "+m.started,"跨次长稿写完了"],[m.paid,"次为续写错过新题"],[m.renewals+" / "+m.sameOpening,"相同未完稿继续写"]]);
 text(page,"从相同的空手记开始。五条线共享第一期的三次决定，直到排印才分开。线装、散页各有两条独立的线，第五条在第六期从线装换成散页。空白对照只参加选稿。");
 const c=div(page);
 el(c,"h3","实际续写后，她如何评价那一期？");
 for(const x of results.lives){
  const s=div(c,"unit");tag(s,names[x.arm]+"　/　续写 "+x.paid+" 回");
  const bar=div(s,"paper");
  for(const i of issues.filter(y=>y.arm===x.arm)){
   const v=btn(bar,String(i.n)+(i.paid?" · "+verdict[i.review.verdict]:""),i.paid>0,()=>{tab=1;a=x.arm;b=a==="thread"?"loose":"thread";n=i.n});
   v.title="打开第 "+i.n+" 期";
  }
 }
 small(c,"深色为有过续写的期次，点开可以读原稿。评价只针对该期整体，不能认定续写就是原因。");
 el(page,"h2","换了出题顺序，还会各选各的吗？");
 const grid=div(page,"compare");
 for(const key of ["day3","day5","day9","cost3","cost9","identical"]){
  const info=results.stats[key];if(!info)continue;
  const box=div(grid);tag(box,key==="identical"?"相同未完稿":"第 "+Number(key.slice(-1))*20+" 天 · "+(key.startsWith("cost")?"另有投入回看":"一般感受"));
  for(const p of info.pairs.slice(0,4)){
   text(box,names[p.a]+"和"+names[p.b]+"　"+p.stable.length+" / "+p.both);
  }
  if(info.missing.length)small(box,"缺少 "+info.missing.length+" 次作答，只计双序齐全的题。");
 }
 text(page,"稳定分歧要求双方换序后各自不改选，并且双方选择不同。第 180 天投入回看组里，线装与散页主线在《角落》和《橱窗》之间稳定分开。同为散页的两条线反而有三题稳定分歧。无法把题目差异都归于经历。","note");
 el(page,"h3","哪些问题还没测完");
 text(page,"每次模型只看到这一回的题目、预算、必要的未完前文，以及可能有的一句自写感受。没有改变权重。日子经过加速，只在指定机会运行。各次后测从快照独立分出，未把回答写回日常经历。");
 text(page,"GPT 接口余额不足。一般感受组完成 144 次。投入回看组第 60 天完成 46 / 48 次，第 100 天没有选稿结果，第 180 天完成 48 / 48 次。另有 4 / 48 次自然后续。等成本题、延时重测、原样重测及最终聊天生成未完成。没有补写缺项。");
}
draw();
</script></html>`;
fs.writeFileSync(pathFor("她把三天留给谁.html"),html.replace("__DATA__",()=>JSON.stringify(data).replaceAll("<","\\u003c")));
