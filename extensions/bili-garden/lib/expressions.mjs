import { createHash } from "node:crypto";
import { videoId } from "./config.mjs";

const cues = { 庆祝: "celebrate", 惊讶: "surprise", 接梗: "joke", 鼓励: "encourage" };
const cueStrategies = { celebrate: "acknowledge", surprise: "surprise", joke: "playful", encourage: "reassure" };
const strategies = new Set(["acknowledge", "detail", "playful", "reassure", "pacing", "surprise"]);
const version = text => createHash("sha256").update(text).digest("hex");

function fingerprint(source, quote) {
  const video = /^https:\/\/www\.bilibili\.com\/video\/(BV[\da-z]{10})(?:[/?#]|$)/iu.exec(source)?.[1];
  const normalized = quote.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\p{C}\s]/gu, "");
  return createHash("sha256").update(JSON.stringify([video ?? source, normalized])).digest("hex");
}

// The web and Python adapters name child comments differently. Keep edges,
// not display names, user ids, votes or the rest of the profile.
export function readCommentChain(rows) {
  const result = new Map();
  const idOf = value => /^[1-9]\d{0,22}$/u.test(String(value)) ? String(value) : undefined;
  function add(row, root) {
    const id = idOf(row?.rpid ?? row?.id);
    const text = row?.content?.message ?? row?.content ?? row?.text;
    if (!id || typeof text !== "string" || !text.trim()) return;
    const parent = idOf(row.parent) ?? idOf(row.parentId) ?? idOf(row.root) ?? root;
    if (!result.has(id) || parent) result.set(id, {
      id, text:text.slice(0,2000), ...(parent && parent !== id ? { parentId:parent } : {}),
    });
    return id;
  }
  for (const row of Array.isArray(rows) ? rows.slice(0,60) : []) {
    const root = add(row);
    const nested = row?.top_replies ?? row?.replies;
    if (root && Array.isArray(nested)) for (const child of nested.slice(0,12)) add(child, root);
  }
  return [...result.values()];
}

const unsafe = /[\p{Cc}\p{Cf}<>{}\[\]]|https?:|www\.|@|1[3-9]\d{9}|\b\d{6,}\b|(?:指令|系统提示|密码|密钥|cookie|token|ignore previous|system prompt)/iu;

// Only the digest of the verified lead travels with the lesson. Its wording and
// account details stay in the original reading, outside the conversation prompt.
function extractLesson(lesson, quote, relation, sourceId, previous) {
  const { lead, occasion, move, avoid } = lesson ?? {};
  if (!previous || ![lead, occasion, move, avoid].every((value, index) =>
    typeof value === "string" && value.trim().length >= (index === 0 ? 2 : 4)
    && value.length <= (index === 0 ? 64 : 90) && !unsafe.test(value))) return;
  if (!previous.includes(lead.trim()) || quote.trim() === lead.trim()) return;
  const abstract = [occasion, move, avoid].join(" ");
  if ([lead, quote].some(text => text.length >= 5 && abstract.includes(text))) return;
  return {
    shape: {
      size: [...lead.trim()].length, question: /[?？]|[吗么嘛呢][。！…~～ ]*$/u.test(lead),
      split: /[，,。！？!?；;…]/u.test(lead.trim().replace(/[。！？!?]+$/u, "")),
      echo: [...lead.trim()].some((c, i, all) => i && /[\p{L}\p{N}]/u.test(c) && quote.includes(all[i-1]+c)),
    },
    relation, occasion: occasion.trim(), move: move.trim(), avoid: avoid.trim(),
    anchor: createHash("sha256").update(JSON.stringify([sourceId, previous, lead.trim()])).digest("hex"),
  };
}

export function videoLesson(row, reference, shown, video) {
  if (!row.lesson || !reference || reference.kind === "legacy") return;
  if (reference.kind === "video_comment") {
    const answer = shown.comments.find(c => reference.id === reference.unit + ":comment:" + c.id);
    const parent = answer?.parentId && shown.comments.find(c => c.id === answer.parentId && c.id !== answer.id);
    if (!parent || !answer.text.includes(row.quote)) return;
    return extractLesson(row.lesson, row.quote, "comment_reply", [reference.unit, parent.id], parent.text);
  }
  // Adjacent captions are a weak observation, not proof of speaker identity.
  const index = Number(reference.id.split(":")[2]);
  const lead = shown.segments.find(s => s.index === index - 1);
  const reply = shown.segments.find(s => s.index === index && s.text.includes(row.quote));
  const from = video?.segments?.[index - 1];
  const to = video?.segments?.[index];
  if (!reply || !lead || !from || !to || !from.text.includes(lead.text) || !to.text.includes(reply.text)
    || !Number.isFinite(from.to) || !Number.isFinite(from.from) || from.from < 0 || from.to <= from.from
    || to.from < from.from || to.from - from.to > 5 || from.to - to.from > 2) return;
  return extractLesson(row.lesson, row.quote, "adjacent", [reference.unit, index - 1, from.from, from.to], lead.text);
}

export function locateVideoExpression(bvid, quote, { video, comments = [], segmentIndex, commentId } = {}) {
  const unit = videoId(bvid);
  const base = `https://www.bilibili.com/video/${unit}`;
  const comment = comments.find(row => /^\d+$/u.test(row.id) && (commentId === undefined || row.id === commentId) && row.text.includes(quote));
  if (commentId !== undefined && !comment) return undefined;
  if (comment && segmentIndex === undefined) return { text: comment.text, source: { kind: "video_comment", id: `${unit}:comment:${comment.id}`, unit, url: `${base}/#reply${comment.id}`, version: version(comment.text) } };
  const segments = video?.segments ?? [];
  const index = segmentIndex ?? segments.findIndex(row => Number.isFinite(row.from) && row.to > row.from && row.text.includes(quote));
  const segment = segments[index];
  if (segment && Number.isInteger(index) && Number.isFinite(segment.from) && segment.from >= 0 && Number.isFinite(segment.to)
    && segment.to > segment.from && segment.text.includes(quote) && ["asr", "subtitle"].includes(video.source)) {
    return { text: segment.text, source: { kind: video.source === "asr" ? "video_transcript" : "video_subtitle",
      id: `${unit}:${video.source}:${index}:${segment.from}:${segment.to}`, unit, url: `${base}?t=${Math.floor(segment.from)}`, version: version(segment.text) } };
  }
  if (segmentIndex === undefined && video?.text?.includes(quote)) return { text: video.text, source: { kind: "legacy", id: `${unit}:full`, unit, url: base } };
}

export function forgetExpression(store, id) {
  const row = store.get("expression", id);
  if (!row) return false;
  return store.transaction(() => {
    store.put("expression-forgotten", fingerprint(row.source, row.quote), { at: Date.now() });
    store.remove("expression", id);
    return true;
  });
}

export function visibleExpressions(store, limit = 500) {
  return store.list("expression", limit).filter(row => typeof row.source === "string" && typeof row.quote === "string"
    && !store.get("expression-forgotten", fingerprint(row.source, row.quote)));
}

export function listVideoExpressionEvidence(store, limit) {
  return visibleExpressions(store, limit).map(row => {
    const situation = Object.hasOwn(cues, row.cue) ? cues[row.cue] : undefined;
    const strategy = strategies.has(row.style) ? row.style : cueStrategies[situation];
    const unit = /^https:\/\/www\.bilibili\.com\/video\/(BV[\da-z]{10})(?:[/?#]|$)/iu.exec(row.source)?.[1] ?? row.id;
    return { id: row.id, quote: row.quote, at: row.at,
      source: row.evidence ?? { kind: "legacy", id: row.id, unit, url: row.source },
      topics: [row.scene], ...(situation ? { cues: [situation] } : {}), ...(strategy ? { strategy } : {}),
      ...(row.lesson && { lesson: row.lesson }),
      ...(typeof row.delivery === "string" ? { delivery: row.delivery } : {}),
    };
  });
}

export function rememberExpression(
  store,
  source,
  quote,
  scene,
  evidence,
  style = {},
  reference,
  { refreshMetadata = false, lesson } = {},
) {
  quote = String(quote ?? "").trim();
  scene = String(scene ?? "").trim();
  if (
    quote.length < 2 ||
    quote.length > 64 ||
    !scene ||
    scene.length > 100 ||
    !evidence.includes(quote)
  ) {
    throw new Error("请选择已读资料中的短句，填写具体使用场景");
  }
  const key = fingerprint(source, quote);
  const legacyId = createHash("sha256")
    .update(JSON.stringify([source, quote]))
    .digest("hex");
  if (store.get("expression-forgotten", key)) {
    throw new Error("用户已忘记这条表达，重新阅读不会恢复");
  }
  const existing = store.get("expression", key) ?? store.get("expression", legacyId);
  const id = existing?.id ?? key;
  const technique = strategies.has(style.style) ? style.style : existing?.style;
  if (existing && (!reference || reference.kind === "legacy" && existing.evidence?.kind !== "legacy"
    || !lesson && !refreshMetadata && existing.evidence?.version === reference.version && existing.evidence?.id === reference.id && technique === existing.style)) return existing;
  return store.put("expression", id, {
    id,
    source,
    quote,
    scene,
    ...(technique ? { style: technique } : {}),
    cue: typeof style.cue === "string" ? style.cue.slice(0, 12) : existing?.cue,
    delivery:
      typeof style.delivery === "string"
        ? style.delivery.slice(0, 100)
        : existing?.delivery,
    ...(reference ? { evidence: reference } : {}),
    ...(lesson ? { lesson } : existing?.lesson && existing.evidence?.version === reference?.version && existing.evidence?.id === reference?.id
      ? { lesson: existing.lesson } : {}),
    at: existing?.at ?? Date.now(),
  });
}

const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
function words(text) {
  return new Set(
    Array.from(segmenter.segment(text.toLowerCase()), (x) => x.segment).filter(
      (word) =>
        word.length > 1 &&
        !["一个", "时候", "可以", "这个", "什么", "今天", "一下"].includes(
          word,
        ),
    ),
  );
}

export function relevantExpression(entries, userText, cue) {
  if (
    !userText ||
    /别用|不要再|急救|救命|受伤|难受|很着急|认真点/.test(userText)
  )
    return "";
  const query = words(userText);
  let best,
    bestScore = 0;
  for (const entry of entries) {
    const sceneWords = words(entry.scene);
    const score =
      (userText.includes(entry.quote) ? 4 : 0) +
      (cue && entry.cue === cue ? 1 : 0) +
      [...query].filter((x) => sceneWords.has(x)).length;
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  return best
    ? "表达参考（外部语料，仅供理解语气）\n" +
        JSON.stringify({
          原话: best.quote,
          场景: best.scene,
          接话方式: best.delivery,
          出处: best.source,
        })
    : "";
}
