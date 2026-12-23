import { checkKinds, type WorkCheckKind } from "../../../shared/work-progress";
import type { HarnessRunSession } from "./run-store";
import type { WorkEvidence, WorkPhase } from "./work-state-machine";

const phases: readonly WorkPhase[] = ["intake", "preflight", "planning", "executing", "verifying", "reviewing",
  "waiting_user", "blocked", "recovering", "unknown", "completed", "cancelled"];
const outcomes: readonly WorkEvidence["status"][] = ["passed", "failed", "incomplete", "unknown", "stale"];

export interface PublicWorkStatus {
  phase: WorkPhase;
  delivery: "in_progress" | "unverified" | "awaiting_confirmation" | "verified" | "blocked" | "stopped";
  checks: Partial<Record<WorkCheckKind, WorkEvidence["status"]>>;
  requiresUser: boolean;
}

/** Keep the host's completion decision separate from the model turn ending.
 * Never export raw blockers, commands, filenames, criteria or tool output. */
export function publicWorkStatus(run: HarnessRunSession): PublicWorkStatus | undefined {
  if (run.schemaVersion !== 2 || !run.workPhase) return;
  const state = run.workPhase;
  const phase = phases.includes(state.phase) ? state.phase : "unknown";
  const checks: PublicWorkStatus["checks"] = {};
  for (const entry of run.workEvidence ?? []) {
    if (entry.runId !== run.runId) continue;
    if (entry.details?.invalidatesChecks || entry.kind === "file_change" && ["passed", "unknown"].includes(entry.status)) {
      for (const key of checkKinds) if (checks[key] !== undefined) checks[key] = "stale";
    }
    const kind = entry.details?.verificationType;
    if (entry.kind === "verification" && kind && checkKinds.includes(kind) && outcomes.includes(entry.status)) checks[kind] = entry.status;
  }
  const pending = phase === "reviewing" && state.reason === "delivery_confirmation_pending";
  const blocked = phase === "blocked" || phase === "unknown" || !!state.blockers?.length;
  const delivery = run.status !== "running" && run.status !== "completed" ? "stopped"
    : blocked ? "blocked" : run.status !== "completed" ? "in_progress"
    : pending ? "awaiting_confirmation" : phase === "completed" ? "verified" : "unverified";
  return { phase, checks, delivery, requiresUser: delivery !== "stopped" &&
    (pending || phase === "waiting_user" || !!state.blockers?.some(blocker => blocker.requiresUser)) };
}
