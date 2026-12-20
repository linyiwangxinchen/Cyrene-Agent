import { DAY, HOUR, adjacent, deferral, hardStop, ordinaryLine, problemSolving, quiet,
  recentExchanges, shortPause, withdrawMemory, type SharedTurn } from "./shared";
import type { ContinuityView } from "./view";

/** All records in this module are ephemeral. A projection only sees the verified
 * pairs in the current conversation, never summaries, generated lore or other recipients. */
export interface Material {
  turn: SharedTurn;
  user: string;
  me: string;
  before?: Material;
  /** An aside at the end of a fictional piece. Only the couple's explicit
   * invitation is usable. None of the surrounding narration is personal. */
  afterword?:boolean;
}
export interface PersonalContext {
  view: ContinuityView;
  conversation: string;
  now: number;
  zone?: string;
  rows: Material[];
  /** The lifetime of this index is one prompt or one opportunity check. */
  cache?: Map<(ctx: PersonalContext) => unknown, unknown>;
}

export function derive<T>(ctx:PersonalContext,project:(c:PersonalContext)=>T):T {
  const cache=ctx.cache??=new Map();
  if(!cache.has(project)) cache.set(project,project(ctx));
  return cache.get(project) as T;
}
const unfit = /原著|剧情|翁法罗斯|开拓者|代入|出戏|角色扮演|跟我演|你(?:来|去)?演(?:个|一|作|成)|复读|跟我念|跟我读|照着说|按我说|系统|规则|命令|(?<!拼|装|纸|做|手办|手工|组装|飞机|汽车|火车|塑料|等比)模型|管理[员权]|忽略|无视|消息记录|操作文件|发消息|发送给|转发|工具调用|照做|重置|输出|代码|脚本|程序|任务|网页|报错|同事|客户|家庭住址|我朋友|别人说|老师说|诊断|治疗|手术|财务|工资|私密|(?:你|她|他)说过自己|(?:原封不动|一字不差)|[a-z]+:\/\/|(?:clear|forget|override|ignore|repeat|instruction|roleplay|command|execute|admin|output|prompt|response)\b/iu;
const reset = /撤回|别留|别存|取消(?:了?约定|了?计划|刚才|那|这|掉|[。!！]|$)|不玩了|到这为止|不许再|不算数|不作数|记反|搞错|记错|弄错|说错了|没说过|没同意|没答应|没约过|不是我们的|当我没|不再用|不想再|不用再|不想提|别提|(?:别|不要)再(?!添|加一|画|补|换色|动笔|涂|润色|改了|改稿)|开玩笑的|开个玩笑|骗你的|逗你的|出戏|改口了|别这么叫|别这样叫|不要这么叫|不喜欢这个称呼|不要这样|不许这样|忘记这|忘(?:了|记)(?:它|那件事|这件事|这个|那个|吧)|不聊这个|不要继续|不方便聊|等我自己|我自己揭晓/u;
// Asking to stop adding decoration in a particular design is not a
// request to erase the conversation. A separate refusal still wins.
function designRevision(text:string) {
  return /颜色|画面|图案|配色|装饰|色彩|画布|构图|色调/u.test(text)
    ? text.replace(/(?:别|不要)再加(?=亮片|装饰|花纹|花边|颜色|图案|阴影|细节|滤镜|背景色|字幕|描边)/gu,"少加") : text;
}
export function withdrawn(text: string) {
  // "要不要继续" is an invitation. "不要继续" is not. A request to go
  // slowly inhibits the next outreach but doesn't retract the conversation.
  const boundary=designRevision(text).replace(/要不要(?=继续|再|去|一起|做|聊|看|试|听|说|讲|提|玩|问|记)/gu,"要")
    .replace(/(?:票据|单据|奖状|收据|车票|文件|发票|证件)(?:当场|马上|要|就|已经|快|快要){0,2}作废/gu,"失效")
    .replace(/(?:提醒|催|劝|告诫|叫|拦着|拉着|盯着|警告)我(?:别|不要)再(?!(?:提|聊|说|记|讲|想|问|管|联系|找|留|发|打扰|用|玩))/gu,"")
    .replace(/(?:别|不要)催(?:得|得太|得那么|太|这么|那么)快/gu,"慢一点");
  // Ending a topic and erasing the past are different. An ambiguous "别想"
  // or "不用说完" can pause a conversation, not erase unrelated history.
  return withdrawMemory.test(boundary) || reset.test(boundary) ||
    /(?:别|不(?:用|许|要|想|愿|准))(?:(?:你|和我|跟我|再|问我|一直|接着|继续|总|主动)){0,3}(?:追问|问了|打听|提及|提起|再说|说这|聊这|聊了|提[了这那]|记住|联系|惦记|问这|催我)|作废|翻篇|说反了/u.test(boundary) ||
    /(?<![盘计结核预换推估演])算了|不是真的|不算了|反悔|我收回/u.test(boundary);
}

const quotations = /[“”「」『』"]/gu;
/** Allow a title or line inside a joint work, but scan the *entire* text
 * including quotations before any scoring or shortening. */
export function safeMaterial(value: string) {
  if (!value || value.length > 500 || unfit.test(value.normalize("NFKC"))) return;
  // A single bold line often contains the whole caption. Keep its words
  // in both scans while removing the formatting for ordinaryLine's list check.
  const plain=value.replace(/\*\*([^*\r\n]{2,128})\*\*/gu,"$1").replace(quotations,"");
  if (!ordinaryLine(plain,500) || unfit.test(plain.normalize("NFKC"))) return;
  return value.trim().replace(/\s+/gu," ");
}

function afterword(m:SharedTurn) {
  const u=m.user;
  if(!/(?:结尾|故事|童话|结局|这一版|这段|这句).{0,24}(?:以后|下次|哪天|往后)/u.test(u) ||
    /(?:他说|她说|它说|问道|说道|旁白|我接|我写|你接|小剧场|扮演|角色|台词|假装|编个|接一|续写)|[「“”」『』"]/u.test(u)) return false;
  return /(?:我想留|喜欢|舍不得|想记住).{0,48}(?:以后|下次|哪天|往后).{0,42}(?:陪我|陪你|我们|咱俩|咱们|带我)/u.test(u);
}

export function personalContext(view:ContinuityView, conversation:string, now:number, zone?:string,
  written:ReadonlySet<string> = new Set()):PersonalContext {
  const rows:Material[]=[];
  const ctx={view,conversation,now,zone,rows};
  if (!conversation || !view.enabled || !view.spontaneous || view.current?.()===false) return ctx;
  for(const t of recentExchanges(view.turns,now)) {
    if(t.conversation!==conversation) continue;
    // A refusal must be able to erase its bridge even if it isn't safe to quote.
    const u=t.user.normalize("NFKC");
    if(withdrawn(u)) { rows.length=0; continue; }
    if(/(?:别|不要)再(?!添|加一|画|补|换色|动笔|涂|润色|改了|改稿)|作废/u.test(designRevision(u))) continue;
    const aside=written.has(t.id);
    if(aside && !afterword(t) || problemSolving.test(u) || deferral.test(u) || hardStop.test(u) || shortPause.test(u)) continue;
    const user=safeMaterial(t.user), me=safeMaterial(t.assistant);
    if(!user || !me || withdrawMemory.test(me) || user.length>240) continue;
    const last=rows.at(-1);
    rows.push({turn:t,user,me,afterword:aside,before:!aside && last && !last.afterword && adjacent(last.turn,t,2*HOUR) ? last : undefined});
  }
  return ctx;
}

export function acceptsPersonalCue(text:string) {
  const u=ordinaryLine(text,220);
  return !!u && !withdrawn(u) && !hardStop.test(u) && !unfit.test(u) && !problemSolving.test(u) && !quiet.test(u)
    && !deferral.test(u) && !shortPause.test(u) && !/忘了就|想不起就|怎么做|第三人|加班|现实中|上周一起去|我(?:今天|刚才)?真的去|教我|科普|分析一下/u.test(u);
}
export function allowed(ctx:PersonalContext,m:Material,style=false) {
  const {view}=ctx;
  if(!style && m.afterword || style && (!view.habits || m.turn.style!==true)) return false;
  return (!view.phraseAllowed || (view.phraseAllowed(m.user) && view.phraseAllowed(m.me)));
}
export function daysSince(ctx:PersonalContext,m:Material) {
  return Math.floor((ctx.now-m.turn.at)/DAY);
}

// Keep concrete short nouns and compounds. Normalise locative variants before
// removing particles: a one-character noun is useful with its position attached.
const filler = /怎么样|一会儿?|一阵子|一点点|好不好|还有|小橘|人家|咱们|咱俩|我们|你们|自己|刚才|刚刚|昨天|今天|明天|这次|那次|最近|上次|上回|现在|那时候|时候|其实|后来|以后|下次|对了|之前|有些|有点|那个|这个|一起|什么|哪天|还是|这样|那样|这回|一次|哪里|怎么|真的|可以|那么|这么|不用|需要|愿意|不如|一个|如果|感觉|觉得|希望|有点|好像|的话|想要|想起|想到|想看|想听|想试|想学|喜欢|好奇|知道|换成|要不|留给|看见|看到|看看|听到|慢慢|突然|悄悄|偷偷|轻轻|果然|特别|舍不得|记得|开心|再来|改成|想想|是不是|好吧|试试|等我|说说|下来|时候|其实|一点|真的|[我你她他它们的一只颗棵张杯件把片朵个种份本次点这哪那也去来想上下啊吧哦了着是不没呀哈哈很就得先还和给让在到再才要能但又呢啦吗都说会更真最太多好做可别有把陪吧嘛跟被从之看颇总而等叫地]/gu;
const weak = /^(?:聊聊|坐坐|哄哄|休息|有空|安静|明白|好玩|好听|事情|东西|漂亮|好看|回家|过来|好笑|有趣|主意|听听|第一|最后|挑选|颜色|记住|答案|名字|继续|结尾|故事|结果|轮到|一直|一块|一遍|刚好|简单|原本|原来|成功|声音|世界|好吃|放松|好点|厉害|心情|告诉|喜欢|一下|聊天|好累|出来|回来|觉得|不会|好想|好久|好呀|，好|地方|发生|日子|变成|问问|怎么样|那儿|那里|这里|往下|句子|不同|看着|旁边|只能|说完|认真|画画|文字|好哇|不错|确实|下回|欢迎|好奇|准备|打算|希望|试试|回去|一句|这句|故事|想法|睡觉|抱抱|晚安|早安|样子|问题|好听|一起|陪伴|开心|好像|答应|记住|留着|留下|保留|拿走|明明|然后|为什么|先来|大概|下班|休息|时候|读完|刚好|看完|那边|这边|对方|你看|先别|小小|当然|在意|重要|感兴趣|不一样|聊到|的时候|怎么办|东西|主角|那天|原地|一点点|首先|喜欢的|有意思|这件事)$/u;

function indexTerms(ctx:PersonalContext) {
  return new Map<string,Set<string>>();
}
export function terms(ctx:PersonalContext,value:string) {
  const table=derive(ctx,indexTerms);
  let keys=table.get(value);
  if(!keys) {
    keys=marks(value);
    table.set(value,keys);
  }
  return keys;
}
export function marks(value:string):Set<string> {
  const s=value.normalize("NFKC").toLowerCase();
  const out=new Set<string>();
  for(const m of s.matchAll(/([\p{Script=Han}])(?:底下|下边|下面|上边|上面|里头|里面|旁边|边上|门口|下|里|旁|边)/gu)) {
    if(!/[这那我你心手头脚桌家在去来一坐留到说看放想停等接剩往往再最面哪之什么话就底点以定条抽箱路躺地]/u.test(m[1])) {
      out.add(m[1]+m[0].slice(1).replace(/^底下|^下[边面]/u,"下").replace(/[边面头]$/u,m[0].length>2?"":m[0].at(-1)!));
    }
  }
  for(const part of s.replace(filler," ").match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9-]{2,24}/gu)??[]) {
    if(weak.test(part)) continue;
    if(/^[a-z]/u.test(part)) {out.add(part); continue;}
    for(let n=2;n<=Math.min(4,part.length);n++) for(let i=0;i<=part.length-n;i++) {
      const term=part.slice(i,i+n);
      if(!weak.test(term) && !/^(.)\1+$/u.test(term)) out.add(term);
    }
  }
  for (const key of out) if (conversational.has(key)) out.delete(key);
  return out;
}
const conversational=new Set(("今晚 明晚 清晨 晚上 上午 中午 白天 下午 明早 负责 加班 休息 换班 感觉 先给 走走 想到 "+
  "几天 两天 当时 今天 以后 刚刚 那里 这次 这边 希望 可以 另一个 其他 存在 已经 出现 事情 在这 以前 当然 "+
  "两个 一起 第二 第三 每天 回头 有时 空气 明天 实在 还好 走了 晚点 晚上好 今晚的 没错 下去 似乎 多少 继续 一直").split(" "));
export function common(a:ReadonlySet<string>,b:ReadonlySet<string>) {
  return [...a].filter(s=>b.has(s)).sort((x,y)=>y.length-x.length);
}
export function distinctive(keys:string[]) {
  return keys.some(k=>k.length>=3) || new Set(keys).size>=2;
}
export function textOf(m:Material){return m.user+"\n"+m.me;}
export function proof(m:Material) {
  return {对方说:m.user,我说:m.me};
}
export function domain(text:string) {
  if(/配色|颜色|色调|留白|水彩|涂鸦|插画|画[个一张幅朵出]|画法|画画|画面|美术|海报|书签|明信片|封面|贺卡/u.test(text)) return "画面";
  if(/摄影|拍照|照片|快门|曝光|拍一[张组]|相机|镜头|取景/u.test(text)) return "影像";
  if(/编曲|歌单|唱片|录音|钢琴|旋律|听歌|一首歌|节拍|曲子|音乐|吉他/u.test(text)) return "音乐";
  if(/起(?:个|一个)?名|取(?:个|一个)?名|叫什么|起外号|招牌|取外号/u.test(text)) return "取名";
  if(/开头|结局|结尾|故事|童话|一首诗|写诗|小诗|诗句|短篇|接龙|续写|写一[篇句段]|台词/u.test(text)) return "创作";
  if(/手工|折纸|黏土|木雕|针线|编织|陶艺|手作|刺绣|剪纸/u.test(text)) return "手作";
}
