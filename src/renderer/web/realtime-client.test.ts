// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IPC } from "../../shared/ipc-channels";
import { HEARTBEAT_MS, REALTIME_PROTOCOL } from "../../shared/web-realtime";
import { RealtimeClient } from "./realtime-client";

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  protocol = REALTIME_PROTOCOL;
  sent: unknown[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  onopen?: () => void;
  onerror?: () => void;
  constructor() { Socket.all.push(this); }
  open(resumed = false) {
    this.readyState = 1;
    this.onopen?.();
    this.receive({ type: "ready", clientToken: resumed ? "c2" : "c1", resumeKey: "ticket", resumed });
  }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  receive(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
  close() { this.readyState = 3; }
  drop(code = 1006) { this.close(); this.onclose?.({ code }); }
}
const event = vi.fn(), lost = vi.fn(), state = vi.fn();
let client: RealtimeClient;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", Socket);
  Socket.all = [];
  client = new RealtimeClient(event, lost, vi.fn(), state);
});
afterEach(async () => {
  client.stop();
  const transport = await import("./core-transport");
  transport.stopCoreConnection();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps the private network working when the browser believes the Internet is offline", async () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    const ready = client.start();
    expect(state).not.toHaveBeenCalled();
    Socket.all[0].open();
    await ready;
    window.dispatchEvent(new Event("offline"));
    expect(client.token).toBe("c1");
    expect(state).toHaveBeenLastCalledWith("online");
    Socket.all[0].drop();
    expect(state).toHaveBeenLastCalledWith("offline");
    await vi.advanceTimersByTimeAsync(800);
    Socket.all[1].open(true);
    expect(client.token).toBe("c2");
    expect(state).toHaveBeenLastCalledWith("online");
    const transport = await import("./core-transport");
    const read = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ ok: true })));
    vi.stubGlobal("fetch", read);
    const connect = transport.connectCore();
    Socket.all[2].open();
    await connect;
    await expect(transport.ipcRenderer.invoke(IPC.SETTINGS_GET_GENERAL)).resolves.toEqual({ ok: true });
    expect(read).toHaveBeenCalledOnce();
  } finally { online.mockRestore(); }
});

it("coalesces concurrent reconnects, wakes on online, ignores stale close and duplicate/gapped events", async () => {
  const initial = client.start();
  const first = Socket.all[0];
  first.open();
  await initial;
  const delta = { type: "CORE_EVENT", channel: IPC.AGUI_EVENT, sequence: 1, args: ["first"] };
  first.receive(delta);
  first.drop();
  window.dispatchEvent(new Event("online"));
  const next = [client.connect(), client.connect()];
  expect(Socket.all).toHaveLength(2);
  const second = Socket.all[1];
  second.open(true);
  await Promise.all(next);
  expect(second.sent[0]).toEqual({ type: "attach", resumeKey: "ticket", sequence: 1 });
  first.drop();
  first.receive({ ...delta, sequence: 2, args: ["stale"] });
  second.receive(delta);
  second.receive({ ...delta, sequence: 2, args: ["second"] });
  expect(client.token).toBe("c2");
  expect(event.mock.calls.map(call => call[1])).toEqual([["first"], ["second"]]);
  expect(lost).not.toHaveBeenCalled();
  second.receive({ ...delta, sequence: 4 });
  expect(client.token).toBe("");
  expect(event).toHaveBeenCalledTimes(2);
});

it("recovers an error without close, times out a black hole and stops all timers at logout", async () => {
  const initial = client.start();
  Socket.all[0].onerror?.();
  await expect(initial).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(800);
  expect(Socket.all).toHaveLength(2);
  Socket.all[1].open();
  await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3 + 800);
  expect(Socket.all).toHaveLength(3);
  const third = Socket.all[2];
  third.open(true);
  third.receive({ type: "pulse" });
  expect(third.sent[1]).toEqual({ type: "ack", sequence: 0 });
  third.drop(1008);
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(state).toHaveBeenLastCalledWith("expired");
  expect(Socket.all).toHaveLength(3);
  expect(vi.getTimerCount()).toBe(0);
});

it("queries a lost run acknowledgement without resending the run or replaying an ambiguous write", async () => {
  const transport = await import("./core-transport");
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json({ success: true, runId: "one" }))
    .mockRejectedValueOnce(new TypeError("Failed to fetch"));
  vi.stubGlobal("fetch", fetchMock);
  const pending = transport.ipcRenderer.invoke(IPC.AGUI_RUN, { sessionId: "test" });
  Socket.all[0].open();
  await expect(pending).resolves.toMatchObject({ runId: "one" });
  expect(fetchMock.mock.calls.map(args => args[0])).toEqual(["/api/core/invoke", "/api/core/run-receipt"]);
  const ids = fetchMock.mock.calls.map(args => args[1].headers["X-Cyrene-Run-Receipt"]);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
  await expect(transport.ipcRenderer.invoke("write-critical", {})).rejects.toThrow("Failed to fetch");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("marks an ambiguous run receipt without resubmitting the instruction", async () => {
  const transport = await import("./core-transport");
  const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockImplementation(async () => Response.json({}, { status: 404 }));
  vi.stubGlobal("fetch", fetchMock);
  const pending = transport.ipcRenderer.invoke(IPC.AGUI_RUN, { sessionId: "test" });
  const check = expect(pending).rejects.toMatchObject({ code: "E_RECEIPT_UNCERTAIN" });
  Socket.all[0].open();
  await vi.advanceTimersByTimeAsync(2_000);
  await check;
  expect(fetchMock.mock.calls.map(args => args[0])).toEqual(["/api/core/invoke", "/api/core/run-receipt", "/api/core/run-receipt"]);
});

it.each([IPC.AGUI_RUN, IPC.CHATS_PENDING_ENQUEUE, IPC.CHATS_PENDING_ADJUST])("bounds stalled %s and receipt reads without executing a second request", async channel => {
  const transport = await import("./core-transport");
  const stall = (_url: string, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const ack = channel === IPC.AGUI_RUN ? { success: true, runId: "acked" } : { ok: true, queue: [] };
  const fetchMock = vi.fn().mockImplementationOnce(stall).mockImplementationOnce(stall).mockResolvedValueOnce(Response.json(ack));
  vi.stubGlobal("fetch", fetchMock);
  const result = transport.ipcRenderer.invoke(channel, { sessionId: "s" });
  Socket.all[0].open();
  await vi.advanceTimersByTimeAsync(34_000);
  await expect(result).resolves.toEqual(ack);
  expect(fetchMock.mock.calls.map(args => args[0])).toEqual(["/api/core/invoke", "/api/core/run-receipt", "/api/core/run-receipt"]);
  expect(new Set(fetchMock.mock.calls.map(args => args[1].headers["X-Cyrene-Run-Receipt"])).size).toBe(1);
});

it("waits for online and reuses exactly the same presentation mutation key after an offline failure", async () => {
  const transport = await import("./core-transport");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const fetchMock = vi.fn().mockImplementationOnce(() => {
    online.mockReturnValue(false);
    return Promise.reject(new TypeError("Failed to fetch"));
  }).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const pending = transport.ipcRenderer.invoke(IPC.CTA_PRESENTATION_CHECKPOINT, { mutationKey: "first" });
    Socket.all[0].open();
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledOnce();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    await expect(pending).resolves.toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(args => JSON.parse(args[1].body).args[0].mutationKey)).toEqual(["first", "first"]);
    transport.ipcRenderer.send(IPC.LIVE2D_MOUTH_STOP);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally { online.mockRestore(); }
});

it("retries a stalled read once without keeping the old HTTP request open", async () => {
  const transport = await import("./core-transport");
  const mock = vi.fn().mockImplementationOnce((_url, init) => new Promise((_res, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  })).mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", mock);
  const result = transport.ipcRenderer.invoke(IPC.WORKSPACE_FILES_READ, { sessionId: "s" });
  Socket.all[0].open();
  await vi.advanceTimersByTimeAsync(26_000);
  await expect(result).resolves.toEqual({ ok: true });
  expect(mock.mock.calls[0][1].signal.aborted).toBe(true);
  expect(mock).toHaveBeenCalledTimes(2);
});

it("refreshes an explicitly rejected token only once, and terminates stranded runs on a failed resume", async () => {
  const transport = await import("./core-transport");
  const listener = vi.fn();
  transport.ipcRenderer.on(IPC.AGUI_EVENT, listener);
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ error: "REALTIME_CLIENT_REQUIRED" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  const pending = transport.ipcRenderer.invoke(IPC.WORKSPACE_FILES_READ, {});
  Socket.all[0].open();
  await vi.advanceTimersByTimeAsync(10);
  Socket.all[1].open(true);
  await expect(pending).resolves.toEqual({ ok: true });
  expect(fetchMock.mock.calls[1][1].headers["X-Cyrene-Client"]).toBe("c2");
  Socket.all[1].receive({ type: "CORE_EVENT", channel: IPC.AGUI_EVENT, sequence: 1, args: [{ type: "RUN_STARTED", runId: "old" }] });
  Socket.all[1].drop();
  const next = transport.connectCore();
  Socket.all[2].open(false);
  await next;
  expect(listener.mock.calls.at(-1)?.[1]).toMatchObject({ type: "RUN_ERROR", runId: "old", code: "E_REALTIME_INTERRUPTED" });
});
