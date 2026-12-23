import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root, getAppPath: () => process.cwd() },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: vi.fn() } }] }, ipcMain: { handle: vi.fn() } }));
// Only the desktop transport is replaced; storage, projections and pending input maps are real.
vi.mock("../chats/chats-ipc", () => ({ broadcastChatsChanged: vi.fn() }));
vi.mock("./dispatch", () => ({ dispatchConversationBridgeMessage: vi.fn() }));

import { getConversationDatabase, type ConversationDatabaseClient } from "../storage/conversation-database-client";
import { readBridgeSnapshot } from "./runtime";
import { requestApproval, cancelPendingApprovalsForRun } from "../permission";
import { requestUserClarification, cancelPendingChoicesForRun } from "../user-choice";
import { BridgeWatchEngine } from "./watch-engine";
import { BridgeWatchStore } from "./watch-store";

let database: ConversationDatabaseClient;
const liveRuns = new Set<string>();
beforeEach(async () => {
  fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-bridge-snapshot-"));
  database = getConversationDatabase(fixture.root);
});
afterEach(async () => {
  for (const run of liveRuns) { cancelPendingApprovalsForRun(run); cancelPendingChoicesForRun(run); }
  liveRuns.clear();
  await database.close();
  await fs.rm(fixture.root, { recursive: true, force: true });
});
async function session() { return (await database.call<{ id: string }>("chats.createSession", { mode: "work", title: "工作夹具" })).id; }
async function run(id: string, runId: string) { await database.call("runs.create", { conversationId: id, runId }); }
async function answer(id: string, runId: string, content: string, patch?: Record<string, unknown>) {
  await database.call("transcript.append", id, { id: `${runId}:user`, kind: "user", runId, turnId: `${runId}:user`, revision: 1, at: Date.now(), payload: { text: `请处理 ${runId}` } });
  await database.call("transcript.append", id, { id: `${runId}:entry`, kind: "assistant", runId, turnId: `${runId}:assistant`, at: Date.now(), payload: { role: "assistant", content } });
  if (patch) await database.call("transcript.presentation", id, `${runId}:assistant`, `${runId}:display`, patch, Date.now());
}

describe("bridge snapshots against the real SQLite worker", () => {
  it("reports work progress without exposing the contract or treating a turn end as acceptance", async () => {
    const id = await session(), runId = "work-checks";
    await run(id, runId);
    await database.call("runs.workPhase", runId, { phase:"verifying", revision:1, reason:"SECRET_PATH", blockers:[] });
    await database.call("runs.workEvidence", runId, { runId, evidenceId:"first", kind:"verification", status:"passed",
      summary:"SECRET_COMMAND", details:{ verificationType:"test" } });
    expect(await readBridgeSnapshot(id)).toMatchObject({status:"running",work:{phase:"verifying",checks:{test:"passed"}}});
    await database.call("runs.workEvidence", runId, {runId,evidenceId:"second",kind:"file_change",status:"passed"});
    await database.call("runs.workPhase", runId, {phase:"reviewing",revision:2,reason:"criteria_unmet",blockers:[]});
    await database.call("runs.terminal", runId, "completed");
    const current = await readBridgeSnapshot(id);
    expect(current).toMatchObject({status:"completed",work:{delivery:"unverified",checks:{test:"stale"}}});
    expect(JSON.stringify(await database.call("runs.bridgeLatest",id))).not.toMatch(/SECRET_|workEvidence/);
  });
  it("indexes only authorized ids and does not project transcripts into listings", async () => {
    const id = await session(), other = await session();
    await run(id, "receipt");
    await database.call("runs.terminal", "receipt", "completed");
    await run(id, "long-work");
    await answer(id, "long-work", "PUBLIC_BUT_NOT_IN_LIST");
    const heads = await database.call("runs.bridgeHeads", [id, id]);
    expect(heads).toEqual([expect.objectContaining({ conversationId: id, runId: "long-work", mode: "work", status: "running" })]);
    expect(JSON.stringify(heads)).not.toContain("PUBLIC_BUT_NOT_IN_LIST");
    expect(await readBridgeSnapshot(id)).toMatchObject({ runId: "long-work", status: "running" });
    expect(await database.call("runs.bridgeActive", other, "long-work")).toBe(false);
    expect(await database.call("runs.bridgeActive", id, "long-work")).toBe(true);
    await database.call("runs.terminal", "long-work", "completed");
    expect(await database.call("runs.bridgeActive", id, "long-work")).toBe(false);
  });
  it("returns idle before any run, maps prepared to running and scopes explicit run lookups to its conversation", async () => {
    const id = await session(), other = await session();
    expect(await readBridgeSnapshot(id)).toMatchObject({ status: "idle", summary: "", mode: "work" });
    await database.call("runs.admit", id, "request", { mode: "work", currentUser: { turnId: "request", text: "go" } }, "prepared-run");
    expect(await database.call("runs.bridgeLatest", id)).toMatchObject({ runId: "prepared-run", status: "prepared" });
    expect(await readBridgeSnapshot(id)).toMatchObject({ runId: "prepared-run", status: "running" });
    expect(await readBridgeSnapshot(other, "prepared-run")).toBeNull();
    expect(await readBridgeSnapshot(id, "missing-run")).toBeNull();
  });

  it("uses canonical run ownership without a UI runSnapshot and never returns hidden reasoning", async () => {
    const id = await session(); await run(id, "run-public");
    await answer(id, "run-public", "可公开：测试已通过", { reasoning: "HIDDEN_THOUGHT_SENTINEL", reasoningBlocks: [{ id: "thought", content: "HIDDEN_BLOCK_SENTINEL" }] });
    await database.call("runs.terminal", "run-public", "completed");
    const snapshot = await readBridgeSnapshot(id, "run-public");
    expect(snapshot).toMatchObject({ status: "completed", summary: "可公开：测试已通过" });
    expect(JSON.stringify(snapshot)).not.toMatch(/HIDDEN_/);
  });

  it("retrieves an old run beyond the last twenty messages without substituting a later answer", async () => {
    const id = await session();
    for (let i = 0; i < 13; i++) {
      await run(id, `history-${i}`); await answer(id, `history-${i}`, `PUBLIC_RESULT_${i}`);
      await database.call("runs.terminal", `history-${i}`, "completed");
    }
    expect(await readBridgeSnapshot(id)).toMatchObject({ runId: "history-12", summary: "PUBLIC_RESULT_12" });
    expect(await readBridgeSnapshot(id, "history-0")).toMatchObject({ runId: "history-0", summary: "PUBLIC_RESULT_0" });
    await database.close();
    expect(await readBridgeSnapshot(id, "history-0")).toMatchObject({ summary: "PUBLIC_RESULT_0", status: "completed" });
  });

  it("uses public progress for an unfinished reply and never substitutes a hidden thought", async () => {
    const id = await session(); await run(id, "progress");
    await answer(id, "progress", "", { reasoning: "HIDDEN_UNFINISHED", processMessages: [{ id: "progress-1", content: "已检查两份文件" }] });
    expect(await readBridgeSnapshot(id)).toMatchObject({ summary: "已检查两份文件" });
    await database.call("runs.terminal", "progress", "completed");
    await run(id, "thought-only"); await answer(id, "thought-only", "", { reasoning: "HIDDEN_ONLY" });
    expect((await readBridgeSnapshot(id))?.summary).toBe("");
  });

  it("does not let a stale derived snapshot associate another canonical run's answer", async () => {
    const id = await session(); await run(id, "original"); await answer(id, "original", "ORIGINAL_PUBLIC");
    await database.call("runs.terminal", "original", "completed");
    await run(id, "later");
    await answer(id, "later", "LATER_PUBLIC", { runSnapshot: { runId: "original", status: "terminal", terminalStatus: "success", updatedAt: Date.now() } });
    await database.call("runs.terminal", "later", "completed");
    expect(await readBridgeSnapshot(id, "original")).toMatchObject({ summary: "ORIGINAL_PUBLIC" });
    expect(await readBridgeSnapshot(id, "later")).toMatchObject({ summary: "LATER_PUBLIC" });
  });

  it.each(["completed", "failed", "cancelled"] as const)("preserves %s after worker restart instead of reporting running", async status => {
    const id = await session(); await run(id, `terminal-${status}`); await answer(id, `terminal-${status}`, "公开的阶段记录");
    await database.call("runs.terminal", `terminal-${status}`, status);
    await database.close();
    expect(await readBridgeSnapshot(id)).toMatchObject({ runId: `terminal-${status}`, status, summary: "公开的阶段记录" });
  });

  it("reports crash-interrupted runs after restart and does not invent a successful completion", async () => {
    const id = await session(); await run(id, "crashed"); await answer(id, "crashed", "只完成了第一步");
    await database.close();
    expect(await readBridgeSnapshot(id)).toMatchObject({ runId: "crashed", status: "interrupted", summary: "只完成了第一步" });
  });

  it.each(["approval", "choice"] as const)("detects an actual pending %s without a renderer snapshot", async kind => {
    const id = await session(), runId = `waiting-${kind}`; await run(id, runId); liveRuns.add(runId);
    expect((await readBridgeSnapshot(id))?.status).toBe("running");
    const waiting = kind === "approval"
      ? requestApproval({ toolId: "write_file", toolName: "写文件", toolDescription: "test fixture", args: {}, risk: "fs-write", runId })
      : requestUserClarification({ intro: "选择范围", questions: [], deferredFields: [] }, () => {}, undefined, { runId, revision: 1 });
    const settled = waiting.catch(() => undefined);
    expect((await readBridgeSnapshot(id))?.status).toBe("waiting_user");
    cancelPendingApprovalsForRun(runId); cancelPendingChoicesForRun(runId); await settled;
    expect((await readBridgeSnapshot(id))?.status).toBe("running");
  });

  it("does not surface a withdrawn answer when the old run is queried", async () => {
    const id = await session(); await run(id, "withdrawn"); await answer(id, "withdrawn", "RETRACTED_PUBLIC");
    await database.call("runs.terminal", "withdrawn", "completed");
    await database.call("transcript.append", id, { id: "withdrawal", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "withdrawn:user", reason: "pending_withdrawn" } });
    expect((await readBridgeSnapshot(id, "withdrawn"))?.summary).toBe("");
  });

  it.each(["edit-user", "withdraw", "edit-answer", "clear-answer"] as const)("does not revive a pending notification after %s changes the real CTA source and the worker restarts", async change => {
    const id = await session(); await run(id, "offline"); await answer(id, "offline", "OLD_PUBLIC_RESULT_MUST_NOT_LEAVE");
    await database.call("runs.terminal", "offline", "completed");
    const file = path.join(fixture.root, "review-watches.json");
    const first = new BridgeWatchEngine({ store: new BridgeWatchStore(file), snapshot: readBridgeSnapshot,
      authorize: async () => true, deliver: async () => "pending" });
    const watch = await first.watch({ requesterConversationId: id, requesterScope: "owner", sourceConversationId: id, sourceRunId: "offline",
      target: { id: "fixture-target", kind: "conversation", label: "target", conversationId: "target" }, events: ["completed"] }, { idempotencyKey: change });
    await first.pump(); await first.stop();
    if (change === "edit-user") await database.call("transcript.append", id, { id: "source-edit", kind: "turn_rewind", turnId: "offline:user", revision: 2,
      at: Date.now(), payload: { anchorUserTurnId: "offline:user", disposition: "replace_user", reason: "edit", replacementUser: { text: "更正后的要求" } } });
    else if (change === "withdraw") await database.call("transcript.append", id, { id: "source-withdraw", kind: "turn_tombstone", at: Date.now(),
      payload: { targetUserTurnId: "offline:user", reason: "pending_withdrawn" } });
    else await database.call("transcript.presentation", id, "offline:assistant", "changed-public-body", { content: change === "clear-answer" ? "" : "CORRECTED_PUBLIC_RESULT" }, Date.now());
    await database.close();
    expect((await readBridgeSnapshot(id, "offline"))?.summary).not.toBe("OLD_PUBLIC_RESULT_MUST_NOT_LEAVE");
    const deliver = vi.fn(async () => "delivered" as const);
    const store = new BridgeWatchStore(file);
    const restored = new BridgeWatchEngine({ store, snapshot: readBridgeSnapshot, authorize: async () => true, deliver });
    try {
      await restored.pump(); await restored.pump();
      expect(deliver).not.toHaveBeenCalled();
      expect(await store.get(watch.id)).toMatchObject({ state: "unknown", error: "source_event_changed_review_required" });
    } finally { await restored.stop(); }
  });

  it("recognizes an instruction by admitted request or canonical user entry, scoped to its conversation after restart", async () => {
    const id = await session(), other = await session();
    expect(await database.call("runs.bridgeInstructionExists", id, "bridge:first")).toBe(false);
    await database.call("runs.admit", id, "bridge:first", { mode: "work", currentUser: { turnId: "bridge:first", text: "run request" } }, "instruction-run");
    await database.call("runs.terminal", "instruction-run", "completed");
    await database.call("transcript.append", id, { id: "second-user", kind: "user", turnId: "bridge:second", revision: 1, at: Date.now(), payload: { text: "canonical user only" } });
    await database.call("transcript.append", id, { id: "assistant-only", kind: "assistant", turnId: "bridge:not-a-user", at: Date.now(), payload: { role: "assistant", content: "not an instruction" } });
    await database.close();
    expect(await database.call("runs.bridgeInstructionExists", id, "bridge:first")).toBe(true);
    expect(await database.call("runs.bridgeInstructionExists", id, "bridge:second")).toBe(true);
    expect(await database.call("runs.bridgeInstructionExists", other, "bridge:first")).toBe(false);
    expect(await database.call("runs.bridgeInstructionExists", id, "bridge:not-a-user")).toBe(false);
  });
});
