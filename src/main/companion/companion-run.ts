import { allowsCompanionHistory } from "./companion-state-privacy";
import { getMemoryModeVersion, isPersonalMemoryEnabled } from "../memory/memory-mode";
import { getRelationshipStore } from "../relationship/relationship-log";
import type { HarnessRunSession } from "../orchestrator/harness/run-store";
import { WorkStateMachine } from "../orchestrator/harness/work-state-machine";
import type { CompanionStateService } from "./companion-state-service";

/** Capture consent before the run. Re-enabling later cannot authorize an older turn. */
export async function bindCompanionRun(service: CompanionStateService, memoryVersion?: number) {
  const store = getRelationshipStore();
  const { learningRevision } = store.getControls();
  const current = () => {
    if (!isPersonalMemoryEnabled() || getMemoryModeVersion() !== memoryVersion) return;
    try {
      const controls = store.getControls();
      if (!controls.paused && controls.learningRevision === learningRevision) return service;
    } catch {
      // An unavailable permission store disables only the optional projection.
      return;
    }
  };
  if (!current() || !allowsCompanionHistory((await store.getState()).relationshipState)) return;
  if (current()) return current;
}

export async function syncCompanionRelationship(current: () => CompanionStateService | undefined) {
  const service = current();
  if (!service) return;
  const store = getRelationshipStore();
  const state = await service.getSnapshot();
  if (!current() || state.sourceRevisions.relationship === store.getControls().revision) return;
  const snapshot = await store.snapshot();
  if (current() && allowsCompanionHistory(snapshot.relationship)) await service.reconcileRelationshipSnapshot(snapshot);
}

export async function recordCompanionWorkResult(
  service: CompanionStateService,
  record: HarnessRunSession | undefined | null,
  conversationId: string,
) {
  if (record?.schemaVersion !== 2 || record.conversationId !== conversationId) return;
  const { workContract: contract, workPhase: phase, runId } = record;
  if (!contract || !phase || contract.runId !== runId || contract.conversationId !== conversationId) return;
  const status = record.status === "cancelled" || phase.phase === "cancelled" ? "cancelled"
    : record.status === "failed" ? "failed"
    : phase.phase === "waiting_user" ? "waiting_user"
    : record.status === "completed" && phase.phase === "completed"
      && new WorkStateMachine(contract, phase, record.workEvidence).canComplete()
      ? "completed" : undefined;
  if (!status) return;
  await service.recordWorkOutcome({
    runId, status, contractId: contract.contractId,
    criterionIds: contract.successCriteria.filter(item => item.status === "passed").map(item => item.id),
  });
}

/** A later explicit confirmation may close an existing projected task only. */
export async function projectConfirmedDelivery(service: CompanionStateService, record: HarnessRunSession) {
  const current = await bindCompanionRun(service, getMemoryModeVersion());
  if (!current) return;
  const state = await service.getSnapshot();
  if (!current() || !Object.hasOwn(state.workPhaseRevisions ?? {}, record.runId)) return;
  await recordCompanionWorkResult(service, record, record.conversationId);
}
