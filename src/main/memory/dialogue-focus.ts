/** Only first-party declarative turns can correct facts. Keep both sides
 * and the original quote so retrieval and extraction agree on what changed. */
export interface Correction { before: string; after: string }
export function readCorrection(raw: string): Correction | undefined {
  const text = raw.normalize("NFKC").trim();
  if (!text || text.length > 180 || /[?？“”「」『』\x60"\n]|(?:吗|么|吧)[。!]*$|是不是|要不是|如果|假如|比如|举例|好像|可能|也许|https?:|[\\/]/iu.test(text)) return;
  const body = text.replace(/^(?:不对|你记错了|你记反了|我说错了|更正一下|纠正一下|记反了|说反了)[,\s]*/u, "");
  const direct = /^(?:不是|别记成)\s*([^,。!]{2,40})[,\s]+(?:而是|应该是|是)\s*([^,。!]{1,60})[。!]*$/u.exec(body);
  const reverse = /^(?:我说的是|我指的是|应该是|是)\s*([^,。!]{1,60})[,\s]+(?:而)?不是\s*([^,。!]{2,40})[。!]*$/u.exec(body);
  if (!direct && !reverse) return;
  const plain = (s: string) => s.trim().replace(/(?<=[\p{Script=Han}]{2})[啦呀啊哦呢]$/u, "");
  const before = plain(direct ? direct[1] : reverse![2]).toLowerCase();
  const after = plain(direct ? direct[2] : reverse![1]);
  if (before.length < 2 || !after || after.toLowerCase().includes(before) || /^(?:只有|因为|为了|说|让你|想要|不想|所有)/u.test(before)) return;
  return { before, after };
}

const reset = /^(?:(?:嗯+|好[吧啦了]?|行[吧了]?|算了|诶|唉|那就|我们|我|咱们|咱俩|先|请)[,、\s]*){0,4}(?:换(?:一)?个?话题|不(?:想)?(?:再|继续)?(?:聊|说|提)(?:了|这个|那|这件|这事|这些|这话题|这段)|别(?:再)?提|不说这个|打住|翻篇|别翻旧账|不要回忆|new topic\b|drop (?:it|that)\b)/iu;

/** A boundary ends the previous search. Only an explicit new request can
 * open retrieval again in the *same* turn. The conversation itself is intact. */
export function splitRecallTurn(raw: string) {
  const line = raw.normalize("NFKC").trim();
  const boundary = reset.exec(line);
  if (!boundary) return { line, reset:false };
  const next = line.slice(boundary[0].length).split(/[,。!;?\n]+/u).slice(1).join("，").trim();
  const reopen = /^(?:(?:还是|那就|咱们|我们|你|能不能|来|给我|再|帮我)\s*){0,3}(?:讲讲|说说|聊聊|还记得|记得|想听|找找|查查|上次|之前|昨天|说回|接着聊|回到)/u.test(next);
  return { line:reopen ? next : "", reset:true };
}

// Identify the subject independently of the disputed value. Used only to keep
// unrelated history visible. A lexical match can never authorize a replacement.
export function asksForOtherSubject(query:string, terms:readonly string[] | undefined, ...lines:(string|undefined)[]) {
  if(!terms?.length)return false;
  const clean=(s:string)=>terms.reduce((v,t)=>t?v.replaceAll(t," "):v,s.normalize("NFKC").toLowerCase())
    .replace(/我的|我们|你的|上次|最近|那个|这个|记得|哪儿|哪里|什么|现在|明天|今天|昨天|的是|去了|怎么|后来/gu," ");
  const words=clean(query).match(/[\p{Script=Han}]{2,}|[a-z]{4,}/gu)??[];
  const content=lines.map(line=>clean(line??"")).join(" ");
  return words.some(word=>/[a-z]/u.test(word)?content.includes(word):
    [...word.matchAll(/(?=([\p{Script=Han}]{2}))/gu)].some(m=>content.includes(m[1])));
}
