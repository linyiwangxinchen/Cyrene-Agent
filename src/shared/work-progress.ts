/** Safe to relay to the UI. Never put arguments, output, paths or model prose here. */
export const checkKinds = ["test", "typecheck", "lint", "build"] as const;
export type WorkCheckKind = (typeof checkKinds)[number];
export type WorkCheckState = "passed" | "failed" | "incomplete" | "stale";
export type WorkCheck = { kind: WorkCheckKind; state: WorkCheckState };
const interventions = ["change_approach", "review_blocker", "stopped"] as const;
export type WorkIntervention = (typeof interventions)[number];

export interface WorkProgress {
  rounds: number;
  calls: number;
  failures: number;
  skipped: number;
  uncertain: number;
  /** Distinct files reported by trusted write receipts in this run. */
  changed: number;
  /** Read, at least in part, following their latest recorded edit. */
  readBack: number;
  overflow: boolean;
  checks: WorkCheck[];
  corrections: number;
  intervention?: WorkIntervention;
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseWorkProgress(value: unknown): WorkProgress | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const {
    rounds,
    calls,
    failures,
    skipped,
    uncertain,
    changed,
    readBack,
    overflow,
    checks,
    corrections,
    intervention,
  } = value as Record<string, unknown>;
  if (
    !count(rounds) ||
    !count(calls) ||
    !count(failures) ||
    !count(skipped) ||
    !count(uncertain) ||
    !count(changed) ||
    !count(readBack) ||
    !count(corrections) ||
    typeof overflow !== "boolean" ||
    rounds > calls ||
    readBack > changed ||
    failures + skipped > calls ||
    !Array.isArray(checks) ||
    checks.length > checkKinds.length
  )
    return;
  if (intervention !== undefined && !interventions.some((i) => i === intervention)) return;
  const valid: WorkCheck[] = [];
  for (const check of checks) {
    const kind = checkKinds.find((k) => k === check?.kind);
    const state = check?.state;
    if (
      !kind ||
      valid.some((item) => item.kind === kind) ||
      (state !== "passed" && state !== "failed" && state !== "incomplete" && state !== "stale")
    )
      return;
    valid.push({ kind, state });
  }
  return {
    rounds,
    calls,
    failures,
    skipped,
    uncertain,
    changed,
    readBack,
    overflow,
    checks: valid,
    corrections,
    ...(intervention ? { intervention: intervention as WorkIntervention } : {}),
  };
}
