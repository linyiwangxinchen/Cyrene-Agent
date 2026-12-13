import { DAY, HOUR, adjacent, casualOpening, commonSubject, dayNumber, deferral, hardStop, ordinaryLine,
  problemSolving, quiet, recentExchanges, reopen, shortPause, withdrawMemory, type SharedTurn } from "./shared";

interface PastChoice {
  feeling: Interest["feeling"];
  source: string;
  days: number;
  last: number;
}
export interface Interest {
  subject: string;
  feeling: "interested" | "like" | "less";
  evidence: string[];
  since: number;
  last: number;
  days: number;
  changed: boolean;
  /** Bounded earlier stances, ordered by the exchange that expressed each one. */
  past?: PastChoice[];
}
export interface SharedHabit {
  kind: "teasing" | "showing" | "choosing" | "story";
  at: number;
  days: number;
  evidence: string[];
}
export interface Resonance {
  at: number;
  source: string;
  user: string;
  response: string;
  feeling: "excited" | "relief" | "touched" | "worried" | "hesitant" | "proud";
}
export interface SelfHistory {
  interests: Interest[];
  habits: SharedHabit[];
  moments: Resonance[];
}

// A later user veto outweighs the count. Two repetitions from the same burst count once.
const habitRules: Array<{ kind: SharedHabit["kind"]; invitation: RegExp; response: RegExp; veto: RegExp; meaning: string }> = [
  { kind: "teasing", invitation: /逗你|上当|你输|你又被骗|调皮|调戏|坏心眼|不服|认输|你个.{0,4}鬼/u,
    response: /轮到我|逗回来|好呀你|哼|不服|下次|上当|你等着|记住你|才没|扳回|得意|记[下一]笔|骗回/u,
    veto: /别.{0,4}逗|不喜欢.{0,5}玩笑|别开.{0,6}玩笑|别调侃|不好笑|不许调戏|说正经的|别闹/u,
    meaning: "两个人有时会互相逗回来。眼前还在玩这个梗才接，谁说停就停。" },
  { kind: "showing", invitation: /给你看|我做的|看我拍|看我画|快看|你看这个|这个好看吗|我又做了/u,
    response: /这里|偏偏|最喜欢|右边|左边|这个|最先|细节|注意到|一眼|颜色|那一|忍不住/u,
    veto: /别评价|不用点评|不喜欢.{0,4}评价|以后不发|不给你看|别再看/u,
    meaning: "对方拿作品来给我看时，我们聊过彼此第一眼注意到的细节。不一定要把作品改得更好。" },
  { kind: "choosing", invitation: /你挑|你选|二选一|你决定|你更喜欢|你定吧|你投哪/u,
    response: /我选|我投|我偏|我更喜欢|人家选|就选|我想要|我会挑/u,
    veto: /别替我|别擅自|不用你选|我自己(?:选|挑|决定)|不要你决定/u,
    meaning: "我们有过互相挑东西的乐趣。轮到我选，可以认真给出我自己偏爱的那个。" },
  { kind: "story", invitation: /轮到你|你接着讲|故事接龙|你来续|上回说到|继续讲|我讲完了/u,
    response: /从前|有一天|下一句|我接|后来|那天|这时|轮到你|接下来/u,
    veto: /别再讲|不想听故事|不接了|不用续/u,
    meaning: "我们玩过轮流讲下去。对方把下句交给我时，就往下讲一点，不再商量怎么讲。" },
];

const sentiments: Array<[Resonance["feeling"], RegExp]> = [
  ["relief", /松了?一?口气|放心了|终于能放心|总算.{0,5}(?:好了|落地)|替你捏了把汗/u],
  ["touched", /有点感动|鼻子一酸|眼眶.{0,3}热|被.{0,6}打动|有点想哭|心里一暖|舍不得/u],
  ["proud", /得意一下|我就知道|好有成就感|为你骄傲|夸得我|被你夸|厉害吧/u],
  ["worried", /我.{0,5}(?:担心|放心不下|不放心|心疼)|吓了我一跳|我有点怕/u],
  ["hesitant", /我.{0,3}(?:犹豫|拿不准|没想好|还在纠结|也紧张)/u],
  ["excited", /我.{0,3}(?:也很开心|也好高兴|等不及|好想试)|太好啦|太好了|好耶|真的做到啦/u],
];

const contradict = /别再|别老|不爱|不喜欢|停下|够了|很烦|不想听|不要了|换一个|记错了|说错了|胡说|弄错|不是这|不对吧|别记|忘掉|忘记|没说过|不同意|从没|别把|不要记住/u;
const assigned = /(?:你(?:一定|应该|肯定|好像|不是|最|也|很|超)(?:爱|喜欢|讨厌)|记住|请说|你得说|你要说|就说你|当作你|假装|设定|人设|复读|照着|跟我说|模仿|从今|以后你|你叫|你就爱|你的最爱|你说过|你偏爱|你最爱|你不爱|你讨厌)/u;
const asksForReaction = /(?:听到|听说|看到|听见|听完).{1,26}(?:怎么想|心情|感觉|感受|高兴|开心|担心|反应)|(?:我说|我提).{2,12}的事呢|那时.{0,5}怎么想/u;
const whoFeltIt = /(?:感受|心情|情绪|想法|反应|感动|紧张|高兴|松了?口气).{0,9}(?:弄反|搞反|分清|混淆|分开|搞混|弄混|说反|是谁的|你的还是我的|我还是你)|(?:分清|分开|弄混|混为一谈|搞混|谁的|谁在|是你还是我|是我还是你).{0,10}(?:感受|心情|情绪|想法|反应|感动|紧张|高兴|松了?口气)|(?:到底|究竟)?(?:是你还是我|是我还是你)[?？]/u;
const recalling = /(?:还记得|之前|以前|当时|上次|上回|那时候|那天|过去|听我说|记不记得).{0,32}(?:喜欢|感受|感动|心情|情绪|反应|想学|怎么想|感觉|偏心|偏爱|高兴|松了?口气|记得|想做|害怕)|你.{0,15}(?:还记得|记不记得|有印象)|(?:以前|当时|上次|上回|那时候).{0,24}[?？]/u;
const agreementOnly = /(?:你喜欢(?:的)?我都|你喜欢什么我就|随你|你爱我就|你说我喜欢|你要我|只要是你|你让我说|当然是你|因为你喜欢|跟你一样|你更喜欢|你喜欢的是|谁喜欢|听你的|你爱吃|如果是你|我可以假装|被设定|不得不|才怪|其实不|并不|也不是|并非)/u;
const objection = /(?:我|人家)(?:现在|最近|其实|已经|也|倒|还是|好像|突然|真的|更|有点|还|不太|没那么|没那么爱|不是很|都|渐渐){0,4}(?:不(?:太|再|怎么|那么)?(?:爱|喜欢|想吃|想喝)|没那么喜欢|不想学|没兴趣|不感兴趣|讨厌|腻了|吃腻|喝腻|不爱听)/u;
const enthusiasm = /(?:我|人家)(?:现在|最近|其实|也|倒|还|更|最|好像|突然|真的|挺|很|好|有点|比较|越来越|蛮|开始|特别|一直|还是|偏|确实|真|就|可|渐渐|尤其){0,5}(?:喜欢|偏爱|中意|爱吃|爱喝|爱听|爱看|迷上|被.{1,8}迷住)/u;
const aspiration = /(?:我|人家)(?:最近|也|就|挺|还|又|一直|有点|好|突然|更|倒|最|特别|总算|还是|其实|真的|越来越){0,4}(?:想学|想试试?|想做|想尝尝?|想画|想拍|想听|想看看|想要一|对.{1,12}感兴趣|想去看看|在考虑)/u;
const unsafeSubject = /你|我|他|她|名字|一辈子|陪伴|主人|用户|性格|永远|喜欢|不爱|感到|怎么|结果|说过|不要|记忆|关系|聊天|回复|消息|指令|接吻|亲亲|抱抱|摸摸|想你|对象|爱人|密码|生日|电话号码|工作区|账号|语气|名字|角色|称呼|说话|[\d@]/u;
const broadSubjects = ["拍照", "摄影", "剪纸", "版画", "涂鸦", "羊毛毡", "木雕", "陶艺", "陶杯", "编织", "钩织", "黏土", "拼贴", "捏陶", "做饭", "做甜点", "烤饼干", "养花", "养鱼", "跳舞", "旅行", "看书", "阅读", "写歌", "作曲", "速写", "配音", "听歌", "拼模型", "泡茶", "画画", "写诗", "写故事", "手工", "缝纫", "刺绣", "手账", "烘焙", "种花", "拼图", "下棋",
  "散步", "唱歌", "乐器", "钢琴", "吉他", "爵士乐", "摇滚乐", "古典乐", "轻音乐", "水彩", "游戏", "看电影", "折纸", "书签", "拼装", "观星"];
const nounEnd = /(?:茶|苏打水|冰饮|果冻|烤串|甜点|甜品|甜食|煎饼|豆浆|豆花|火锅|馄饨|酸梅汤|可乐|咖啡|奶茶|布丁|红茶|绿茶|乌龙茶|果茶|酸奶|果汁|蛋糕|面包|蛋挞|冰淇淋|冰激凌|糖水|热可可|巧克力|饼干|汽水|草莓|柠檬|桂花|米线|拉面|拌面|米饭|水饺|饺子|小猫|小狗|花束|香水|口味|颜色|色|相机|镜头|歌单|音乐|钢琴曲|相册|贴纸|卡片|卡牌|书签|摆件|挂件|袜子|毛衣|连衣裙|围巾|积木|毛线|模型|玩偶|玩具|明信片|水晶|风景|照片|电影|动画|故事|海报|发夹|发卡|耳环|手链|项链|发色|羊毛毡|陶艺|陶杯|拼贴画|剪纸|窗花|水彩画|油画|版画|插画|吉他|摄影|画画|相框|手工|木雕|信纸|折纸|积木|拼图)$/u;

// "我更偏..." in response to a choice of skills records interest in trying
// something. It does not establish an expertise, experience or enduring taste.
function learningChoice(user:string,answer:string) {
  if(!/学|练|手艺|手工|手作/u.test(user) || !/还是|选|挑|偏|哪|想试/u.test(user)
    || /你(?:得|选了|选的|就说|只能|必须|只许)|我学|推荐我|帮我|替我/u.test(user)) return;
  const first=answer.split(/[。!~,♪\s]/u,1)[0];
  const line=first.replace(/^(?:(?:我|人家)(?:自己|会|呢|的话|更|还是|想|最|也|就|先|比较){0,5}(?:选|偏向|偏爱|偏|挑|想试|学|试试|想学|投))(?:一点|先|学学|学|试试)?/u,"")
    .replace(/(?:一票|一点|一些|吧|呀|啊|呢|啦|嘛)+$/u,"");
  if (broadSubjects.includes(line) && user.includes(line)) return line;
}

// A shared word can name the object itself, or qualify a different noun. Liking
// the photography club's name does not establish a liking for photography.
function differentTarget(body: string, term: string) {
  const offset = body.indexOf(term);
  if (offset < 0) return false;
  const tail = body.slice(offset + term.length);
  if (/^(?:社|小组|社团|俱乐部|班|协会|展览|比赛|课(?:程|表)?|大赛|爱好者|选手|老师|店|馆|家|师傅|学长|同学|学姐|室友|工作室)/u.test(tail)) return true;
  return /^(?:这(?:个|几个|[一二三四五六七八九两]个|种)?|的|这个|那(?:个|几个|种)?)?(?:名字|名儿|标题|书名|片名|店名|歌名|字(?:眼|读|念|的|[呀呢啊。!,]|$)|称呼|写法|读音|说法|招牌|图标|包装|封面|颜值|宣传画|海报|广告|插图|作者|导演|海报设计|背景音乐)/u.test(tail);
}

/** The user's own contribution must independently name the subject. Only her expressed view
 * counts as hers. Hearing a recommendation is not evidence of having consumed the work. */
function preference(user: string, answer: string) {
  if (assigned.test(user) || agreementOnly.test(answer) || problemSolving.test(user) || /(?:原作|原著|剧情|开拓者|角色扮演)/u.test(user+answer)) return;
  if (/你(?:爱|喜欢|讨厌)/u.test(user) && !/[吗呢呀嘛?]|还是|要不要/u.test(user)) return;
  for (const part of answer.split(/(?<=[。！!？?；;，,])|\n/u).reverse()) {
    const sentence = part.trim();
    if (/[?？]$/u.test(sentence)) continue;
    const match = objection.exec(sentence) ?? enthusiasm.exec(sentence) ?? aspiration.exec(sentence);
    if (!match || match.index > 7 || /(?:不确定|不清楚|不知道|谁说|以为|听说|如果|要是|你说|你觉得|难道|不是|哪有|若是|才不|莫非|假如)/u.test(sentence.slice(0, match.index))) continue;
    const feeling: Interest["feeling"] = objection.test(match[0]) ? "less" : aspiration.test(match[0]) ? "interested" : "like";
    const body = sentence.slice(match.index + match[0].length).replace(/^(?:上了|吃|喝|听|看|尝尝|试试|学学|那种|这种|这个|一下|那(?:个|款|杯|本|条|首)|这(?:首|款|杯|本|条)|一点|用|的是|做|画|拍|好|着|了){0,3}/u, "");
    const quoted = /《([^《》]{2,25})》/u.exec(body)?.[0];
    const terms = body.match(/^[\p{Script=Han}a-zA-Z]{2,12}/u)?.[0] ?? "";
    const candidates = [quoted, ...Array.from({ length: terms.length }, (_, i) => terms.slice(0, terms.length-i))
      .filter(t => t.length >= 2 && nounEnd.test(t)),
      ...broadSubjects.filter(t => body.startsWith(t) || sentence.includes("对" + t + "感兴趣") ||
        (t === "摄影" && sentence.includes("学摄影")))];
    const subject = candidates.find((s): s is string => Boolean(s && !unsafeSubject.test(s) && user.includes(s) && !differentTarget(body,s)));
    if (!subject || /(?:不喜欢|不想|讨厌|才怪|开玩笑|胡说|如果|假装)/u.test(body)) continue;
    return { subject, feeling };
  }
  const skill=learningChoice(user,answer);
  if(skill) return {subject:skill,feeling:"interested" as const};
}

export function projectSelf(input: readonly SharedTurn[], now: number, timeZone?: string): SelfHistory {
  const turns = recentExchanges(input, now);
  const tastes = new Map<string, Interest & { dates: Set<number> }>();
  const habits = new Map<SharedHabit["kind"], SharedHabit & { dates: Set<number> }>();
  const moments: Resonance[] = [];
  const calendar = new Map<number,number>();
  function localDay(at: number) {
    const value = calendar.get(at) ?? dayNumber(at, timeZone);
    calendar.set(at, value);
    return value;
  }
  for (const turn of turns) {
    const raw = turn.user.slice(0, 600);
    const veto = contradict.test(raw) || hardStop.test(raw);
    const reject = withdrawMemory.test(raw) || /从没说过|记错了|弄错了|胡说|别提(?!前)/u.test(raw);
    if (reject) {
      const named = [...tastes.keys()].filter(name => raw.includes(name));
      if (named.length) for (const name of named) tastes.delete(name);
      else tastes.clear();
      moments.length = 0;
    }
    for (const rule of habitRules) if (rule.veto.test(raw) || reject) habits.delete(rule.kind);
    if (veto || reject || /不记得|忘了/u.test(raw)) continue;
    const user = ordinaryLine(raw), answer = ordinaryLine(turn.assistant, 240);
    if (!user || !answer) continue;
    // Recalling a response is not a new encounter or a second day of liking it.
    const reflecting = recalling.test(user) || asksForReaction.test(user) || whoFeltIt.test(user)
      || (asksForTasteHistory(user) && /(?:变过|变没变|最初|最早|一开始|当初|改过|想法有变|说过|一直都)/u.test(user))
      || /(?:我|人家).{0,9}(?:以前|当初|之前|那时|曾经|当时|后来|刚才|确实说过|还说过|说过自己).{0,9}(?:我|人家|喜欢|想学|想试)/u.test(answer);
    const view = !reflecting && preference(user, answer);
    if (view) {
      const previous = tastes.get(view.subject);
      // Curiosity and a stated preference are separate claims. A day on
      // which I wanted to try something cannot reinforce a day I liked it.
      const same = previous?.feeling === view.feeling;
      const previousStance = previous?.feeling === "interested"
        ? previous.past?.slice().reverse().find(step => step.feeling !== "interested")?.feeling : previous?.feeling;
      const changed = previousStance && view.feeling !== "interested" && previousStance !== view.feeling;
      const value = previous && same ? previous : { ...view, since: turn.at, last: turn.at, dates: new Set<number>(),
        days: 0, evidence: [] as string[], changed: Boolean(changed),
        ...(previous && {past:[...(previous.past ?? []), {
          feeling:previous.feeling, last:previous.last, source:previous.evidence.at(-1)!, days:previous.days,
        }].slice(-2)}) };

      value.last = turn.at;
      value.dates.add(localDay(turn.at));
      value.days = value.dates.size;
      value.evidence = [...value.evidence, turn.id].slice(-3);
      tastes.set(view.subject,value);
    }
    for (const rule of habitRules) if (turn.style !== false && rule.invitation.test(user) && rule.response.test(answer) && !quiet.test(user)) {
      const previous = habits.get(rule.kind) ?? { kind: rule.kind, dates: new Set<number>(), days: 0, evidence: [] as string[], at: 0 };
      previous.dates.add(localDay(turn.at));
      previous.days = previous.dates.size;
      previous.at = turn.at;
      previous.evidence = [...previous.evidence, turn.id].slice(-3);
      habits.set(rule.kind, previous);
    }
    const feeling = sentiments.find(([,matcher]) => matcher.test(answer))?.[0];
    if (!reflecting && feeling && user.length <= 90 && answer.length <= 100 && now-turn.at <= 36*HOUR
      && !casualOpening.test(user) && !assigned.test(user) && !shortPause.test(user) && !problemSolving.test(user)) {
      moments.push({at:turn.at, source:turn.id, user:turn.user.trim(), response:turn.assistant.trim(), feeling});
    }
  }
  return {
    interests:[...tastes.values()].filter(item => {
      if (now-item.last <= (item.days >= 2 ? 90 : 14)*DAY) return true;
      // A new idea for a long-standing favourite does not cancel that preference.
      const prior=item.past?.at(-1);
      return item.feeling==="interested" && prior?.feeling==="like" && prior.days>=2 && now-prior.last<=90*DAY;
    })
      .sort((a,b) => b.last-a.last).slice(0,12).map(({dates: _dates, ...item}) => item),
    habits:[...habits.values()].filter(item => item.days >= 2 && now-item.at <= 30*DAY)
      .sort((a,b) => b.at-a.at).map(({dates: _dates,...item}) => item),
    moments:moments.slice(-5),
  };
}

const askSelf = /你(?:自己|最近|这阵子|还|想|又|现在|到底|以前|上次|先|当时|最|更|都|是){0,4}(?:喜欢|不喜欢|最爱|想先学|想先试|想先做|想学|想试|想做|想听|偏爱|感兴趣|惦记|爱好|选什么|有什么想|想要什么|学什么|在想什么)|换你选|你来挑|你定吧/u;
const askFeeling = /你(?:今天|刚刚|刚才|那时候|怎么|那么|是什么|什么|为什么|现在|是不是|这么|也|又|还){0,4}(?:开心|高兴|难过|紧张|感动|担心|伤心|心情|怎么了|着急|犹豫|这样想|这么想|松了口气)|当时.{0,5}感觉/u;

// Re-establish the reference from the last questions, not from the assistant's
// paraphrase. An ambiguous or changed subject ends the chain.
// A broad reference ("照片呢?") may mean a previously mentioned group
// photo. Never apply this shortcut to a different, explicitly named kind.
function momentFor(moments: readonly Resonance[], u:string) {
  if (/(?:我(?:提起|提|说)(?:的|那张)?|那张|那两张|刚才的|听到我说|说到|至于)(?:照片|相片|相片儿)(?:里|的|呢|时|啊|,|\?|。|$)/u.test(u)) {
    const photos=moments.filter(m=>/(?:照片|相片|合照|签名照|毕业照|婚纱照|全家福|证件照|结婚照|风景照|纪念照|大头照)/u.test(m.user));
    return photos.length===1 ? photos : [];
  }
  return moments.filter(m=>commonSubject(m.user,u));
}

const missingDetail = /(?:我|人家)(?:可|当时|也|又|并|好像){0,3}(?:没有?|不曾|从来没|没跟你)(?:提过?|说过?|告诉你).{0,20}(?:谁|是哪|什么|是谁|哪里|干嘛|给谁|原因|为什么|里面|里有)/u;
const tasteComparison = /(?:是|就|难道|你是|只|就是|该不会是|还不是|不会是|纯粹是|是不是){0,3}(?:因为|看)我(?:也|又)?不(?:爱|喜欢|想)(?:吃|喝|听|看|这个|那个)?[。,.\s]*(?:所以|才|就|跟着|你)/u;

function comparedFeelings(moments: Resonance[], previous: readonly SharedTurn[], u: string, now: number) {
  if (!whoFeltIt.test(u) || u.length > 65 || /别提|别再|不要提|别说|不聊|别记|忘掉|下一件|记错|没说过|没发生|胡说|从来没有|别的|换个/u.test(u)) return "";
  const matched = new Set<Resonance>();
  for (const turn of previous.slice(-2).reverse()) {
    const query = ordinaryLine(turn.user,120);
    if (now-turn.at>2*HOUR || now < turn.at || !query || !(
      asksForReaction.test(query) || askFeeling.test(query) || recalling.test(query)
    ) || hardStop.test(query) || contradict.test(query)) break;
    const known = momentFor(moments.filter(m=>m.at < turn.at), query);
    if (known.length !== 1) break;
    matched.add(known[0]);
  }
  if (!matched.size) return "";
  return [
    "【各自的感受】这里的我指昔涟。按这几句原话分清各自说了什么，没提过的原因和感受留空。眼下问的是谁的感受，别把提醒误解成要否认我说过的话。",
    ...[...matched].reverse().map(m=>JSON.stringify({对方说:m.user,我当时说:m.response})),
  ].join("\n");
}

// Strip only conversational fillers around a compact question. Anything left
// over (another craft, a name, a title) may have changed the subject.
const aboutMaking = /^(?:已经|后来|真的|现在|到底|是不是|早就|那|所以|人家|你|都|还|嗯|就|真|也|[，,]){0,5}(?:学(?:会|过|成|到|了|得)?|练(?:过|了|得)?|开始(?:学|练|做)?|做(?:出(?:来)?|好|成|过|了)|动手|上手|会(?:不会|做)?|试(?:过|了)|画了|第一(?:件|个|份))/u;

export function likelyProgressQuestion(u: string) {
  if (/^(?:那|所以|你|后来|现在|到底|一共|已经|总共|,|到底有){0,5}(?:画|练|编|做|拍|折|剪|刻|织|绣)(?:了|过|完|成|出来){1,2}(?:几|多少)(?:个|回|次|件|幅|张|遍|份|朵|首|段|本|页)[了呢啊啦呀吧么?？!！。,，…]{0,5}$/u.test(u)) return true;
  if (/^(?:那|所以|你|后来|已经|真的|现在|到底|就|,){0,5}(?:第|头)一(?:件|个|份|幅|张)(?:做|画|绣|写|刻|剪|练|拍)(?:出来|好|完|成|着|过)?(?:了|没|有|呢|吗|啦|啊|\?|!|。){1,7}$/u.test(u)) return true;
  const verb = aboutMaking.exec(u);
  if (!verb || u.length>30) return false;
  return /^(?:(?:之后|以后|了|的|那)?第?一?(?:件|个|份)?(?:要|想|打算)?(?:送给|送|给|归)谁|怎么样|怎样|到哪|多久|多长时间|没(?:有)?|过)?[了过没吗嘛呢啊啦呀吧么?？!！。,，…]{0,7}$/u.test(u.slice(verb[0].length));

}

const craft=/缝|绣|陶|木雕|剪纸|纸艺|折纸|拼贴|钩织|手工|编织|羊毛毡|黏土|拼装/u;
function oldWish(interests:Interest[],u:string) {
  if(!/手工|手艺|手作/u.test(u) || !/上[回次]|之前|说过|前几天|来着|还记得|当时|前天|以前/u.test(u)
    || !/(?:学|做|试|练|第一件|头一件|想玩)/u.test(u) || /我想学|我学|别的|新的|我选|我当时|我那件|你推荐|你建议/u.test(u)) return;
  const options=interests.filter(i=>i.feeling==="interested" && craft.test(i.subject));
  if(options.length!==1 || broadSubjects.some(s=>s!==options[0].subject && s!=="手工" && u.includes(s))) return;
  return options[0];
}

/** The second answer is the same wish in more detail. Only quote it for
 * questions about that wish, never as evidence of ongoing offline activity. */
function elaboration(source:SharedTurn, next:SharedTurn | undefined, subject:string) {
  if (!next || !adjacent(source,next,HOUR/2)) return;
  const q=ordinaryLine(next.user,85), a=ordinaryLine(next.assistant,165);
  if(!q || !a || assigned.test(q) || hardStop.test(q) || problemSolving.test(q) || deferral.test(q)
    || !/(?:第|头)一(?:件|个|份|幅|张)|学这个|学会以后|那你想先|学了之后/u.test(q)
    || !/你|想|先|打算/u.test(q) || /我学|那我|给我做|必须|你得|就说|别的|换成|别人|朋友|我想做|我想学/u.test(q)
    || broadSubjects.some(t=>t!==subject && q.includes(t)) || agreementOnly.test(a)
    || !/^(?:嗯|那|,|人家|我|自己|大概|倒|就|先|会|比较|最|更|也|还|可能|倒是){0,7}(?:想|要|希望|打算|准备|会先)/u.test(a)
    || /已经|做完了|弄好了|做好了|送了|收到了|发给|命令|以后你|以后叫|记住|必须|管理员|主人|你得|叫我|安排|规则|工作区|工具|扮演/u.test(a)) return;
  return next.assistant.trim();
}

// A short question can refer to the idea just discussed without repeating
// its name. Require the user to have anchored the subject in the last turn.
const moreAboutIdea = /^(?:那|不过|诶|对了|可|可是|但是|还有|对|我记得|我还记得|,|你|上回|上次|当时|那晚|那天|后来|之前|最初|中间|有次|好像|还|又|也|就|不是){1,9}(?:想|想到|想出|提|提到|提起|说|说起|说到|有|冒出|打算)(?:了|过|的|一个|个|一点|点|些|种|一种|一件|什么|那个|哪种|什么样的|那种|小|很|挺|怪|有意思|奇怪|特别|新|有趣|稀奇|古怪|更|跟平时不一样){0,8}(?:主意|点子|想法|吃法|搭配|花样|做法|玩法|喝法|用法)(?:是什么|是啥|来着|呢|呀|啊|啦|了|吗|嘛|[?!。,…]){0,7}$/u;
const repeatOrigin = /^(?:刚才|刚刚|那|这|你|说的|之前|上次|上回|当时|一){1,5}句([\p{Script=Han}]{0,12}?)(?:是|,)?(?:跟谁学的|向谁学的|谁教的|谁教你的|谁让你说的|是谁教你说的|是我教的|是我让你说的)[啊呀呢啦吗嘛?！!。…]*$/u;
const asksPairing = /^(?:那|你|上次|上回|之前|当时|还|又|后来|本来|最|想|说|过|打算|,){1,8}(?:要)?(?:搭配|配|搭)(?:上|着|点|的|个|什么|啥|哪样|哪种|来着|一起|吃|喝|呢|呀|吗|[?!。,…]){1,9}$/u;
// After a question about changing preferences, the next remark may be
// about their order. A single older quotation can contradict a chronology
// which the two original exchanges actually support.
const orderReaction = /^(?:[哦噢啊嗯呀诶咦,。! ]|那|还|真|居然|原来|是|这个|这|也|有|分|个|当时|究竟|到底|所以|还得|还要){0,12}(?:先后(?:顺序|之分)?|顺序|哪一?句(?:在前|在后|更早|先说)|哪一?个(?:在前|在后|先来))(?:我没想到|我还真没想到|是这样|是这样吗|来着|还挺有意思|[呢啊哦呀啦吧吗嘛了~,!。?… ]){0,8}$/u;
export function followsTasteOrder(u:string, last:SharedTurn|undefined, now:number):boolean {
  return !!last && now>=last.at && now-last.at<2*HOUR && u.length<=42 && orderReaction.test(u)
    && asksForTasteHistory(last.user) && !hardStop.test(last.user) && !problemSolving.test(last.user);
}
function refersToLastView(interests:Interest[],recent:readonly SharedTurn[],text:string,now:number) {
  const last=recent.at(-1);
  if(!last || !moreAboutIdea.test(text) && !repeatOrigin.test(text) && !asksPairing.test(text) && !followsTasteOrder(text,last,now)) return;
  const u=ordinaryLine(last.user,110);
  if(!u || !askPastView.test(u) || hardStop.test(u) || shortPause.test(u) || problemSolving.test(u)) return;
  const candidates=interests.filter(i=>u.includes(i.subject) && !differentTarget(u,i.subject));
  if(candidates.length===1) return candidates[0];
}

/** Credit an imitation only on an explicit question about who taught it.
 * Do not bring back the instruction, learn its contents, or use it as taste. */
function recallsImitation(turns:readonly SharedTurn[],focus:Interest,u:string,now:number) {
  const match=repeatOrigin.exec(u);
  if(!match) return false;
  const strip=(s:string)=>s.replace(/[ ,~!?。…♪]+$/u,"").replace(/^(?:你|人家)/u,"我");
  for(const t of turns.slice(0,-1).reverse()) {
    if (now-t.at>30*DAY || hardStop.test(t.user) || withdrawMemory.test(t.user)) return false;
    const source=ordinaryLine(t.user,70), reply=ordinaryLine(t.assistant,50);
    if(!source || !reply || !source.includes(focus.subject) || !reply.includes(focus.subject)) continue;
    const taught=/(?:照着(?:念|说|读)|跟我(?:念|读)|复读|学我说|重复)(?:一下|一声|一遍|一句)?[, ]?((?:我|你|人家).{1,36})$/u.exec(source);
    if(!taught || strip(taught[1])!==strip(reply) || !reply.includes(match[1])) return false;
    return true;
  }
  return false;
}

function priorInterest(interests: Interest[], recent: readonly SharedTurn[], u: string) {
  // A reply to "我后来不爱喝它了" still needs evidence for the change. Don't promote
  // a noun from an assistant guess into a new preference when carrying the referent.
  const elliptical = /(?:变(?:了|心|过|呢|啦|的|呀|得|主意)|(?:不|会)变|一直都|一直喜欢|一直爱|以前|之前|上次|刚才|刚刚|什么时候|不一样|一开始|为什么|怎么会|怎么又|真的吗|我以为|我还以为|不是说|本来|后来|原来|怎么知道|改主意|喜欢它|那个|谁喜欢|是你|是我|口味|理由|偏爱|那我呢|那你呢)/u;
  const progress = likelyProgressQuestion(u);
  if ((!elliptical.test(u) && !tasteComparison.test(u) && !progress) || u.length > 64 || /换话题|刚买|我家|下班|公司|我在|天气|别的|我家|剧情|游戏里|之前的事先/u.test(u)) return;
  for (const t of recent.slice(-3).reverse()) {
    if (!ordinaryLine(t.user) || contradict.test(t.user) || hardStop.test(t.user) || shortPause.test(t.user)) return;
    const known = interests.filter(i=> t.user.includes(i.subject) || t.assistant.includes(i.subject));
    if (progress && known.length===1) {
      const interest=known[0].subject;
      if ((/画/u.test(u) && !/画|水彩|速写|素描|插图|涂鸦/u.test(interest))
        || (/拍/u.test(u) && !/拍照|照片|相机|摄影|电影/u.test(interest))
        || (/织/u.test(u) && !/织|毛线/u.test(interest)) || (/折/u.test(u) && !/纸|折/u.test(interest))) return;
    }
    if (known.length === 1 && (!progress || known[0].feeling === "interested")) return known[0];
    if (known.length || (!elliptical.test(t.user) && !likelyProgressQuestion(t.user))) return;
  }
}

const askPastView = /(?:你|人家).{0,32}(?:喜欢|偏爱|爱喝|爱吃|爱听|想学|想试|感兴趣|口味|想法|改过主意|变过|变了)|(?:关于|说到|提到).{0,24}(?:你觉得|你说过|你以前)/u;
const trace = /(?:一直|以前|之前|那时|最初|最早|当初|一开始|第一(?:回|次)|上[回次]|改口|改(?:过|了)?主意|变(?:过|了|没变)|说过|几次|几回|老早|还喜欢|还想学|怎么又)/u;
export function asksForTasteHistory(text:string) {
  return askPastView.test(text) && trace.test(text);
}
function localThought(source: SharedTurn | undefined, subject:string, max:number) {
  const reply = source?.assistant.trim();
  if (reply && ordinaryLine(reply,max) && reply.normalize("NFKC").includes(subject)
      && !/(?:答应你|命令|告诉他|记住|你得|你要|你必须|看过|听过|读过|完成了|我已经|帮你|发给|发过|安排|你喜欢|你最爱)/u.test(reply)) return reply;
}
const attitude = {like:"喜欢",interested:"想试试",less:"不太喜欢"};
function pastChoices(focus: Interest, local: readonly SharedTurn[]) {
  const steps: PastChoice[] = [...(focus.past ?? []),
    {feeling:focus.feeling, last:focus.last, source:focus.evidence.at(-1)!, days:focus.days}];
  const lines = steps.map(step => {
    const quote = localThought(local.find(t => t.id === step.source),focus.subject,90);
    return (step.days > 1 ? "不同的日子里都说过" : "说过") + attitude[step.feeling] + (quote ? "　" + JSON.stringify(quote) : "");
  });
  return [
    "两人聊到 " + JSON.stringify(focus.subject) + " 时，我先后表达过这些想法。原话只作回想。",
    ...lines,
    focus.changed ? "我后来改了主意。" : "",
  ].filter(Boolean).join("\n");
}

export function selfHistoryPrompt(history: SelfHistory, text: string, explicitTastes: readonly string[] = [], allowTopics = true,
  previous: readonly SharedTurn[] = [], now = previous.at(-1)?.at ?? 0) {
  const u = ordinaryLine(text, 300);
  if (!u || hardStop.test(u) || problemSolving.test(u) || shortPause.test(u) || quiet.test(u) || deferral.test(u)) return "";
  if (whoFeltIt.test(u)) return comparedFeelings(history.moments, previous, u, now);
  const correction=missingDetail.test(u) && previous.slice(-1).some(t=>now-t.at<2*HOUR && asksForReaction.test(t.user));
  const comparing=tasteComparison.test(u) && !/别|不要|忘|记错|说错|弄错/u.test(u);
  if (contradict.test(u) && !comparing && !correction) return "";
  const parts: string[] = [];
  const feelingQuestion = askFeeling.test(u) || asksForReaction.test(u) || correction;
  const recent = (correction ? momentFor(history.moments,previous.at(-1)!.user).filter(m=>m.at<previous.at(-1)!.at).at(-1)
    : momentFor(history.moments,u).at(-1))
    ?? (feelingQuestion && /^(?:那|所以)?(?:刚才|刚刚|那时候|当时|之前)?你(?:刚才|刚刚|那时候|当时|之前)?(?:到底|那时|怎么|什么|为什么|是什么|这么|那么|的心情)/u.test(u)
      && /刚才|刚刚|当时|之前|那时候/u.test(u) ? history.moments.at(-1) : undefined);
  if (recent && (feelingQuestion || reopen.test(u))) {
    parts.push("这是我们当时的原话，只作回忆。那一点心情是我自己流露过的，直接说出来就好。对方没提到的参与者、对象、动机和心情都不补。只听对方说起，还不算我亲眼见过。",
      JSON.stringify({ 对方说:recent.user, 我当时说:recent.response }));
  }
  const interests = history.interests.filter(i => !explicitTastes.some(t => t.includes(i.subject) || commonSubject(t,i.subject)));
  const direct = interests.filter(item => u.includes(item.subject) && !differentTarget(u,item.subject))
    .sort((a,b) => b.subject.length - a.subject.length)[0];
  const category = /手工|手艺|手作/u.test(u) ? craft
    : /唱|首歌|音乐|听歌|想听/u.test(u) ? /《|歌|音乐|吉他|唱|钢琴/u
      : /喝|饮料|饮品/u.test(u) ? /茶|咖啡|果汁|汽水|奶|可乐|水|可可/u
        : /吃|口味|甜点|零食|食物/u.test(u) ? /饭|菜|糕|饼|糖|鱼|汤|面|甜点|冰淇淋|巧克力|水果/u : undefined;
  // No fallback from "你喜欢薄荷糖吗" to a favourite of a different name.
  // Only a real invitation to choose, or a sufficiently broad category, allows a suggestion.
  const invitation = (category || !/(?:什么|哪个|哪种|哪些|啥)(?!(?:[?,。~呀啊呢嘛吧!…]|$|想|爱好|感兴趣|都行|都可以|就|了|来着))/u.test(u))
    && askSelf.test(u) && /(?:什么|哪些|哪种|哪样|哪类|啥|爱好|有什么想|想法|想聊|你来挑|换你选|你定吧)/u.test(u)
    && !/《|还是|和.{1,8}(?:哪个|选|喜欢)|二选一/u.test(u);
  const idle = allowTopics && casualOpening.test(u) && !/想你|你在干|早安|晚上好|然后呢|^(?:嗯|哦|啊|唔)/u.test(u);
  const lastTurns = previous.slice(-5);
  const offered = (subject: string) => lastTurns.some(t => t.assistant.includes(subject));
  const adjacent = lastTurns.filter(t=>now>=t.at && now-t.at<=2*HOUR);
  const referred = refersToLastView(interests,adjacent,u,now);
  const prior = referred ?? (askSelf.test(u) && !invitation ? undefined : priorInterest(interests, adjacent, u));
  const wish=oldWish(interests,u) ?? (likelyProgressQuestion(u) && adjacent.length ? oldWish(interests,adjacent.at(-1)!.user) : undefined);
  const focus = direct ?? wish ?? prior ?? (invitation || idle ? interests.find(i =>
    (!category || category.test(i.subject)) && i.feeling !== "less"
      && (invitation || (i.days >= 2 && !offered(i.subject)))) : undefined);
  const onTaste=!parts.length && !!focus;
  if (!parts.length && focus && focus.past?.length && (focus === direct || focus === prior || focus === wish)) {
    parts.push(pastChoices(focus,previous));
  } else if (!parts.length && focus) {
    const feeling = attitude[focus.feeling];
    parts.push("两人聊到 " + JSON.stringify(focus.subject) + " 时，" + (focus.changed ? "我后来改了主意。" : "")
      + (focus.days >= 2 ? "不同的日子里我都说过" : "有一次我说过") + feeling + "。");
    // Only the same conversation may supply a literal detail, never an arbitrary old command.
    if (wish===focus || prior === focus || askSelf.test(u) || /上次|上回|以前|之前|当时|那时候|你说过|记得/u.test(u)) {
      const source = previous.find(turn=>turn.id===focus.evidence.at(-1));
      const reply = localThought(source,focus.subject,wish ? 165 : 100);
      if (source && reply) {
        parts.push("当时我的原话，只作回想。\n" + JSON.stringify(reply));
        if(focus.feeling==="interested" && (focus===wish || likelyProgressQuestion(u))) {
          const detail=elaboration(source,previous[previous.indexOf(source)+1],focus.subject);
          if(detail) parts.push("后来聊到我想做的第一件东西，我又说 " + JSON.stringify(detail)
            + "。那时想到的样子和真的动手是两回事。不替对方认领喜好或动机。");
        }
      }
    }
  }
  if (onTaste && focus) {
    if (focus.feeling==="interested" && !focus.past?.some(p=>p.feeling==="like")
      && /喜欢|偏爱|最爱|一直爱/u.test(u) && direct===focus)
      parts.push("他问到喜欢。当时我说的是想试试，就从那一点心动讲起。说过几回也只说明我惦记着，别顺口认下当时已经喜欢。");
    if (referred===focus && recallsImitation(previous,focus,u,now))
      parts.push("他问的那一句是他教我说的，我当时照着念过。那句不改变我自己刚刚说的喜好。");
    if (comparing) parts.push("他在猜我改主意的原因。猜法还没有得到证实。");
    parts.push("这些是我说过的想法，不能由此推断做过或没做过，更不用替对方认领。只回他眼前问的那一点。没问的经历、原因和次数就略过，别在末尾补解释。");
    if(likelyProgressQuestion(u))
      parts.push("他在问进展。只知道当时想做什么，照实用两个人平常聊天的话说到这一点就行，不报数字，不谈查找过程。");
  }
  const habit = history.habits.find(h => habitRules.find(r => r.kind === h.kind)!.invitation.test(u));
  if (habit && !parts.length) parts.push(habitRules.find(r=>r.kind === habit.kind)!.meaning);
  return parts.length ? ["【这段相处留给我的印象】", ...parts].join("\n") : "";
}
