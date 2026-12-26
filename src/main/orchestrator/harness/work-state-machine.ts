import { createHash } from "node:crypto";
import path from "node:path";
import type { HarnessRunMetadata, HarnessRunSession } from "./run-store";
import { verificationHistory } from "./check-history";
import { inspectOnly, rememberConstraints } from "./work-intent";
import { requestedChecks, reviseWorkContract, type WorkEffectScope, type WorkTaskContract, type WorkSuccessCriterion } from "./work-contract";

export type WorkPhase = "intake" | "preflight" | "planning" | "executing" | "verifying" | "reviewing" | "waiting_user" | "blocked" | "recovering" | "unknown" | "completed" | "cancelled";
export type WorkEvidenceKind = "preflight" | "file_change" | "readback" | "command" | "verification" | "user_confirmation" | "reconcile";

export interface WorkBlocker {
  id: string;
  kind: "permission" | "missing_input" | "verification_failed" | "unknown_effect" | "environment";
  summary: string;
  requiresUser: boolean;
}

export interface WorkPhaseTransition {
  from: WorkPhase;
  to: WorkPhase;
  at: number;
  reason: string;
  source: "runtime" | "user" | "tool" | "verification" | "recovery";
  evidenceIds: string[];
}

export interface WorkPhaseState {
  phase: WorkPhase;
  revision: number;
  enteredAt: number;
  reason?: string;
  nextAction?: string;
  blockers: WorkBlocker[];
  lastEvidenceAt?: number;
  history: WorkPhaseTransition[];
}

export interface WorkEvidence {
  evidenceId: string;
  runId: string;
  kind: WorkEvidenceKind;
  status: "passed" | "failed" | "incomplete" | "unknown" | "stale";
  sourceToolCallId?: string;
  occurredAt: number;
  summary: string;
  criterionIds: string[];
  fingerprint: string;
  details?: {
    files?: string[];
    commandHash?: string;
    fullSuite?: boolean;
    invalidatesChecks?: boolean;
    exitCode?: number;
    verificationType?: "typecheck" | "test" | "lint" | "build";
    outputRef?: string;
  };
}

const terminal = new Set<WorkPhase>(["completed", "cancelled"]);

export function workEvidenceFingerprint(evidenceId: string): string {
  return createHash("sha256").update(evidenceId).digest("hex");
}

export function verificationCommandHash(command: string, cwd: string): string {
  return createHash("sha256").update(JSON.stringify([path.resolve(cwd), command])).digest("hex");
}

export function hasConfirmedWorkDelivery(record: HarnessRunSession): boolean {
  if (record.schemaVersion !== 2 || record.status !== "completed" || record.workEvidenceIncomplete || record.workPhase?.phase !== "completed"
    || record.workPhase.reason !== "user_confirmed_delivery" || !record.workContract
    || record.workContract.runId !== record.runId || record.workContract.conversationId !== record.conversationId
    || !record.workContract.successCriteria.some(item => item.required && item.kind === "user_confirmed")) return false;
  return new WorkStateMachine(record.workContract, record.workPhase, record.workEvidence).canComplete();
}

export function canConfirmWorkDelivery(record: HarnessRunSession): record is HarnessRunMetadata & { workContract: WorkTaskContract; workPhase: WorkPhaseState } {
  if (record.schemaVersion !== 2 || record.status !== "completed" || record.workEvidenceIncomplete || record.workPhase?.phase !== "reviewing"
    || record.workPhase.reason !== "delivery_confirmation_pending" || !record.workContract
    || record.workContract.runId !== record.runId || record.workContract.conversationId !== record.conversationId) return false;
  return new WorkStateMachine(record.workContract, record.workPhase, record.workEvidence).canConfirmDelivery();
}

const allowed: Record<WorkPhase, readonly WorkPhase[]> = {
  intake: ["preflight", "waiting_user", "cancelled"],
  preflight: ["planning", "executing", "waiting_user", "blocked", "cancelled"],
  planning: ["executing", "reviewing", "waiting_user", "blocked", "cancelled"],
  executing: ["verifying", "reviewing", "blocked", "recovering", "waiting_user", "cancelled"],
  verifying: ["reviewing", "executing", "blocked", "recovering", "cancelled"],
  reviewing: ["completed", "executing", "waiting_user", "blocked", "cancelled"],
  waiting_user: ["planning", "executing", "cancelled"],
  blocked: ["planning", "waiting_user", "recovering", "cancelled"],
  recovering: ["verifying", "blocked", "unknown", "cancelled"],
  unknown: ["recovering", "waiting_user", "cancelled"],
  completed: [],
  cancelled: [],
};

export function createWorkPhaseState(now = Date.now()): WorkPhaseState {
  return { phase: "intake", revision: 0, enteredAt: now, blockers: [], history: [] };
}

export function canTransition(from: WorkPhase, to: WorkPhase): boolean {
  return allowed[from].includes(to);
}

export function checkWorkDispatch(phase: WorkPhase, effect: WorkEffectScope, toolName: string, hasHostCheck = false): { allowed: boolean; reason?: string; requiresUser: boolean } {
  if (terminal.has(phase)) return { allowed: false, reason: "WORK_PHASE_TERMINAL", requiresUser: false };
  if (phase === "waiting_user") return { allowed: false, reason: "WORK_WAITING_USER", requiresUser: true };
  if (phase === "unknown") return { allowed: false, reason: "WORK_EFFECT_UNKNOWN", requiresUser: true };
  if (phase === "blocked") return { allowed: false, reason: "WORK_BLOCKED", requiresUser: false };
  if (phase === "recovering" && effect !== "read") return { allowed: false, reason: "WORK_RECOVERY_READ_ONLY", requiresUser: false };
  if ((phase === "intake" || phase === "preflight" || phase === "planning" || phase === "verifying" || phase === "reviewing")
    && effect !== "read" && !(phase === "verifying" && toolName === "run_verification")) {
    return { allowed: false, reason: `WORK_PHASE_${phase.toUpperCase()}_READ_ONLY`, requiresUser: false };
  }
  if ((effect === "external_side_effect" || effect === "network") && !hasHostCheck)
    return { allowed: false, reason: "WORK_EXTERNAL_EFFECT_REQUIRES_APPROVAL", requiresUser: true };
  return { allowed: true, requiresUser: false };
}

export class WorkStateMachine {
  private state: WorkPhaseState;
  private readonly evidence = new Map<string, WorkEvidence>();
  private contract: WorkTaskContract;
  constructor(contract: WorkTaskContract, initial: WorkPhaseState = createWorkPhaseState(), history: readonly WorkEvidence[] = []) {
    this.contract = structuredClone(contract);
    this.state = structuredClone(initial);
    for (const entry of history) {
      if (entry?.runId === contract.runId && Array.isArray(entry.criterionIds)) this.evidence.set(entry.evidenceId, structuredClone(entry));
    }
  }

  acceptUserChange(id: string, text: string): WorkTaskContract {
    const ids = this.contract.adjustmentIds ?? [];
    if (!ids.includes(id)) {
      this.contract = reviseWorkContract(this.contract, {
        adjustmentIds: [...ids, id].slice(-128),
        inspectionOnly:inspectOnly(text,this.contract.inspectionOnly),
        successCriteria:mergeChecks(this.contract.successCriteria,text),
        constraints: rememberConstraints(this.contract.constraints, text, id),
      });
    }
    return this.getContract();
  }

  getState(): WorkPhaseState { return structuredClone(this.state); }
  getContract(): WorkTaskContract { return structuredClone(this.contract); }
  listEvidence(): WorkEvidence[] { return [...this.evidence.values()].map(item => structuredClone(item)); }
  checkDispatch(input: { toolName: string; effect: WorkEffectScope; hasHostCheck?: boolean }): { allowed: boolean; reason?: string; requiresUser: boolean } {
    const phaseGate = checkWorkDispatch(this.state.phase, input.effect, input.toolName, input.hasHostCheck);
    if (!phaseGate.allowed) return phaseGate;
    if (!this.contract.authorization.allowedEffects.includes(input.effect)) {
      return { allowed: false, reason: "WORK_CONTRACT_EFFECT_NOT_ALLOWED", requiresUser: false };
    }
    if (this.contract.inspectionOnly && input.effect !== "read") {
      return {allowed:false,reason:"WORK_INSPECTION_ONLY",requiresUser:false};
    }
    if (this.contract.authorization.approvalRequired.includes(input.effect)) {
      return { allowed: false, reason: "WORK_CONTRACT_EFFECT_REQUIRES_APPROVAL", requiresUser: true };
    }
    return phaseGate;
  }

  transition(input: { target: WorkPhase; reason: string; source: WorkPhaseTransition["source"]; expectedRevision: number; evidenceIds?: string[]; at?: number }): WorkPhaseState {
    if (input.expectedRevision !== this.state.revision) throw new Error("WORK_PHASE_REVISION_CONFLICT");
    if (!canTransition(this.state.phase, input.target)) throw new Error(`WORK_PHASE_INVALID_TRANSITION:${this.state.phase}->${input.target}`);
    if (input.target === "completed" && !this.canComplete()) throw new Error("WORK_PHASE_COMPLETION_CRITERIA_UNMET");
    const at = input.at ?? Date.now();
    this.state = {
      ...this.state,
      phase: input.target,
      revision: this.state.revision + 1,
      enteredAt: at,
      reason: input.reason,
      blockers: input.target === "blocked" || input.target === "waiting_user" ? this.state.blockers : [],
      history: [...this.state.history, { from: this.state.phase, to: input.target, at, reason: input.reason, source: input.source, evidenceIds: [...(input.evidenceIds ?? [])] }],
    };
    return this.getState();
  }

  addBlocker(blocker: WorkBlocker, at = Date.now()): WorkPhaseState {
    this.state = { ...this.state, blockers: [...this.state.blockers.filter(item => item.id !== blocker.id), blocker], lastEvidenceAt: at };
    return this.getState();
  }

  recordEvidence(evidence: WorkEvidence, invalidatesChecks = evidence.kind === "file_change" && evidence.status === "passed"): WorkEvidence {
    if (evidence.runId !== this.contract.runId) throw new Error("WORK_EVIDENCE_RUN_MISMATCH");
    const previous = this.evidence.get(evidence.evidenceId);
    if (previous) return structuredClone(previous);
    const verification = evidence.kind === "verification" ? evidence.details?.verificationType : undefined;
    const criterionIds = this.contract.successCriteria.filter(item => {
      if (item.kind === "user_confirmed") return evidence.kind === "user_confirmation" && evidence.criterionIds.includes(item.id);
      if (evidence.kind === "user_confirmation") return false;
      if(item.fullSuite && !evidence.details?.fullSuite)return false;
      if (evidence.criterionIds.length) return evidence.criterionIds.includes(item.id);
      return (verification === "test" && item.kind === "tests_pass")
        || (verification === "build" && item.kind === "build_passes");
    }).map(item => item.id);
    const recorded = { ...evidence, criterionIds };
    if (invalidatesChecks) recorded.details = { ...evidence.details, invalidatesChecks: true };
    this.evidence.set(evidence.evidenceId, structuredClone(recorded));
    const group = verification && verificationHistory(this.evidence.values(), this.contract.runId).result(verification);
    const successCriteria = this.contract.successCriteria.map<WorkSuccessCriterion>(item => {
      if (invalidatesChecks && item.status === "passed") return { ...item, status: "stale" as const };
      if (!criterionIds.includes(item.id)) return item;
      const result = group && (item.kind === "tests_pass" && verification === "test" ||
        item.kind === "build_passes" && verification === "build") ? group : evidence.status;
      const status = result === "unknown" || result === "incomplete" ? "not_run" : result;
      return { ...item, status, evidenceIds: [...new Set([...item.evidenceIds, evidence.evidenceId])] };
    });
    if (successCriteria.some((item, i) => item !== this.contract.successCriteria[i])) {
      this.contract = reviseWorkContract(this.contract, { successCriteria }, evidence.occurredAt);
    }
    this.state = { ...this.state, lastEvidenceAt: Math.max(this.state.lastEvidenceAt ?? 0, evidence.occurredAt) };
    return recorded;
  }

  /** 只认最后一次改动后的最新回执。旧版单独的 passed 标记不能代替证据。 */
  private latest(match: (entry: WorkEvidence) => boolean): WorkEvidence | undefined {
    let latest: WorkEvidence | undefined;
    for (const entry of this.evidence.values()) {
      if (entry.details?.invalidatesChecks || (entry.kind === "file_change" && (entry.status === "passed" || entry.status === "unknown"))) latest = undefined;
      else if (match(entry)) latest = entry;
    }
    return latest;
  }

  private hasProof(item: WorkSuccessCriterion): boolean {
    if (item.status !== "passed") return false;
    const type = item.kind === "tests_pass" ? "test" : item.kind === "build_passes" ? "build" : undefined;
    const last = this.latest(entry => entry.criterionIds.includes(item.id)
      || (!!type && entry.kind === "verification" && (!item.fullSuite || entry.details?.fullSuite===true) && entry.details?.verificationType === type));
    if (!last || last.status !== "passed" || !last.criterionIds.includes(item.id) || item.evidenceIds.at(-1) !== last.evidenceId) return false;
    if (item.kind === "user_confirmed") return last.kind === "user_confirmation";
    if (type) return last.kind === "verification" && last.details?.verificationType === type
      && verificationHistory(this.evidence.values(), this.contract.runId).result(type) === "passed";
    return last.kind !== "user_confirmation";
  }

  private requiredChecksPassed(): boolean {
    return this.state.blockers.length === 0 && this.contract.verification.required.every(step => {
      const commandHash = verificationCommandHash([step.executable, ...step.args].join(" "), step.cwd);
      return this.latest(entry => entry.kind === "verification" && entry.details?.verificationType === step.type
        && entry.details.commandHash === commandHash)?.status === "passed";
    });
  }

  canConfirmDelivery(): boolean {
    const required = this.contract.successCriteria.filter(item => item.required);
    return this.requiredChecksPassed()
      && required.some(item => item.kind === "user_confirmed" && item.status !== "passed")
      && required.every(item => (item.kind === "user_confirmed" && item.status !== "passed") || this.hasProof(item));
  }

  canComplete(): boolean {
    const required = this.contract.successCriteria.filter(item => item.required);
    return required.length > 0 && this.requiredChecksPassed() && required.every(item => this.hasProof(item));
  }
}

function mergeChecks(items:WorkSuccessCriterion[],text:string){
  const next=items.slice();
  for(const added of requestedChecks(text)){
    const index=next.findIndex(c=>c.id===added.id);
    if(index<0)next.push(added);
    else if(added.fullSuite && !next[index].fullSuite)next[index]=added;
  }
  return next;
}
