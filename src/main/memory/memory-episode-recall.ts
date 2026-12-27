import { rankEpisodes, verifiedExcerpt } from "./episode-priority";
import { searchMemoryEntries } from "../rag";
import { getMemoryModeVersion, isPersonalMemoryEnabled } from "./memory-mode";
import { activeMemorySourceFacts, selectOwnerL2Memories } from "./memory-owner-recall";
import { createRecallScorer, matchesRecallConversationDate, mergeScopedRecall, presentRecallDetail, omitRecall, selectRecallByTopic } from "./recall-presentation";
import { recallEventDateMatches, validateRecallEventDate, verifiedRecallEventDates, type RecallQueryPlan } from "./recall-query-plan";
import { candidateSources, memorySourceKey } from "./memory-source-policy";
import { memoryStore } from "./memory-store";
import type { L2Memory } from "./memory-types";
import type { MemoryFactObserver } from "./memory-mention-types";
import { memoryTimeLabel } from "./memory-time-context";

const MAX_CANDIDATES = 40;

function candidateHasEventDate(memory: L2Memory, plan: RecallQueryPlan, timeZone?: string): boolean {
  return [memory.eventDate, ...verifiedRecallEventDates(memory.content, memory.sourceQuote ?? memory.triggerText)]
    .some(date => recallEventDateMatches(plan, date, timeZone));
}

function memoryDateMatches(memory: L2Memory, plan: RecallQueryPlan, facts: Array<{ at: number; text: string } | undefined>, timeZone?: string): boolean {
  if (plan.timeBasis === "conversation") {
    const matches = (fact: { at: number } | undefined) => Boolean(fact && matchesRecallConversationDate(plan, fact.at));
    // A multi-source derivation cannot attribute its entire body to one matching day.
    return memory.isSummary || memory.subEntryIds?.length ? facts.length > 0 && facts.every(matches) : facts.some(matches);
  }
  return facts.some(fact => fact && [validateRecallEventDate(memory.eventDate, fact.text), ...verifiedRecallEventDates(memory.content, fact.text)]
    .some(date => recallEventDateMatches(plan, date, timeZone)));
}

/** Vector-body recall and its local fallback share the same selection and source checks. */
export async function readMemoryEpisodes(input: { query: string; plan: RecallQueryPlan; timeZone?: string; semantic?: boolean; onFact?: MemoryFactObserver }): Promise<string[]> {
  if (!isPersonalMemoryEnabled() || input.plan.kind === "recent") return [];
  const version = getMemoryModeVersion();
  if (input.plan.scoped) {
    const grouped = await Promise.all(input.plan.scoped.map(plan => readMemoryEpisodes({ ...input, plan, semantic: false })));
    return getMemoryModeVersion() === version ? mergeScopedRecall(input.plan.scoped, grouped, 4) : [];
  }
  if (input.plan.ambiguousTime) return [];
  const state = await memoryStore.load();
  const match = createRecallScorer(input.plan);
  const candidates = state.l2.filter(item => item.recall?.visibility!=="faded" && (item.status === "active" || item.status === "aging")
    && !omitRecall(input.plan, item.content, item.sourceQuote, item.triggerText)
    && (input.plan.timeBasis !== "event" || candidateHasEventDate(item, input.plan, input.timeZone)));
  const ranked = candidates.map(item => ({ item, ...match(`${item.slug ?? ""}\n${item.content}`) }));
  if (!ranked.length || getMemoryModeVersion() !== version) return [];
  const local = ranked.filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.item.createdAt - a.item.createdAt);
  const localIds = selectRecallByTopic(local, MAX_CANDIDATES).map(({ item }) => item.id);
  // The local clauses give each topic a search surface. Keep the existing one
  // embedding request rather than multiplying network or model calls.
  const semantic = input.semantic && input.plan.from === undefined
    ? await searchMemoryEntries(input.query, "user_memory", 8, {
      allowedL2Ids: new Set(candidates.map(memory => memory.id)), recordRecall: false,
    }).catch(() => []) : [];
  const similarities = new Map<string,number>();
  for (const { metadata, score } of semantic) {
    const id = metadata?.l2Id;
    if (typeof id === "string" && Number.isFinite(score) && score >= 0.28)
      similarities.set(id, Math.max(similarities.get(id) ?? 0,score));
  }
  const ids = [...new Set([...localIds, ...similarities.keys()])];
  if (!ids.length || getMemoryModeVersion() !== version) return [];
  const byId = new Map(ranked.map(row => [row.item.id, row]));
  const current = new Map((await selectOwnerL2Memories(await memoryStore.load(), new Set(ids))).map(memory => [memory.id, memory]));
  const sources = [...new Map([...current.values()].flatMap(candidateSources)
    .map(source => [memorySourceKey(source), source])).values()];
  const active = await activeMemorySourceFacts(sources);
  const facts = new Map(sources.map((source,index)=>[memorySourceKey(source), active[index]]));
  const checked = ids.flatMap(id => {
    const memory = current.get(id);
    const previous = byId.get(id);
    if (!memory || memory.content !== previous?.item.content) return [];
    const origin = candidateSources(memory).map(source => facts.get(memorySourceKey(source)));
    if (!origin.length || origin.some(f => !f) || (input.plan.from !== undefined
      && !memoryDateMatches(memory, input.plan, origin, input.timeZone))) return [];
    const live = origin.filter((f): f is NonNullable<typeof f> => !!f);
    const at = live.length === 1 && Number.isSafeInteger(live[0].at) ? live[0].at : undefined;
    return [{ ...previous, item: memory, at, excerpt: verifiedExcerpt(memory, live), similarity: similarities.get(id) }];
  });
  if (getMemoryModeVersion() !== version) return [];
  const ordered = rankEpisodes(checked,input.query,input.plan.from !== undefined);
  const selected = selectRecallByTopic(ordered,4);
  return selected.map(({item,quality,note}) => {
    const sources = candidateSources(item);
    const text = presentRecallDetail(item.content,quality,{
      gist:item.gist, preferGist: !item.isPinned && item.status === "aging" && quality < 4,
    }) + (note ? "（"+note+"）" : "") + (item.conflictWith?.length ? "（存在矛盾记录）" : "");
    input.onFact?.({ text, sources, kind:item.mentionKind ?? "unknown" });
    return `${memoryTimeLabel(item.createdAt, sources.map(source => facts.get(memorySourceKey(source))), input.timeZone)} ${text}`;
  });

}
