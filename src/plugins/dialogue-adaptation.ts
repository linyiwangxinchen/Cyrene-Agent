import type { CompanionLearningTopic } from "../shared/companion";
import type { DialogueHistory } from "./dialogue-learning";

/** Only the host receives these directions, after scope, consent and source checks. */
export type DialoguePreferences = Partial<Record<CompanionLearningTopic, "less" | "more">>;

export function dialogueFits(quote: string, move?: string, strategy?: string, preferences?: DialoguePreferences) {
  if (!preferences) return true;
  const description = move ?? "";
  if (
    preferences.questions === "less" &&
    (/[?？]|[吗么嘛呢][。！…~～ ]*$/u.test(quote) ||
      /(?:再|顺势|顺口|接着|最后|反过来|结尾|轻轻|补|接|用)(?:一[个句])?(?:追问|提问|反问|问句|问[一句对回])/u.test(
        description
      ))
  )
    return false;
  if (preferences.length === "less" && ([...quote].length > 24 || /长句|铺开|铺陈|展开说明|逐条/u.test(description)))
    return false;
  if (preferences.nicknames === "less" && /宝贝|亲爱的|宝宝|乖乖|老婆|老公|小可爱|昵称|爱称/u.test(quote + description))
    return false;
  if (
    preferences.flourishes === "less" &&
    /[♪♫♡❤]|[!！~～…]{2,}|抒情|拖长|叠词|撒娇|拟人|比喻|尾音|铺陈/u.test(quote + description)
  )
    return false;
  if (
    preferences.support === "less" &&
    (strategy === "reassure" || /建议|劝对方|给.{0,3}办法|开导|分析问题/u.test(description))
  )
    return false;
  return true;
}

const clauses = (text: string) =>
  text
    .split(/[,，。!！?？；;…\n]+/u)
    .map((s) => s.trim())
    .filter(Boolean);
const stance = /^(?:那|嗯|可|要是|换作|换|让我|但|要|对)?(?:我(?!们)|私心|个人更|偏爱|更喜欢|倒是想|选|投|就要)/u;
const pivot = /^(?:可是?|但(?:是)?|偏偏|就是|不过|结果|反倒|居然|还以为|倒是|才发现|没想到|谁知道|反而|只是)/u;
function contour(text: string) {
  const pieces = clauses(text);
  const at = pieces.findIndex((p) => stance.test(p));
  const n = [...text.replace(/[\p{P}\p{Z}\p{C}\s]/gu, "")].length;
  return {
    size: n < 10 ? 0 : n < 24 ? 1 : 2,
    n,
    parts: Math.min(3, pieces.length),
    question: /[?？]|[吗么嘛呢][。！…~～ ]*$/u.test(text),
    stance: at < 0 ? "none" : at === 0 ? "first" : "later",
    pivot: pieces.slice(1).some((p) => pivot.test(p)),
    tail: pieces.length >= 2 && [...pieces.at(-1)!].length <= 3,
  };
}

type Contour = ReturnType<typeof contour>;
function similarity(a: Contour, b: Contour) {
  if (a.question !== b.question || a.parts !== b.parts || Math.abs(a.size - b.size) > 1) return 0;
  if (a.stance !== b.stance || a.pivot !== b.pivot) return 0;
  return a.size === b.size && a.tail === b.tail ? 1 : 0.55;
}

const reject =
  /(?:这|刚才|刚刚|你这|上面)(?:个|样|么|种|次|句|一|的|说|那|段|话|条|回|接|答|得|法|语气|方式|太|好|真|很|有点){1,14}(?:尬|油|做作|生硬|像客服|像机[器械]|不自然|别扭|我不喜欢|过头)|^(?:别再?|不要|不喜欢)(?:这样|这么|那样)(?:接|回答|回我|说话)/u;
const endorse =
  /(?:这|刚才|刚刚|你这|上面)(?:个|样|么|种|次|句|一|的|说|那|段|话|条|回|接|答|得|法|语气|方式|就|比|真|更|很|好|挺){1,14}(?:自然|顺耳|舒服|像你|我喜欢|很妙|有意思|好笑)|(?:我喜欢|我就喜欢)你(?:这样|这么|刚才那样)(?:接|回答|回我|说话)/u;

function assessment(text: string) {
  // Never turn a third-party quote, a request to edit text, silence, or a laugh into reinforcement.
  const line = text.trim();
  if (
    line.length > 88 ||
    /[“”"‘’『』「」`>？?]|(?:他说|她说|说过|转述|引号|模仿|要是|假设|假如|如果|修改|重写|这段文字|台词|原话|没说|没觉得|也不算|不是说)/u.test(
      line
    )
  )
    return 0;
  if (reject.test(line)) return -1;
  return !/不|没|别|但是|可是|然而|只限|就这次/u.test(line) && endorse.test(line) ? 1 : 0;
}

export function dialogueFeedback(history: DialogueHistory, purposes: (text: string) => string[]) {
  // Feedback describes the preceding answer, not the user's next message.
  // Recalculate for the active transcript only. No new user record or copied words.
  const visible = history.slice(-12);
  const rows = visible
    .slice(1)
    .flatMap((next, i) => {
      const signal = assessment(next.user);
      if (!signal || visible[i].assistant.length > 180) return [];
      const intents = purposes(visible[i].user);
      if (!intents.length) return [];
      return [{ signal, intents, shape: contour(visible[i].assistant), age: visible.length - i - 2 }];
    })
    .reverse();
  return (quote: string, shared: string[]) => {
    if (!shared.length || !rows.length) return 0;
    const shape = contour(quote);
    for (const row of rows) {
      if (!row.intents.some((k) => shared.includes(k))) continue;
      const match = similarity(shape, row.shape);
      if (!match) continue;
      if (match === 1 && row.signal < 0) return -Infinity;
      return (row.signal < 0 ? -3 : 2.25) * match * (1 - row.age / 20);
    }
    return 0;
  };
}

/** Infer an order or a change of pace only when it is observable across
 * independent exchanges. Frequencies are per thread/video, never by likes. */
export function commonTransition(examples: readonly { quote: string; leadSize: number }[]) {
  if (examples.length < 2) return "";
  const shapes = examples.map((s) => ({ ...contour(s.quote), leadSize: s.leadSize }));
  const supported = (fn: (s: (typeof shapes)[number]) => boolean) =>
    shapes.filter(fn).length >= Math.max(2, Math.ceil(shapes.length * 0.75));
  if (supported((s) => s.pivot)) return "前面顺着说，转折留在后半句";
  if (supported((s) => s.stance === "first" && s.parts > 1)) return "先亮自己的选择，再补一句缘由";
  if (supported((s) => s.stance === "later")) return "先接眼前的细节，后半句才说自己怎么想";
  if (supported((s) => s.tail)) return "把落点留给最后几个字";
  if (supported((s) => s.leadSize >= 12 && s.n * 2 <= s.leadSize)) return "对方铺得长，接的人只挑其中一点短答";
  if (supported((s) => s.n >= s.leadSize * 2 && s.parts >= 2 && !s.question))
    return "对方只递一句，接的人自己往下多说了一点";
  return "";
}
