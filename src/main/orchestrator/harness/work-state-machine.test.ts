import { describe, expect, it } from "vitest";
import { createWorkContract } from "./work-contract";
import { WorkStateMachine, checkWorkDispatch, createWorkPhaseState, verificationCommandHash, type WorkEvidence } from "./work-state-machine";

function machine() {
  const contract = createWorkContract({
    contractId: "c1", conversationId: "conv", runId: "run", mode: "code", goal: "完成任务",
    successCriteria: [{ id: "check", description: "检查通过", kind: "tests_pass", required: true, status: "pending", evidenceIds: [] }],
    now: 1,
  });
  return new WorkStateMachine(contract, createWorkPhaseState(1));
}

describe("work phase state machine", () => {
  it("checks the latest persisted evidence before both accepting and completing a delivery", () => {
    const contract = machine().getContract();
    contract.successCriteria[0]!.status = "passed";
    contract.successCriteria[0]!.evidenceIds = ["test:e1"];
    const proof: WorkEvidence = {
      evidenceId: "test:e1", runId: "run", kind: "verification", status: "passed", occurredAt: 10,
      summary: "ok", criterionIds: ["check"], fingerprint: "hash", details: { verificationType: "test" },
    };
    const invalid: WorkEvidence[][] = [
      [], [{ ...proof, runId: "different" }], [{ ...proof, criterionIds: [] }],
      [proof, { ...proof, evidenceId: "second", status: "failed" }],
      [proof, { ...proof, evidenceId: "second", status: "stale" }],
      [proof, { ...proof, evidenceId: "second", kind: "file_change", criterionIds: [] }],
    ];
    for (const history of invalid) expect(new WorkStateMachine(contract, undefined, history).canComplete()).toBe(false);
    expect(new WorkStateMachine(contract, undefined, [proof]).canComplete()).toBe(true);
    contract.successCriteria.push({ id: "human", description: "确认交付", kind: "user_confirmed", required: true, status: "pending", evidenceIds: [] });
    for (const history of invalid) expect(new WorkStateMachine(contract, undefined, history).canConfirmDelivery()).toBe(false);
    expect(new WorkStateMachine(contract, undefined, [proof]).canConfirmDelivery()).toBe(true);
  });

  it("requires the specific verification step and working directory before manual acceptance", () => {
    const contract = createWorkContract({
      contractId: "contract", conversationId: "c", runId: "run", mode: "work", goal: "deliver",
      verification: { required: [{ id: "test", type: "test", executable: "pnpm", args: ["test"],
        packageRoot: "/app", cwd: "/app", source: "package_script", trust: "workspace_script" }] },
    });
    const state = new WorkStateMachine(contract);
    expect(state.canConfirmDelivery()).toBe(false);
    const check = (dir: string, command: string, id: string) => state.recordEvidence({
      evidenceId: id, runId: "run", kind: "verification", status: "passed", occurredAt: 10,
      summary: "ok", criterionIds: [], fingerprint: id, details: { verificationType: "test", commandHash: verificationCommandHash(command, dir) },
    });
    check("/other", "pnpm test", "wrong-cwd");
    check("/app", "pnpm test --help", "wrong-command");
    expect(state.canConfirmDelivery()).toBe(false);
    check("/app", "pnpm test", "valid");
    expect(state.canConfirmDelivery()).toBe(true);
    state.recordEvidence({ evidenceId: "change", runId: "run", kind: "file_change", status: "passed",
      occurredAt: 11, summary: "edited", criterionIds: [], fingerprint: "change" });
    expect(state.canConfirmDelivery()).toBe(false);
  });

  it("rejects mutation before execution", () => {
    expect(checkWorkDispatch("preflight", "workspace_write", "write_file").allowed).toBe(false);
    expect(checkWorkDispatch("executing", "workspace_write", "write_file").allowed).toBe(true);
  });

  it("enforces the contract effect allowlist and approval boundary", () => {
    const readOnly = createWorkContract({
      contractId: "c2", conversationId: "conv", runId: "run", mode: "code", goal: "只读检查",
      authorization: { allowedEffects: ["read"], approvalRequired: [] },
    });
    const readOnlyMachine = new WorkStateMachine(readOnly);
    readOnlyMachine.transition({ target: "preflight", reason: "contract", source: "runtime", expectedRevision: 0 });
    readOnlyMachine.transition({ target: "executing", reason: "inspection", source: "runtime", expectedRevision: 1 });
    expect(readOnlyMachine.checkDispatch({ toolName: "write_file", effect: "workspace_write" })).toMatchObject({ allowed: false, reason: "WORK_CONTRACT_EFFECT_NOT_ALLOWED" });

    const approvalContract = createWorkContract({
      contractId: "c3", conversationId: "conv", runId: "run", mode: "work", goal: "需审批修改",
      authorization: { allowedEffects: ["read", "workspace_write"], approvalRequired: ["workspace_write"] },
    });
    const approvalMachine = new WorkStateMachine(approvalContract);
    approvalMachine.transition({ target: "preflight", reason: "contract", source: "runtime", expectedRevision: 0 });
    approvalMachine.transition({ target: "executing", reason: "inspection", source: "runtime", expectedRevision: 1 });
    expect(approvalMachine.checkDispatch({ toolName: "write_file", effect: "workspace_write" })).toMatchObject({ allowed: false, requiresUser: true, reason: "WORK_CONTRACT_EFFECT_REQUIRES_APPROVAL" });
  });

  it("enforces transitions and revision", () => {
    const state = machine();
    expect(() => state.transition({ target: "executing", reason: "skip", source: "runtime", expectedRevision: 0 })).toThrow("WORK_PHASE_INVALID_TRANSITION");
    const preflight = state.transition({ target: "preflight", reason: "contract", source: "runtime", expectedRevision: 0, at: 2 });
    expect(preflight.revision).toBe(1);
    expect(() => state.transition({ target: "planning", reason: "stale", source: "runtime", expectedRevision: 0 })).toThrow("WORK_PHASE_REVISION_CONFLICT");
  });

  it("does not complete while a required criterion is pending", () => {
    const state = machine();
    state.transition({ target: "preflight", reason: "contract", source: "runtime", expectedRevision: 0 });
    state.transition({ target: "planning", reason: "ready", source: "runtime", expectedRevision: 1 });
    state.transition({ target: "executing", reason: "plan", source: "runtime", expectedRevision: 2 });
    state.transition({ target: "verifying", reason: "changes", source: "runtime", expectedRevision: 3 });
    state.transition({ target: "reviewing", reason: "verified", source: "verification", expectedRevision: 4 });
    expect(() => state.transition({ target: "completed", reason: "done", source: "runtime", expectedRevision: 5 })).toThrow("WORK_PHASE_COMPLETION_CRITERIA_UNMET");
  });

  it("maps typed verification evidence to the matching criterion and completes", () => {
    const state = machine();
    state.transition({ target: "preflight", reason: "contract", source: "runtime", expectedRevision: 0 });
    state.transition({ target: "planning", reason: "ready", source: "runtime", expectedRevision: 1 });
    state.transition({ target: "executing", reason: "plan", source: "runtime", expectedRevision: 2 });
    state.transition({ target: "verifying", reason: "changes", source: "runtime", expectedRevision: 3 });
    state.recordEvidence({
      evidenceId: "e1", runId: "run", kind: "verification", status: "passed", occurredAt: 10,
      summary: "tests passed", criterionIds: [], fingerprint: "test",
      details: { verificationType: "test", exitCode: 0 },
    });
    expect(state.getContract().successCriteria[0]).toMatchObject({ status: "passed", evidenceIds: ["e1"] });
    state.transition({ target: "reviewing", reason: "verified", source: "verification", expectedRevision: 4 });
    expect(state.canComplete()).toBe(true);
    expect(state.transition({ target: "completed", reason: "done", source: "runtime", expectedRevision: 5 }).phase).toBe("completed");
  });

  it("does not infer a criterion when verification output is untyped", () => {
    const state = machine();
    state.recordEvidence({
      evidenceId: "e1", runId: "run", kind: "verification", status: "passed", occurredAt: 10,
      summary: "verification passed", criterionIds: [], fingerprint: "unknown",
    });
    expect(state.getContract().successCriteria[0]?.status).toBe("pending");
  });

  it("marks a previously passed criterion stale after a later file change", () => {
    const state = machine();
    state.recordEvidence({
      evidenceId: "e1", runId: "run", kind: "verification", status: "passed", occurredAt: 10,
      summary: "tests passed", criterionIds: ["check"], fingerprint: "test",
    });
    state.recordEvidence({
      evidenceId: "e2", runId: "run", kind: "file_change", status: "passed", occurredAt: 11,
      summary: "file changed", criterionIds: [], fingerprint: "change",
    });
    expect(state.getContract().successCriteria[0]?.status).toBe("stale");
    expect(state.canComplete()).toBe(false);
  });
});

it("does not let a focused green run erase an independent failing check", () => {
  const state = machine();
  const record = (id:string, commandHash:string, status:WorkEvidence["status"]) => state.recordEvidence({
    runId:"run", evidenceId:id, kind:"verification",status, summary:"check",fingerprint:id,
    criterionIds:[], occurredAt:Date.now(), details:{verificationType:"test",commandHash},
  });
  record("one","full","failed");
  record("two","focused","passed");
  expect(state.getContract().successCriteria.find(c=>c.kind==="tests_pass")?.status).toBe("failed");
  expect(state.canComplete()).toBe(false);
  record("three","full","passed");
  expect(state.canComplete()).toBe(true);
  state.acceptUserChange("u1","保留源文件，只能改副本。");
  expect(state.acceptUserChange("u1","保留源文件，只能改副本。").adjustmentIds).toEqual(["u1"]);
  expect(state.getContract().constraints.at(-1)).toMatchObject({source:"user",text:"保留源文件，只能改副本"});
});

it("distinguishes explicit acceptance requirements from discussion and exclusions",()=>{
 const contract=(goal:string)=>createWorkContract({goal,runId:"r",mode:"work",contractId:"c",conversationId:"m"});
 expect(contract("修复报错，运行完整测试并确认通过再交付。").successCriteria.map(c=>c.kind)).toContain("tests_pass");
 expect(contract("修好，并且必须构建通过。").successCriteria.map(c=>c.kind)).toContain("build_passes");
 for(const goal of ["看看测试能通过吗？","不用跑测试，先读代码","只解释为什么测试通过","如果测试通过会怎么样？"])
    expect(contract(goal).successCriteria.map(c=>c.kind)).toEqual(["user_confirmed"]);
});
