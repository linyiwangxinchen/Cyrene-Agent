import path from "node:path";
import { getSummaryRetrievalIndex } from "./summary-retrieval-index";
import type { RecallQueryPlan } from "./recall-query-plan";
import type { SummaryIndexCandidate, SummaryIndexCoverage, SummaryIndexScope } from "../storage/conversation-summary-index-types";

/** Only host-derived roots/paths reach the index. A candidate still needs a safe
 * Markdown read and source validation before any of its text is used. */
export function summaryIndexScope(userDataRoot: string, allowedRoot = userDataRoot): SummaryIndexScope {
  const root = path.resolve(allowedRoot);
  const owner = root === path.resolve(userDataRoot);
  const rootPath = owner ? path.join(root, "summary-memory", "sessions") : path.join(root, ".cyrene", "memory");
  return { key: rootPath, rootPath, allowedRoot: root, kind: owner ? "owner-chat" : "workspace" };
}

export function setSummaryRetrievalIndexEnabled(userDataRoot: string, enabled: boolean): void {
  const index = getSummaryRetrievalIndex(userDataRoot);
  index.setEnabled(enabled);
  if (enabled) void Promise.resolve().then(() => index.start([summaryIndexScope(userDataRoot)]))
    .catch(() => console.warn("[SummaryIndex] Background discovery is temporarily unavailable; original memory is retained."));
}

export async function disposeSummaryRetrievalIndex(userDataRoot: string): Promise<void> {
  await getSummaryRetrievalIndex(userDataRoot).dispose();
}

export async function releaseSummaryWorkspaceIndex(userDataRoot: string, workspaceRoot: string): Promise<void> {
  const scope = summaryIndexScope(userDataRoot, workspaceRoot);
  if (scope.kind === "workspace") await getSummaryRetrievalIndex(userDataRoot).releaseScope(scope.key);
}

function inside(root: string, value: string): boolean {
  const relative = path.relative(root, value);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
export function validSummaryIndexCandidate(candidate: SummaryIndexCandidate, scope: SummaryIndexScope, summaryPaths?: readonly string[]): boolean {
  const summaryPath = path.resolve(candidate.summaryPath);
  if (summaryPath !== candidate.summaryPath || !inside(scope.rootPath, summaryPath)) return false;
  if (summaryPaths && !summaryPaths.includes(summaryPath)) return false;
  const parent = path.dirname(summaryPath);
  const name = path.basename(summaryPath);
  if (scope.kind === "owner-chat") {
    if (parent !== scope.rootPath || !/^[a-f0-9]{64}\.md$/u.test(name)) return false;
  } else if (!(parent === scope.rootPath && name === "workspace.md")
    && !(parent === path.join(scope.rootPath, "sessions") && /^[a-f0-9]{64}\.md$/u.test(name))) return false;
  if (candidate.kind === "summary") return candidate.filePath === summaryPath;
  return candidate.kind === "chapter" && /^[a-f0-9]{64}$/u.test(candidate.chapterId ?? "")
    && candidate.filePath === path.join(parent, ".chapters", path.basename(summaryPath, ".md"), `${candidate.chapterId}.md`);
}

export const INCOMPLETE_SUMMARY_RECALL = "本轮检索尚未覆盖全部历史摘要；没有命中不能据此断言从未发生。需要准确细节时回查原始聊天，缺少证据时如实说明。";
export function mergeSummaryCoverage(a: SummaryIndexCoverage, b: SummaryIndexCoverage): SummaryIndexCoverage {
  return a === "degraded" || b === "degraded" ? "degraded" : a === "partial" || b === "partial" ? "partial" : "complete";
}

export async function querySummaryCandidates(input: {
  userDataRoot: string;
  allowedRoot?: string;
  summaryPaths?: readonly string[];
  kind: "summary" | "chapter";
  excludeConversationId?: string;
  plan: RecallQueryPlan;
  limit?: number;
}): Promise<{ candidates: SummaryIndexCandidate[]; coverage: SummaryIndexCoverage }> {
  const scope = summaryIndexScope(input.userDataRoot, input.allowedRoot);
  if (scope.kind === "workspace" && !input.summaryPaths?.length) return { candidates: [], coverage: "degraded" };
  const paths = input.summaryPaths?.map(value => path.resolve(value));
  if (paths && (paths.length > 2 || paths.some(value => !inside(scope.rootPath, value)))) return { candidates: [], coverage: "degraded" };
  try {
    const result = await getSummaryRetrievalIndex(input.userDataRoot).query({ scope,
      ...(paths ? { summaryPaths: paths } : {}), kinds: [input.kind], plan: input.plan,
      excludeConversationId: input.excludeConversationId, limit: Math.max(1, Math.min(128, input.limit ?? 32)),
    });
    return { ...result, candidates: result.candidates.filter(candidate => validSummaryIndexCandidate(candidate, scope, paths)) };
  } catch { return { candidates: [], coverage: "degraded" }; }
}
