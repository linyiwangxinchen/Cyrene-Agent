import { verificationHistory } from "./check-history";
import { type WorkCheckKind } from "../../../shared/work-progress";
import type { HarnessRunSession } from "./run-store";
import type { WorkEvidence, WorkPhase } from "./work-state-machine";

const phases: readonly WorkPhase[] = ["intake", "preflight", "planning", "executing", "verifying", "reviewing",
  "waiting_user", "blocked", "recovering", "unknown", "completed", "cancelled"];

export interface PublicWorkStatus {
  phase: WorkPhase;
  delivery: "in_progress" | "unverified" | "awaiting_confirmation" | "accepted" | "verified" | "blocked" | "stopped";
  checks: Partial<Record<WorkCheckKind, WorkEvidence["status"]>>;
  requiresUser: boolean;
  accepted?:boolean;
  inspectionOnly?:boolean;
  attempt?:number;
  outstanding?:("test"|"full_test"|"build")[];
}

/** Keep the host's completion decision separate from the model turn ending.
 * Never export raw blockers, commands, filenames, criteria or tool output. */
export function publicWorkStatus(run: HarnessRunSession): PublicWorkStatus | undefined {
  if (run.schemaVersion !== 2 || !run.workPhase) return;
  const state = run.workPhase;
  const phase = phases.includes(state.phase) ? state.phase : "unknown";
  const checks: PublicWorkStatus["checks"] = {};
  for (const { kind, state } of verificationHistory(run.workEvidence ?? [], run.runId).entries()) checks[kind] = state;
  const unresolved = run.workEvidenceIncomplete || Object.values(checks).some(value => value !== "passed");
  const pending = !run.workEvidenceIncomplete && phase === "reviewing" && state.reason === "delivery_confirmation_pending";
  const blocked = phase === "blocked" || phase === "unknown" || !!state.blockers?.length;
  const accepted=run.status==="completed" && phase==="completed" && state.reason==="user_confirmed_delivery";
  const outstanding=run.workContract?.successCriteria.flatMap(c=>!c.required || c.status==="passed"?[]:
    c.kind==="tests_pass"?[c.fullSuite?"full_test" as const:"test" as const]:c.kind==="build_passes"?["build" as const]:[]);
  const delivery = run.status !== "running" && run.status !== "completed" ? "stopped"
    : blocked ? "blocked" : run.status !== "completed" ? "in_progress"
    : pending ? "awaiting_confirmation" : phase === "completed" && !unresolved && !outstanding?.length ? Object.keys(checks).length ? "verified" : accepted ? "accepted":"unverified" : "unverified";
  return { phase, checks, delivery, ...(run.workContract?.inspectionOnly?{inspectionOnly:true}:{}), ...(accepted?{accepted}:{}),
    ...(run.workContract?.series?{attempt:run.workContract.series.attempt}:{}),
    ...(outstanding?.length?{outstanding}:{}),requiresUser: delivery !== "stopped" &&
    (pending || phase === "waiting_user" || !!state.blockers?.some(blocker => blocker.requiresUser)) };
}
