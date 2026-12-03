import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeWatchStore, type BridgeWatchInput } from "./watch-store";
import type { BridgeSnapshot } from "./types";

let directory: string;
let file: string;
const input = (): BridgeWatchInput => ({ requesterConversationId: "chat", requesterScope: "owner", sourceConversationId: "work", sourceRunId: "run-1",
  target: { id: "chat:target", label: "接收会话", kind: "conversation", conversationId: "target" }, events: ["completed", "failed"] });
const event: BridgeSnapshot = { conversationId: "work", title: "写报告", mode: "work", runId: "run-1", status: "completed", updatedAt: 50, summary: "报告已保存" };
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-bridge-watch-")); file = path.join(directory, "watches.json"); });
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(directory, { recursive: true, force: true }); });

describe("BridgeWatchStore durable receipts", () => {
  it("reopens subscriptions and deduplicates the same scoped request without reviving delivered watches", async () => {
    const store = new BridgeWatchStore(file, () => 40);
    const watch = await store.create(input(), "tool-call-1");
    await store.transition(watch.id, ["watching"], { state: "pending", event });
    await store.transition(watch.id, ["pending"], { state: "delivered" });
    const reopened = new BridgeWatchStore(file);
    expect(await reopened.create({ ...input(), events: ["failed", "completed"] }, "tool-call-1")).toMatchObject({ id: watch.id, state: "delivered", event });
    await expect(reopened.create({ ...input(), sourceRunId: "run-2" }, "tool-call-1")).rejects.toMatchObject({ code: "BRIDGE_WATCH_IDEMPOTENCY_CONFLICT" });
    expect((await reopened.create({ ...input(), requesterScope: "peer:other" }, "tool-call-1")).id).not.toBe(watch.id);
  });

  it("serializes overlapping creates and cancellation so no receipt is lost", async () => {
    const store = new BridgeWatchStore(file);
    const watches = await Promise.all(Array.from({ length: 12 }, (_, i) => store.create(input(), `request-${i}`)));
    await Promise.all(watches.map(watch => store.transition(watch.id, ["watching"], { state: "cancelled" })));
    const rows = await new BridgeWatchStore(file).list();
    expect(rows).toHaveLength(12);
    expect(rows.every(row => row.state === "cancelled")).toBe(true);
    rows[0].target.conversationId = "mutated";
    expect((await store.get(rows[0].id))?.target.conversationId).toBe("target");
  });

  it("preserves malformed files and refuses to silently replace lost subscription state", async () => {
    await fs.writeFile(file, "{broken");
    const store = new BridgeWatchStore(file);
    await expect(store.initialize()).rejects.toMatchObject({ code: "BRIDGE_WATCH_STORE_UNREADABLE" });
    await expect(store.create(input(), "new")).rejects.toMatchObject({ code: "BRIDGE_WATCH_STORE_UNREADABLE" });
    expect(await fs.readFile(file, "utf8")).toBe("{broken");
  });

  it("retains both disk and memory state after an atomic rename failure, then permits retry", async () => {
    const store = new BridgeWatchStore(file);
    const watch = await store.create(input(), "request");
    const before = await fs.readFile(file, "utf8");
    vi.spyOn(fs, "rename").mockRejectedValueOnce(Object.assign(new Error("full"), { code: "ENOSPC" }));
    await expect(store.transition(watch.id, ["watching"], { state: "cancelled" })).rejects.toMatchObject({ code: "ENOSPC" });
    expect(await fs.readFile(file, "utf8")).toBe(before);
    expect((await store.get(watch.id))?.state).toBe("watching");
    expect((await fs.readdir(directory)).sort()).toEqual(["watches.json"]);
    await store.transition(watch.id, ["watching"], { state: "cancelled" });
    expect((await new BridgeWatchStore(file).get(watch.id))?.state).toBe("cancelled");
  });

  it("only recovers sending as unknown; pending and delivered survive unchanged", async () => {
    const store = new BridgeWatchStore(file);
    for (const state of ["sending", "pending", "delivered"] as const) {
      const watch = await store.create(input(), state);
      await store.transition(watch.id, ["watching"], { state, event });
    }
    const reopened = new BridgeWatchStore(file);
    await reopened.recoverInterrupted();
    expect((await reopened.list()).map(row => row.state).sort()).toEqual(["delivered", "pending", "unknown"]);
    const unknown = (await reopened.list()).find(row => row.state === "unknown");
    expect(unknown?.error).toBe("delivery_interrupted_review_required");
    await reopened.recoverInterrupted();
    expect((await reopened.list()).filter(row => row.state === "unknown")).toHaveLength(1);
  });

  it("rejects a completion from another run and cannot overwrite an already cancelled record", async () => {
    const store = new BridgeWatchStore(file);
    const watch = await store.create(input(), "request");
    await expect(store.transition(watch.id, ["watching"], { state: "pending", event: { ...event, runId: "run-2" } })).rejects.toMatchObject({ code: "BRIDGE_WATCH_INVALID_STATE" });
    await store.transition(watch.id, ["watching"], { state: "cancelled" });
    expect(await store.transition(watch.id, ["watching"], { state: "pending", event })).toBeNull();
    expect(await store.list({ conversationId: "chat", scope: "other" })).toEqual([]);
  });
});
