import type { SummaryReadResult } from "./summary-memory-store";
import { activeMemorySourceFacts } from "./memory-owner-recall";
import { createRecallScorer, matchesRecallConversationDate, mergeScopedRecall, presentRecallDetail, recallAlreadyVisible, selectRecallByTopic } from "./recall-presentation";
import { recallEventDateMatches, verifiedRecallEventDates, type RecallQueryPlan } from "./recall-query-plan";

type SummaryRecallOptions = {
  root: string; timeZone?: string; currentSession?: boolean; maxDetail?: number;
};

async function selectSummaryRecallParts(file: SummaryReadResult, plan: RecallQueryPlan, options: SummaryRecallOptions): Promise<string[]> {
  if (!file.content.trim() || plan.kind === "recent" || plan.ambiguousTime) return [];
  const match = createRecallScorer(plan);
  const explicitCurrent = options.currentSession && plan.wantsSessionContext;
  const textParts = explicitCurrent && plan.from === undefined ? [file.content]
    : file.content.split(/\n\s*\n|\n(?=[-*#])|(?<=[。！？])\s*/u).filter(part => part.trim());
  const ranked = textParts.map(text => ({ text, ...(explicitCurrent ? { score: 4, topics: [] } : match(text)) }))
    .filter(({ text, score }) => score > 0 && !recallAlreadyVisible(plan, text)).sort((a, b) => b.score - a.score);
  if (!ranked.length) return [];
  let eligible = ranked;
  if (plan.from !== undefined) {
    if (!file.sources?.length) return [];
    const facts = await activeMemorySourceFacts(file.sources.map(source => ({ conversationId: source.conversationId, messageId: source.userEntryId })), options.root);
    if (facts.some(fact => !fact)) return [];
    if (plan.timeBasis === "conversation") {
      if (!facts.every(fact => matchesRecallConversationDate(plan, fact?.at))) return [];
    } else {
      eligible = ranked.filter(({ text }) => facts.some(fact => fact &&
        verifiedRecallEventDates(text, fact.text).some(date => recallEventDateMatches(plan, date, options.timeZone))));
    }
  }
  return selectRecallByTopic(eligible, 2).map(({ text, score }) => presentRecallDetail(text, score, { maxDetail: options.maxDetail }));
}

export async function selectSummaryRecallText(file: SummaryReadResult, plan: RecallQueryPlan, options: SummaryRecallOptions): Promise<string> {
  const limit = options.maxDetail ?? 400;
  const perDate = { ...options, maxDetail: Math.floor(limit / 2) - 36 };
  const parts = plan.scoped
    ? mergeScopedRecall(plan.scoped, await Promise.all(plan.scoped.map(scope => selectSummaryRecallParts(file, scope, perDate))), 2)
    : await selectSummaryRecallParts(file, plan, options);
  return parts.join("\n").slice(0, limit);
}
