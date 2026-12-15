import type { MemoryBasis } from "./memory-types";

/** Classification only narrows the claims the model can make. No new fact or
 * timestamp is created from the wording of a quote. */
export const timeLimited = /(?:仅限|仅仅|只有|就|只在|只限)?(?:这回|这一次|这次|今天|今晚|那次|那天|这两天|暂时|临时|偶尔|难得|破例|先凑合|一时兴起|这阵子|这段时间|最近几天|先不)|\b(?:just today|this time|temporarily|for now|only tonight)\b/iu;
const enduring = /从(?:今天|现在|这周|这次)起|从(?:现在|今天|这次)开始|往后|以后都|再也不|改成长期|一直以来|\b(?:from now on|no longer)\b/iu;
const change = /改成|改为|改叫|改名|换成|换到|换了|改喝|改吃|改用|改主意|不再|再也不|记错|说错|纠正一下|更正|(?:其实|现在|后来|已经|以后).{0,10}(?:不|改|换|搬|戒|变|定|更喜欢|才是)|不.{0,7}了(?:[，。!！,]|$)|不是.{1,28}(?:而?是|是说)|\b(?:instead|switched|correction|no longer|actually I)\b/iu;
const intention = /打算|准备(?:去|要|把|做|试|买|换|学|开始)|计划|想要|想试|希望能|有空(?:再|想)|等.{0,12}(?:就|再)|下次(?:要|想|准备)|明天.{0,8}(?:去|会|要)|\b(?:plan to|going to|want to|intend to)\b/iu;
const outcome = /(?:已经|终于|总算|后来|刚刚|刚才).{0,25}(?:了|完|好|过)|搞定了|结束了|做好了|收到了|通过了|取消了|没去成|没买成|\b(?:finished|cancelled|completed|got it)\b/iu;
const thirdParty = /(?:朋友|同事|同学|室友|[老我咱]?[爸妈哥姐弟妹]|家人|邻居|网友|他|她|别人)(?:说|叫|觉得|喜欢|不爱|不想|最近|平时|想要|在用|买了|打算|其实)|(?:转述|转发|听说|举例|台词|假设|扮演|小说里|剧本里|故事里|开玩笑|逗你的)|\b(?:he said|she said|my friend|hypothetically)\b/iu;
const conjecture = /也许|说不定|大概|可能会|或许|考虑中|不一定|我猜|还没定|如果|假如|没想好|\b(?:maybe|perhaps|might|unsure)\b/iu;
export const habitual = /平时|平常|通常|习惯|一直|向来|一贯|每天|每次|每周|最喜欢|最爱|偏爱|总是|一般(?:都|会)|从来|\b(?:usually|always|every day|favorite)\b/iu;
export const preference = /喜欢|更爱|爱[喝吃听看]|爱好|偏好|习惯|默认|偏爱|讨厌|不爱|不喝|不吃|不再|平时|一般都|\b(?:prefer|like|love|dislike|hate|usual)\b/iu;
export const revisionQuestion = /以前|最初|那时|那会|当时|后来|怎么变|为什么|变过|改过|最早|一开始|原先|原来|变迁|对比|变化|先后|过去|上次|\b(?:used to|before|changed|originally|earlier|why)\b/iu;

export function describeExperience(quote: string, basis?: MemoryBasis) {
  const text = quote.trim().normalize("NFKC");
  const indirect = thirdParty.test(text) || basis?.attribution === "assistant_inferred";
  const speculative = basis?.certainty === "inferred" || basis?.certainty === "uncertain" || basis?.attribution === "mixed"
    || conjecture.test(text) || /[?？]$/u.test(text);
  const temporary = basis?.stability === "one_off" || (!enduring.test(text) && timeLimited.test(text));
  const planned = intention.test(text) && !outcome.test(text);
  const revised = !indirect && !speculative && !temporary && !planned && (change.test(text) || enduring.test(text));
  const ordinary = !indirect && !speculative && !temporary && !planned
    && (basis?.stability === "stable" || habitual.test(text));
  const note = indirect ? "涉及转述或举例，勿归给本人"
    : speculative ? "当时未确定" : planned ? "当时的打算，结果未知"
    : temporary ? "仅限那一次或当时" : revised ? "后来的明确变动"
    : basis?.stability === "situational" ? "限于当时情境" : "";
  return { indirect, speculative, temporary, planned, revised, ordinary, note };
}

const segmenter = new Intl.Segmenter("zh", {granularity:"word"});
const generic = new Set(("一杯 那台 那家 最爱 哪儿 叫作 帮我 记不记得 上回 上次 那个 第一 这是 前面 还要 这是 记得 一个 就是 叫做 名字 讨论 这件 上个 似的 那么 一点 其实 这个 其实 变了 最近 这会 还会 经常 记住 提过 之前 提到 平常 往常 通常 经常 因此 今天 昨天 明天 昨晚 现在 以后 以前 后来 最近 当时 之前 还有 不过 开始 最后 过去 今年 这次 那次 那天 这么 怎么 什么 什么样 为什么 哪里 时候 那个 这个 事情 东西 名字 哪里 那个 已经 之前 其实 但是 一下 刚才 还是 不要 不再 有个 现在 刚刚 觉得 想起 有点 似乎 记得 记住 记错 知道 喜欢 讨厌 真的 偏好 平时 最爱 通常 准备 习惯 一直 一起 很多 更喜欢 没有 想要 不是 一般 常用 每天 每周 后来 一直 自己 我们 你们 一个 这些 那些 之前 人家 用户 能不能 需要 说过 提到 继续 还有 然后 结果 到底 那么 本来 打算 因为 如何 干嘛 原来 哪个 最初 现在 经常 可以 应该 这样 最好 总算 完成 最后 我的 选择 从来 最近 换成 换了 改成 变成 about like usually your what that this used when the how did want before myself from because they told have can't today would now previous only").split(" "));

/** Complete words prevent a loose two-character overlap from establishing
 * identity, e.g. “咖啡” vs “咖啡机”. Rare titles and identifiers stay intact. */
export function experienceAnchors(input: string): Set<string> {
  const text = input.slice(0, 900).normalize("NFKC").toLowerCase();
  const result = new Set<string>();
  for (const title of text.matchAll(/[《「【『“]([^》」】』”\n]{2,32})[》」】』”]/gu)) result.add(title[1]);
  // ICU splits uncommon two-character names into individual characters.
  // Recover only adjacent content characters, never arbitrary substrings of
  // another noun (or a stop word on either side).
  const words = [...segmenter.segment(text)];
  const single = (s:string) => /^\p{Script=Han}$/u.test(s)
    && !/[一这那是的也个跟和才了过还它他她我你想就很去来在有不喝吃看说把给让要吗呢啊叫了都再用先更好之前没到从会着得可太真最但才请被新去又哪吧呀只嘛]/u.test(s);
  for (const [i,item] of words.entries()) {
    const word = item.segment;
    const next = words[i+1]?.segment ?? "";
    if (single(word) && single(next) && !generic.has(word+next)) result.add(word+next);
    if (!item.isWordLike || word.length < 2 || generic.has(word) || /^[0-9]+$/u.test(word)
      || (/^[a-z]+$/u.test(word) && word.length < 3)) continue;
    if (/^[机杯壶馆豆粉店箱架套盘包厂]$/u.test(next)) result.add(word+next);
    else result.add(word);
  }
  return result;
}
export function overlap(a: ReadonlySet<string>, b: ReadonlySet<string>): string[] {
  return [...a].filter(key => b.has(key));
}
