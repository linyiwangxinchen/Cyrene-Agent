import { rejectedByCorrection } from "../memory/recall-presentation";
import { rankSocialAtoms } from "./retrieval";
import type { SocialAtom } from "./types";
import { formatContextTimestamp, resolveChatContextTimezone } from "../chat-time-context";

export function socialAtomDisplayText(atom: SocialAtom): string {
  return atom.quoteOnly ? `原话 ${JSON.stringify(atom.evidenceQuote)}` : atom.content;
}

export function compileSocialContextBlock(atoms: readonly SocialAtom[], options = { now: Date.now(), timezone: "Asia/Shanghai" }): string {
  if (atoms.length === 0) return "";
  const past = atoms.filter((atom) => atom.type !== "open_loop").slice(0, 5);
  const openLoops = atoms.filter((atom) => atom.type === "open_loop").slice(0, 5);
  const lines = [
    "【本轮可用的对话背景】",
    "只在确实相关时自然使用；不要复述这份背景，不要展示或强调你具有记忆能力。",
    MEMORY_TIME_GUIDANCE,
  ];
  if (past.length > 0) {
    lines.push("相关的过去：", ...past.map((atom) => datedAtom(atom, options)));
  }
  if (openLoops.length > 0) {
    lines.push("尚未接上的话题：", ...openLoops.map((atom) => datedAtom(atom, options)));
  }
  return lines.join("\n");
}

const MAX_LONG_TERM = 8;
const MAX_RECENT = 6;
const MAX_OPEN = 4;

const MEMORY_TIME_GUIDANCE = "提及时间是原消息的发送时间，记录时间只是记忆整理时间，都不等于事件发生时间。旧原话里的“明天”“今晚”以提及日期为准；提及时间未知就不推算日期。旧心情和计划不代表现在仍然如此；没有后续记录，也不能断言事情没结束。";

function datedAtom(atom: SocialAtom, options: { now: number; timezone: string }): string {
  const timezone = resolveChatContextTimezone(options.timezone);
  const source = formatContextTimestamp(atom.sourceAt, timezone, options.now);
  const recorded = formatContextTimestamp(atom.createdAt, timezone, options.now);
  return `- [提及：${source}；记录：${recorded}] ${socialAtomDisplayText(atom)}`;
}

function newestFirst(atoms: readonly SocialAtom[]): SocialAtom[] {
  return [...atoms].sort((left, right) => (right.sourceAt ?? right.createdAt) - (left.sourceAt ?? left.createdAt));
}

/**
 * What she knows about this person, injected every private turn. "戳～" has no
 * words to search with, so lexical retrieval alone left her knowing nothing.
 * Long-term facts are always present (relevant ones first); recent happenings
 * and unfinished things are listed by date so "明天" in an old message is not
 * read as tomorrow.
 */
export function buildPersonMemoryContext(
  atoms: readonly SocialAtom[],
  query: string,
  options: { now: number; timezone: string; rejectedTerms?: readonly string[] },
): { contextBlock: string; retrievedAtoms: SocialAtom[] } {
  const eligible = atoms.filter((atom) => atom.status === "active"
    && (typeof atom.expiresAt !== "number" || atom.expiresAt > options.now));
  // The extractor still needs the old record's identity to reconcile a correction.
  // Only source-checked rows from the caller's existing scope reach this stage.
  const superseded = new Set(eligible.filter(atom =>
    rejectedByCorrection(options.rejectedTerms, atom.content, atom.evidenceQuote)));
  const active = newestFirst(eligible.filter(atom => !superseded.has(atom)));
  const seen = new Set<string>();
  const distinct = active.filter(atom => {
    const key = socialAtomDisplayText(atom).normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const longTerm = distinct.filter((atom) => atom.type === "long_term");
  const relevant = rankSocialAtoms(query, longTerm, { now: options.now, limit: MAX_LONG_TERM });
  const facts = [...relevant, ...newestFirst(longTerm).filter((atom) => !relevant.includes(atom))].slice(0, MAX_LONG_TERM);
  const recent = distinct.filter(atom => atom.type === "short_term").slice(0, MAX_RECENT);
  const open = distinct.filter(atom => atom.type === "open_loop").slice(0, MAX_OPEN);
  const retrievedAtoms = [...newestFirst([...superseded]).slice(0, 2), ...facts, ...recent, ...open];
  if (!facts.length && !recent.length && !open.length) return { contextBlock: "", retrievedAtoms };
  const lines = [
    "【你记得的关于对方的事】",
    "这些是过去对话留下的背景。相关时自然地接上，像本来就记得；不要复述清单，也不要刻意说“我记得”“根据记录”。和对方现在说的冲突时，以现在说的为准。",
    MEMORY_TIME_GUIDANCE,
  ];
  if (facts.length) lines.push(facts.some(atom => atom.quoteOnly) ? "与对方相关的长期背景：" : "对方是怎样的人：",
    ...facts.map((atom) => datedAtom(atom, options)));
  if (recent.length) lines.push("对方近期提过的事（核对日期再用）：", ...recent.map((atom) => datedAtom(atom, options)));
  if (open.length) lines.push("尚未记录到后续的话题（不等于仍未完成）：", ...open.map((atom) => datedAtom(atom, options)));
  return { contextBlock: lines.join("\n"), retrievedAtoms };
}
