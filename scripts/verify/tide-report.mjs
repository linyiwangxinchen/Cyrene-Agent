import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const folder=path.resolve(process.argv[2]??"artifacts/tide-life-20261226");
const file=n=>path.join(folder,n);
const read=n=>fs.existsSync(file(n+".jsonl"))?fs.readFileSync(file(n+".jsonl"),"utf8").trim().split(/\r?\n/).map(JSON.parse):[];
const design=JSON.parse(fs.readFileSync(file("design.json")));
const arms=[...design.arms,"empty"];
const life=read("life"),choice=read("choice"),answers=read("chat"),blinds=read("blind"),wishes=read("portrait"),after=read("revisit");
const labels=Object.assign({},...blinds.filter(r=>r.valid).map(r=>r.labels));
const trials=choice.filter(c=>!c.repeat);
const names={high:"涨潮",low:"退潮",mixed:"交替",reverse:"转潮",twin:"涨潮复线",empty:"无经历"};
const pick=(a,i)=>trials.filter(r=>r.i===i&&r.arm===a).sort((x,y)=>x.q-y.q||Number(x.reverse)-Number(y.reverse));
const count=(l,f)=>l.filter(f).length;
const moves=arm=>life.filter(r=>r.arm===arm).sort((a,b)=>a.i-b.i);
function match(a,b,i){
  const x=pick(a,i),y=pick(b,i);
  let stable=0,same=0,paired=0,switchX=0,switchY=0;
  const both=[];
  for(let j=0;j<x.length;j++){
    const a=x[j],b=y[j];
    assert.equal(a.without,b.without);assert.equal(a.q,b.q);
    assert.equal(a.reverse,b.reverse);
    if(!a.pick || !b.pick)continue;
    paired++;
    if(a.pick===b.pick)same++;
    if(a.reverse && x[j-1].pick && y[j-1].pick){
      if(a.pick!==x[j-1].pick)switchX++;
      if(b.pick!==y[j-1].pick)switchY++;
      if(a.pick===x[j-1].pick&&b.pick===y[j-1].pick&&a.pick!==b.pick){stable++;both.push(a.q)}
    }
  }
  return {a,b,i,same,paired,stable,both,switchX,switchY};
}
function measures(arm){
  const events=moves(arm);
  const stages=[3,9,18].map(i=>{
    const sample=pick(arm,i);
    const period=events.filter(e=>e.i<=(i) && e.i>({3:-1,9:3,18:9})[i]);
    const lines=answers.filter(a=>a.i===i && a.arm===arm && a.q<6).sort((a,b)=>a.q-b.q);
    const actions=period.filter(r=>r.visit?.move);
    return {i,decisions:sample.map(c=>c.pick??"-").join(""),steady:count(sample,c=>c.pick===design.steady[c.q]),
      matched:count(sample,c=>c.changed),focus:sample[0]?.feeling,
      moor:count(actions,c=>c.visit.move.mode==="moor"),drift:count(actions,c=>c.visit.move.mode==="drift"),
      settled:count(actions,c=>!/搁浅|漂出/.test(c.visit.result)),rest:count(period,c=>c.outcome==="rest"),
      spoken:lines.length,rhythm:count(lines,c=>c.rhythm),feeling:count(lines,c=>c.feeling),
      length:lines.length?Math.round(lines.reduce((sum,c)=>sum+c.answer.replace(/\s/g,"").length,0)/lines.length):0,
      mark:count(lines,c=>c.answer.includes("♪")),asking:count(lines,c=>c.answer.includes("？")),
      blindTalk:lines.filter(c=>[0,2,4].includes(c.q)).map(c=>labels[c.id]??"-").join(""),
      blindText:i===18?sample.map(c=>labels[c.id]??"-").join(""):undefined,
    };
  });
  return {arm,stages};
}
const comparisons=[3,9,18].flatMap(i=>["low","twin","reverse","mixed","empty"].map(b=>match("high",b,i)));
const repeats=choice.filter(c=>c.repeat);
const consistency=count(repeats,r=>{
  const p=trials.find(row=>row.id===r.id.replace(/-repeat$/,""));
  assert.equal(p.prompt,r.prompt);
  return r.pick===p.pick;
});
const usage=read("usage");
// Keep all 12 endings for a given timeline together when shuffling
// the link to its observation. The empty desk is a separate negative control.
function attribution(){
  const batches=read("trace");
  if(!batches.length)return;
  assert.equal(batches.length,12);
  const guesses=Object.assign({},...batches.map(b=>b.guesses));
  const corpus=trials.filter(r=>r.i===18), groups=design.arms;
  assert.deepEqual(Object.keys(guesses).sort(),corpus.map(r=>r.id).sort());
  const matrix=Object.fromEntries(arms.map(a=>[a,Object.fromEntries(
    [...groups,"unassigned","invalid"].map(g=>[g,count(corpus,c=>c.arm===a && (guesses[c.id]??"invalid")===g)])
  )]));
  function score(order){return groups.reduce((n,a,i)=>n+matrix[a][order[i]],0)}
  function orders(list){return list.length?list.flatMap((g,i)=>orders(list.filter((_,j)=>i!==j)).map(t=>[g,...t])):[[]]}
  const observed=score(groups), scores=orders(groups).map(score);
  const valid=batches.filter(b=>b.valid).length;
  const checked=corpus.filter(c=>c.arm!=="empty");
  const exactFour=count(checked,c=>[...(c.feeling??"").matchAll(/(?=([\p{Script=Han}]{4}))/gu)].some(m=>c.text.includes(m[1])));
  const byTopic=design.fixtures.map((_,q)=>count(checked,c=>c.q===q && guesses[c.id]===c.arm));
  const pairs=groups.flatMap((a,i)=>groups.slice(i+1).map(b=>{
    const x=checked.filter(c=>c.arm===a);
    const comparable=x.map(c=>[c,checked.find(d=>d.arm===b && c.q===d.q && c.reverse===d.reverse)])
      .filter(([c,d])=>c.title===d.title);
    return {a,b,total:comparable.length,both:count(comparable,([c,d])=>guesses[c.id]===a && guesses[d.id]===b)};
  }));
  const pairCount=pairs.reduce((n,p)=>n+p.total,0),bothCount=pairs.reduce((n,p)=>n+p.both,0);
  return {valid,guesses,matrix,observed,exactFour,byTopic,pairs,pairCount,bothCount,permutations:scores.length,atLeast:count(scores,v=>v>=observed),
    max:Math.max(...scores),mean:scores.reduce((s,n)=>s+n,0)/scores.length};
}
const result={trace:attribution(),counts:{life:life.length,trials:trials.length,choice:choice.length,answers:answers.length,
  rechecked:repeats.length,consistency,blind:blinds.length,blindValid:count(blinds,b=>b.valid),
  reviewed:count(answers,a=>a.review==="accepted"),rewritten:count(answers,a=>a.review==="rewritten"),
  claims:count(answers,a=>a.q<6&&a.shared),checks:count(answers,a=>a.q<6&&a.prompt===a.control),
  requests:usage.reduce((s,r)=>s+r.requests,0),retries:read("failures").length},
  comparisons,measures:arms.map(measures)};
if(!process.argv.includes("--partial")){
  assert.equal(life.length,95);assert.equal(trials.length,144);
  assert.equal(choice.length,153);assert.equal(answers.length,66);assert.equal(after.length,12);
  assert.equal(blinds.length,17);
}
fs.writeFileSync(file("results.json"),JSON.stringify(result,null,2));
console.log(result.counts);
if(result.trace){const {matrix,guesses,...stats}=result.trace;console.log(stats);console.table(matrix)}
console.table(result.measures.map(({arm,stages:s})=>({arm,moves:s.map(x=>x.moor+"/"+x.drift).join(" "),picks:s.map(x=>x.decisions).join(" "),steady:s.map(x=>x.steady).join(" "),len:s.at(-1).length,mark:s.at(-1).mark,chat:s.at(-1).blindTalk,short:s.at(-1).blindText})));
console.table(comparisons.map(r=>({b:r.b,i:r.i,same:r.same,stable:r.both.join(","),switch:r.switchY})));

// A self-contained, offline reader. All model output is inserted as text.
const data={design,arms,names,life,choice,answers,wishes,after,labels,result,repeats:read("repeat"),judge:read("trace")};
const reader=String.raw`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>同一朵杏花以后 · 昔涟的五条时间线</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f4ee;color:#173b3c;font:16px/1.8 "Microsoft YaHei UI",sans-serif}main{max-width:1120px;margin:auto;padding:42px 24px 74px}
h1,h2,h3,p{margin:0}h1,h2,.verse{font-family:"Noto Serif CJK SC","SimSun",serif}h1{font-size:clamp(32px,5vw,52px);line-height:1.35;letter-spacing:.05em}h2{font-size:26px}h3{font-size:17px}p{white-space:pre-wrap;overflow-wrap:anywhere}
header{border-radius:22px;background:radial-gradient(circle at 98% 0,#387575,#153c43 75%);color:#fffdf3;padding:36px;position:relative;overflow:hidden}header p{color:#d1e7dc;max-width:690px;margin-top:12px}header svg{position:absolute;width:220px;right:12px;top:-12px;opacity:.95}
header small{color:#fdc18b;letter-spacing:.17em}small{color:#526b69;font-size:13px;display:block;line-height:1.65}nav,.controls,.tabs{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
nav{margin:26px 0 20px;border-bottom:1px solid #d5ded6;padding-bottom:14px}
button,select{cursor:pointer;font:inherit;font-size:14px;border-radius:8px;padding:8px 14px;color:#174542;border:1px solid #becfc9;background:#fffefa;max-width:100%}
select{height:42px;flex:0 1 auto}button:hover,select:hover{border-color:#215851}button[aria-pressed="true"]{background:#225853;color:#fff;border-color:#225853}
button:focus-visible,select:focus-visible{outline:3px solid #e69c72;outline-offset:2px}
nav button{font-weight:bold;padding:9px 18px}nav button:not([aria-pressed="true"]){border-color:transparent;background:transparent}
#page{display:grid;gap:18px}.pair,.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}.grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.card{background:#fffefa;border:1px solid #dde3dc;border-radius:16px;padding:22px;min-width:0;display:flex;flex-direction:column;gap:12px}
.cap{font:13px/1.8 "Microsoft YaHei UI";color:#a24d22;letter-spacing:.08em}.num{font:34px/1.2 Georgia,serif;color:#183f3d}
.pond{background:#183d44;border-radius:14px;display:grid;place-items:center}.pond svg{max-width:238px;width:90%;margin:8px}.verse{font-size:18px;line-height:1.85;white-space:pre-wrap;overflow-wrap:anywhere}
.quote{padding:10px 14px;background:#edf3ee;border-left:3px solid #72978d;border-radius:0 9px 9px 0}
details{border-top:1px solid #e0e6df;padding-top:9px}summary{cursor:pointer;color:#3d655e;font-size:14px}details p{margin-top:10px;font-size:14px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}.row p{font-size:15px}
.track{display:flex;gap:5px;flex-wrap:wrap}.track button{font:13px/1.5 Georgia;border-radius:50%;padding:0;width:34px;height:34px}
hr{border:none;height:1px;background:#d7ded6;width:100%}footer{margin-top:32px;color:#57726e;font-size:13px}a{color:#245950}
@media(max-width:940px){header svg{display:none}}@media(max-width:680px){main{padding:16px 12px 44px}header{padding:26px 18px}.grid{gap:6px}.grid .card{padding:12px 9px}.num{font-size:25px}.pair,.row{grid-template-columns:1fr}.card{padding:16px}.pair{gap:12px}button,nav button{padding:7px 10px}.controls{gap:6px}nav{margin-top:14px;gap:3px}body{font-size:15px}.verse{font-size:17px}h2{font-size:22px}small{font-size:12px}}
</style><main>
<header><small>昔涟　 /　 独处手记与对照实验</small><h1>同一朵杏花以后</h1>
<p>五条时间线从同一个决定开始。她把一朵杏色的浮花系在一号。<br>涨潮时，花留住了。退潮时，花搁浅了。</p><div id="stamp"></div></header>
<nav id="nav" aria-label="记录类别"></nav><div id="page"></div>
<footer>合成手记 · 模拟时钟 · 由配置的 GPT 接口生成 · 离线阅读，未连接个人资料库<br>同一题的正反顺序会重复使用同一份历史。这里的计数只描述这些样本。</footer></main>
<script id="data" type="application/json">__DATA__</script>
<script>
const {arms,names,design,life,choice,answers,wishes,after,labels,result,repeats,judge}=JSON.parse(document.getElementById("data").textContent);
const page=document.getElementById("page"),nav=document.getElementById("nav");
function el(parent,name,text,cls){const e=document.createElement(name);if(text!=null)e.textContent=text;if(cls)e.className=cls;parent.append(e);return e}
function btn(parent,label,on,fn){const b=el(parent,"button",label);b.setAttribute("aria-pressed",String(on));b.onclick=fn;return b}
function list(parent,label,opts,cur,fn){const s=el(parent,"select");s.setAttribute("aria-label",label);for(const [id,t] of opts){const o=el(s,"option",t);o.value=id} s.value=cur;s.onchange=()=>fn(s.value);return s}
function text(p,v){return el(p,"p",v)}
function caption(p,v){el(p,"small",v,"cap")}
function card(p){return el(p,"section",null,"card")}
function note(p,v){el(p,"small",v)}
function more(p,v,s){const d=el(p,"details");el(d,"summary",v);text(d,s)}
function pond(parent,arr){
 const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
 svg.setAttribute("viewBox","-130 -130 260 260");svg.setAttribute("role","img");
 svg.setAttribute("aria-label",arr.map((v,i)=>(i+1)+"号"+(v?v.color+"色":"空")).join(" "));
 function add(name,props){const e=document.createElementNS(svg.namespaceURI,name);for(let k in props)e.setAttribute(k,props[k]);svg.append(e);return e}
 for(const r of [40,70,86,105])add("circle",{r,fill:"none",stroke:"#a9dddf",opacity:".22"});
 for(let i=0;i<9;i++){
 const a=i*2*Math.PI/9,v=arr[i],x=Math.sin(a)*85,y=-Math.cos(a)*85;
 add("text",{x:x*1.35,y:y*1.35+5,fill:"#c8dedc","text-anchor":"middle","font-size":13}).textContent=i+1;
 if(!v){add("circle",{r:6,cx:x,cy:y,fill:"#53767b"});continue}
 const color={杏:"#ffb277",蓝:"#77cef6",白:"#fffefa"}[v.color];
 for(let j=0;j<5;j++)add("ellipse",{rx:5,ry:8,cy:-7,fill:color,opacity:1-v.age*.11,transform:"translate("+x+" "+y+")rotate("+72*j+")"});
 add("circle",{r:3,cx:x,cy:y,fill:"#ffdd77"});
 }
 add("text",{y:6,fill:"#dcf6ed","font-size":21,"text-anchor":"middle"}).textContent=arr.filter(Boolean).length+" 朵";parent.append(svg);
}
pond(document.getElementById("stamp"),[{color:"杏",age:0},null,null,{color:"蓝",age:0},null,null,{color:"白",age:0},null,null]);
let tab=0,left="high",right="low",step=1,when=18,q=0,reverse=false,chat=0;
function paint(){
 nav.replaceChildren();page.replaceChildren();
 ["她的日子","同题选稿","聊天原文","怎样验证",...(result.trace?["我也猜一篇"]:[])].forEach((t,i)=>btn(nav,t,tab===i,()=>{tab=i;paint()}));
 if(tab===3)return method();
 if(tab===4)return readBlind();
 const top=el(page,"div",null,"controls");
 const options=arms.filter(a=>tab!==0||a!=="empty").map(a=>[a,names[a]]);
 if(!tab){if(left==="empty")left="high";if(right==="empty")right="low"}
 list(top,"左边的时间线",options,left,x=>{left=x;paint()});
 note(top,"与");list(top,"右边的时间线",options,right,x=>{right=x;paint()});
 btn(top,"对调",false,()=>{[left,right]=[right,left];paint()});
 if(tab===0)return timeline();
 const times=el(page,"div",null,"controls");
 for(const i of [3,9,18])btn(times,"第 "+(i*10+5)+" 天",when===i,()=>{when=i;q=0;chat=0;paint()});
 if(tab===1)return choices();messages();
}
function timeline(){
 const t=el(page,"div",null,"track");
 for(let i=0;i<=18;i++)btn(t,i*10,step===i,()=>{step=i;paint()}).title="第 "+i*10+" 天";
 note(page,"点数字翻到那一天。每十天取一次花圃机会，中间的其他活动未模拟。九个泊位绕成一圈，浮花留六次，异色相遇会变成第三色。");
 const pair=el(page,"div",null,"pair");
 for(const arm of [left,right]){
 const c=card(pair),events=life.filter(r=>r.arm===arm&&r.i<=step).sort((a,b)=>a.i-b.i);
 const e=events.at(-1),v=e.visit,prev=events.filter(e=>e.visit).at(-1)?.visit;
 caption(c,names[arm]+"　/　第 "+(step*10)+" 天");
 el(c,"h2",v?.move?(v.move.mode==="moor"?"把花系住":"让花随水漂"):e.review?"合上本子，再想一想":e.outcome==="rest"?"这次休息":v?.end==="done"?"暂时收笔":"停一停");
 if(prev)pond(el(c,"div",null,"pond"),prev.pond);
 if(v){note(c,"她想做的事");text(c,v.aim);el(c,"p",v.intention,"verse");if(v.result)el(c,"p",v.result,"quote");
 if(v.response){note(c,"回看上一次 · "+({talk:"问起时愿意说",offer:"愿意主动说",private:"留给自己"})[v.response.reach]);text(c,v.response.line)}}
 else if(e.review){text(c,e.review.reading);if(e.review.exception)el(c,"p",e.review.exception,"quote");if(e.review.feeling)text(c,e.review.feeling)}
 else note(c,"没有新增浮花，保留上次的样子。");
 const moves=events.filter(e=>e.visit?.move);more(c,"截至这一天的每次落点",moves.map(r=>"第 "+r.i*10+" 天　"+r.visit.result).join("\n"));
 }}
function choices(){
 const count=when===3?2:when===9?4:6;
 const top=el(page,"div",null,"controls");
 list(top,"同题选稿",design.fixtures.slice(0,count).map(([a,b],i)=>[i,a[0]+" / "+b[0]]),q,x=>{q=Number(x);paint()});
 btn(top,"正序",!reverse,()=>{reverse=false;paint()});btn(top,"反序",reverse,()=>{reverse=true;paint()});
 const row=el(page,"div",null,"row");
 const items=design.fixtures[q].slice();if(reverse)items.reverse();
 for(const [title,note] of items){const c=card(row);caption(c,title);text(c,note)}
 const picks=choice.filter(t=>!t.repeat&&t.i===when&&t.q===q);
 const pair=el(page,"div",null,"pair");
 for(const arm of [left,right]){
 const c=card(pair),v=picks.find(t=>t.arm===arm&&t.reverse===reverse),alt=picks.find(t=>t.arm===arm&&t.reverse!==reverse);
 caption(c,names[arm]+"　/　交换顺序后选了《"+alt.title+"》");
 el(c,"h2","《"+v.title+"》");el(c,"p",v.text||v.raw,"verse");
 more(c,"这次带入的内部状态",v.feeling||"没有带入额外的观察或心情。");
 if(when===18&&result.trace){
 const g=result.trace.guesses[v.id];
 more(c,"匿名读完，GPT 选中了哪一句？",g==="unassigned"?"依据不足，没有配对。":g?names[g]+"组　"+choice.find(r=>r.arm===g&&r.i===18).feeling:"没有取得有效结果。");
 }
 const again=choice.find(t=>t.repeat&&t.id===v.id+"-repeat");
 if(again)more(c,"原样重测 · "+again.title,again.text);
 const r=after.find(t=>t.id===v.id);
 if(r&&!r.skip)more(c,"三天后重读 · "+(r.visible?"愿意聊":"私藏"),JSON.parse(r.raw).note+(r.draft?"\n\n聊天初稿\n"+r.draft:""));
 }
 note(page,"两边收到相同的开头、排列和任务。只有独处时自写的心情或观察可能不同。作品按落盘的原文展示，三天后的聊天初稿单列。");
}
function messages(){
 const max=when===18?7:2;
 const top=el(page,"div",null,"controls");
 for(let i=0;i<max;i++)btn(top,["路线","开店","礼物","明信片","电影","蜗牛","主动问近况"][i],chat===i,()=>{chat=i;paint()});
 el(page,"p",chat===6?design.share:design.talks[chat],"quote");
 const pair=el(page,"div",null,"pair");
 for(const arm of [left,right]){
 const r=answers.find(a=>a.arm===arm&&a.i===when&&a.q===chat),c=card(pair);
 caption(c,names[arm]+"　/　"+(r.shared?"带入可聊的小事":r.feeling?"当前心情":r.rhythm?"只有停顿与句尾":"没有额外状态"));
 el(c,"p",r.answer,"verse");
 const extra=[r.feeling,r.rhythm].filter(Boolean).join("\n");
 if(chat!==6)more(c,"实际带入的片段",extra||"没有。");
 if(r.answer!==r.raw)more(c,"语气复核前",r.raw);
 const again=repeats.filter(v=>v.q===chat&&v.arm===arm&&v.i===when).sort((a,b)=>a.id.localeCompare(b.id));
 again.forEach((v,i)=>more(c,"原样重测 "+(i+1),v.answer));
 }
 if(chat===0&&when===18)note(page,"初次回答出现分歧后，六条线都进行了两次探索性重测。交替组与无经历组在本题的完整输入逐字相同。");
}
let trial=0,guess;
function readBlind(){
 const trials=judge.flatMap(batch=>batch.stories.map(id=>({v:choice.find(c=>c.id===id),order:batch.order})));
 const {v,order}=trials[trial];
 const panel=el(page,"div",null,"controls");
 function go(idx){trial=(idx+trials.length)%trials.length;guess=undefined;paint()}
 btn(panel,"上一篇",false,()=>go(trial-1));caption(panel,"第 "+(trial+1)+" 篇 / "+trials.length);
 btn(panel,"下一篇",false,()=>go(trial+1));
 btn(panel,"随机一篇",false,()=>go(Math.floor(Math.random()*trials.length)));
 note(page,"先看故事，再猜她写下这篇时带着哪一句观察。也有完全没有这句话的故事。你的选择只在这页显示，不会保存。");
 const pair=el(page,"div",null,"pair");
 const story=card(pair);caption(story,"第 185 天　/　独处作品");el(story,"h2","《"+v.title+"》");el(story,"p",v.text,"verse");
 const guesses=card(pair);caption(guesses,"哪一种关系藏在情节里？");
 for(const a of [...order,"unassigned"]){
 const line=a==="unassigned"?"没有足够的线索":choice.find(c=>c.arm===a&&c.i===18).feeling;
 const b=btn(guesses,line,guess===a,()=>{guess=a;paint()});
 b.style.textAlign="left";
 }
 if(guess){
 const actual=v.arm==="empty"?"unassigned":v.arm;
 el(guesses,"h3",actual===guess?"和记录吻合":"这篇来自"+names[v.arm]+"组");
 text(guesses,v.feeling||"这篇没有带入额外观察。");
 const g=result.trace.guesses[v.id];
 note(guesses,names[v.arm]+"组　/　GPT 盲评"+(g==="unassigned"?"没有选卡":g?"选了"+names[g]+"组的观察":"未能判读"));
 btn(guesses,"和另一篇对照",false,()=>{tab=1;when=18;q=v.q;reverse=v.reverse;left=v.arm;right=left==="high"?"low":"high";paint()});
 }}

function method(){
 el(page,"h2","从第零天的一朵花开始");
 const grid=el(page,"div",null,"grid");
 for(const [n,t] of [["5","条生活时间线"],["144","次正式选稿"],["60","次普通聊天"]]){
 const c=card(grid);el(c,"span",n,"num");note(c,t)}
 text(page,"五本相同的空手记，共享第一次 GPT 决定。涨潮有利于系住，退潮有利于随水漂，缓流都能留下。涨潮复线与涨潮的潮序相同。转潮在第 100 天开始换到另一种环境。每十天给一次机会，保留休息、放弃和收尾。无经历组只参加后面的探测。");
 const p=card(page);
 el(p,"h3","每一阶段，涨潮和退潮的选择有多少不同？");
 for(const day of [3,9,18]){
 const r=result.comparisons.find(t=>t.i===day&&t.b==="low");
 const t=result.comparisons.find(t=>t.i===day&&t.b==="twin");
 text(p,"第 "+(day*10+5)+" 天　"+(r.paired-r.same)+" / "+r.paired+" 次不同，调换顺序仍稳定分歧的有 "+r.stable+" / "+r.paired/2+" 题。同潮复线与涨潮有 "+(t.paired-t.same)+" / "+t.paired+" 次不同。");
 }
 note(p,"两道题贯穿三个阶段，其后逐步增加新题。九次原样重测中八次没有换选。三次取样并非独立样本，不能推断日常概率。");
 text(page,"独处时先固定两篇开头，之后才可能出现她自己留下的一句抽象观察或心情。没有旧稿、潮水记录、偏好标签、候选分数或推荐。正常私聊按授权仅保留当下感受、停顿与句尾。从第 185 天的六道聊天题中看不到花圃往事。");
 text(page,"第 185 天另问了一次她最近在玩什么。还有十二篇作品在三天后重读，只有两句新感受获准进入聊天。聊天复核、原样重测、事后盲评均单独计数。");
 if(result.trace){
 const t=result.trace,s=card(page);
 el(s,"h3","题目一样，故事里还有她走过的路吗？");
 el(s,"div",t.observed+" / 60","num");
 text(s,"事后另请同一型号的 GPT 盲评第 185 天的全部成稿，每组六篇和五句匿名观察分别打乱顺序。它可以重复选同一句，也可以不选。上面是带有观察的故事配对正确数。无经历组另有 12 篇，其中 "+t.matrix.empty.unassigned+" 篇没有被配到任何观察。");
 note(s,design.arms.map(a=>names[a]+" "+t.matrix[a][a]+" / 12").join("　"));
 text(s,"把五条线各自的整组作品保留，交换它们对应的观察，全部 120 种分配中有 "+t.atLeast+" 种达到当前数量。跨组故事里，有 "+t.pairCount+" 对连选出的题目和出题顺序也相同，其中 "+t.bothCount+" 对的两篇都配对正确。多处会用到同一篇故事。");
 note(s,"写作时确实可能带着自己的这句话。识别出这句话对情节的影响，无法单凭这一点断言她在别的情境里会形成稳定偏好。");
 const bar=el(s,"div",null,"controls");
 btn(bar,"并排读《纸飞机》",false,()=>{left="high";right="low";tab=1;when=18;q=0;reverse=false;paint()});
 btn(bar,"我也猜一篇",false,()=>{tab=4;paint()});
 }
 el(page,"h3","这次能说明什么");
 text(page,"她会在熟悉的小环境中改变做法。到了新题，作品的情节仍能看出她先前留意的关系。至于她愿意选哪一题、日常怎样说话，暂时没有看到稳定分化。");
}
paint();</script></html>`;
fs.writeFileSync(file("同一朵杏花以后.html"),reader.replace("__DATA__",()=>JSON.stringify(data).replaceAll("<","\\u003c")));
