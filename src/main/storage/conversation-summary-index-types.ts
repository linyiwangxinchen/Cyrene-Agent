import type { RecallQueryPlan } from "../memory/recall-query-plan";

/** Internal host-derived scope. Candidate paths never grant filesystem access. */
export interface SummaryIndexScope {
  key: string;
  rootPath: string;
  allowedRoot: string;
  kind: "owner-chat" | "workspace";
}
export interface SummaryIndexDocument {
  filePath: string;
  summaryPath: string;
  kind: "summary" | "chapter";
  chapterId?: string;
  conversationId?: string;
  content: string;
  contentHash: string;
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
}
export type SummaryIndexCoverage = "complete" | "partial" | "degraded";
export interface SummaryIndexState {
  epoch: number;
  cursor: string | null;
  scanning: boolean;
  coverage: SummaryIndexCoverage;
  lastCompletedAt: number | null;
}
export interface SummaryIndexMetadata {
  filePath: string;
  contentHash: string;
  mtimeMs: number;
  ctimeMs?: number;
  size: number;
}
export interface SummaryIndexCandidate extends SummaryIndexDocument {
  title?: string;
  updatedAt: number;
  score: number;
  topics: number[];
}
export interface SummaryIndexSearchInput {
  scope: SummaryIndexScope;
  plan: RecallQueryPlan;
  /** Required for workspace reads; at most the current session and workspace summary. */
  summaryPaths?: string[];
  excludeConversationId?: string;
  kinds?: Array<SummaryIndexDocument["kind"]>;
  limit?: number;
}
export interface SummaryIndexSearchResult {
  candidates: SummaryIndexCandidate[];
  coverage: SummaryIndexCoverage;
}
/** Each worker call takes one object. Batches contain at most 64 documents/paths.
 * Explicit epoch belongs to a scan; omitted epoch is a live write in the current epoch.
 * seenPaths marks unchanged files without sending their content again. */
export interface SummaryIndexCommands {
  state: { scope: SummaryIndexScope };
  beginScan: { scope: SummaryIndexScope; restart?: boolean };
  upsertBatch: { scope: SummaryIndexScope; epoch?: number; documents: SummaryIndexDocument[]; seenPaths?: string[]; cursor?: string | null };
  lookupBatch: { scope: SummaryIndexScope; filePaths: string[] };
  finishScan: { scope: SummaryIndexScope; epoch: number };
  remove: { scope: SummaryIndexScope; filePaths: string[] };
  invalidate: { scope: SummaryIndexScope };
  search: SummaryIndexSearchInput;
}
