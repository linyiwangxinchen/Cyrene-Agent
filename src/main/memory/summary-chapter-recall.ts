import { readSummaryChapter } from "./summary-memory-chapters";
import { areSummaryMemorySourcesCurrent } from "./summary-memory-sources";
import { selectSummaryRecallText } from "./summary-memory-recall";
import { recallAlreadyVisible, selectRecallByTopic } from "./recall-presentation";
import type { RecallQueryPlan } from "./recall-query-plan";
import { querySummaryCandidates } from "./summary-index-query";
import type { SummaryIndexCoverage } from "../storage/conversation-summary-index-types";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import type { ChatSessionRecord } from "../../shared/chat-types";
import type { MemoryFactObserver, MemoryMentionFact } from "./memory-mention-types";

/** Sources are checked after ranking. Only verified chapter bodies reach the model. */
export async function recallSummaryChapters(input: {
  summaryPaths?: readonly string[];
  allowedRoot: string;
  userDataRoot: string;
  plan: RecallQueryPlan;
  timeZone?: string;
  exclude?: readonly string[];
  limit?: number;
  excludeConversationId?: string;
  onCoverage?: (coverage: SummaryIndexCoverage) => void;
  onFact?: MemoryFactObserver;
}): Promise<string[]> {
  if (input.plan.kind === "recent" || (input.plan.ambiguousTime && !input.plan.scoped)) return [];
  const indexed = await querySummaryCandidates({ userDataRoot: input.userDataRoot, allowedRoot: input.allowedRoot,
    summaryPaths: input.summaryPaths, kind: "chapter", plan: input.plan, excludeConversationId: input.excludeConversationId });
  input.onCoverage?.(indexed.coverage);
  const ranked = indexed.candidates.map(candidate => ({ score: candidate.score, topics: candidate.topics,
    conversationId: candidate.conversationId,
    item: { id: candidate.chapterId!, filePath: candidate.filePath, summaryPath: candidate.summaryPath,
      content: candidate.content, createdAt: candidate.updatedAt } }));
  const results: Array<{ text: string; score: number; topics: number[]; fact: MemoryMentionFact }> = [];
  const seen = new Set(input.exclude?.map(text => text.trim()));
  if (ranked.length > 16) input.onCoverage?.("partial");
  // Expensive authoritative-source checks and final injection stay bounded even
  // when the catalogue contains many historical chapters.
  for (const row of selectRecallByTopic(ranked, 16)) {
    if (!input.summaryPaths) {
      if (!row.conversationId || row.conversationId === input.excludeConversationId || row.conversationId.startsWith("channel:")) continue;
      const session = await getConversationDatabase(input.userDataRoot).call<ChatSessionRecord | null>("chats.getSessionRecord", row.conversationId);
      if (!session || session.mode !== "chat" || session.purpose
        || resolveSummaryMemoryPaths({ conversationId: row.conversationId, userDataRoot: input.userDataRoot }).sessionPath !== row.item.summaryPath) continue;
    }
    const file = await readSummaryChapter(row.item, input.allowedRoot);
    if (!file?.sources || (!input.summaryPaths && !file.sources.every(source => source.conversationId === row.conversationId))
      || !await areSummaryMemorySourcesCurrent(input.userDataRoot, file.sources).catch(() => false)) continue;
    const text = await selectSummaryRecallText(file, input.plan, { root: input.userDataRoot, timeZone: input.timeZone });
    if (!text || seen.has(text.trim()) || recallAlreadyVisible(input.plan, text)
      || input.exclude?.some(current => current.includes(text) || text.includes(current) && current.length > 20)) continue;
    seen.add(text.trim());
    results.push({ text, score: row.score, topics: row.topics, fact: { text, kind: "unknown",
      sources: file.sources.map(source => ({ conversationId: source.conversationId, messageId: source.userEntryId })) } });
  }
  return selectRecallByTopic(results, input.limit ?? 2).map(item => { input.onFact?.(item.fact); return item.text; });
}
