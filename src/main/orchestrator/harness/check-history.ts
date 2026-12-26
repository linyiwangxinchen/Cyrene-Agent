import { checkKinds, type WorkCheckKind, type WorkCheckState } from "../../../shared/work-progress";
import type { WorkEvidence } from "./work-state-machine";

type Result = WorkCheckState | "unknown";
const severity: Record<Result, number> = { passed: 0, stale: 1, incomplete: 2, unknown: 3, failed: 4 };

/** Each command in each directory owns its own receipt. A targeted rerun
 * resolves only that receipt. An edit invalidates all earlier checks. */
export class CheckHistory {
  private readonly byKind = new Map<WorkCheckKind, Map<string, Result>>();
  invalidate() {
    for (const group of this.byKind.values()) for (const key of group.keys()) group.set(key, "stale");
  }
  record(kind: WorkCheckKind, status: Result, commandHash?: string) {
    if (!checkKinds.includes(kind) || !Object.hasOwn(severity, status)) return;
    const group = this.byKind.get(kind) ?? new Map<string, Result>();
    group.set(commandHash || "unspecified", status);
    this.byKind.set(kind, group);
  }
  result(kind: WorkCheckKind): Result | undefined {
    let worst: Result | undefined;
    for (const state of this.byKind.get(kind)?.values() ?? [])
      if (!worst || severity[worst] < severity[state]) worst = state;
    return worst;
  }
  entries() {
    return [...this.byKind.keys()].map(kind => ({kind, state:this.result(kind)!}));
  }
}

export function verificationHistory(entries: Iterable<WorkEvidence>, runId: string) {
  const history = new CheckHistory();
  for (const entry of entries) {
    if (entry.runId !== runId) continue;
    if (entry.details?.invalidatesChecks || (entry.kind === "file_change" && ["passed","unknown"].includes(entry.status)))
      history.invalidate();
    const kind = entry.details?.verificationType;
    if (entry.kind === "verification" && kind) history.record(kind, entry.status, entry.details?.commandHash);
  }
  return history;
}

/** Retain the newest receipt per check and per criterion, plus the last
 * invalidation. Fill the remaining space with the chronological tail.
 * If even the proof set won't fit, the archive may not attest completion. */
export function retainWorkEvidence(rows: WorkEvidence[], limit = 256) {
  if (rows.length <= limit) return { rows, incomplete:false };
  const latest = new Map<string,number>();
  for (const [index,row] of rows.entries()) {
    const type=row.details?.verificationType;
    if (row.kind==="verification" && type) latest.set("v:"+type+":"+(row.details?.commandHash || ""),index);
    if (row.details?.invalidatesChecks || row.kind==="file_change" && (row.status==="passed" || row.status==="unknown"))
      latest.set("edit", index);
    for (const id of row.criterionIds ?? []) latest.set("c:"+id,index);
  }
  const keep=new Set(latest.values());
  keep.add(rows.length-1);
  if (keep.size>limit) return {rows:rows.slice(-limit),incomplete:true};
  for(let i=rows.length-1;i>=0 && keep.size<limit;i--)keep.add(i);
  return {rows:rows.filter((_,i)=>keep.has(i)),incomplete:false};
}
