import type { L2Memory } from "./memory-types";
import type { RecallMatch } from "./recall-presentation";
import { describeExperience, experienceAnchors, habitual, overlap, preference, revisionQuestion } from "./experience-frame";

export interface EpisodeMatch extends RecallMatch {
  item: L2Memory;
  /** Original message time, never the time a model processed it. */
  at?: number;
  /** A host-checked literal fragment. Absent for ambiguous/multi-source summaries. */
  excerpt?: string;
  similarity?: number;
}

export function verifiedExcerpt(memory:L2Memory, sources: readonly { text:string; role?:string }[]): string | undefined {
  if (memory.isSummary || memory.subEntryIds?.length || sources.length !== 1 || sources[0].role !== "user") return;
  const text = sources[0].text.trim();
  // Prefer the whole assertion, preserving e.g. “平时” or “就今天” around a
  // short extraction. Don't join another assertion from a long message.
  const exact = [memory.sourceQuote, memory.triggerText].find(s => s && s.length >= 2 && text.includes(s));
  if (!exact) return;
  if (text.length <= 120 && !/[。！?？\n].+/u.test(text)) return text;
  return exact.trim().slice(0, 500);
}

export function rankEpisodes(rows: readonly EpisodeMatch[], query:string, dated:boolean) {
  const history = !dated && revisionQuestion.test(query);
  const usual = !dated && habitual.test(query);
  const focus = experienceAnchors(query);
  const incoming = describeExperience(query);
  const update = !dated && incoming.revised && !/[?？]|吗|是不是|记得|来着|还会/u.test(query);
  const prepared = rows.map(row => {
    const {item, excerpt} = row;
    const view = describeExperience(excerpt ?? "", item.basis);
    const subjects = experienceAnchors(excerpt ?? item.content);
    const similar = Number.isFinite(row.similarity) && row.similarity! >= 0.28
      ? Math.min(3.85, 1.4 + (row.similarity! - 0.28) * 3.7) : 0;
    // Both avenues compete for the same slots. An exact text match remains
    // stronger than a vector-only match. A weak substring cannot crowd it out.
    const quality = Math.max(row.score, similar) + (similar && row.score ? 0.22 : 0);
    const explicit = item.basis?.certainty === "explicit" && item.basis?.attribution === "user_explicit";
    const priority = quality + (explicit && excerpt ? 0.25 : 0) + (item.isPinned ? 0.2 : 0)
      + (usual && view.ordinary ? 1 : 0) - (usual && view.temporary ? 1 : 0)
      - (view.speculative || view.indirect ? 0.8 : 0) - (item.conflictWith?.length ? 0.1 : 0);
    return { ...row, subjects, quality, priority, view, note:view.note };
  });

  // Scope changes at read time. Deleting a correction restores the old view
  // without unarchiving or rewriting a user record.
  const chronological = [...prepared].sort((a,b) => (a.at ?? 0) - (b.at ?? 0));
  for (const earlier of chronological) {
    if (dated || !earlier.excerpt || !preference.test(earlier.excerpt) || !earlier.at || earlier.view.indirect
      || earlier.view.temporary || earlier.view.planned || earlier.view.speculative) continue;
    const touched = (line:string, anchors:Set<string>) => preference.test(line) && overlap(earlier.subjects,anchors)
      .some(subject => focus.has(subject) && line.toLowerCase().includes(subject));
    const later = chronological.find(row => row.at && row.at > earlier.at! && row.view.revised && row.excerpt
      && !row.item.conflictWith?.length && touched(row.excerpt, row.subjects));
    if (later || (update && touched(query,focus))) {
      earlier.note = "较早说法，之后有变动，勿当作现状";
      earlier.priority += history ? 0.65 : -2;
      if (later && !history) later.priority = Math.max(later.priority, earlier.priority + 2.1);
    }
  }

  const seen = new Set<string>();
  return prepared.sort((a,b) => b.priority - a.priority || (b.at ?? 0) - (a.at ?? 0)
    || b.item.createdAt - a.item.createdAt).filter(row => {
    const key = JSON.stringify([row.item.content.trim().normalize("NFKC").toLowerCase().replace(/\s+/gu," "),
      row.note, row.item.eventDate, dated ? row.at : null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
