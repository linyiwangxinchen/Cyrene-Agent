import {
  describeExperience, experienceAnchors, habitual, overlap, preference, revisionQuestion,
} from "../../memory/experience-frame";
import {
  adjacent, alreadyShared, dayNumber, hardStop, HOUR, ordinaryLine, problemSolving, quiet,
  recentExchanges, shortPause, withdrawMemory, type SharedTurn,
} from "./shared";

/** This projection is scoped to a single call. A node is a verifiable user
 * statement, never a model answer, summary or inferred graph fact. */
interface Moment {
  order: number;
  turn: SharedTurn;
  line: string;
  terms: Set<string>;
  names: Set<string>;
  frame: ReturnType<typeof describeExperience>;
}
type Link = { target: Moment; weight: number; name?: string };
const asksPast = /还记得|记不记得|记不清|你记得|想得起|来着|以前|那时|当时|上次|之前|说过|提过|那(?:只|个|把|盆|件|条|台|本|家|辆|张|块|棵|串|盒|款)|一开始|后来|最后|最早|先前|现在还|过得怎样|怎么了|常用|平时|经常|通常|一般(?:都|会)|习惯/u;
const asksStory = /叫(?:什|啥)|改名|取名|后来|结果|怎么(?:样|了)|进展|来着|原因|从哪|哪(?:个|儿|里|家)|谁|什么|为什么|变过|变化|现在|一开始|最早|之前|以前|过得|最初|最后|做过|送的|怎么样|修好|还在|还好|去哪/u;
const asksOther = /(?:你|他|她|朋友|室友|家人|同事|同学|对象|爸|妈)(?:自己)?(?:平时|最近|以前|一般|向来|通常|现在|到底|更|最|会)?(?:喜欢|会选|选哪|爱[吃喝听看]|想[吃喝听看]|偏爱|习惯)|你.{0,6}(?:投|推荐|选了)|你说过|你当时说|你会选|你自己/u;
const asksDate = /昨天|前天|上周|上个月|上星期|[0-9一二三四五六七八九十]+(?:天前|月\d+日|月\d+号|号|年前)|(?:周|星期)[一二三四五六日天]/u;
const asksHabit = /(?:我|咱)(?:平时|以前|一般|通常|经常|最|更|最近|现在|后来|是不是|到底|一直|原来|有多|都|还|偏|的|比较|过去){0,4}(?:爱|喝|吃|点|喜欢|选|偏好|常|倾向|习惯)|(?:我的|我平时的|我现在的)(?:喜好|口味|爱好|偏好)/u;
const subjectChange = /(?:新话题|换个话题|另外一件|另一个|至于|再说个|另说|说别的|不聊|翻篇)/u;
const ellipsis = /^(?:它|那件事|那个|这个|这个嘛|它们|这事|那事|最近它|后来它|刚才那个|结果它|原来它|最后它|后面它|刚才说的|就是它|对了它|没想到它|现在它|我说的是|我指的是|我说错了|其实是|不对[,，]|更正一下|还是改成|后来改成|刚修好|修好(?:了|啦)|拿回来[了啦])/u;
const blocked = /(?:别|不要|不想|不用|不许|不准)(?:再|以后|和我|跟我|主动|继续|和你|跟你){0,2}(?:提|说|聊|谈|问|打听|记住|提醒|管)|当我没说|这件事算了|说着玩|那是玩笑|翻篇/u;
const question = /[?？]|[吗呢嘛]$|是不是|还记得|你猜|有没有|说过什么|哪一[个种]|还是.+好$/u;
const names = /(?:起名叫?|取名叫?|名字(?:叫|是)|我管.{1,14}?叫|叫做|叫作|昵称是|简称|外号是|就叫|店名是|名叫|叫)([\p{Script=Han}A-Za-z0-9·_-]{2,12}?)(?=了?$|[啊呀啦。，、,！!～~；; ]|的(?:店|地方|书|猫|狗|人)|[了呀呢][。！!])/gu;
const generic = new Set(("修好 进展 故事 一件 一件事 好了 原因 喝茶 喝水 我不 我想 想到 突然 之后 工作 生活 世界 地方 计划 礼物 日子 上回 感觉 点点 来了 朋友 同事 颜色 拿回 看到 时间 刚好 关于 我家 那家 反而 老师 同学 别人 一只 那只 情况 一台 还在 会不会 怎么样 怎样 那本 那把 那种 那件 那位 可能 你说 你看 想问 好像 正常 看过 之类 问题 发现 好看 姓名 变化 一样 办法 也是 第二 出来 想看 记不清 随便 听到 不想 回来 比较 只要 都是 带回 两个 有没有 帮忙 的话 手里 大家 不会 一次 今年 去年 日常 一条 那盆 你还 说话").split(" "));

function anchors(line:string) {
  return new Set([...experienceAnchors(line)].filter(term=>!generic.has(term)));
}

function activitySlot(text:string) {
  if (/喝|饮料|饮品|口渴/u.test(text)) return "drink";
  if (/吃|早餐|早饭|午饭|晚饭|点心|食物/u.test(text)) return "eat";
  if (/通勤|上班怎么|怎么去上班/u.test(text)) return "commute";
  if (/颜色|配色/u.test(text)) return "color";
  return "";
}

function named(line:string) {
  return new Set([...line.matchAll(names)].map(m=>m[1].toLowerCase()).filter(n=>!generic.has(n)));
}

function moments(turns:readonly SharedTurn[], conversation:string, wantHabit:boolean) {
  const live:Moment[]=[];
  const withdrawn = new Set<string>();
  const retired = new Map<string,number>();
  const retire = (word:string, at:number) => {
    withdrawn.add(word);
    retired.set(word, Math.max(retired.get(word) ?? -1, at));
  };
  let barrier = false;
  for (let order=turns.length-1;order>=0;order--) {
    const turn=turns[order];
    const local=turn.conversation===conversation;
    if (withdrawMemory.test(turn.user) || blocked.test(turn.user)) {
      const terms=anchors(turn.user);
      const target=turns[order-1];
      // "忘掉刚才那件事" can close the preceding thread, even if
      // the speaker does not repeat a subject. Never follow a gap.
      if (local && target && adjacent(target,turn,2*HOUR) && (!terms.size || /刚才|上句|这件|那个|这事|当我没说/u.test(turn.user)))
        for (const word of anchors(target.user)) terms.add(word);
      if (local && (!terms.size || /全都|所有|全部/u.test(turn.user))) barrier=true;
      for(const word of terms) retire(word,order);
      continue;
    }
    if (barrier) break;
    const line=ordinaryLine(turn.user,160);
    if (!line || question.test(line) || problemSolving.test(line) || hardStop.test(line) || quiet.test(line)
        || shortPause.test(line) || subjectChange.test(line) || /你(?:很|最|也|一直)?喜欢|你说(?:你|我)|你的(?:偏好|爱好)|开个玩笑|故事里|编的|纯属虚构/u.test(line)) continue;
    const frame=describeExperience(line);
    if (frame.indirect || frame.speculative) continue;
    // Even after the recipient opted in, an implicit pronoun or an
    // identifiable event stays in its own private conversation.
    if (!local && !(wantHabit && /^我/u.test(line) && frame.ordinary && preference.test(line))) continue;
    const terms=anchors(line);
    const labels=named(line);
    for(const word of labels) terms.add(word);
    const closed = overlap(terms,withdrawn);
    if (closed.length) {
      const until = Math.max(...closed.map(word=>retired.get(word)!));
      for(const word of labels) retire(word,until);
      continue;
    }
    if (terms.size || ellipsis.test(line)) live.push({order,line,turn,terms,names:labels,frame});
  }
  // A disallowed subject can have been renamed before the withdrawal.
  // Propagate only through explicit names, with the original time boundary.
  const allowed = live.reverse().filter(m=>{
    const cutoff=Math.max(-1,...[...m.terms].map(word=>retired.get(word) ?? -1));
    if (m.order>=cutoff) return true;
    for(const label of m.names) retire(label,cutoff);
    return false;
  });
  return allowed;
}

function render(chosen:Moment[], timeZone:string|undefined, intent:"habit"|"story"|"passing", conversation:string) {
  const distinct = [...new Set(chosen)].sort((a,b)=>a.order-b.order);
  const days = new Set(distinct.map(m=>dayNumber(m.turn.at,timeZone)));
  const dated = distinct.map(m=>{
    const date=new Date(dayNumber(m.turn.at,timeZone)*86400000).toISOString().slice(0,10);
    const limit = m.frame.note || (m.frame.ordinary ? "当时说的习惯" : "");
    return { 提到的日期:date, 对方说:m.turn.user.trim(), ...(m.turn.conversation!==conversation && {范围:"同一人的另一段私聊"}),
      ...(limit && {当时的范围:limit}) };
  });
  return [
    "【由这句话想起的片段】",
    "这是对方先前提过的事。只用能接上眼下话题的部分，日期是说这句话的日子。保留谁做的、有没有做成、改了什么。联系拿不准时留空，不编原因或结局。",
    intent==="habit"
      ? (days.size>1 ? "这些话分属不同日子。" : "只是同一天提过。")+"分清一贯习惯、后来改口和临时破例。只有一次的经历不能说明一直如此。"
      : intent==="passing" ? "心里知道就好。若这点巧合确实想说，顺带一句就够了。"
        : "只按原话能串起来的部分回答，省去复盘过程。打算做、有人建议做、已经做了要分清。",
    ...dated.map(m=>JSON.stringify(m)),
  ].join("\n");
}

function habitMoments(events:Moment[], query:string, topics:Set<string>, conversation:string) {
  const slot=activitySlot(query);
  const hits=events.filter(m=>{
    if (!/^我|^平时|^一般|^以前|^后来|^今天|^从|^最近|^现在|^通常|^那天|^其实|^以后/u.test(m.line)) return false;
    if (m.frame.planned || m.names.size || ![preference, habitual, /这次|破例|临时|改喝|改吃|改坐|改骑/u].some(p=>p.test(m.line))) return false;
    if (slot && activitySlot(m.line) && slot!==activitySlot(m.line)) return false;
    const same = overlap(m.terms,topics);
    return same.length>0 || Boolean(slot && activitySlot(m.line)===slot && m.turn.conversation===conversation
      && ![...topics].some(t=>t.length>=3 && !["饮料","咖啡","通勤","最爱","颜色","早餐"].includes(t)));
  });
  if (hits.length<2) return [];
  const enduring = hits.filter(m=>!m.frame.temporary);
  const latest = enduring.at(-1);
  if (!latest) return [];
  const first = revisionQuestion.test(query) ? enduring[0] : enduring.at(-2);
  const once = hits.slice().reverse().find(m=>m.frame.temporary && m.order>latest.order);
  const update = enduring.slice().reverse().find(m=>m.frame.revised);
  return [...new Set([first,update,latest,once].filter((m):m is Moment=>!!m))].slice(-4);
}

function connectedStory(events:Moment[], query:string, topics:Set<string>) {
  const index=new Map<string,Moment[]>();
  const labels=new Map<string,Moment[]>();
  for (const m of events) {
    for(const name of m.names) labels.set(name,[...(labels.get(name) ?? []),m]);
  }
  // Names can be split differently by ICU when next to verbs. An explicit
  // definition lets us recognise that exact surface form in later turns.
  for (const m of events) {
    for (const [name,defs] of labels) if (defs.length===1 && m.line.toLowerCase().includes(name)) m.terms.add(name);
    for (const word of m.terms) {
      if (!index.has(word)) index.set(word,[]);
      index.get(word)!.push(m);
    }
  }
  for (const name of labels.keys()) if (query.toLowerCase().includes(name)) topics.add(name);
  const edges=new Map<Moment,Link[]>();
  function link(a:Moment,b:Moment,weight:number,name?:string) {
    const outgoing=edges.get(a) ?? [];
    const existing=outgoing.find(e=>e.target===b);
    if (!existing) outgoing.push({target:b,weight,name});
    else if (weight>existing.weight) Object.assign(existing,{weight,name});
    edges.set(a,outgoing);
  }
  for (const [word,nodes] of index) {
    if (nodes.length>8 || nodes.length<2) continue;
    const definitions=labels.get(word);
    if (definitions && definitions.length>1) continue;
    for(const [i,a] of nodes.entries()) for(const b of nodes.slice(i+1)) {
      const alias=definitions?.length===1;
      const matching=overlap(a.terms,b.terms);
      if (!alias && matching.length<2 && !(nodes.length<=4 && (b.frame.revised || /修好|搞定|收到了|终于|后来|已经|结果|换了|还没|没去成|做完|取消|通过|拿回来|取回来|到了/u.test(b.line)))) continue;
      if (matching.some(t => (labels.get(t)?.length ?? 0)>1)) continue;
      if (!alias && a.names.size && b.names.size && !overlap(a.names,b.names).length) continue;
      const strength=alias ? 1 : matching.length>1 ? 0.8 : 0.54;
      link(a,b,strength,word);
      link(b,a,strength*0.85,word);
    }
  }
  for(let i=1;i<events.length;i++) {
    const a=events[i-1], b=events[i];
    if (b.order===a.order+1 && adjacent(a.turn,b.turn,HOUR) && ellipsis.test(b.line) && !b.names.size) {
      link(a,b,0.82);
      link(b,a,0.62);
    }
  }
  const candidates=events.flatMap(root=>{
    const matched=overlap(topics,root.terms);
    if(!matched.length || matched.some(term=>(labels.get(term)?.length ?? 0)>1)) return [];
    if(!matched.some(term=>(index.get(term)?.length ?? 0)<=8)) return [];
    const evidence=matched.reduce((sum,t)=>sum + (labels.has(t)?2:1)/Math.sqrt(index.get(t)!.length),0);
    return [{path:[root],score:evidence}];
  }).sort((a,b)=>b.score-a.score || b.path[0].order-a.path[0].order);
  if (!candidates.length) return [];
  const paths:typeof candidates=[];
  // Propagate from the most specific cues at most two edges. Every returned
  // endpoint must fit with the entire path under the context budget.
  let frontier=candidates.slice(0,12);
  for(let hop=0;hop<2;hop++) {
    const next:typeof frontier=[];
    for (const {path,score} of frontier) for(const edge of edges.get(path.at(-1)!) ?? []) {
      if(path.includes(edge.target)) continue;
      if(path.length>1 && (edge.target.order-path[1].order)*(path[1].order-path[0].order)<0) continue;
      const relevance=overlap(edge.target.terms,topics).length;
      const concrete = edge.target.frame.revised || /修好|搞定|收到了|终于|后来|已经|结果|通过|拿回来|取回来|没去成|取消|换了|到了/u.test(edge.target.line);
      const value=score*(0.45+0.35*edge.weight)+Math.min(1,relevance)*0.7+(concrete?0.6:0);
      next.push({path:[...path,edge.target],score:value});
    }
    frontier=next.sort((a,b)=>b.score-a.score).slice(0,16);
    paths.push(...frontier);
  }
  const sorted=paths.sort((a,b)=>b.score-a.score || b.path.length-a.path.length);
  const choice=sorted[0];
  if (!choice) return [];
  const conflicts=sorted.some(p=>p.score>=choice.score*0.94 && p.path.every(m=>!choice.path.includes(m))
    && p.path.some(m=>m.names.size) && choice.path.some(m=>m.names.size));
  if (conflicts) return [];
  return choice.path;
}

/** Nothing is added to the permanent profile. Rebuild from the current,
 * already verified view so revocation and source edits take effect immediately. */
export function associatedExperience(
  source:readonly SharedTurn[], text:string, conversation:string, now:number, timeZone?:string, spontaneous=false,
):string|undefined {
  const query=ordinaryLine(text,145);
  if (!query || problemSolving.test(query) || quiet.test(query) || hardStop.test(query)
      || shortPause.test(query) || asksOther.test(query) || asksDate.test(query) || subjectChange.test(query)) return;
  const habit=asksHabit.test(query) && (question.test(query) || asksPast.test(query) && asksStory.test(query));
  const story=asksPast.test(query) && (question.test(query) || asksStory.test(query));
  const incidental=spontaneous && !question.test(query) && /又|还是那|再次|这回|想起|重逢|这次|同款/u.test(query);
  if (!habit && !story && !incidental) return;
  const topics=anchors(query);
  if (!topics.size && !(habit && activitySlot(query))) return;
  const turns=recentExchanges(source,now);
  const events=moments(turns,conversation,habit);
  if (events.length<2) return;
  if (habit) {
    const relevant=habitMoments(events,query,topics,conversation);
    if (relevant.length>1) return render(relevant,timeZone,"habit",conversation);
    return;
  }
  const local=events.filter(m=>m.turn.conversation===conversation);
  if (story) {
    const path=connectedStory(local,query,topics);
    if (path.length>=2) return render(path,timeZone,"story",conversation);
    return;
  }
  // A passing allusion needs a specific cue, distance, and a reason to be
  // brought up. Recent replies are only used to suppress an echo.
  const replies=turns.filter(t=>t.conversation===conversation).slice(-8).map(t=>t.assistant);
  const related=local.filter(m=>now-m.turn.at>=24*HOUR && !m.frame.planned && !m.frame.temporary
    && !alreadyShared(m.line,replies) && overlap(m.terms,topics).length>=2);
  if (related.length===1 && related[0].line.length<=76) return render(related,timeZone,"passing",conversation);
}
