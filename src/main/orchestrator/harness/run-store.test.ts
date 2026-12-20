import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canConfirmWorkDelivery, hasConfirmedWorkDelivery, HarnessRunStore } from "./run-store";
import { createWorkContract } from "./work-contract";
import { createWorkPhaseState } from "./work-state-machine";
import { closeConversationDatabases } from "../../storage/conversation-database-client";
const roots: string[] = [];
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-harness-run-")); roots.push(root);
  return { root, store: new HarnessRunStore(root, { now: () => 1000 }) };
}
afterEach(async () => { await closeConversationDatabases(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
describe("HarnessRunStore SQLite", () => {
  it("stores only metadata and returns isolated snapshots", async () => {
    const { store } = fixture();
    const record = await store.create({ conversationId: "c1", runId: "r1" });
    expect(Object.keys(record).sort()).toEqual(["conversationId", "createdAt", "runId", "schemaVersion", "status", "updatedAt"]);
    record.status = "failed"; expect(store.get("r1")?.status).toBe("running");
    expect(() => store.checkpoint("r1", { rounds: 2 })).toThrow("HARNESS_RUN_CHECKPOINT_DISABLED");
    expect(() => store.recordTool("r1", { toolCallId: "t1", toolName: "write", sideEffect: "idempotent_mutation", status: "started" })).toThrow("HARNESS_RUN_TOOL_LIFECYCLE_DISABLED");
  });
  it("keeps one active run and never overwrites a terminal identity", async () => {
    const { store } = fixture(); await store.create({ conversationId: "c1", runId: "r1" });
    await expect(store.create({ conversationId: "c1", runId: "r1" })).rejects.toThrow("HARNESS_RUN_EXISTS");
    await expect(store.create({ conversationId: "c1", runId: "r2" })).rejects.toThrow();
    await store.markTerminal("r1", "completed");
    await expect(store.create({ conversationId: "c1", runId: "r1" })).rejects.toThrow("HARNESS_RUN_EXISTS");
    await expect(store.create({ conversationId: "c1", runId: "r2" })).resolves.toMatchObject({ status: "running" });
  });
  it("persists the Work contract, phase and evidence in the run record", async () => {
    const { root, store } = fixture();
    const contract = createWorkContract({ contractId: "c1", conversationId: "c1", runId: "r1", mode: "code", goal: "验证持久化" });
    const phase = createWorkPhaseState(1000);
    await store.create({ conversationId: "c1", runId: "r1", workContract: contract, workPhase: phase });
    await store.updateWorkPhase("r1", { ...phase, phase: "planning", revision: 1 });
    await store.updateWorkEvidence("r1", {
      evidenceId: "e1", runId: "r1", kind: "verification", status: "passed", occurredAt: 1000,
      summary: "通过", criterionIds: [], fingerprint: "test",
    });
    const revised = { ...contract, revision: 2, updatedAt: 1001 };
    await store.updateWorkContract("r1", revised);
    await closeConversationDatabases();
    const restored = new HarnessRunStore(root);
    await restored.ready;
    expect(restored.get("r1")).toMatchObject({ workContract: revised, workPhase: { phase: "planning" }, workEvidence: [{ evidenceId: "e1" }] });
  });
  it("requires a host confirmation bound to this terminal run and contract revision, and commits it once", async () => {
    const { root, store } = fixture();
    const contract = createWorkContract({ contractId: "contract", conversationId: "c1", runId: "r1", mode: "work", goal: "交付" });
    const phase = { ...createWorkPhaseState(), phase: "reviewing" as const, revision: 3, reason: "delivery_confirmation_pending" };
    await store.create({ conversationId: "c1", runId: "r1", workContract: contract, workPhase: phase });
    const input = { conversationId: "c1", runId: "r1", contractId: "contract", expectedRevision: 1 };
    expect(canConfirmWorkDelivery(store.get("r1")!)).toBe(false);
    await expect(store.confirmWorkDelivery(input)).rejects.toThrow();
    await store.markTerminal("r1", "completed");
    expect(canConfirmWorkDelivery(store.get("r1")!)).toBe(true);
    for (const patch of [{ conversationId: "other" }, { contractId: "other" }, { expectedRevision: 2 }]) {
      await expect(store.confirmWorkDelivery({ ...input, ...patch })).rejects.toThrow();
    }
    const results = await Promise.allSettled([store.confirmWorkDelivery(input), store.confirmWorkDelivery(input)]);
    expect(results.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(canConfirmWorkDelivery(store.get("r1")!)).toBe(false);
    await store.updateWorkPhase("r1", { ...phase, revision: 5 });
    await store.updateWorkContract("r1", { ...contract, revision: 3 });
    expect(hasConfirmedWorkDelivery(store.get("r1")!)).toBe(true);
    await closeConversationDatabases();
    const restored = new HarnessRunStore(root);
    await restored.ready;
    expect(hasConfirmedWorkDelivery(restored.get("r1")!)).toBe(true);
    expect(restored.get("r1")).toMatchObject({
      status: "completed", workPhase: { phase: "completed", revision: 4 },
      workContract: { revision: 2, successCriteria: [{ status: "passed", evidenceIds: ["r1:delivery:1"] }] },
      workEvidence: [{ kind: "user_confirmation", criterionIds: ["user-confirmed-delivery"] }],
    });
  });
  it("removes legacy plaintext evidence fingerprints on startup and preserves other run data", async () => {
    const { root, store } = fixture();
    await store.create({ conversationId: "c1", runId: "r1" });
    const record = await store.markTerminal("r1", "completed");
    await closeConversationDatabases();
    const db = new DatabaseSync(path.join(root, "cyrene.sqlite"));
    try {
      db.prepare("DELETE FROM schema_migrations WHERE version=106").run();
      db.prepare("UPDATE runs SET record_json=? WHERE run_id='r1'").run(JSON.stringify({
        ...record, workEvidence: [{ evidenceId: "e1", fingerprint: "send_conversation_message(message=private-message)", status: "incomplete" }],
      }));
    } finally { db.close(); }
    const restored = new HarnessRunStore(root);
    await restored.ready;
    expect(restored.get("r1")).toMatchObject({ ...record, workEvidence: [{ evidenceId: "e1", status: "incomplete", fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) }] });
    await closeConversationDatabases();
    const reopened = new DatabaseSync(path.join(root, "cyrene.sqlite"), { readOnly: true });
    try {
      expect(reopened.prepare("SELECT record_json FROM runs WHERE run_id='r1'").get()?.record_json).not.toContain("private-message");
    } finally { reopened.close(); }
  });
  it("interrupts unfinished runs on worker restart without resending", async () => {
    const { root, store } = fixture(); await store.create({ conversationId: "c1", runId: "r1" });
    await closeConversationDatabases(); const restarted = new HarnessRunStore(root); await restarted.ready;
    expect(restarted.get("r1")?.status).toBe("interrupted");
    expect(restarted.listInterruptedRuns().map(run => run.runId)).toEqual(["r1"]);
    await expect(restarted.create({ conversationId: "c1", runId: "r2" })).resolves.toMatchObject({ status: "running" });
  });
  it("imports legacy runs and leaves the source unchanged", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-harness-legacy-")); roots.push(root);
    const directory = path.join(root, "cyrene-runs", "sessions"); fs.mkdirSync(directory, { recursive: true });
    const original = JSON.stringify({ schemaVersion: 1, conversationId: "c1", runId: "r1", status: "running", createdAt: 1, updatedAt: 1,
      messages: [], state: { todoItems: [], uncertainEffects: [] }, toolOutputs: [], toolCalls: [], rounds: 1,
      request: { provider: "test", model: "test", contextWindowTokens: 128000, promptFingerprint: "p", toolSchemaFingerprint: "t" } });
    const file = path.join(directory, "r1.json"); fs.writeFileSync(file, original);
    const store = new HarnessRunStore(root); await store.ready;
    expect(store.get("r1")?.status).toBe("interrupted"); expect(fs.readFileSync(file, "utf8")).toBe(original);
    await expect(store.markTerminal("r1", "completed")).rejects.toThrow("HARNESS_RUN_LEGACY_READ_ONLY");
    await store.deleteConversation("c1"); expect(store.get("r1")).toBeNull();
  });
});
