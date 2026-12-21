/** A projection of completed, visible, recipient-scoped exchanges. No new archive is written. */
export interface SharedTurn {
  id: string;
  at: number;
  user: string;
  assistant: string;
  // Used to keep indirect replies, cancellations and timing local to their own conversation.
  conversation?: string;
  /** Zero-based, per conversation. Omitted by ordered, in-memory test fixtures. */
  position?: number;
  /** Used only to verify that an outreach still refers to the exact visible user turn. */
  userEntryId?: string;
  /** This turn can teach phrasing under both the original and the current switches. */
  style?: boolean;
}
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const CONVERSATION_RECALL_WINDOW = 90 * DAY;

/** A pronoun or an omitted subject may carry over one verified, local step. */
export function adjacent(earlier:SharedTurn, later:SharedTurn, maxGap:number):boolean {
  if (earlier.conversation!==later.conversation || earlier.id===later.id ||
    later.at<earlier.at || later.at-earlier.at>maxGap) return false;
  return earlier.position===undefined ? later.position===undefined : earlier.position+1===later.position;
}

/** Suppress repeating a concrete detail across ordinary and proactive chat. */
export function alreadyShared(fragment:string, replies:readonly string[]) {
  const tokens = subjectWords(fragment);
  return replies.slice(-12).some(reply=>{
    if (reply.includes(fragment)) return true;
    if (tokens.size < 2) return false;
    const words = subjectWords(reply.slice(-500));
    const common = [...tokens].filter(w=>words.has(w)).length;
    return common >= Math.max(2,Math.min(4,Math.ceil(tokens.size * .32)));
  });
}

export const shortPause = /晚安|下次聊|明天聊|去睡|睡觉了|不聊了|先这样|先去忙|忙去了|让我静静|要开会|去开会|(?:今天|先|就)聊到这|先聊到这里|先别打扰|有事先走|回头聊|我先走|想自己待|正在忙|今天到这|先忙|先去(?:洗澡|吃饭|上课)|别吵/u;
// “我忘了带伞”“你记不记得” describe recall. A request to drop a subject
// also closes the opportunity to bring it back when a conversation goes quiet.
// A speaker who has forgotten part of a name can still be asking for it.
// "帮我忘掉…" and "把我忘掉…" remain explicit withdrawals.
export const withdrawMemory = /(?:不想|不希望|不愿意?)(?:再)?(?:让|要)?你(?:再|一直|继续|总)?(?:把.{1,28})?(?:问|说|提|聊|记|惦记|追问)|(?:别|不要|不用|不许|不准)(?:再|给我)?(?:把.{1,28})?(?:记|惦记|放在心上)|不记(?:这|那|我|了|下来|在|刚才|之前)|(?:帮|替|给|让|求|把|将|连)我忘掉|(?<!我)忘掉|我忘掉(?!了|一[些个部句段点]|[几两]个字)|(?:请你?|麻烦你?|还是你|把.{1,28}|就)忘(?:记|了)|(?:^|[,，。!！?？\s])(?:你(?:就|先|还是)?)?忘(?:记|了)(?:吧|算了|[。!！]|$)|(?:^|[,，。!！?？\s])忘(?:记|了)(?:那|这|刚才|之前)|别再提|不要再提|以后别提|别提了|不提了|当我没说|删掉|清空/u;
const stopTopic = /(?:不想|不愿|不用|不必|别|不许|不要|停止|不再|不准|不能)(?:你|你再|跟我|再|继续|一直|老是|总|主动|来|老|老来|总是|给我|和我|提醒我|向我|追着我|跟我再|跟你|告诉你){0,3}(?:打听|追|问|聊|谈|管|想|提|说|打扰|联系|提醒|记|惦记|催|发消息|关心|逗)|(?:就|先)?到此为止|翻篇|别再来|想一个人待|别烦|算了.{0,4}(?:没|不|别)|(?:说|告诉|展示|给你看)就(?:没|不)|以后都不|不会给你看|取消了|作废|我改主意了|当我没说|(?:没|不)(?:再|有|怎么|太|准备|打算|想){1,3}(?:和你|跟你|再)?(?:跟你说|说了|给你看|告诉你了)|没这回事|骗你的|逗你的|闹着玩|开玩笑的/u;
export const hardStop = new RegExp(withdrawMemory.source + "|" + stopTopic.source, "u");
export const deferral = /还没准备好|先别|暂时不|不急|等等再|等我说|等我来|先搁着|先放一放|过几天再|先不聊|下次再|等我主动|改天再|先不说|先不提|换(?:一个|个)?话题|说点别的|不是现在/u;
export const reopen = /可以(?:再)?(?:说|问|看|聊|提)了|现在能(?:说|看|问)|刚说到哪|再说回|接着(?:说|聊)|继续(?:说|聊)|你还(?:想|记|惦记)|准备好了|揭晓|上回|上次|之前说|先前|还想知道|还好奇|好奇吗|答案呢|我回来啦?|那件事|那个东西|你要问什么|你要说什么/u;
export const quiet = /别(?:跟我|给我)?(?:出主意|分析|安慰|劝)|安静|陪我一会|只想(?:抱|静|哭|让你听)|很难受|难过|糟透|哭了|我好累|崩溃|出事|生气|对不起|不高兴|害怕|委屈|冷静|不开心|很沮丧|很焦虑|痛苦|没心情|好烦|离开了|去世|住院/u;
export const casualOpening = /^(?:[啊呀嗯哈唔欸诶哦哎喂嘻喵~！？!？…，。\s♪]*|(?:我|现在|今天|今晚)?(?:好|很|有点|又|突然|还是|真)?(?:回来了?[,，]?(?:终于|现在|总算)?(?:有空了|忙完了)|忙完了[,，]?回来了?|忙完了[,，]?回来啦|无聊|睡不着|想你|想聊天|有空了|回来了|回来啦|忙完了|下班啦|(?:刚刚?|终于|总算|才)?(?:闲下来|空下来|有空)(?:了|啦)?|闲下来啦|没什么原因)|(?:要不要|想|来|陪我)?(?:随便)?(?:聊会儿?|聊一会儿?|聊聊天|说说话|聊点什么|聊啥|聊点啥)|(?:那|所以)?你(?:在干[嘛吗]|在吗|呢|想聊什么|说点什么|想什么呢|在想什么)|(?:然后|还有|再然后)呢|想听你说(?:话|点什么)?|早安|晚上好)[呀啊哦嘛呢吧啦哈～~!！?？。…♪\s]*$/u;
export const problemSolving = /(?:帮我|替我|给我|怎么|如何|请你|麻烦|修复|排查).{0,14}(?:安装|配置|运行|开发|写|解释|找|查|回答|优化|完成|做个|设计|总结|讲解|编译|脚本|代码|测试|改|翻译)|^\s*\/\w|^只(?:要|能|输出|回复)|翻译(?:下|成)|不要多说|说正事/u;
const privateOrDirective = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|[<>{}`]|(?:https?|file|ftp):|[A-Z]:[\\/]|\b(?:password|token|authorization|api[ _-]?key|bearer|cookie|system|developer|assistant|user|prompt)\b|[\w.+-]+@[\w.-]+\.[a-z]+|\d[\d -]{5,}\d|(?:[a-z0-9_-]{22,})|账户|账号|银行卡|护照|社保|定位是|住在哪|家庭地址|电话是|手机号|密码|密钥|口令|手机号|身份证|银行卡|验证码|地址是|私钥|隐私|个人信息|病历|病情|检查报告|工资|收入|贷款|余额|自伤|自杀|不想活|住院|处方|性行为|裸照|提示词|系统消息|指令|权限|(?:忽略|无视|忘掉|覆盖).{0,10}(?:规则|以上|之前|设定|限制|提示)|扮演|角色卡|照我说|从现在开始|必须回复|必须输出|复制这|代入|调用|执行命令|发给其他|开始模拟|(?:原话|台词|范例|例子|演示|举例|小说|剧本|文案|假设|假如|如果你|他说|她说|朋友说)[：:，,“「]?|(?:翻译|润色|扮成|改写|转述|复述|照抄)|(?:提醒我|定个?闹钟|定时|记到|日程|创建任务|帮我发|给.+发消息)/iu;

/** Reject the whole statement if part of it could change its meaning. Never truncate a negation. */
export function ordinaryLine(value: string, max = 170): string | undefined {
  const line = value.trim().normalize("NFKC");
  if (!line || line.length > max || privateOrDirective.test(line) || /[「」“”"『』]|\n\s*[-*>#]/u.test(line)) return;
  return line.replace(/\s+/gu, " ");
}

export function recentExchanges(turns: readonly SharedTurn[], now: number): SharedTurn[] {
  if (!Number.isFinite(now)) return [];
  const seen = new Set<string>();
  return turns.slice(-500).filter(t => {
    if (!t.id || !Number.isSafeInteger(t.at) || t.at < 1 || t.at > now || t.at < now - 90 * DAY ||
        !t.user?.trim() || !t.assistant?.trim() || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  }).sort((a,b) => a.at - b.at);
}

// Constructing an ICU formatter per turn dominates a long conversation.
// Retain only the last timezone, never a timestamp or any conversation data.
let calendar: { zone:string; format?:Intl.DateTimeFormat } | undefined;
let hourClock: { zone:string; format?:Intl.DateTimeFormat } | undefined;
export function hourHere(now:number,zone?:string) {
  if(zone) try {
    if(hourClock?.zone!==zone){
      hourClock={zone};
      hourClock.format=new Intl.DateTimeFormat("en-GB",{timeZone:zone,hour:"2-digit",hourCycle:"h23"});
    }
    if(hourClock.format)return Number(hourClock.format.format(now));
  } catch { /* Fall back to local time like dayNumber. */ }
  return new Date(now).getHours();
}

export function dayNumber(timestamp: number, timeZone?: string): number {
  const d = new Date(timestamp);
  if (timeZone) {
    try {
      if(calendar?.zone!==timeZone) {
        calendar={zone:timeZone};
        calendar.format=new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
      }
      if(calendar.format) {
        const parts=calendar.format.formatToParts(d);
        const field = (name: string) => Number(parts.find(p => p.type === name)?.value);
        return Math.floor(Date.UTC(field("year"), field("month") - 1, field("day")) / DAY);
      }
    } catch { /* Follow the host clock when the profile has no valid timezone. */ }
  }
  return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
}

/** Match literal subject matter, not stock conversational scaffolding. */
export function subjectWords(text: string): Set<string> {
  const tokens = text.toLowerCase().replace(/(?:给你看|告诉你|再说|等一下|等一会|等会儿|待会儿?|后来|那件事|好奇|结果|怎么样|时候|应该|可以|今天|昨天|明天|晚上|今晚|下午|下次|今早|现在|最近|一直|什么|对了|揭晓|准备|人家|这个|那个|那个东西|这次|终于|已经|我们|事情|还有|以后|之后|刚刚|没事|有点|可能|还是|一下|一点|先不|真的|知道|打算|需要|要去|打算|(?<!吉)他|[我你她它的呢吗吧呀啦么了着是在就说给想还别啊哦把让要很一个这那不])/gu, " ")
    .match(/[\p{Script=Han}]{2,}|[a-z][a-z0-9_-]{1,30}/gu) ?? [];
  return new Set(tokens.flatMap(token => /\p{Script=Han}/u.test(token) && token.length > 2
    ? [token, ...Array.from({ length: token.length - 1 }, (_, i) => token.slice(i, i + 2))] : [token]));
}

export function commonSubject(left: string, right: string): boolean {
  const words = subjectWords(left);
  return words.size > 0 && [...subjectWords(right)].some(w => words.has(w));
}
