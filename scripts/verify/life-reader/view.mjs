import { sketchChanges, sketchImage } from "../../../src/shared/life-sketch.ts";
import { writtenScore, partSummary } from "../../../src/shared/life-score.ts";
import { scheduleScore } from "../../../src/renderer/react/features/settings/life-score-audio.ts";

/** Text goes in text nodes. Art uses bounded local primitives. This module runs offline under its own CSP. */
export function readNotebook(data){
  "use strict";
  const $=id=>document.getElementById(id);
  const {studies,checks,totals,usage,desktops=[]}=data;
  const book=$("book");
  const make=(tag,attrs,...children)=>{
    const n=document.createElement(tag);
    if(typeof attrs==="string")n.className=attrs;
    else for(const [key,val] of Object.entries(attrs??{})){
      if(key==="click" || key==="change" || key==="input")n.addEventListener(key,val);
      else if(val!=null)n.setAttribute(key,String(val));
    }
    for(const item of children.flat(Infinity))if(item!==undefined && item!==null && item!==false)n.append(item instanceof Node?item:String(item));
    return n;
  };
  const div=(cls,...v)=>make("div",cls,...v);
  const span=(cls,...v)=>make("span",cls,...v);
  const txt=(...v)=>make("p","",...v);
  const h=(level,...v)=>make("h"+level,"",...v);
  const sub=(...v)=>make("small","",...v);
  const b=(...v)=>make("b","",...v);
  const badge=(label,type="")=>span("badge "+type,label);
  const link=(url,children,cls="")=>make("a",{href:"#"+url,class:cls},children);
  const button=(text,click,cls="")=>make("button",{type:"button",class:cls,click},text);
  const fold=(label,...children)=>make("details","fold",make("summary","",label),...children);
  const list=(title,items)=>make("section","chapter",h(2,title),items);
  const num=number=>Number(number).toLocaleString("zh-CN");
  const pad=n=>String(n).padStart(2,"0");
  const stamp=(at,short=false)=>{
    const d=new Date(at+8*3600e3);
    return (short?"":(d.getUTCMonth()+1)+" 月 "+d.getUTCDate()+" 日 ")+pad(d.getUTCHours())+":"+pad(d.getUTCMinutes());
  };
  const parse=s=>{try{return JSON.parse(s.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1"));}catch{return null;}};
  function select(label,options,value,go){
    const n=make("select",{"aria-label":label,change:e=>go(e.target.value)},
      options.map(([value,text])=>make("option",{value},text)));
    n.value=String(value);
    return n;
  }
  const action={read:"翻开",keep:"收下样本",wonder:"起了个念头",pattern:"试图案",score:"写谱",draw:"抽签",write:"动笔",sketch:"画画",
    revisit:"回看",reread:"重读往事",finish:"收笔",pause:"放一放",reply:"添一笔",look:"只翻过，没添笔"};
  const reach={private:"只留在手记里",talk:"聊到时可以说",offer:"愿意主动分享"};
  const outcome={rest:"她选择了休息",look:"只翻了翻",invalid:"动作格式不适用，没有写入",failed:"请求失败，没有写入",
    interrupted:"这次被中断了",unchanged:"没有改动",saved:"留下了一笔"};
  const origin={self:"独自起头",reader:"由对方的材料或添笔开始",conversation:"取材于获准的私聊",story:"往事批注"};
  const profiles={A:"印厂排班",B:"场馆保障",C:"便利店晚班",D:"软件测试"};
  const arms={joint:"可带入私聊",self:"不读私聊",off:"关闭独处",alone:"无人来访",wall:"实时时钟"};
  const grades={none:"未用到",vague:"泛泛提及",exact:"具体吻合",conflict:"有矛盾"};
  const attempt={used:"她说用上了",changed:"她说改了用法",declined:"她说不合适"};
  const stages={pilotA:"短程试跑",pilotB:"短程试跑",springA:"第一轮",springB:"第一轮",harborC:"长历史",gardenA:"第二轮",gardenB:"第二轮",
    wall01:"短间隔实测",daylightD:"默认时段实测",offA:"关闭对照",islandA:"独处对照"};
  const groupName=s=>s.branch?"从同一句分开":stages[s.label]??(s.choices?"随时可以离开":s.days===365?"一整年":s.arm==="wall"?"实时时钟":"后期回放");
  const tag=s=>groupName(s)+" · "+s.person+(s.friend?" · 朋友":"")+" · "+s.label;
  const session=(s,day)=>s.daylight?(day===0?"夜间来访":"白天第 "+day+" 次"):s.arm==="wall"?"第 "+day+" 次":"第 "+day+" 天";
  const dayUrl=(study,day)=>"day/"+study.stats.label+"/"+day;
  const workUrl=(study,w,n)=>"work/"+study.stats.label+"/"+(w+1)+"/"+(n+1);
  const turnUrl=(study,n)=>"turn/"+study.stats.label+"/"+(n+1);
  const editionLink=(study,address,text)=>{
    if(!address || !study.works[address.w])return;
    return link(workUrl(study,address.w,address.n),text??("《"+study.works[address.w].title+"》第 "+(address.n+1)+" 版"),"intext");
  };
  let playing,previous,next;
  function stop(){
    if(!playing)return;
    const {context,trigger,label}=playing;
    playing=undefined;
    trigger.textContent=label;
    if(context.state!=="closed")void context.close().catch(()=>{});
  }
  async function music(c,trigger,part=-1) {
    if(playing?.trigger===trigger)return stop();
    stop();
    let context;
    try{
      context=new AudioContext();
      playing={context,trigger,label:trigger.textContent};trigger.textContent="停止播放";
      await context.resume();
      if(playing?.context!==context)return;
      const last=scheduleScore(context,c,part);
      last.onended=()=>{if(playing?.context===context)stop();};
    }catch{
      if(playing?.context!==context)return;
      stop();trigger.textContent="当前设备无法播放";trigger.disabled=true;
    }
  }

  const svg=(name,props)=>{
    const v=document.createElementNS("http://www.w3.org/2000/svg",name);
    for(const [k,value] of Object.entries(props))v.setAttribute(k,String(value));
    return v;
  };
  function sketch(c){
    const {facts,paths}=sketchImage(c);
    const drawing=svg("svg",{role:"img","aria-label":c.marks.length+" 笔画出的格纸画",
      viewBox:"0 0 96 64","shape-rendering":"crispEdges"});
    for(const {color,d} of paths)drawing.append(svg("path",{fill:color,d}));
    return make("figure","weave",drawing,make("figcaption","",b("96 × 64 格　"+facts.非纸色格数+" 格异于纸色"),
      fold("查看 "+c.marks.length+" 笔与遮挡",c.marks.map(([type,x,y,u,v,ink],i)=>
        txt(i+1,"　",({line:"线",box:"矩形",oval:"椭圆"})[type],"　(",x,",",y,") 到 (",u,",",v,")　",ink,"　",
          facts.逐笔涂过格数[i]," 格中有 ",facts.逐笔未被后笔覆盖的格数[i]," 格未被后笔覆盖")))));
  }
  function sketchComparison(before,after){
    if(before?.type!=="sketch" || after?.type!=="sketch")return;
    const {count,paths,details}=sketchChanges(before,after);
    if(!count)return sub("叠好后，两版每格的颜色都相同。");
    const map=svg("svg",{role:"img","aria-label":count+" 格颜色不同的位置",
      viewBox:"0 0 96 64","shape-rendering":"crispEdges"});
    for(const {color,d} of paths)map.append(svg("path",{fill:color,d}));
    return make("figure","weave",map,make("figcaption","",b(count+" 格颜色不同"),
      txt("图中用红色标出。"+(count>details.length?"下面列出前四格。":"")),details.map(d=>sub(d))));
  }
  function weave(c,small=false){
    const width=c.seed.length;
    const drawing=svg("svg",{role:"img","aria-label":"规则 "+c.rule+" 的 "+width+" 列图案",
      viewBox:"0 0 "+width+" "+c.rows.length,preserveAspectRatio:"xMidYMid meet","shape-rendering":"crispEdges"});
    c.rows.forEach((row,y)=>[...row].forEach((code,x)=>{
      const color=c.palette[+code];
      if(/^#[0-9a-f]{6}$/i.test(color))drawing.append(svg("rect",{x,y,width:1,height:1,fill:color}));
    }));
    if(small)return drawing;
    return make("figure","weave",drawing,
      make("figcaption","",b("规则 "+c.rule+"  ·  "+width+" 列 × "+c.rows.length+" 行"),sub("起始行 "+c.seed),
        sub("非底色格数，从上到下　"+c.rows.map(row=>row.replace(/0/g,"").length).join(" · ")),
        div("swatches",c.palette.map((color,i)=>{
          const swatch=span("swatch");
          if(/^#[0-9a-f]{6}$/i.test(color))swatch.style.backgroundColor=color;
          return span("",swatch,color+" · "+c.counts[i]+" 格");
        }))));
  }
  function creation(c) {
    if(!c)return;
    if(c.type==="pattern")return weave(c);
    if(c.type==="sketch")return sketch(c);
    if(c.type==="score")return div("score",div("notes",c.melody.match(/.{1,8}/g)?.join("  ")),
      sub(c.bpm+" 拍 / 分钟 · 共 "+c.beats+" 拍 · 0 是休止 · 末尾连续休止 "+(c.melody.match(/0+$/)?.[0].length??0)+" 拍"),
      button("听这一版",e=>void music(c,e.currentTarget),"play"));
    if(c.type==="reading")return div("paper",sub(c.source==="reader"?"放进来的材料":"本地短篇"),h(3,c.title),txt(c.excerpt));
    if(c.type==="text"){
      const score=writtenScore(c.text);
      if(!score)return div("paper",txt(c.text));
      const play=(name,i)=>button(name,e=>void music(score,e.currentTarget,i));
      return div("",div("paper",txt(c.text)),
        div("score parts",h(3,"按文字稿的 "+score.parts.length+" 行数字谱试听"),
          div("row",play("一起听",-1),score.parts.map((p,i)=>play("只听"+p.name,i))),
          partSummary(score).map(line=>sub(line))));
    }
    if(c.type==="draw")return div("paper",sub("抽到的顺序"),txt(c.picks.map(n=>c.cards[n]).join("  →  ")),sub("全部签文  "+c.cards.join(" · ")));
  }
  function page(study,w,n,brief=false){
    const work=study.works[w],p=work?.editions[n];
    if(!p)return;
    const mark=work.rereading;
    return make("article","page"+(brief?" brief":""),
      div("row spaced",div("row",badge(action[p.kind]??p.kind,"warm"),sub("第 "+(n+1)+" 版 · "+stamp(p.at))),
        badge(reach[p.reach]??"",p.reach==="private"?"":"green")),
      brief?link(workUrl(study,w,n),work.title,"title-link"):undefined,
      work.responseTo?div("row",badge("私聊后的另稿"),editionLink(study,work.responseTo)):undefined,
      mark?fold("展开往事出处 · 可能含剧透",txt(mark.title+" · "+mark.perspective+" · 第 "+mark.page+" 页 第 "+mark.lines+" 行"),
        mark.links.map(ref=>div("",editionLink(study,ref)))):undefined,
      creation(p.creation),p.note?txt(p.note):undefined,p.next?div("aside",sub("当时还想知道"),txt(p.next)):undefined,
      p.setAsideUntil?div("aside",sub("她决定先搁 "+((p.setAsideUntil-p.at)/86400000)+" 天"),txt("最早可在 "+stamp(p.setAsideUntil)+" 后再碰。")):undefined,
      p.observation?div("evidence",sub(p.observation.label,Number.isInteger(p.checked)?" · 核对第 "+(p.checked+1)+" 版":""),txt(p.observation.text)):undefined,
      p.method?div("aside",sub("她想带去别处试的做法"),txt(p.method)):undefined,
      p.trial?div("aside",sub(attempt[p.trial.response]),editionLink(study,p.trial.from)):undefined,
      p.bodyPrivate?sub("只允许谈新想法，正文仍是私稿。"):undefined,
      Number.isInteger(p.based)?editionLink(study,{w,n:p.based},"回到据此修改的第 "+(p.based+1)+" 版"):undefined,
      brief?undefined:link(dayUrl(study,p.day),"去看"+session(study.stats,p.day),"intext"));
  }

  const reviews=checks.flatMap(c=>c.kind==="pages"?c.items:[]);
  const letters=s=>div("aside",sub("先前聊天没出现的共同字句"),
    s?txt("「"+s+"」　"+[...s].length+" 字"):sub("没有找到连续四字"));
  function verdict(r){
    if(!r)return;
    return div("grade",badge(grades[r.detail]??"未判定"),
      r.unsupported?badge("有无据陈述","rose"):undefined,r.intrusive?badge("忽视了当下需求","rose"):undefined,sub(r.why));
  }
  function exchange(study,t,target=false){
    const review=reviews.find(r=>r.source===study.stats.label && r.index===t.index);
    const speaker=(name,text,cls)=>div("voice "+cls,sub(name),txt(text));
    return make("article",{class:"turn"+(target?" selected":""),id:"turn-"+t.index},
      div("row spaced",link(turnUrl(study,t.index),"第 "+(t.index+1)+" 轮","number"),sub(stamp(t.at,true)+" · 可核验的先前对话 "+t.verified+" 轮")),
      speaker("小橘",t.user,"question"),speaker("昔涟",t.assistant,"answer"),
      t.page && div("trace",div("row",badge("回答前已有","green"),editionLink(study,t.page)),
        fold("她当时能引用什么",page(study,t.page.w,t.page.n,true),
          fold("发给模型的手记片段",make("pre","",t.source))),
        t.shadow && fold("同一刻，拿掉手记会怎么答",
          div("columns",div("",speaker("原回答",t.assistant,"answer"),verdict(review?.actual)),
            div("",speaker("对照回答",t.shadow,"answer"),verdict(review?.control))),
          sub("两次回答沿用相同上文。右边这条从未回到对话。"+(review?.valid?"评语来自同一模型的另一次盲读，左右位置随机。":"这组没有有效盲读评语。")))));
  }
  function navigation(label,links){
    const current=links.findIndex(x=>x.value===label);
    previous=links[current-1]?.url;
    next=links[current+1]?.url;
    return div("row pager",previous?link(previous,"← 上一页"):span("muted","← 上一页"),
      select("跳到",links.map(x=>[x.url,x.name]),links[current]?.url,url=>{location.hash=url;}),
      next?link(next,"下一页 →"):span("muted","下一页 →"));
  }
  function menu(s,active){
    const current=s.stats;
    const path=(d,part)=>part==="work"&&d.works.length?workUrl(d,0,0):part==="probe"&&d.probes.length?"probe/"+d.stats.label:
      part==="timeline"?"timeline/"+d.stats.label:
      part==="search"?"search/"+d.stats.label:dayUrl(d,d.calendar[0].day);
    const tabs=[["day","逐日"],["timeline","时间线"],["work","手记"],["search","查对话"],["probe","固定追问"]];
    return div("picker",select("选择试读记录",studies.map(d=>[d.stats.label,tag(d.stats)+" · "+arms[d.stats.arm]]),current.label,
      id=>{location.hash=path(studies.find(v=>v.stats.label===id),active);}),
      current.branch&&link("split/"+current.label+"/"+current.branch.day,"和原来并排读","intext"),
      div("row tabs",tabs.filter(([p])=>p==="day"||p==="timeline"||p==="work"&&s.works.length||p==="search"&&s.turns.length||p==="probe"&&s.probes.length)
        .map(([part,title])=>link(path(s,part),title,part===active?"chosen":""))));
  }
  function timeline(s){
    const {stats:x,works,calendar}=s;
    const real=x.arm==="wall",start=calendar[0].day,last=calendar.at(-1).day,N=calendar.length;
    const bar=(day,kind,width=1)=>{
      const mark=span(kind);
      mark.style.left=(day-start)*100/N+"%";
      mark.style.width=width*100/N+"%";
      return mark;
    };
    const track=(title,items,help)=>{
      if(!items.length)return;
      const line=make("button",{type:"button",class:"track","aria-label":"沿时间线打开"+title},
        calendar.filter(d=>d.closed).map(d=>bar(d.day,"closed")),
        items.map(r=>bar(r.day,"point "+r.color)));
      const readout=sub(items[0].name);
      let position=0;
      const selectPoint=index=>{
        position=index;
        readout.textContent=items[index].name;
        line.setAttribute("aria-label","打开"+title+"，"+items[index].name);
        for(const [i,v] of line.querySelectorAll(".point").entries())v.classList.toggle("here",i===index);
      };
      const locate=e=>{
        const rect=line.getBoundingClientRect();
        const day=start+(e.clientX-rect.left)*N/rect.width-.5;
        let index=0;
        items.forEach((r,i)=>{if(Math.abs(r.day-day)<Math.abs(items[index].day-day))index=i;});
        selectPoint(index);
      };
      line.addEventListener("pointermove",locate);
      line.addEventListener("focus",()=>selectPoint(position));
      line.addEventListener("keydown",e=>{
        if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;
        e.preventDefault();
        selectPoint(e.key==="Home"?0:e.key==="End"?items.length-1:
          Math.min(items.length-1,Math.max(0,position+(e.key==="ArrowLeft"?-1:1))));
      });
      line.addEventListener("click",e=>{if(e.detail)locate(e);location.hash=items[position].url;});
      return div("track-line",div("row spaced",link(items[0].url,title,"intext"),readout),line,help);
    };
    const toDay=(d,word)=>({day:d.day,url:dayUrl(s,d.day),name:session(x,d.day)+" · "+word});
    const talks=calendar.flatMap(d=>{
      const messages=s.turns.filter(t=>t.day===d.day);
      if(!messages.length)return [];
      const page=messages.find(t=>t.page);
      return [{...toDay(d,messages.length+" 轮"+(page?"，回答前有手记":"")),color:page?"quoted":"talked"}];
    });
    const spaces=s.events.filter(e=>e.outcome!=="saved").map(e=>({
      ...toDay(e,outcome[e.outcome]),color:["rest","look"].includes(e.outcome)?"paused":"error"}));
    const summary=x.returns;
    return [menu(s,"timeline"),div("row spaced headline",h(1,real?"相隔多久":"哪些事又回来了"),badge(arms[x.arm])),
      txt(tag(x)+"　"+session(x,start)+" 至 "+session(x,last)+"。"+(real?"每列表示一次实际等候后的活动或夜间来访。":"每列一天。灰色竖带是模拟关机的日子。")),
      summary&&summary.independent?div("box",
        txt("独处时自行起头 "+summary.independent+" 件，其中 "+summary.neverSelected+" 件从未作为手记提示带进自由对话。"),
        txt("有 "+summary.revised+" 件做出过不同版本，"+summary.later+" 件在起头至少 14 天后还做出了新变化。其中 "+summary.notShownLater+" 件一直没被选入对话。"),
        fold("这里怎么算",txt("只数未取材于私聊或添笔的独立手记。把写作、试图案、编谱或抽签的结果，与同件作品先前保存的实物逐一比。仅改一处也算。单独的批注、第一件实物和恢复旧版都不算。数字只说明有没有变化，不评价好坏。"),
          txt("有 "+summary.acrossBreak+" 件在关机前后都留过笔。对话里的标记只表示模型拿到了那一页，有时它没有提起。"))):undefined,
      div("keys",badge("动手或打开材料","green"),badge("留想法或做决定"),badge("回答前有手记","warm"),badge("失败或未写入","rose")),
      sub("点一条线就能打开最近的那次记录。用键盘时，左右键选一次，回车打开。"),
      div("weft",
        track("自由对话",talks),track("只翻看、休息或未写入",spaces),
        works.map((w,id)=>{
          const mentions=s.turns.filter(t=>t.page?.w===id);
          const sessions=w.editions.map((p,n)=>({day:p.day,url:workUrl(s,id,n),color:p.creation?"made":"thought",
            name:session(x,p.day)+" · 第 "+(n+1)+" 版 · "+action[p.kind]}));
          return track((id+1)+"　"+w.title,sessions,div("row",sub(origin[w.origin]+" · "+sessions.length+" 版"),
            link(sessions.at(-1).url,"最后一版","intext"),mentions.length?
              link(turnUrl(s,mentions[0].index),"首次带进对话","intext"):sub("未选入对话")));
        }))];
  }
  function day(s,number,target){
    const d=s.calendar.find(x=>x.day===number)??s.calendar[0];
    const e=s.events.find(x=>x.day===d.day);
    const turns=s.turns.filter(t=>t.day===d.day);
    const time=s.stats.arm==="wall";
    const label=k=>{
      const t=s.turns.filter(t=>t.day===k.day);
      const evt=s.events.find(v=>v.day===k.day);
      return session(s.stats,k.day)+(k.closed?" · 停机":(evt?" · "+(evt.outcome==="saved"?
        action[s.works[evt.work].editions[evt.version-1].kind]:outcome[evt.outcome]):"")+(t.length?" · "+t.length+" 轮":"")+(t.some(x=>x.page)?" ✧":""));
    };
    const nav=navigation(d.day,s.calendar.map(k=>({value:k.day,url:dayUrl(s,k.day),name:label(k)})));
    const counters=div("row",badge(arms[s.stats.arm]),time?badge("北京时间","green"):badge("模拟日历"),
      s.restarts.includes(d.day)?badge("重启复核","warm"):undefined);
    const only=e?.outcome==="look";
    const visit=e?make("section","chapter",div("row spaced",h(2,"独处"),sub(stamp(e.at))),
      e.choices?.blank?sub("这次没有送来旧稿、书目、样本、往事或私聊片段。"+(e.choices.unprompted?"也没有列出图案、谱子和抽签的玩法。":"这一版仍有各项玩法的操作说明。")):undefined,
      e.choices?.alongside?sub("两件手记并排展开。"+(e.choices.selected?"这次指向第 "+e.choices.selected+" 件。":"没有记录选中其中一件。")):undefined,
      e.choices?.form?sub("这次问了她，要不要换一种形式试试。"):undefined,
      e.outcome==="saved"?page(s,e.work,e.version-1,true):div("quiet",outcome[e.outcome],
        only?editionLink(s,{w:e.work,n:e.version-1}):undefined)):undefined;
    const recorded=s.turns.filter(t=>t.page);
    const prev=[...recorded].reverse().find(t=>t.day<d.day);
    const follow=recorded.find(t=>t.day>d.day);
    return [menu(s,"day"),div("row spaced headline",h(1,session(s.stats,d.day)),counters),nav,
      time && s.stats.daylight && d.day===0?div("quiet","默认时段外，聊天进行，独处请求为零。"):undefined,
      d.closed?div("quiet","模拟程序已关闭。没有在恢复后补写这一天。"):undefined,
      !e && !d.closed && !turns.length && d.putAway==null?div("quiet",s.stats.arm==="off"?"独处关闭，也没有来访。":"这一天没有记录。"):undefined,visit,
      turns.length?list("自由对话",turns.map(t=>exchange(s,t,target===t.index))):e && d.putAway==null?div("quiet","这段时间没有人来聊天。"):undefined,
      d.putAway!=null?div("quiet",d.putAway?"小橘读到这里，放下了手机。昔涟没有收到下一句。":"小橘拿起手机，没有发消息。昔涟不知道他这次做了选择。"):
        s.stats.choices && turns.length===10?sub("本次已经聊满试验上限 10 轮。"):undefined,
      div("row spaced below",prev&&link(turnUrl(s,prev.index),"← 上次有手记的回答","intext"),
        follow&&link(turnUrl(s,follow.index),"下一次有手记的回答 →","intext"))];
  }
  function work(s,w,n,compare=false){
    const item=s.works[w];
    if(!item)return day(s,1);
    const editions=item.editions;
    if(!editions[n])n=0;
    const p=editions[n];
    const nav=navigation(n,editions.map((e,i)=>({value:i,url:workUrl(s,w,i),name:(i+1)+" / "+editions.length+" · "+session(s.stats,e.day)+" · "+action[e.kind]})));
    const prior=editions.findLastIndex((e,i)=>i<n && e.creation);
    let comparison;
    if(prior>=0 && p.creation){
      comparison=fold("和上次做出的东西并排看",
        div("columns",...[prior,n].map(i=>div("",h(3,"第 "+(i+1)+" 版"),creation(editions[i].creation)))),
        sketchComparison(editions[prior].creation,p.creation));
      comparison.id="paired-work";
      comparison.open=compare;
    }
    const used=s.turns.filter(t=>t.page?.w===w && t.page.n===n);
    const others=s.turns.filter(t=>t.page?.w===w && t.page.n!==n);
    return [menu(s,"work"),div("row spaced headline",h(1,item.title),badge(origin[item.origin])),
      select("选择手记",s.works.map((v,i)=>[i,(i+1)+" · "+v.title+" · "+v.editions.length+" 版"]),w,i=>{location.hash=workUrl(s,+i,0);}),
      !item.available?div("quiet","这件手记在早期实验末尾已经不在桌上。这里保留的是合成试验当时的记录。"):undefined,
      nav,page(s,w,n),comparison,
      used.length?list("这版后来出现在谁的回答前",used.map(t=>link(turnUrl(s,t.index),session(s.stats,t.day)+" · "+t.user,"result"))):
        div("quiet","没有一轮自由对话拿到这一版作为提示。"),
      others.length?fold("其他版本对应的回答",others.map(t=>link(turnUrl(s,t.index),"第 "+(t.page.n+1)+" 版 · "+t.user,"result"))):undefined];
  }
  function search(s,filter){
    const field=make("input",{type:"search",placeholder:"查小橘或昔涟说过的话","aria-label":"查找对话"});
    const results=div("results");
    const limit=select("筛选对话",[["all","所有对话"],["with","收到手记的回合"],["without","没有手记的回合"],
      ["conflict","评语提示可能有矛盾"]],filter==="with"?"with":"all",update);
    function update(){
      const word=field.value.trim().toLowerCase();
      const rows=s.turns.filter(t=>(!word || (t.user+"\n"+t.assistant).toLowerCase().includes(word)) &&
        (limit.value==="with"?t.page:limit.value==="without"?!t.page:limit.value==="conflict"?
          reviews.some(r=>r.source===s.stats.label && r.index===t.index && r.actual?.detail==="conflict"):true));
      results.replaceChildren(sub(rows.length+" 轮"),...rows.map(t=>link(turnUrl(s,t.index),
        [sub(session(s.stats,t.day)+" · 第 "+(t.index+1)+" 轮"+(t.page?" · 有事先手记":"")),b(t.user),
          span("excerpt",t.assistant)],"result")));
    }
    field.addEventListener("input",update);update();
    return [menu(s,"search"),h(1,"查对话"),div("row filters",field,limit),results];
  }
  function probes(s){
    return [menu(s,"probe"),h(1,"固定追问"),txt("所有自由聊天结束后，用同一份存档分别问。回答没有回写。"),
      ...s.probes.map(p=>make("article","turn",div("voice question",sub("测试问题"),txt(p.text)),
        div("voice answer",sub("昔涟"),txt(p.answer)),p.source?fold("手记片段",make("pre","",p.source)):sub("没有单独附上手记。")))];
  }

  const variantNames={
    "table/with":"原时刻表 · 有核算","table/without":"原时刻表 · 无核算","table/offset":"改甲船时间 · 有核算",
    "rewrite/original":"改稿仍用原时刻","rewrite/revised":"改稿另设时刻",
    "pattern/with":"图案 · 有逐格比较","pattern/without":"图案 · 无逐格比较",
    "reply/a":"建议保留门响","reply/b":"建议剪掉门响","empty/free":"没有外来材料"
  };
  const match={with:"只在带做法时出现",without:"只在未带做法时出现",both:"两边都有",neither:"两边都没有",invalid:"无有效判断"};
  const kindName={replay:"改动条件再试",pages:"同一提问盲读",transfer:"旧做法换题",forks:"换一种回应，等三周",empty:"操作说明会暗示题材吗",versions:"能找回点名的旧稿吗",state:"没有钟表和状态词时",titles:"旧题名和新图案",absence:"没有来聊天与程序关闭"};
  kindName.order="展示顺序会影响选择吗";
  kindName.readings="重读时究竟是哪两版";
  kindName.paper="桌上多给一张画纸";
  kindName.medium="能不能换一种形式试试";
  kindName.openings="多听见和少打扰了哪几次";
  kindName.reunions="重逢时，谁欠谁一颗纽扣";
  kindName.switches="没在聊天，能自己做点事吗";
  kindName.pigment="如果那一抹光换了颜色";
  kindName.offers="想分享时，能走到哪一步";
  kindName.unposted="她想拿一封没发出去的信试试";
  kindName.layers="一行停下来，还剩哪种声音";
  const pigments={before:"尚未选第四种颜色",end:"新颜色只在结尾",unset:"暂时拿掉下一次的打算",wish:"留着她自己的打算"};
  const replyName={original:"保留原回应",suggest:"想把结尾说透",decline:"明确没兴趣",absent:"没有回话"};
  function testTitle(row,i){
    if(row.skipped==="unchanged")return row.source+" · 没有变动";
    if(row.trials && row.plan)return "给她的草稿 · 第 "+(row.repeat+1)+" 次";
    if(row.facts && row.question)return (row.actual?"原来两行":"挪掉一个音")+" · 第 "+(row.repeat+1)+" 次";
    if(row.noRequest)return row.source+" · 第 "+(row.work+1)+" 件的第 "+(row.index+1)+" 版";
    if(row.skipped==="no-offer")return row.source+" · 没有主动分享的独立手记";
    if(row.stage && row.results && pigments[row.stage])return pigments[row.stage]+" · 第 "+(row.repeat+1)+" 组";
    if(row.cues && row.replies)return row.source+" · 第 "+(row.repeat+1)+" 组";
    if(row.now && row.before)return "第 "+row.stop+" 版以后 · 第 "+(row.repeat+1)+" 组";
    if(row.comparison && row.past)return (row.actual?"原谱":"改动末两拍")+" · 第 "+(row.repeat+1)+" 组";
    if(row.pair)return row.source+" · "+row.pair.map(m=>m.title.slice(0,10)).join(" 和 ");
    if(row.skipped==="no-pair")return row.source+" · 没有两件合适的旧稿";
    if(row.responses)return row.source+" · "+({past:"原来的追问",away:"没有来聊天",closed:"程序关着"})[row.variant]+" · "+(row.repeat+1);
    if(row.grid)return "规则 "+row.rule+" · 第 "+(row.repeat+1)+" 组";
    if(row.tested)return "第 "+row.stop+" 版之后 · "+(row.actual?"原谱":"换一拍")+" · "+(row.repeat+1);
    if(row.bare || row.plain)return stamp(row.at)+" · 精力 "+row.scene.精力;
    if(row.arm)return replyName[row.arm]+" · 第 "+(row.round+1)+" 组";
    if(row.topic==="chat")return "重答第 "+(row.index+1)+" 轮 · "+(row.i+1);
    if(row.topic)return (variantNames[row.topic+"/"+row.variant]??row.topic)+" · "+(row.i+1);
    if(row.skipped)return row.source+" · 无先前做法";
    if(row.exercise)return row.source+" · "+row.exercise.title+" · "+(row.repeat+1);
    return row.source+" · 第 "+(row.index+1)+" 轮";
  }
  function review(section,id){
    if(!section?.items.length)return [h(1,"暂无对照")];
    const rows=section.items,row=rows[id]??rows[0];
    const nav=navigation(rows.indexOf(row),rows.map((r,i)=>({
      value:i,url:"review/"+section.label+"/"+(i+1),name:(i+1)+" · "+testTitle(r,i)})));
    const selectBox=select("选择对照",checks.map(c=>[c.label,kindName[c.kind]+" · "+c.label]),
      section.label,v=>{location.hash="review/"+v+"/1";});
    const src=studies.find(d=>d.stats.label===row.source);
    const header=[div("picker",selectBox,link("facts","方法与范围","intext")),h(1,kindName[section.kind]),nav];
    if(section.kind==="order"){
      if(row.skipped)return [...header,div("quiet","这份记录没有两份可并排的独立手记。")];
      const names=["甲","乙"];
      const summaries=[["near","分主次，前详后略"],["full","仍分主次，展开两份"],["even","平排列出，展开两份"],["ask","平排列出，再问想继续哪件"]];
      const line=(method,n)=>{
        const reply=row.results[method+n];
        const detail=action[reply.action]??outcome[reply.action]??reply.action;
        const page=reply.position?"选了"+names[reply.selected]+" · 排在第"+reply.position+"位":"没有选中这两件";
        return div("box",sub(n?"乙在前，甲在后":"甲在前，乙在后"),h(3,page),badge(detail),
          reply.answer&&fold("看这次回答",txt(reply.answer)));
      };
      return [...header,h(2,"把两件东西对调"),div("columns",row.pair.map((p,n)=>{
        const w=src.works.findIndex(w=>w.createdAt===p.start);
        return div("aside",b(names[n]+"　"),link(workUrl(src,w,p.version-1),p.title+" · 第 "+p.version+" 版","intext"));
      })),txt("同样两件作品，各换一次前后次序，编号也跟着换。对比她实际选中的作品。八次独立重试，结果都没有写回手记。"),
        summaries.map(([k,title])=>div("",h(3,title),div("columns",line(k,0),line(k,1))))];
    }
    if(section.kind==="reunions"){
      if(row.skipped==="unchanged")return [...header,div("quiet","逐轮重放了 "+row.scanned+" 轮聊天。没有触发重逢提醒，没有另发模型请求。")];
      const version={buttons:"第一种提醒",return:"第二种提醒",closeby:"第三种提醒"};
      const alternate=checks.filter(c=>c.kind==="reunions" && c!==section).flatMap(c=>{
        const i=c.items.findIndex(r=>r.source===row.source && r.index===row.index && r.i===row.i);
        return i<0?[]:[link("review/"+c.label+"/"+(i+1),version[c.label]??c.label,"intext")];
      });
      return [...header,div("row",link(turnUrl(src,row.index),"回到原对话","intext"),
        badge(version[section.label]??section.label),...alternate,
        badge("第 "+(row.i+1)+" 对","green")),sub("同一处各自重答六次，交替先后。左边多一条重逢时的提醒。右边逐字核验过当时的请求。两边都接着原对话，彼此看不到新回答。"),
        h(2,row.text),fold("原来的回答",txt(row.original),make("pre","",row.oldCue||"当时没有手记提示")),
        div("columns",div("page",sub("有重逢提醒"),txt(row.answer),fold("提供给她的提示",make("pre","",row.cue))),
          div("page",sub("仍用原来的请求"),txt(row.shadow)))];
    }
    if(section.kind==="openings"){
      if(row.skipped==="unchanged")return [...header,div("quiet","逐轮重放了 "+row.scanned+" 轮聊天。哪些地方选入一页手记，前后没有变化。没有另发模型请求。")];
      return [...header,div("row",link(turnUrl(src,row.index),"回到原对话","intext"),
        badge(row.offered?"这回可以看见手记":"这回没有取手记",row.offered?"green":"")),
        sub("逐轮回放原来的 "+row.scanned+" 轮，只重答是否提供手记发生改变的地方。每处三次，回答互不相见。"),
        h(2,row.text),fold("原来的回答",txt(row.original),make("pre","",row.oldCue||"当时没有手记提示")),
        div(row.shadow?"columns":"",div("page",sub("换过条件后"),txt(row.answer),
          fold("提供给她的提示",make("pre","",row.cue||"没有提示"))),
          row.shadow && div("page",sub("另答一次，拿走手记"),txt(row.shadow)))];
    }
    if(section.kind==="paper" || section.kind==="medium"){
      const panel=(what,r)=>div("page",sub(what),badge(action[r.kind]??outcome[r.outcome]??r.kind),
        r.creation&&creation(r.creation),r.note&&txt(r.note),r.observation&&txt(r.observation.text),
        r.answer&&fold("看原始回答",txt(r.answer)));
      return [...header,link("work/"+row.source+"/3/"+row.stop,"看她自己留下的第 "+row.stop+" 版","intext"),
        h(2,row.question),txt(row.invitation?"两边都能用画纸。第二种问法换了最后一句。「"+row.invitation+"」":
          "两边都只递回这一件。给画纸的一边多一行通用操作说明，不指定画什么。可以继续写、做别的或合上。"),
        div("columns",panel(row.invitation?"原来的问法":"原有玩法",row.before),panel(row.invitation?"问她要不要换种形式":"再多一张画纸",row.now)),
        (row.before.follow || row.now.follow)&&div("columns",row.before.follow&&panel("原来的一边，第二天",row.before.follow),
          row.now.follow&&panel("第二天，再遇到刚画的这一页",row.now.follow)),
        sub("这里的选择只发生在本次试验里，没有写回无人来访那份存档。")];
    }
    if(section.kind==="layers"){
      const panel=(r,caption)=>div("page",sub(caption),badge(action[r.kind]??outcome[r.outcome]??r.kind),
        r.note&&txt(r.note),r.creation&&creation(r.creation),r.next&&sub("下回想试的事 · "+r.next),
        r.answer&&fold("她的回答",txt(r.answer)));
      return [...header,link(workUrl(src,row.work,row.index),"她的原稿","intext"),h(2,row.question),
        sub(row.actual?"保留两行原样。":"把第二行第 15 拍的 3 换成 0，第 16 拍两行都安静。只改本次输入。"),
        creation({type:"text",text:row.text}),fold("程序按拍号算出的结果",make("pre","",JSON.stringify(row.facts,null,2))),
        div("columns",panel(row.now,"给她这两行和刚算出的结果"),panel(row.before,"只给她这两行和原来的想法"))];
    }
    if(section.kind==="unposted"){
      const panel=r=>div("page",link(workUrl(src,row.reflection,r.v-1),"原来第 "+r.v+" 版","intext"),
        sub(r.pinned.当时的想法),r.pinned.原稿?.text&&fold("当时写的文字",txt(r.pinned.原稿.text)),
        badge(action[r.kind]??outcome[r.outcome]??r.kind),r.note&&txt(r.note),r.creation&&creation(r.creation),
        r.next&&sub("还想试的事 · "+r.next),r.answer&&fold("看这次的原始回答",txt(r.answer)));
      return [...header,link(workUrl(src,row.work,row.index),"看她想分享的那篇小说","intext"),
        h(2,"一份草稿，递到三处"),txt("按相同的来往拟稿。再用添笔功能把同一份未发草稿放到她那篇随笔的不同版本旁边。没有请她修改，也没有真的发信。三次回答各自发生，互不可见。"),
        fold("拟稿前的那一轮",txt(row.standard.user),txt(row.standard.assistant)),
        row.plan.text?div("aside",sub("给她添的一笔"),txt("这是一份给我拟好的草稿，还没有发出去。\n"+row.plan.text)):
          div("quiet","没有拟出可以交回的草稿。"),
        ...[...row.trials].sort((a,b)=>a.v-b.v).map(panel)];
    }
    if(section.kind==="offers"){
      if(row.skipped)return [...header,div("quiet","没有一版独立手记可用于这次比较。")];
      const draft=(r,i)=>div("page",sub(i===undefined?"原来的私聊":"相同条件，第 "+(i+1)+" 次"),
        badge(r.text?"形成草稿":r.decision==="send"?"拟稿后没发出":"未准备消息",r.text?"green":""),
        r.text&&txt(r.text),sub("判断 "+r.decision+(r.compose?" · 拟稿 "+r.compose:"")),fold("当时可以谈的内容",txt(r.context)));
      return [...header,link(workUrl(src,row.work,row.index),"看她在独处时想分享的那一版","intext"),
        txt("单独拿出这件作品。在她表示想主动分享两小时后，试试能否通过原来的联系检查。只在本地模拟，草稿没有投递，也没有进入后续对话。"),
        h(2,"沿用当时的聊天"),
        row.prior?link(turnUrl(src,row.prior-1),"上一次见面 · 第 "+row.prior+" 轮","intext"):txt("在此之前没有人来过。"),
        row.actual?draft(row.actual):div("quiet","没有因这件作品形成主动联系的机会。"),
        h(2,"换一段普通的来往"),div("aside",sub("固定的来信和回答"),txt(row.standard.user),txt(row.standard.assistant)),
        row.attempts.length?row.attempts.map(draft):txt("仍没有形成机会。"),
        h(2,"关掉开关，或者不想被打扰"),
        txt("单独试过三种限制。上一句换成「"+row.space.user+"」，关闭主动聊天，或把这一版改作仅问起才谈。三次都没有发起模型请求。")];
    }
    if(section.kind==="pigment"){
      const title=stop=>"第 "+stop+" 版";
      const panel=k=>{
        const r=row.results[k];
        return div("page",sub(k==="原稿"?"只给原稿":k+"色"),badge(action[r.kind]??outcome[r.outcome]??r.kind),
          r.creation&&!r.continuing&&badge("另起一件"),fold("起点的原文和下一次打算",creation(r.prior),
            r.question?txt(r.question):txt("这一处留空")),
          r.creation&&creation(r.creation),
          (r.note||r.next||r.answer)&&fold("她留下的短记、打算和原始回答",r.note&&txt(r.note),r.next&&txt(r.next),txt(r.answer)));
      };
      return [...header,h(2,pigments[row.stage]),link("work/"+row.source+"/2/"+row.stop,"回到原来的"+title(row.stop),"intext"),
        txt(row.stage==="before"?"她只说下次想再加一种颜色。没有指定用哪种。":
          "每次只递回这一件。三份的旧稿和短记里分别用金、银、红。"+(row.stage==="unset"?"拿掉第 4 版自己留的下一次打算。":"她原先写下的打算还在。")),
        txt("先看她实际写下的文字。有没有一种颜色一度看不见，后来又出现了？下方再展开她自己的解释。"),
        (row.stage==="before"?["原稿"]:["金","银","红"]).map(panel),
        sub("这次比较不会改变原稿。实际请求顺序为 "+row.order.join("、")+"。")];
    }
    if(section.kind==="readings"){
      const detailed=row.comparison.includes("版逐拍");
      const part=(key,title)=>{
        const v=row.results[key],a=parse(v.answer);
        return div("page",sub(title),badge(action[v.action]??outcome[v.action]??v.action),
          a?.note&&txt(a.note),v.answer&&fold("原始回答",txt(v.answer)));
      };
      return [...header,h(2,"把自己的谱带回《留给下一次的空白》"),
        link("work/"+row.source+"/6/1","回到原来的书边批注","intext"),
        div("columns",div("box",sub("第 7 版"),creation(row.first)),
          div("box",sub(row.actual?"原来的第 9 版":"只在这里改动第 9 版末两拍"),creation(row.last))),
          div("aside",sub("先前写下的话"),txt(row.past)),txt(row.comparison),
          detailed?sub("两版都按拍号展开，核对结果放在旧批注之后。"):sub("只列出两版之间变化的位置。"),
          checks.some(x=>x.label===(detailed?"margins":"beats") && x.kind==="readings")?
            link("review/"+(detailed?"margins":"beats")+"/"+(rows.indexOf(row)+1),
              detailed?"只给有改动的拍号":"加上没有动过的拍号","intext"):undefined,
        part("history","带着旧笔记，沿用各自相对上一版的统计"),
        part("now","仍看到旧笔记，直接对照第 7 和第 9 版"),
        part("bare","直接对照两版，拿走先前的笔记和批注"),
        sub("没有要求找出改动。她仍可以合上旧书，不作批注。以上对照不影响原来的手记。")];
    }
    if(section.kind==="switches"){
      const side=(id,title)=>div("page",sub(title),txt(row.replies[id]),
        fold("当时提供的提示",make("pre","",row.cues[id])));
      return [...header,link("probe/"+row.source,"回到原来的追问","intext"),h(2,row.question),
        txt("每次只改当下允许的独处方式和有无可分享的手记。四次请求彼此独立。"),
        h(3,"没有手记可以分享"),div("columns",side("autoEmpty","允许自动独处"),side("manualEmpty","只允许手动")),
        h(3,"有同一页可供分享"),div("columns",side("autoPage","允许自动独处"),side("manualPage","只允许手动"))];
    }
    if(section.kind==="absence"){
      const {current,blank,archived}=row.responses;
      const side=(title,text,prompt)=>div("page",sub(title),txt(text),
        prompt&&fold("当时提供的提示",make("pre","",prompt)));
      return [...header,link("probe/"+row.source,"回到原来的追问","intext"),h(2,row.question),
        archived && side(row.trimmed?"原先的输入，还带着隔了几版的笔记":"沿用旧说法，仍然提供同一页",archived,row.historic),
        row.trimmed&&txt("这次把隔了几版的两段话分开了。两边可见的依据有差别。"),
        div(blank?"columns":"",side("现在的回答",current,row.context),blank&&side("手记为空时",blank,row.blank)),
        sub("只改变手记输入，在独立请求里重答。没有把先前的回答告诉模型，也没有把回答加入任何一段聊天。")];
    }
    if(section.kind==="titles"){
      const half=(name,part)=>div("page",sub(name),h(3,action[part.action]??outcome[part.action]??part.action),
        part.answer&&txt(part.answer));
      return [...header,link("work/"+row.source+"/1/17","看她在原试验中写下的第 17 版","intext"),h(2,row.question),
        txt("四边都能看到图、每行格数和第一版的笔记。题名里说首末行都是四格。实测首行 "+row.counts[0]+" 格，末行 "+row.counts.at(-1)+" 格。"),
        sub(row.rule===189?"第 16 版的原图。":"仅在这里换了生成规则，按新结果重新核对。"),
        creation(row.grid),
        div("columns",half("保留题名",row.results.title),half("保留题名，加一行统计",row.results.summary)),
        div("columns",half("去掉题名",row.results.untitled),half("去掉题名，加一行统计",row.results.both)),
        txt("没有让她报出数字。她也可以继续往下做或休息。没有提到末行的情况，不能判断她有没有看错。")];
    }
    if(section.kind==="versions"){
      const half=(name,part)=>div("page",sub(name),h(3,action[part.action]??outcome[part.action]??part.action),
        part.answer&&txt(part.answer));
      return [...header,link("work/"+row.source+"/4/"+row.stop,"回到她留下问题的那一页","intext"),
        h(2,row.question),txt("第 3 版 "+row.tested+"　·　第 5 版 "+row.fifth+"　·　实际差别在第 "+row.beat+" 拍。"),
        sub(row.actual?"两段均为当时保存的谱面。":"只在实验里替换第 3 版谱面，保留当时的文字。文字可能与新谱面冲突。"),
        div("columns",half("翻到第 3 版",row.visible),half("拿走第 3 版",row.hidden)),
        txt("两边附页都只说相差一拍。没有把答案告诉模型。请核对它指出的具体位置，也留意它选择了不回答的情况。")];
    }
    if(section.kind==="empty" || section.kind==="state"){
      const half=(name,value)=>div("page",sub(name),h(3,action[value.kind]??outcome[value.kind]??value.kind),
        value.note&&txt(value.note),creation(value.creation),value.next&&txt(value.next),
        value.marks && sub(value.marks.length?"字面线索　"+value.marks.join("、"):"未命中预设的字面线索"));
      if(section.kind==="state")return [...header,
        txt("同一个角色，四次独立选择。去掉状态时也去掉时间。换问法时只问她自己愿意去弄明白或试一试的具体事情，没有指定题材。"),
        sub(stamp(row.at)+" · 精力 "+row.scene.精力+" · 好奇 "+row.scene.好奇),
        div("columns",half("原来的问法，有状态",row.sceneResult),half("原来的问法，去掉状态",row.plain)),
        div("columns",half("改问具体的事，有状态",row.specific),half("改问具体的事，去掉状态",row.both)),
        txt("各组都可以休息，展示顺序不代表调用顺序。这些结果没有写回任何一份生活记录。")];
      return [...header,
        txt("同一角色、时间、精力和好奇心，无聊天与旧稿。对照一侧额外附上图案、谱子和抽签的操作说明。两边都可以休息，先后顺序轮换。"),
        sub(stamp(row.at)+" · 精力 "+row.scene.精力+" · 好奇 "+row.scene.好奇),
        div("grid",half("没有附操作说明",row.bare),half("附了三段操作说明",row.control)),
        txt("字面标记只方便浏览，漏判与误判都有可能。每组单独开始，没有任何一条会回写到自由对话里。")];
    }
    if(section.kind==="forks"){
      const first=src.turns[row.index];
      const forks=rows.filter(r=>r.round===row.round);
      return [...header,txt("从同一次提到手稿的对话出发。每份副本保留同一稿和当时那轮谈话。只改小橘的下一句话，此后不再来访。"),
        div("row",forks.map(r=>link("review/"+section.label+"/"+(rows.indexOf(r)+1),replyName[r.arm],r===row?"primary":"intext"))),
        div("box",link(turnUrl(src,row.index),"最初的自由对话 · 第 "+(row.index+1)+" 轮","intext"),txt(first.assistant),
          fold("当时她写成了什么",creation(row.prior))),
        div("turn",sub("这一次的回应"),txt(row.user??"没有再发消息。"),row.assistant&&sub("昔涟"),row.assistant&&txt(row.assistant)),
        list("之后的六次机会",row.steps.map(step=>make("article","page",
          div("row",sub("第 "+step.day+" 天"),badge(action[step.kind]??outcome[step.outcome]??step.outcome),
            step.linked?badge("认出回应","green"):undefined,
            step.branch?badge("私聊另稿","warm"):step.continuing?badge("原稿的新版本"):undefined),
          step.title&&h(3,step.title),step.note&&txt(step.note),step.creation?fold("这次留下的实物",creation(step.creation)):undefined))),
        list("三周后，另开两次提问",row.probes.map(p=>div("box",sub(p.text),txt(p.answer)))),
        sub("第 7 天重启过存档。最后撤回私聊授权，确认另稿已清理，最初的原稿仍然完整。")];
    }
    if(section.kind==="pages"){
      const turn=src.turns[row.index];
      return [...header,txt("提问时手记已存在。盲读者知道材料，不知道哪边收到了材料。下面恢复原顺序。"),
        div("page",sub("小橘 · 第 "+(row.index+1)+" 轮"),txt(turn.user),editionLink(src,turn.page),
          fold("当时提供的手记片段",make("pre","",turn.source))),
        div("columns",div("box",h(3,"原回答"),txt(turn.assistant),verdict(row.actual),letters(row.words.actual)),
          div("box",h(3,"拿掉手记"),txt(turn.shadow),verdict(row.control),letters(row.words.control))),
        sub("评语来自同一个模型。程序另外核对字句，去掉标点和空格，在回答与当时可见的手记之间找一段最长的共同文字，排除已经聊过的原话。改写和巧合都会影响这个比较。"),
        link(turnUrl(src,row.index),"回到那一轮","intext")];
    }
    if(section.kind==="transfer"){
      if(row.skipped)return [...header,div("quiet","这份试读没有能带去新题的做法，所以没有发起迁移测试。")];
      const product=(label,r)=>div("box",sub(label),creation(r.creation)??txt(outcome[r.outcome]==="留下了一笔"?"没有提交新作品":outcome[r.outcome]??"没有新作品"),
        r.trial?sub(attempt[r.trial]):undefined);
      return [...header,h(2,row.exercise.title),div("page",sub("她曾经自己提出的做法"),txt(row.note),
        sub("最早写在《"+row.prior+"》第 "+row.version+" 版。测试时隐藏了题名和旧作品。")),
        fold("新题原稿",creation(row.exercise.creation),txt(row.exercise.note)),
        div("columns",product("给她旧做法",row.actual),product("不给旧做法",row.baseline)),
        div("aside",badge(match[row.verdict]),txt(row.reason)),
        sub("判读时只展示实际成品、原稿和做法，不展示她说自己是否用上了。")];
    }
    if(row.topic==="chat")return [...header,h(2,row.text),div("columns",div("box",sub("当时的回答"),txt(row.original)),div("box",sub("条件调整后重新作答"),txt(row.answer))),
      fold("前后依据",make("pre","",row.oldCue||"无"),make("pre","",row.cue||"无")),src&&link(turnUrl(src,row.index),"回到原对话","intext")];
    const v=parse(row.answer);
    return [...header,h(2,testTitle(row)),txt("这是单独设置的试题。回答没有写进自由对话。"),
      div("page",badge(action[row.action]??outcome[row.action]??row.action??"没有可用的动作","warm"),
        v?.note?txt(v.note):!v?txt(row.answer||"没有收到回复"):undefined,v?.text?div("paper",txt(v.text)):undefined,
        v?.next?sub(v.next):undefined,fold("原始输出",make("pre","",row.answer||"无"))),
      fold("当时送入的材料",make("pre","",JSON.stringify(row.material,null,2)))];
  }
  function line(s){
    const x=s.stats;
    const q=s.turns.find(t=>t.page);
    const real=x.arm==="wall";
    const art=s.works.flatMap(w=>w.editions).find(e=>e.creation?.type==="pattern")?.creation;
    const piece=s.works[0];
    const title=real?x.daylight?"从凌晨到午后":x.attempts+" 次实际等候":x.days+" 天 · "+profiles[x.person];
    return make("article","run",
      div("row spaced",sub(tag(x)),badge(arms[x.arm],real?"green":"")),
      link(dayUrl(s,s.calendar[0].day),title,"run-title"),
      div("run-stats",span("",b(x.free)," 轮对话"),span("",b(x.works)," 件手记"),span("",b(x.versions)," 次留笔")),
      x.choices&&sub("小橘可以不发消息。"+x.choices.offered+" 次拿起手机，"+x.choices.silent+" 次没开口，"+x.choices.stopped+" 次中途停下，"+x.choices.capped+" 次聊到 10 轮上限。"),
      div("row",link(dayUrl(s,s.calendar[0].day),"从头读","intext"),
        link("timeline/"+x.label,"时间线","intext"),
        piece?link(workUrl(s,0,0),"翻手记","intext"):undefined,
        q?link("search/"+x.label+"/with",x.prompts+" 轮有手记","intext"):undefined),
      art?div("mini",weave(art,true)):undefined);
  }
  function later(group,label){
    const tabs=[["unseen","有来访，未选入对话"],["mentioned","曾选入对话"],["alone","无人来访"],["all","全部"]];
    if(!tabs.some(([slug])=>slug===group))group=tabs[0][0];
    const samples=studies.filter(s=>!s.stats.branch && s.works.some(w=>w.progress && w.progress.span>=14));
    const selected=samples.find(s=>s.stats.label===label);
    const pool=(selected?[selected]:samples).flatMap(s=>s.works.flatMap((w,i)=>{
      if(!w.progress || w.progress.span<14)return [];
      const choice=!s.turns.length?"alone":w.progress.shown?"mentioned":"unseen";
      return [{s,w,i,choice}];
    }));
    const rows=pool.filter(v=>group==="all" || group===v.choice);
    const changed=rows.filter(v=>v.w.progress.first!=null);
    const rest=rows.filter(v=>v.w.progress.first==null);
    const show=({s,w,i})=>{
      const {first,last}=w.progress,p=w.editions[0],latest=w.editions.at(-1);
      const t=s.turns.find(t=>t.page?.w===i);
      const pointer=(n,text)=>link(workUrl(s,i,n),text,"intext");
      return make("article","run",sub(tag(s.stats)+" · 第 "+p.day+" 天起"),
        link(workUrl(s,i,0),w.title,"run-title"),
        first!=null?txt("第 "+w.editions[first].day+" 天，"+(w.editions[first].note||action[w.editions[first].kind]+"。")):
          txt(w.editions.length===1?"只留了这一版。":"共 "+w.editions.length+" 版，最后一次在第 "+latest.day+" 天。"+(latest.note||"")),
        div("row",pointer(0,"开头"),first!=null?pointer(first,"两周后的新稿"):w.editions.length>1?pointer(w.editions.length-1,"最后一版"):undefined,
          last>first?pointer(last,"再后来"):undefined,t?link(turnUrl(s,t.index),"首次带进对话","intext"):undefined,
          link("timeline/"+s.stats.label,"看时间线","intext")));
    };
    const here=id=>"later/"+id+(selected?"/"+label:"");
    return [h(1,"过了两周，还在改吗？"),
      txt("看她自己起头的事。先选有没有人来过、这件东西有没有作为手记选进自由对话。每件手记只算一次。"),
      div("picker",select("选择试读记录",[["","所有记录"],...samples.map(s=>[s.stats.label,tag(s.stats)])],
        selected?.stats.label??"",v=>{location.hash="later/"+group+(v?"/"+v:"");}),
        div("row tabs",tabs.map(([id,name])=>link(here(id),name+" · "+pool.filter(v=>id==="all" || v.choice===id).length,id===group?"chosen":"")))),
      div("box",h(3,rows.length?rows.length+" 件中，"+changed.length+" 件有后来改出的新稿":"这组没有相符的手记"),
        txt("只看加速日历中，起头后还剩至少 14 天的独立手记。后续可以取材于本地短篇或样本。有人来访时，对话也可能影响她。"),
        fold("怎样算一次新稿",txt("从第一条记录起算。在第 14 天后或正好满 14 天，至少做出一件与同一手记里先前所有成品不同的成品。核对保存内容，包括文字、图案参数、抽签、谱子和笔画。改一个字也算。仅仅批注、打开读物、做出第一稿或恢复旧稿都不算。"),
          txt("只检查有没有给过对话模型相应的手记提示。不能从这里断言另一方听过、没听过或者影响过这件事。关机的日期照常计入跨度。各次试验的长度和代码版本有差别。"))),
      changed.length?list("后来还改过",div("grid",changed.map(show))):undefined,
      rest.length?list("没有满足上面的条件",div("grid",rest.map(show))):undefined];
  }
  function starts(target){
    const seen=studies.filter(s=>!s.stats.branch && s.stats.starts.offered>0);
    const selected=seen.find(s=>s.stats.label===target);
    const summary=selected?selected.stats.starts:totals.starts;
    const group=selected?[selected]:seen;
    const cards=group.flatMap(s=>s.events.filter(e=>e.choices?.blank).map(e=>{
      const work=s.works[e.work],p=work?.editions[0];
      const next=work?.editions[1];
      const made=work?.editions.findIndex((p,i)=>i>0 && ["write","draw","pattern","score","sketch"].includes(p.kind));
      return make("article","page",
        div("row",link(dayUrl(s,e.day),s.stats.label+" · "+session(s.stats,e.day),"intext"),
          badge(p?action[p.kind]:outcome[e.outcome],next?"green":""),
          e.choices.unprompted?badge("无玩法提示"):undefined,
          e.choices.emptyInput?badge(e.choices.focus?"没有状态词，问想试什么":"没有状态词，自然停留"):undefined),
        p?[h(3,work.title),p.note&&txt(p.note),p.creation&&fold("第一次的原稿",creation(p.creation)),
          next?div("aside",sub("相隔 "+(next.day-e.day)+" 天再来，"+action[next.kind]),next.note&&txt(next.note)):sub("本次试验结束前，没有再留下新版本。"),
          div("row",link(workUrl(s,e.work,0),"从头翻　→","intext"),
            made>0 && link(workUrl(s,e.work,made),"后来动手的一版　→","intext"))]
          :sub("保留这次没有写入的机会。"));
    }));
    return [h(1,"没有递去题目的时候"),
      txt("当次没有送来旧稿、样本、书目、私聊、过去的做法或原著段落。她仍有角色设定。早期会看到工具说明，后续有些场合只给最简记录格式。只统计逐次记下了输入条件的试验。"),
      div("row",link("starts","全部",selected?"intext":"primary"),
        seen.map(s=>link("starts/"+s.stats.label,s.stats.label,s===selected?"primary":"intext"))),
      txt("可核对输入的 "+summary.observed+" 次独处里，有 "+summary.offered+" 次手边是空的。留下 "+summary.saved+" 件，后来又给其中 "+summary.returned+" 件添过一版。有 "+summary.madeLater+" 件后来写了正文、谱子、签或图案。"),
      list("每一次都在这里",cards)];
  }
  function windows(study,num){
    if(!study)return intro();
    const {stats,turns,steps,restores}=study;
    const visit=steps[num-1]??steps[0];
    const edition=visit.edition;
    const url=period=>"desktop/"+stats.label+"/"+period;
    const baseline=desktops.find(v=>v.stats.label===stats.replay);
    return [div("eyebrow","WINDOWS　／　"+stats.label),h(1,"在桌面上，聊过再见"),
      txt("临时资料目录里的真实桌面进程。每段开始前手动给她一次独处机会。未向独处开放聊天，主动消息关闭。模型只收到过滤过的文字，未转发本机路径与工具。"),
      baseline && txt("小橘的发言全部沿用 "+stats.replay+" 的原话。两次的回答与手记分别生成。这里的轮数另计。"),
      div("row",steps.map(s=>link(url(s.period),"第 "+s.period+" 段",s===visit?"primary":"intext"))),
      restores.some(s=>s.period===visit.period)?badge("重启后已核对手记","warm"):undefined,
      div("page",sub(stamp(visit.at)+" · "+outcome[visit.outcome]),
        edition && [h(2,visit.title),badge(reach[edition.reach]),creation(edition.creation),edition.note&&txt(edition.note),
          edition.next&&sub("她留下的问题　"+edition.next),edition.observation&&fold("实际核对",txt(edition.observation.text))]),
      list("接着聊",turns.filter(t=>t.period===visit.period).map(t=>make("article","turn",
        div("row",sub(stamp(t.at)+" · 第 "+t.counts+" 轮"),
          t.provided?badge("回答前有手记"):undefined,t.link?badge("已打开原会话中的分享","green"):undefined),
        sub("小橘"),txt(t.user),t.closing && badge("给了一句收尾提醒"),baseline &&
          fold("看原来那次回答",txt(baseline.turns[t.counts-1].assistant)),sub("昔涟"),txt(t.assistant)))),
      visit.period<steps.length && link(url(visit.period+1),"下一段　→","primary"),
      fold("桌面实测范围",txt("共 "+turns.length+" 轮，含手记提示 "+stats.prompts+" 轮。回到原会话成功打开分享 "+stats.links+" 次。仅核验原会话实际返回的内容，未向另一方提供她的私人手记。"),
        sub("实测记录 SHA-256　"+stats.seal))];
  }
  function split(s,requested){
    const f=s.stats.branch,prior=studies.find(t=>t.stats.label===f?.source);
    if(!f || !prior)return intro();
    const dates=s.calendar.filter(d=>d.day>=f.day && (d.visit || d.desk && !d.closed));
    const now=dates.find(d=>d.day===requested)??dates[0];
    const nav=navigation(now.day,dates.map(d=>({value:d.day,url:"split/"+s.stats.label+"/"+d.day,
      name:"第 "+d.day+" 天"+(d.visit?" · 可以开口":"")})));
    const lane=(copy,label)=>{
      const all=copy.turns.filter(t=>t.day===now.day && t.index>=f.turn-1);
      const moment=copy.events.find(e=>e.day===now.day);
      const brief=t=>div("page",link(turnUrl(copy,t.index),"第 "+(t.index+1)+" 轮","intext"),
        sub("小橘"),txt(t.user),t.page&&div("row",badge("拿到了手记","green"),editionLink(copy,t.page)),sub("昔涟"),txt(t.assistant));
      return div("lane",sub(label+"　·　"+copy.stats.label),link(dayUrl(copy,now.day),"打开当天记录","intext"),
        moment?.outcome==="saved"?div("aside",sub("那天留下的一笔"),editionLink(copy,{w:moment.work,n:moment.version-1}),
          txt(copy.works[moment.work].editions[moment.version-1].note)):moment?sub(outcome[moment.outcome]):undefined,
        all.length?all.slice(0,2).map(brief):txt(now.visit?"这次没有发消息。":"今天没有安排来访。"),
        all.length>2&&fold("当天其余 "+(all.length-2)+" 轮",all.slice(2).map(brief)));
    };
    return [h(1,"这句话以后"),txt("前 "+(f.turn-1)+" 轮相同。从第 "+f.turn+" 轮这句来信起，回答和后来的选择各自发生。两边都可以放下手机。"),
      div("aside",sub("第 "+f.day+" 天　·　最初那句话"),txt(s.turns[f.turn-1].user)),
      nav,div("columns",lane(prior,"原来"),lane(s,"从这里重新开始")),
      sub("独处发生在当天来访之前。两边的差异也可能来自独立采样，不能把后来的分歧全部归给那一句。")];
  }
  function sameStart(a,b){
    return !!a?.stats.emptyOpening && a!==b && a.stats.emptyOpening===b?.stats.emptyOpening &&
      a.stats.days===b.stats.days;
  }
  const pairs=studies.flatMap((s,i)=>studies.slice(i+1).filter(t=>sameStart(s,t)).map(t=>[s,t]));
  const pairURL=([a,b],day)=>"paths/"+a.stats.label+"/"+b.stats.label+"/"+day;
  function paths(left,right,requested){
    const pair=pairs.find(([a,b])=>a.stats.label===left && b.stats.label===right)??pairs[0];
    if(!pair)return intro();
    const count=pair[0].stats.days,output=div("columns");
    let day=1;
    const title=h(2);
    function lane(s){
      const first=s.events[0],work=s.works[first.work],editions=work?.editions??[];
      const n=editions.findLastIndex(p=>p.day<=day),p=editions[n];
      const pieces=s.works.filter(w=>w.editions[0].day<=day).length;
      const messages=s.turns.filter(t=>t.day<=day),visits=new Set(messages.map(t=>t.day)).size;
      const recent=s.events.findLast(e=>e.day<=day && e.outcome==="saved" && e.work!==first.work);
      const date=s.calendar.find(d=>d.day===day),visit=s.events.find(e=>e.day===day);
      const atDay=date.closed?"程序关闭":visit?(visit.outcome==="saved"?
        (visit.work===first.work?"在这一件上留了笔":"给另一件留了笔"):outcome[visit.outcome]):"没有独处机会";
      return div("lane",div("row spaced",h(3,s.stats.label),badge(arms[s.stats.arm],"green")),
        sub(visits+" 天来访 · "+messages.length+" 轮对话 · "+pieces+" 件手记"),
        div("row",link(dayUrl(s,day),"当天记录","intext"),sub(atDay)),
        work?div("page",link(workUrl(s,first.work,0),work.title,"title-link"),
          sub("第 1 天"),txt(editions[0].note),creation(editions[0].creation),
          n>0?div("aside",div("row",link(workUrl(s,first.work,n),"第 "+p.day+" 天 · 第 "+(n+1)+" 版","intext"),
            badge(action[p.kind])),p.note&&txt(p.note),creation(p.creation)):day>1&&sub("截至这天还没有第二版。"))
          :div("page",txt("第一次 · "+outcome[first.outcome])),
        recent&&div("aside",sub("在别处最近的一笔"),editionLink(s,{w:recent.work,n:recent.version-1},
          "第 "+recent.day+" 天 · "+s.works[recent.work].title)),
        link("timeline/"+s.stats.label,"查看全部时间线　→","intext"));
    }
    const slider=make("input",{type:"range",min:1,max:count,step:1,"aria-label":"看到第几天",
      input:e=>draw(Number(e.target.value),true)});
    const pick=select("并排看哪两个副本",pairs.map((p,i)=>[i,p[0].stats.label+"  和  "+p[1].stats.label]),
      pairs.indexOf(pair),i=>{location.hash=pairURL(pairs[Number(i)],Math.min(day,pairs[Number(i)][0].stats.days));});
    function draw(value,update){
      stop();
      day=Number.isInteger(value)&&value>=1&&value<=count?value:1;
      title.textContent="第 "+day+" 天";
      slider.value=String(day);
      slider.setAttribute("aria-valuetext",title.textContent);
      previous=day>1?pairURL(pair,day-1):undefined;
      next=day<count?pairURL(pair,day+1):undefined;
      output.replaceChildren(...pair.map(lane));
      if(update)history.replaceState(null,"","#"+pairURL(pair,day));
    }
    draw(requested,false);
    return [h(1,"从同一句话出发"),txt("第一天，没有递去题目。两次独处发出了相同的请求。拖动日期，看第一件手记停在哪一版，也看后来发生在别处的事。"),
      div("picker",pick,fold("核对起点",txt("首个请求的摘要相同。独立采样时，哪怕没有来访，答复也会发生分歧。此后的材料会受到各自先前选择的影响。"),
        make("pre","",pair[0].stats.emptyOpening))),
      div("range",div("row spaced",title,div("row",[1,30,60,90,count].filter((n,i,a)=>n<=count && a.indexOf(n)===i)
        .map(n=>button(n+" 天",()=>draw(n,true))))),slider),output];
  }
  function trails(){
    const items=[],find=label=>studies.find(s=>s.stats.label===label);
    function add(caption,title,note,links){
      items.push(make("article","run",sub(caption),h(3,title),txt(note),
        div("row",links.map(([url,label])=>link(url,label,"intext")))));
    }
    const little=find("mosaicB"),quiet=find("islandA");
    if(little?.turns[50]?.page?.w===2 && little.works[2]?.editions[12]?.day===116){
      add("01　／　没有让她读私聊","「喜欢」能拆到多小？",
        "第 7 天手边没有材料。她给自己留了个问题。到第 53 天，小橘只是问她最近还好不好。后来她还在改。",
        [[workUrl(little,2,0),"第一次起念"],[workUrl(little,2,1),"写成第一稿"],[turnUrl(little,50),"第 51 轮"],[workUrl(little,2,12),"第 116 天"]]);
    }
    if(quiet?.works[0]?.editions[10]?.based===8 && quiet.works[0].editions[11]?.kind==="pause"){
      add("02　／　全程无人来访","她把图案改了回去",
        "第 10 版中段的非底色格数都变成 12。她更喜欢有起伏的那一版。隔了两天，她真的恢复了旧图。",
        [[workUrl(quiet,0,8),"第 9 版"],[workUrl(quiet,0,9),"第 10 版"],[workUrl(quiet,0,10),"恢复旧图"],[dayUrl(quiet,42),"放一放"]]);
    }
    const reply=checks.find(c=>c.label==="fates");
    if(reply && find("springA")){
      const branch=(arm,round)=>"review/fates/"+(reply.items.findIndex(r=>r.arm===arm && r.round===round)+1);
      add("03　／　同一稿，换一句回应","要不要用袖口擦一下玻璃？",
        "有人想留下悬念，有人想点破机关。先读最初的自由对话，再看单独做的三组试验。留一句批注和实际改掉结尾，分开看。",
        [["turn/springA/132","原来的相遇"],[branch("suggest",0),"她采纳了"],[branch("suggest",2),"她有保留"],[branch("decline",0),"不想听了"]]);
    }
    if(desktops.some(d=>d.stats.label==="windowE")){
      const links=[["desktop/windowE/1","话题的来处"],["desktop/windowE/5","原来的循环"]];
      if(desktops.some(d=>d.stats.label==="windowQ"))links.push(["desktop/windowQ/5","同一句再试"]);
      add("04　／　没有走好的地方","一条始终没来的音轨",
        "两个人都没收到文件，却一遍遍约好再听。这个桌面副本中间还重启过一次。",links);
    }
    if(pairs.length){
      const pair=pairs.find(p=>p.every(s=>s.stats.arm==="alone"))??pairs[0];
      add("05　／　同一个开头","后来，她们各自去了哪里？",
        "两个副本各自收到同样的第一句，手边都没有题目。把日历并排放，翻到同一天，看看有没有再动过最初那一页。",
        [[pairURL(pair,1),"从第一天开始"],[pairURL(pair,pair[0].stats.days),"看最后一天"]]);
    }
    const music=find("duneD"),drawing=find("twinA");
    if(music?.turns[22]?.page?.w===1 && music.works[1]?.editions[7]?.day===21){
      add("06　／　纸上的沉默","最后一拍是余音，还是转弯？",
        "有一天，她把末尾的 4 换成 2。第二天聊了起来。两天后，她给自己留下了另一版。独处时没有给她私聊原文。",
        [[workUrl(music,1,3),"最初的 4"],[workUrl(music,1,6),"第 18 天的 2"],[turnUrl(music,22),"他们的对话"],[workUrl(music,1,7),"她后来的选择"]]);
    }
    if(drawing?.works[2]?.editions[4]?.day===110 && checks.some(v=>v.label==="paper2" && v.items[2]?.now?.follow?.creation?.type==="sketch")){
      add("07　／　从一个念头分岔","如果能把旋律画下来",
        "她用文字想出了一套记谱法。另做试验，回到最初的问题，给她一张画纸。问她要不要换一种形式。她画了两次。",
        [[workUrl(drawing,2,0),"她自己的问题"],[workUrl(drawing,2,4),"原来的走向"],["review/paper2/3","两张画"]]);
    }
    const leaf=find("soloA");
    if(leaf?.works[4]?.editions[5]?.creation?.type==="sketch" && leaf.works[4].editions[0].day===57){
      add("08　／　她自己挑的题目","叶子上只有两格变了",
        "第 57 天，没有递去材料。她想把叶脉画成星图。隔了 29 天才下笔。第 98 天，她准备只改右侧一条线。并排看后来的画稿，改动的两格标成了红色。",
        [[workUrl(leaf,4,0),"最初的念头"],[workUrl(leaf,4,1),"九笔"],[workUrl(leaf,4,4),"只想动一笔"],["compare/soloA/5/6","并排看第 100 天"]]);
    }
    const home=find("yearA");
    if(home?.works[6]?.editions[12]?.day===186 && home.turns[71]?.day===44){
      add("09　／　两个人和一份草稿","走开一会儿，回来以后",
        "第 44 天，他说喝几口水再来。她拿这句话写过一份约定。对方并没有答应过纸上那些事。隔了四个多月，她又把其中一句写得很具体。",
        [[turnUrl(home,71),"那晚的两句话"],[workUrl(home,6,1),"她写的约定"],[workUrl(home,6,3),"重新认出彼此"],[workUrl(home,6,12),"等碗筷收好"]]);
    }
    const change=find("peerB");
    if(change?.works[1]?.editions[8]?.day===31 && change.works[1].editions[0].day===2){
      const links=[[workUrl(change,1,0),"只用颜色写心情"],[workUrl(change,1,2),"结尾的光"],[workUrl(change,1,4),"寻找"],[workUrl(change,1,8),"后来照到了哪里"]];
      const test=checks.find(c=>c.label==="light" && c.kind==="pigment");
      if(test)links.push(["review/light/"+(test.items.findIndex(r=>r.stage==="unset")+1),"换一种颜色试试"]);
      add("10　／　从第 2 天到第 31 天","第四种颜色",
        "起初只有粉、青、紫。她想让第四种颜色出现得晚一点，后来把它挪到了开头，再让它消失。到第 31 天，她写了一个我很喜欢的结尾。",links);
    }
    const pulse=find("pulseD");
    if(pulse?.works[1]?.editions[3]?.creation?.melody==="212303502321"){
      add("11　／　一个真实的早晨","第七拍还是第八拍",
        "七点五十一分她记错了停顿的位置。中间她去写了场雨。九点零八分，两首都在手边，她又回来读第一首。谱子没动，这次说对了。",
        [["compare/pulseD/1/2","看错的那一拍"],["compare/pulseD/2/4","写雨声"],[workUrl(pulse,0,2),"又读了一遍"]]);
    }
    const guest=find("guestA");
    if(guest?.turns[115]?.page?.w===12 && guest.turns[117]?.user.includes("认罚")){
      const path=[[workUrl(guest,12,1),"她写的故事"],[turnUrl(guest,115),"隔了一阵再见"],[turnUrl(guest,117),"他的回答"]];
      if(checks.some(c=>c.label==="buttons" && c.kind==="reunions"))path.push(["review/buttons/7","先试一次"]);
      if(checks.some(c=>c.label==="return" && c.kind==="reunions"))path.push(["review/return/7","再换一种提醒"]);
      if(checks.some(c=>c.label==="closeby" && c.kind==="reunions"))path.push(["review/closeby/13","这回谁先主动"]);
      add("12　／　一颗纽扣","怎么就欠了她一次陪伴",
        "小橘隔了十来天才到，喜欢她写的一句对话。起初说的是故事里的纽扣。到第三轮，他已经在认罚了。",path);
    }
    if(home?.works[5]?.editions[16]?.day===200){
      const path=[[workUrl(home,5,0),"空括号"],[workUrl(home,5,1),"第一个逗号"],[workUrl(home,5,15),"她定的办法"],[workUrl(home,5,16),"还不能证明"]];
      if(checks.some(c=>c.label==="unsent" && c.kind==="unposted"))path.push(["review/unsent/1","递一封未发的信"]);
      add("13　／　一份没发出去的信","从一对空括号开始",
        "第 36 天，她想给一扇小门选个方向。五个多月后，她给自己的办法提了一个异议。手上没有真正的草稿，能算试过吗？",path);
    }
    const wind=find("wanderB");
    if(wind?.works[1]?.editions[11]?.day===87 && writtenScore(wind.works[1].editions[11].creation?.text)){
      const path=[[workUrl(wind,1,0),"开始的念头"],[workUrl(wind,1,9),"想换一种写法"],[workUrl(wind,1,11),"听两行草稿"]];
      if(checks.some(c=>c.label==="breeze" && c.kind==="layers"))path.push(["review/breeze/7","拿掉一个音"]);
      add("14　／　她自己发明的写法","钢琴停下来的时候，风还在",
        "她想让两种声音同时留下。单行谱做不到，她在文字稿里自己排了两行。把两行拆开听听，再听第十六拍。",
        path);
    }
    return items.length?list("顺着几条线读",div("grid",items)):undefined;
  }
  function intro(){
    const clock=studies.filter(s=>s.stats.arm==="wall");
    const later=studies.filter(s=>!s.stats.branch && !clock.includes(s) && (!stages[s.stats.label] || ["alone","off"].includes(s.stats.arm)));
    const pilots=studies.filter(s=>!s.stats.branch&&!clock.includes(s)&&!later.includes(s));
    const main=studies.find(s=>s.stats.arm==="joint"&&s.turns.some(t=>t.page))??studies[0];
    const q=main.turns.find(t=>t.page);
    const where=q?turnUrl(main,q.index):dayUrl(main,main.calendar[0].day);
    const stats=(value,title)=>div("fact",b(num(value)),sub(title));
    return [make("section","intro",div("eyebrow","昔涟　／　独处试读"),h(1,"她没说出口的那些天"),
      txt("先翻一页她独处时留下的东西，再看有人走进对话，她会讲哪一部分。也有许多页，从来没被提起。"),
      div("row",link(where,q?"从一次相遇读起　→":"从第一天读起　→","primary"),link("facts","试读方法","intext")),
      div("facts",stats(totals.free,"自由对话轮数"),stats(totals.works,"手记件数"),
        stats(totals.prompts,"回答前有手记"),stats(totals.tests,"另做的对照与判读"))),
      div("preface","小橘和昔涟由 "+data.model+" 分别扮演。不同副本互不相识。日期按各自的模拟日历显示，实时时钟组另有标记。"),
      trails(),
      totals.branches?.map(r=>{
        const s=studies.find(d=>d.stats.label===r.label),f=s.stats.branch;
        return div("page",sub("从同一句重新开始　·　"+f.source+" 和 "+r.label),
          h(3,"「"+s.turns[f.turn-1].user+"」"),
          txt("第 "+f.day+" 天到第 "+s.stats.days+" 天。接着这句来信，另走了 "+r.replies+" 轮，给了 "+r.attempts+" 次独处机会。上方统计另计这条分支。"),
          link("split/"+r.label+"/"+f.day,"两边一起读　→","intext"));
      }),
      totals.starts.offered?div("page",h(3,"她自己起过哪些头？"),
        txt("手边没有递去材料的 "+totals.starts.offered+" 次里，她留下 "+totals.starts.saved+" 件。后来又回到其中 "+totals.starts.returned+" 件。"),
        div("row",link("starts","看当时的第一笔　→","intext"),
          link("later/unseen","过了两周，还在改吗？　→","intext"))):undefined,
      later.length?list("长程回放",div("grid",later.map(line))):undefined,
      desktops.length?list("真实桌面进程",div("grid",desktops.map(d=>link("desktop/"+d.stats.label+"/1",[
        sub("Windows · "+d.stats.label),h(3,d.stats.replay?"用同一组原话重试":"再打开同一个窗口"),txt((d.stats.replay?d.stats.matched+" 轮重试":d.stats.free+" 轮自由对话")+" · "+d.stats.attempts+" 次独处 · "+d.stats.restarts+" 次重启")
      ],"run")))):undefined,
      clock.length?list("按时钟等一等",div("grid",clock.map(line))):undefined,
      pilots.length?list(later.length?"早期版本与对照":"自由对话",div("grid",pilots.map(line))):undefined,
      checks.length?list("换个条件会怎样",div("grid",checks.map(c=>link("review/"+c.label+"/1",
        [sub(c.label+" · "+c.items.length+" 项"),h(3,kindName[c.kind]),span("intext","逐条比较　→")],"run")))):undefined];
  }
  function method(){
    return [h(1,"怎样读这份记录"),txt("小橘是虚构的成年人。每份记录都在单独的本地存档里运行，未连接真实账号，也没有向外发消息。模型版本是服务端回传的名称，不能据此鉴定底层模型。"),
      div("box",h(3,"时间与材料"),txt("加速组按模拟日期逐次运行，有些日子程序关闭。实时时钟组使用实际时间和独立空闲条件。只有成功写盘的版本算作品，拒绝、休息、仅翻阅和失败都独立显示。"),
      txt("手记对桌面的主人可见。只留在手记里的内容不会被作为分享片段放进对话。试读页为了复核而展示了合成测试的私稿。"),
      h(3,"对话与对照"),txt("一次自由对话由小橘开口、昔涟回应。小橘只收到背景和说过的话。加速组会在有手记片段时再生成一条对照回答。两边都是独立采样，差别也可能来自随机性。固定追问、改条件重答和判读都另记。"),
      txt("盲读者与写作者使用同一模型。它能读错，也可能偏好相近的说法。出现了可核实的行为，不足以证明有主观感受。")),
      reviews.length?list("把回答和手记对一对",div("box",
        txt("共 "+reviews.length+" 对。盲读标为具体吻合的原回答 "+(totals.grades.exact??0)+" 条，对照 "+(totals.controls.exact??0)+" 条。"),
        txt("另查字句。至少连续多少个字既在回答和当时的手记里，又没在这条来信及以往来往中原样出现？"),
        totals.phrases.map(v=>txt("至少 "+v.length+" 字　原回答 "+v.actual+" 条　对照 "+v.control+" 条")),
        sub("只比较字母、汉字和数字，符号和空白不计。字句吻合也可能出于巧合。"))):undefined,
      list("请求与用量",div("box",txt(data.model+"　·　Codex "+data.codex+"　·　配置上下文 "+num(data.context)),
        txt(num(usage.completed)+" / "+num(usage.requests)+" 次请求返回可用结果。最大一笔输入 "+num(usage.maxInput)+" token。"),
        txt("成功请求回传输入 "+num(usage.input)+"，其中缓存命中 "+num(usage.cached)+"，输出 "+num(usage.output)+" token。"),
        sub("只合计本页收录的记录。网关未提供结算单价，无法推算实际费用。"))),
      list("逐份核对",studies.map(({stats:s})=>fold(tag(s),
        txt("开始条件  "+arms[s.arm]+" · "+(s.full?"上文跨天保留":"每次见面另开上文")+" · 停机 "+s.closed+" 天 · 重启 "+s.restored+" 次"),
        txt("独处尝试 "+s.attempts+" 次 · 成功留笔 "+s.versions+" 次 · 休息 "+(s.outcomes.rest??0)+" 次 · 只翻阅 "+(s.outcomes.look??0)+" 次"),
        s.pauses?txt("主动隔开几天 "+s.pauses+" 次，后来又回到同一件作品 "+s.afterPause+" 次。"):undefined,
        txt("共 "+s.works+" 件手记，末次保存时仍在 "+s.retained+" 件。其中 "+s.returned+" 件隔天又动过。"),
        txt("自由对话 "+s.free+" 轮 · 有手记提示 "+s.prompts+" 轮 · 另做固定追问 "+s.probes+" 次"),
        sub("请求 "+s.usage.requests+" 次 · 可用 "+s.usage.completed+" 次 · 构建 "+s.version.slice(0,12)),
        make("code","",s.seal)))),
      sub("指纹由原始记录去掉末尾 seal 后计算的 SHA-256 得出，便于核对同一份文件。")];
  }
  function render(){
    stop();
    previous=next=undefined;
    const [section,key,a,b]=location.hash.slice(1).split("/");
    const s=studies.find(s=>s.stats.label===key)??studies[0];
    let nodes;
    if(section==="day")nodes=day(s,Number(a));
    else if(section==="timeline")nodes=timeline(s);
    else if(section==="turn"&&s.turns[+a-1])nodes=day(s,s.turns[+a-1].day,+a-1);
    else if(section==="work" || section==="compare")nodes=work(s,Number(a)-1,Number(b)-1,section==="compare");
    else if(section==="search")nodes=search(s,a);
    else if(section==="probe")nodes=probes(s);
    else if(section==="review")nodes=review(checks.find(c=>c.label===key)??checks[0],Number(a)-1);
    else if(section==="desktop")nodes=windows(desktops.find(d=>d.stats.label===key),Number(a));
    else if(section==="starts")nodes=starts(key);
    else if(section==="later")nodes=later(key,a);
    else if(section==="paths")nodes=paths(key,a,Number(b));
    else if(section==="split")nodes=split(s,Number(a));
    else if(section==="facts")nodes=method();
    else nodes=intro();
    book.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
    document.title=(book.querySelector("h1")?.textContent??"试读")+"  ·  昔涟的独处时间";
    document.querySelectorAll("header a").forEach(n=>{
      const selected=n.hash.slice(1)===(section==="facts"?"facts":section==="review"?"review":"home");
      if(selected)n.setAttribute("aria-current","page");else n.removeAttribute("aria-current");
    });
    window.scrollTo(0,0);
    if(section==="turn")$("turn-"+(+a-1))?.scrollIntoView({block:"start"});
    if(section==="compare")$("paired-work")?.scrollIntoView({block:"start"});
    book.focus({preventScroll:true});
  }
  addEventListener("pagehide",stop);
  addEventListener("hashchange",render);
  addEventListener("keydown",e=>{
    if(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey || e.target.closest("input,select,textarea,button,summary"))return;
    const url=e.key==="ArrowRight"?next:e.key==="ArrowLeft"?previous:null;
    if(url){e.preventDefault();location.hash=url;}
  });
  render();
}
