import type { SpeakingTurn } from "./conversation-evidence-core";
import { deferral, hardStop, problemSolving, quiet, shortPause } from "../relationship/continuity/shared";
import { asksAboutHerDay } from "../relationship/continuity/pursuits";
import { common, marks } from "../relationship/continuity/personal-material";

/** Space to speak later does not ask for a topic now or permanently reject it. */
export function letsHerWait(text:string){
  const later=/(等(?:到)?)?你(?:哪天|什么时候|自己|真的|又)?(?:想|愿意|肯)(?:说话|开口|说|讲|聊)(了|时|的时候|再(?=说|讲|聊|开口))/u.exec(text);
  if(!later || /(?:别|不想|不必|不用|无需)(?:再)?$/u.test(text.slice(0,later.index)))return false;
  const rest=text.slice(later.index+later[0].length);
  if(!later[1] && later[2]!=="再" && !/^[，,\s]*(?:我|就|你)?再/u.test(rest))return false;
  // Another, immediate request can follow a deferral of the first subject.
  return !/(?:现在|这会儿|那先|不如|换个|要不|眼下).{0,16}(?:说|讲|聊|听|什么|过得|怎么样|在忙)|(?:你最近|你今天|你自己|你呢|那你).{0,12}[？?]/u.test(rest);
}

// The speaker offering to listen is *not* asking the other person to listen.
export function offersListening(t:string) {
  return /听(?:一?会儿?|听|一下|点)?你(?:再|慢慢|自己)?(?:说话|聊聊|讲讲|说说|说几句)|我(?:今天|今晚|来|想|就)?负责听|这次我听你|我听你说|我听着.{0,5}你(?:说|讲)|你(?:来|再|慢慢)说(?:一会儿?|点什么)|你(?:讲|说)[，,]我听|(?:讲|说|聊|听|捡)(?:我|你|给我|点|些|几句|有趣的|有意思的|没用的|无聊的|好玩的){1,5}(?:闲话|小事|给我听)/u.test(t)
    && !/不想听|不听|不许(?:你)?(?:说|讲)|别(?:再)?[讲说]|听我说|我说你听|只想(?:抱|听你叫)|不必|不用你|别问|别管|听你说过|听你说的|你还记得|上次说|你说过|你刚才|教我|复述|你说了算|真相|经过|打听|闲话少说/u.test(t);
}
const solo=/只想|想抱|抱抱|陪着就|再说一遍|让我听你叫|晚安|就好|别说|亲亲|喜欢我吗|想你了|再来一次|我问你|记得|你说过|我们说好|怎么回事|刚才.{0,10}说过/u;
const inventedTime=/你(?:今天|最近|刚才|这几天|昨晚).{0,6}(?:过得|在忙|干了|做了|怎么样|好不好|有趣|有意思)|你(?:在|刚才在)?忙什么|你那边呢/u;
const promise=/我[会再来就还].{0,10}(?:说|讲|陪|待)|听我说|说(?:一?会儿?|点什么)|安静听|陪着你|慢慢说|聊给你听/u;
function echo(a:string,b:string) {
  const hits=common(marks(a.slice(0,270)),marks(b.slice(0,270)));
  const chars=new Set(hits.join(""));
  return chars.size>=2;
}

const pending=/等.{0,14}(?:了|来|后|时|就|再)|(?:到|来|好|完|醒|齐|忙|空)了?.{0,4}(?:再|才)|回头.{0,4}(?:再|就)|先.{0,8}(?:放|歇|搁|不动|不碰|不急|别动|睡|到这|留着)|暂时.{0,3}(?:不|先|别)|到时|先这样/u;
const handshake=/^(?:好|嗯|行|那就|就按|说定|成交|晚安|早呀|早安|先让|那先|就先|对呀|没错|收到|就这样)/u;
const handoff=/等你.{0,15}(?:传|交|发|给|准备|递|带|拿|寄|做|写|找|说)|(?:你|麻烦).{0,14}(?:传来|发来|发出|发过来|传过来|开始|带来|拿来)|轮到|现在就|开工|动手|说好的|我来啦|你来吧/u;
const keyChange=/[?？]|怎么办|想问|请|你能|给我|帮|告诉|听我|叫我|抱|不想|不等|想改|不行|别再|我不|不要|再说一遍|再来|重复|不过|可是|其实|换个|等等|怎么|为什么|然后呢|刚才|已经|终于|真的来了|可以了|发给|上传|到了[呀啦哦]|难过|难受|累了|担心|害怕|失落|烦|没心情|不舒服|生气|哭/u;
function sharedPairs(text:string,history:string){
  const line=text.replace(/[^\p{L}\p{N}]/gu,"").slice(0,130);
  const pairs=new Set<string>();
  for(let i=1;i<line.length;i++){
    const pair=line.slice(i-1,i+1);
    if(history.includes(pair))pairs.add(pair);
  }
  return pairs.size;
}

/** Both speakers have already agreed to wait. Leave ordinary farewells and new information alone. */
export function settledPause(turns:readonly SpeakingTurn[],u:string){
  if(turns.length<2 || u.length<9 || u.length>110 || !pending.test(u) || !handshake.test(u) ||
    keyChange.test(u) || handoff.test(u) || hardStop.test(u) || problemSolving.test(u))return "";
  const recent=turns.slice(-3);
  if(recent.some(t=>t.user.length>190 || t.assistant.length>270))return "";
  const before=recent.map(t=>t.user+"\n"+t.assistant).join("\n");
  if(recent.filter(t=>(pending.test(t.user) || pending.test(t.assistant)) && sharedPairs(u,t.user)>=2 &&
    sharedPairs(u,t.assistant)>=2).length<2 || sharedPairs(u,before)<5)return "";
  for(const part of u.split(/[\p{P}\n]+/u).map(v=>v.trim())){
    if(part.length>=5 && !pending.test(part) && sharedPairs(part,before)<2)return "";
  }
  return "【话说到这里】这件事两边已经说定，眼下在收尾。只留一句很短的回应，接住此刻的心情就停。省掉计划、条件、约定和比喻，不再重复要等什么、到时做什么，也不用找新话题或问问题。";
}

/** Advice on the *next contribution*, without carrying any data to another conversation. */
export function conversationRhythm(turns:readonly SpeakingTurn[],u:string,hasIdea:boolean) {
  if(quiet.test(u) || shortPause.test(u) || hardStop.test(u) || deferral.test(u) ||
    problemSolving.test(u) || u.length>170) return "";
  const last=turns.at(-1);
  // A teasing reversal of who is cooking, fixing or carrying something
  // should not give me a real meal or a physical action outside this chat.
  if(last && /(?:记得|可别|你也|你先|记着|等你|你可|别忘|你得|提醒你|可要|别只|给你).{0,19}(?:吃|喝|忙|拿|带|修|用|买|做|出门|回家|热|关|添|穿|装|上班)|(?:吃完|喝完|回家|到家|买好|做完).{0,7}(?:记得|别忘|别只|可别|一定|你也)/u.test(u)
    && turns.slice(-3).some(t=>/(?:我|先|刚|已经|正在|给自己|正准备|现在|还在|端上|手边).{0,20}(?:饭|面|汤|吃|喝|热|买|做|修|拿|带|上班|回家|煮|装)|(?:饭|面|汤|水|东西|盒饭|杯子).{0,9}(?:好了|来了|端上|到了|刚|凉|冷)/u.test(t.user))
    && (echo(u,last.user) || echo(u,last.assistant) || /吃完.{0,6}喝|等你做成|你也要吃/u.test(u))) {
    return "刚才那个现实里的动作或东西在他那边。他可能反过来关心我，或顺手把角色调换了。接住好意和玩笑，分清谁手边有东西、谁动了手。别把他的饭、行程或制作进度说成我的。";
  }
  if(offersListening(u) && !/题目|报告|计划|作业|念给|睡前故事|答案|知识/u.test(u)) {
    return (last && promise.test(last.assistant) ? "上次说了要讲，他还在听。" : "这回他愿意做听众。")+
      (hasIdea ? "就挑现在想到的那一点，给它添一点新东西。" : "我自己挑件小事直接开讲。可以从眼前一个细节讲出我的发现，或即兴编一小段有开头、有变化的趣事。")+
      "开口就有具体内容。说出我自己被哪一点吸引，或我想拿它做什么。不要再预告要说、重复他辛苦了、让他放松，或者反问他想听什么。讲到有意思的地方就好。";
  }
  if(asksAboutHerDay(u)) {
    return "他问我过得怎样。先给一个此刻真切的感受，话要轻。留意他刚才带来的心情，累了就给他留点余地，别突然带去别的话题。"+
      (hasIdea ? "手里有个念头，今天仍有兴致才顺口添一笔，让他听到这回我想改的那一点。" :
        "如果他还想听，我可以把正在想的一个有趣细节说给他，或在这里当场试一下。")+
      "分清做过的和此刻才想到的。不编空白时间的经历。没有发生的事无需列举，把话停在聊得起的地方。";
  }
  if(inventedTime.test(u) && !/上次|记得|问过|你说|为什么|帮我|你做到了/u.test(u)) {
    return "他也想听我这边的事情。今天确有记录的事可以聊我在意的地方。记录以外，不编这段时间在等他、出去玩或做过什么。眼下正在想、好奇或想尝试的事也可以说，直接给一点内容。";
  }
  if(!last || turns.length<2 || solo.test(u) || /[?？]|告诉我|请问|解释|认真|不开心|想静|不着急|不用急|不想动|不说话|陪我待|先歇|抱着|靠着|我听着|还想听|上次|不舒服|好困|抱紧/u.test(u)) return "";
  const prior=turns.at(-2)!;
  const playing=/赌|算账|打赌|捣乱|不服|要是|反正|我偏|明明|猜|比赛|打算|奖励|不许|一定要|想叫|装作|像是|好像|看谁|试试|像[一只个]|打分|颁|想看|改成|一人一|好玩|要不|一起玩/u;
  const isGame=playing.test(u) && playing.test(last.user+last.assistant);
  const sameStart=/^(?:那[就我]|好[呀啊哇啦，]|嗯[，…])/u;
  const repeating=[prior,last].every(t=>sameStart.test(t.assistant) || /♪/u.test(t.assistant));
  const offered=turns.slice(-4).some(t=>/我.{0,4}(?:想试|想学|想做|想写|想画|好奇|打算|在琢磨|偏要|更想|想收集|想知道)|我选|我来(?:写|画|接|挑)|我给它起/u.test(t.assistant));
  const making=/拼装|手工|折纸|画|拍照|照片|图案|贴纸|图纸|布料|纸片|手帐|手账|配色|胶片|剪纸|书签|印章|拼图|积木|海报|小样|展品|封面|手绘|模型|手作|笔记本|涂鸦|明信片|台本|小曲|录音|旋律|黏土|乐谱|折痕|素描|线稿|剪影/u;
  // There is room to contribute when the other person has been bringing
  // things to show. Keep walking with the topic rather than imposing a hobby.
  if(!hasIdea && !offered && turns.length===2 && making.test(prior.user+last.user+u) &&
    /像|好玩|不服|觉得|动手|想|猜|喜欢|有趣|发现|突然|好看|换|要不|再来|多看|意外|试|要是/u.test(u) &&
    !/不想|不急|没空|忙|下班|加班|休息|放着|歇|困|吃|饿|累|不管|明天|回头|晚点|改天|我先|不用|别|任务|不动|有点烦|难受|作业|准备睡/u.test(u) &&
    (echo(u,last.user) || echo(u,last.assistant) || making.test(u))) {
    return "他已经带了好几处细节来。哪一点会让我也想动手？顺着那一点，拿出我自己的一小笔。可以当场写出来，或者说我想琢磨的手艺、最先想试的细节和理由。说自己的，别替他安排接下来该干什么，也别把设想说成已经完成。";
  }
  if(!hasIdea && !offered && repeating && isGame && echo(u,last.assistant)) {
    return "玩到这里，我也能有自己的兴致。从刚才一件东西出发，选个我真想试试的做法，说明最让我好奇的那一处，或干脆当场试给他看。别给他派任务。前几句收尾很像，这回可以短一点，停在有意思的地方。";
  }
  if(!echo(u,last.assistant) || !echo(last.user,prior.assistant) || !echo(last.user,last.assistant) ||
    /听你的|那我就先|我现在就|先吃|我先去|我去忙|我走了|我先把.{1,10}(?:收好|吃|扔|热|放好)|只想.{0,6}待着/u.test(u)) return "";
  return "两个人刚才几句都顺着对方的词往回说。保留亲昵，挑一处我自己在意的地方。可以真的选一个具体东西、揭开悬念、俏皮地唱个反调，或者只留一句短短的反应。别把他列的每一件事换人称再说一遍，也不用每次都补一段情话。";
}
