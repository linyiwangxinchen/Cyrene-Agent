import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeWatchEngine, formatBridgeWatchNotification } from "./watch-engine";
import { BridgeWatchStore, type BridgeWatchInput } from "./watch-store";
import type { BridgeSnapshot } from "./types";

let directory: string;
let file: string;
const engines: BridgeWatchEngine[] = [];
const requester = { conversationId: "chat", scope: "owner" };
const input = (): BridgeWatchInput => ({ requesterConversationId: "chat", requesterScope: "owner", sourceConversationId: "work", sourceRunId: "run-1",
  target: { id: "chat:target", label: "接收会话", kind: "conversation", conversationId: "target" }, events: ["completed", "failed", "cancelled", "interrupted", "waiting_user"] });
const complete = (): BridgeSnapshot => ({ conversationId: "work", title: "写报告", mode: "work", runId: "run-1", status: "completed", updatedAt: 50, summary: "报告已保存" });
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; }
function fixture(overrides: Partial<ConstructorParameters<typeof BridgeWatchEngine>[0]> = {}) {
  const store = new BridgeWatchStore(file);
  const snapshot = vi.fn(async (_id: string, _run?: string) => complete() as BridgeSnapshot | null);
  const authorize = vi.fn(async () => true);
  const deliver = vi.fn(async () => "delivered" as "delivered" | "pending" | "unknown");
  const onError = vi.fn();
  const engine = new BridgeWatchEngine({ store, snapshot, authorize, deliver, onError, ...overrides });
  engines.push(engine);
  return { store, snapshot, authorize, deliver, onError, engine };
}
beforeEach(async () => { directory = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-bridge-engine-")); file = path.join(directory, "watches.json"); });
afterEach(async () => { await Promise.all(engines.splice(0).map(engine => engine.stop())); vi.restoreAllMocks(); await fs.rm(directory, { recursive: true, force: true }); });

describe("BridgeWatchEngine delivery lifecycle", () => {
  it("deduplicates registration and overlapping pumps; records sending before external delivery", async () => {
    const f = fixture();
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    expect((await f.engine.watch(input(), { idempotencyKey: "request" })).id).toBe(watch.id);
    f.deliver.mockImplementationOnce(async () => {
      expect((await new BridgeWatchStore(file).get(watch.id))?.state).toBe("sending");
      return "delivered";
    });
    await Promise.all([f.engine.pump(), f.engine.pump(), f.engine.pump()]);
    await f.engine.pump();
    expect(f.deliver).toHaveBeenCalledTimes(1);
    expect(f.snapshot).toHaveBeenCalledWith("work", "run-1");
    expect(await f.engine.get(watch.id, requester)).toMatchObject({ state: "delivered", event: complete() });
  });

  it("waits for the watched run and never consumes a later run's completion", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    f.snapshot.mockResolvedValueOnce({ ...complete(), status: "running" });
    await f.engine.pump(); expect((await f.store.get(watch.id))?.state).toBe("watching");
    f.snapshot.mockResolvedValueOnce({ ...complete(), runId: "run-2" });
    await f.engine.pump();
    expect(await f.store.get(watch.id)).toMatchObject({ state: "unknown", error: "source_run_replaced" });
    expect(f.deliver).not.toHaveBeenCalled();
  });

  it("can notify an older completed run when the injected query resolves that exact run", async () => {
    const f = fixture({ snapshot: async (_id, run) => run === "run-1" ? complete() : { ...complete(), runId: "run-2", status: "running" } });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    await f.engine.pump(); expect((await f.store.get(watch.id))?.state).toBe("delivered");
  });

  it("reopens an offline pending watch and retries without requiring a second model run", async () => {
    const f = fixture(); f.deliver.mockResolvedValue("pending");
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    await f.engine.pump(); await f.engine.stop();
    const next = fixture(); await next.engine.pump();
    expect((await next.store.get(watch.id))?.state).toBe("delivered");
    expect(next.snapshot).toHaveBeenCalledWith("work", "run-1");
    expect(next.deliver).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "empty", "edited", "finished-waiting"] as const)("does not deliver a pending derived event whose public source became %s", async change => {
    const f = fixture(); f.deliver.mockResolvedValue("pending");
    const watch = await f.engine.watch(input(), { idempotencyKey: "source-change" });
    await f.engine.pump(); await f.engine.stop();
    const current = change === "missing" ? null : { ...complete(),
      ...(change === "empty" ? { summary: "" } : change === "edited" ? { summary: "更正后的公开结果" } : { status: "running" as const }) };
    const next = fixture({ snapshot: async () => current });
    await next.engine.pump(); await next.engine.pump();
    expect(await next.store.get(watch.id)).toMatchObject({ state: "unknown", error: "source_event_changed_review_required" });
    expect(next.deliver).not.toHaveBeenCalled();
  });

  it("rechecks a derived event after its sending marker and preserves a failed lookup for retry", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "late-source" });
    f.snapshot.mockResolvedValueOnce(complete()).mockResolvedValueOnce(complete()).mockRejectedValueOnce(new Error("temporary source failure"));
    await f.engine.pump();
    expect(await f.store.get(watch.id)).toMatchObject({ state: "pending" });
    expect(f.deliver).not.toHaveBeenCalled();
    f.snapshot.mockResolvedValue({ ...complete(), summary: "" });
    await f.engine.pump();
    expect(await f.store.get(watch.id)).toMatchObject({ state: "unknown" });
    expect(f.deliver).not.toHaveBeenCalled();
  });

  it("does not blindly resend after crash during sending or an ambiguous remote exception", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "crashed" });
    await f.store.transition(watch.id, ["watching"], { state: "sending", event: complete() });
    await f.engine.stop();
    const next = fixture(); await next.engine.pump();
    expect((await next.store.get(watch.id))?.state).toBe("unknown");
    expect(next.deliver).not.toHaveBeenCalled();
    const second = await next.engine.watch(input(), { idempotencyKey: "exception" });
    next.deliver.mockRejectedValueOnce(new Error("remote may already have sent this"));
    await next.engine.pump(); await next.engine.pump();
    expect(next.deliver).toHaveBeenCalledTimes(1);
    expect(await next.store.get(second.id)).toMatchObject({ state: "unknown", error: "delivery_unknown_review_required" });
  });

  it("rechecks permission after awaiting the source; revocation cancels without delivery", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    f.snapshot.mockImplementationOnce(async () => { f.authorize.mockResolvedValue(false); return complete(); });
    await f.engine.pump();
    expect(await f.store.get(watch.id)).toMatchObject({ state: "cancelled", error: "authorization_revoked" });
    expect(f.deliver).not.toHaveBeenCalled();
  });

  it("a cancellation during snapshot lookup wins the later completion CAS", async () => {
    const source = deferred<BridgeSnapshot>(); const entered = deferred<void>();
    const f = fixture({ snapshot: async () => { entered.resolve(); return source.promise; } });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    const pumping = f.engine.pump(); await entered.promise;
    await f.engine.cancel(watch.id, requester); source.resolve(complete()); await pumping;
    expect((await f.store.get(watch.id))?.state).toBe("cancelled"); expect(f.deliver).not.toHaveBeenCalled();
  });

  it("cancellation during external send remains unknown and is not overwritten by a late result", async () => {
    const response = deferred<"delivered">(); const entered = deferred<void>();
    const f = fixture({ deliver: async () => { entered.resolve(); return response.promise; } });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    const pumping = f.engine.pump(); await entered.promise;
    expect((await f.engine.cancel(watch.id, requester))?.state).toBe("unknown");
    response.resolve("delivered"); await pumping;
    expect(await f.store.get(watch.id)).toMatchObject({ state: "unknown", error: "cancellation_during_delivery_review_required" });
  });

  it("does not expose or cancel another requester's watch", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    const outsider = { conversationId: "chat", scope: "peer:other" };
    expect(await f.engine.get(watch.id, outsider)).toBeNull();
    expect(await f.engine.cancel(watch.id, outsider)).toBeNull();
    expect(await f.engine.list(outsider)).toEqual([]);
    expect((await f.store.get(watch.id))?.state).toBe("watching");
  });

  it.each(["failed", "cancelled", "interrupted", "waiting_user"] as const)("reports %s honestly without claiming completion", async status => {
    const f = fixture(); f.snapshot.mockResolvedValue({ ...complete(), status });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    await f.engine.pump();
    const text = formatBridgeWatchNotification((await f.store.get(watch.id))!);
    expect(text).not.toContain("这轮已经做完"); expect(text).toContain("写报告"); expect(text).toContain("报告已保存");
    expect((await f.store.get(watch.id))?.state).toBe("delivered");
  });

  it("bounds public notification by Unicode characters and points back to the original conversation", async () => {
    const f = fixture(); f.snapshot.mockResolvedValue({ ...complete(), title: "题".repeat(60), summary: "🌸".repeat(300) });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    await f.engine.pump();
    const text = formatBridgeWatchNotification((await f.store.get(watch.id))!);
    expect(text.split("\n")[0]).toBe(`「${"题".repeat(40)}」这轮结束了，尚未核实验收结果。`);
    expect(text.split("\n")[1]).toBe(`${"🌸".repeat(240)}……详情在原对话`);
  });

  it("keeps transient lookup failure retryable and observable without storing raw errors", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    f.snapshot.mockRejectedValueOnce(new Error("private-path-or-token"));
    await f.engine.pump();
    expect(await f.store.get(watch.id)).toMatchObject({ state: "watching", error: "bridge_watch_check_failed" });
    expect(await fs.readFile(file, "utf8")).not.toContain("private-path-or-token");
    await f.engine.pump(); expect((await f.store.get(watch.id))?.state).toBe("delivered");
  });

  it("stopping drains a current send and prevents starting remaining deliveries", async () => {
    const response = deferred<"delivered">(); const entered = deferred<void>();
    const f = fixture({ deliver: async () => { entered.resolve(); return response.promise; } });
    await f.engine.watch(input(), { idempotencyKey: "one" }); await f.engine.watch(input(), { idempotencyKey: "two" });
    const pumping = f.engine.pump(); await entered.promise;
    let stopped = false; const stopping = f.engine.stop().then(() => { stopped = true; });
    await Promise.resolve(); expect(stopped).toBe(false);
    response.resolve("delivered"); await Promise.all([pumping, stopping]);
    expect((await f.store.list()).map(row => row.state).sort()).toEqual(["delivered", "watching"]);
  });

  it("startup polls automatically and start/stop do not create duplicate consumers", async () => {
    const f = fixture({ pollIntervalMs: 100 });
    const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    await Promise.all([f.engine.start(), f.engine.start()]);
    await vi.waitFor(async () => expect((await f.store.get(watch.id))?.state).toBe("delivered"));
    await f.engine.stop();
    const second = await f.engine.watch(input(), { idempotencyKey: "second" });
    await f.engine.pump(); expect((await f.store.get(second.id))?.state).toBe("watching");
    await f.engine.start();
    await vi.waitFor(async () => expect((await f.store.get(second.id))?.state).toBe("delivered"));
    expect(f.deliver).toHaveBeenCalledTimes(2);
  });

  it("does not send if the durable sending marker fails, but a later pump can retry", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    const original = f.store.transition.bind(f.store);
    const transition = vi.spyOn(f.store, "transition").mockImplementationOnce(original);
    transition.mockImplementationOnce(async () => { throw new Error("write failed"); });
    await f.engine.pump();
    expect(f.deliver).not.toHaveBeenCalled();
    expect((await f.store.get(watch.id))?.state).toBe("pending");
    await f.engine.pump();
    expect((await f.store.get(watch.id))?.state).toBe("delivered");
  });

  it("keeps a successful send with a failed final receipt unconfirmed instead of sending twice", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    const original = f.store.transition.bind(f.store);
    vi.spyOn(f.store, "transition").mockImplementation(async (id, states, patch) => {
      if (patch.state === "delivered") throw new Error("receipt disk failure");
      return original(id, states, patch);
    });
    await f.engine.pump(); await f.engine.pump(); await f.engine.stop();
    expect(f.deliver).toHaveBeenCalledTimes(1);
    expect((await f.store.get(watch.id))?.state).toBe("sending");
    const next = fixture(); await next.engine.pump();
    expect((await next.store.get(watch.id))?.state).toBe("unknown");
    expect(next.deliver).not.toHaveBeenCalled();
  });

  it("retries an authorization lookup failure after the sending marker without treating it as an external send", async () => {
    const f = fixture(); const watch = await f.engine.watch(input(), { idempotencyKey: "request" });
    f.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("authorization unavailable"));
    await f.engine.pump();
    expect(f.deliver).not.toHaveBeenCalled(); expect((await f.store.get(watch.id))?.state).toBe("pending");
    await f.engine.pump(); expect((await f.store.get(watch.id))?.state).toBe("delivered");
  });

  it("persists an explicit offline report and delivers the exact report after restart without querying source state", async () => {
    const f = fixture(); f.deliver.mockResolvedValue("pending");
    const report = "实验表已经放好了。\n下一步请核对第 3 页。";
    const watch = await f.engine.watch({ ...input(), report }, { idempotencyKey: "report" });
    expect(watch.state).toBe("pending");
    await f.engine.pump(); await f.engine.stop();
    expect(f.snapshot).not.toHaveBeenCalled();
    const next = fixture(); await next.engine.pump();
    expect(next.deliver).toHaveBeenCalledWith(expect.objectContaining({ id: watch.id, report }), report);
    expect(next.snapshot).not.toHaveBeenCalled();
    expect((await next.engine.watch({ ...input(), report }, { idempotencyKey: "report" })).state).toBe("delivered");
    await next.engine.pump(); expect(next.deliver).toHaveBeenCalledTimes(1);
    await expect(next.engine.watch({ ...input(), report: "changed" }, { idempotencyKey: "report" })).rejects.toMatchObject({ code: "BRIDGE_WATCH_IDEMPOTENCY_CONFLICT" });
  });

  it("never retries a report interrupted in the remote send window and rejects oversized reports", async () => {
    const f = fixture();
    const watch = await f.engine.watch({ ...input(), report: "小结" }, { idempotencyKey: "report" });
    await f.store.transition(watch.id, ["pending"], { state: "sending" }); await f.engine.stop();
    const next = fixture(); await next.engine.pump();
    expect((await next.store.get(watch.id))?.state).toBe("unknown"); expect(next.deliver).not.toHaveBeenCalled();
    await expect(next.engine.watch({ ...input(), report: "a".repeat(16_001) }, { idempotencyKey: "large" })).rejects.toMatchObject({ code: "BRIDGE_WATCH_INVALID_INPUT" });
  });
});
