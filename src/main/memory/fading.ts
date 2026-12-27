import type { L2Memory } from "./memory-types";

const day = 86400000;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const sensitive =
  /电话|住址|身份证|密码|口令|密钥|账号|密保|验证码|病历|诊断|自伤|自杀|银行卡|邮箱|地址|承诺|约定|永远|不能忘|不要忘|@|https?:|\d{6}|password|secret|token|phone/i;
const generic =
  /^(当时|这个|那个|我们|他们|今天|明天|昨天|以前|之前|有点|那天|后来|以后|一起|上次|喜欢|用户|昔涟|事情|时候|下雨|天气|记得|去了|自己|有个|一个|之前的|这次|然后|someone|when|that|this|with)$/i;
export function cuesOf(m: L2Memory) {
  if (
    m.isPinned ||
    m.weight >= 60 ||
    (m.status !== "active" && m.status !== "aging") ||
    m.conflictWith?.length ||
    m.consolidationPending ||
    m.isSummary ||
    m.subEntryIds?.length ||
    m.basis?.stability !== "one_off" ||
    m.basis.certainty !== "explicit" ||
    m.basis.attribution !== "user_explicit" ||
    m.mentionKind !== "fact" ||
    sensitive.test(m.content + " " + m.triggerText + " " + (m.sourceQuote ?? ""))
  )
    return [];
  const words = [...new Set((m.keywords ?? []).map(normalize))].filter(
    (s) =>
      /^[\p{Script=Han}]{2,6}$|^[a-z]{4,18}$/u.test(s) &&
      !generic.test(s) &&
      normalize(m.content).includes(s) &&
      normalize(m.sourceQuote || m.triggerText).includes(s)
  );
  const chosen: string[] = [];
  for (const w of words.sort((a, b) => b.length - a.length)) {
    if (!chosen.some((v) => v.includes(w) || w.includes(v))) chosen.push(w);
    if (chosen.length === 2) break;
  }
  return chosen;
}
/** Retain only an emotion explicitly named by the owner, never infer a mood from a topic. */
function statedTone(m: L2Memory) {
  const match = m.sourceQuote?.match(
    /我(?:当时|那时|那天)?(?:有点|很|觉得|挺)?(高兴|开心|安心|平静|紧张|失落|难过|遗憾)(?:[了的，。！,.! ]|$)/u
  );
  return match?.[1];
}
export function matchEvent(items: L2Memory[], text: string) {
  const q = normalize(text);
  if (
    !q ||
    q.length > 1024 ||
    /记错|搞错|不对|不是|更正|纠正|别提|别记|忘掉|别再|换个话题|不想|forget|wrong|mistake/iu.test(q)
  )
    return;
  const hits = items.filter((m) => {
    const cues = cuesOf(m);
    return (
      cues.length === 2 &&
      cues.every((c) => q.includes(c)) &&
      (cues.join("").length >= 5 || /那天|那回|还记得|上次|当时|那次|remember/iu.test(q))
    );
  });
  if (hits.length === 1) return hits[0];
}
/** The observation clock starts at upgrade for legacy rows. Reads do not advance it. */
export function observeEvents(items: L2Memory[], at: number, text: string, sourceKey: string) {
  const hit = matchEvent(items, text);
  let changed = false;
  for (const m of items) {
    const cues = cuesOf(m);
    if (!cues.length) continue;
    const prior = m.recall;
    const start = prior?.observedSince ?? at;
    if (!prior) {
      m.recall = { visibility: "normal", observedSince: start, cues };
      changed = true;
    }
    if (
      m === hit &&
      sourceKey &&
      sourceKey !== prior?.mentionRef &&
      at >= (prior?.lastVerifiedMentionAt ?? start)
    ) {
      m.recall = {
        visibility: "normal",
        observedSince: start,
        lastVerifiedMentionAt: at,
        mentionRef: sourceKey,
        cues,
      };
      changed = true;
    } else if (
      prior?.visibility === "normal" &&
      at - (prior.lastVerifiedMentionAt ?? start) >= 90 * day &&
      cues.length === 2
    ) {
      m.recall = { ...prior, visibility: "faded", fadedAt: at, cues, tone: statedTone(m) };
      changed = true;
    }
  }
  return changed;
}
export function panelMemory(m: L2Memory): L2Memory {
  if (m.recall?.visibility !== "faded") return m;
  const { id, createdAt, isPinned, status, weight } = m;
  const cues = cuesOf(m);
  return {
    id,
    createdAt,
    isPinned,
    status,
    weight,
    content: cues.join(" · "),
    triggerText: "",
    sourceConversationId: "",
    lastAccessedAt: 0,
    accessCount: 0,
    recall: { visibility: "faded", observedSince: 0, cues, tone: statedTone(m) },
  };
}
