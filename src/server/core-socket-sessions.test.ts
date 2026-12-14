import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { IPC } from "../shared/ipc-channels";
import { REALTIME_PROTOCOL } from "../shared/web-realtime";
import { CoreSocketSessions } from "./core-socket-sessions";

const disconnect = vi.fn();
const sockets = new Set<WebSocket>();
let server: WebSocketServer;
let clients: CoreSocketSessions;

async function fixture() {
  clients = new CoreSocketSessions(token => token === "alice" || token === "bob", disconnect);
  server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  server.on("connection", (socket, request) => clients.connect(socket, request.headers.cookie!));
  await once(server, "listening");
}

function publish(id: number, text: string) {
  clients.publish({ channel: IPC.AGUI_EVENT, clientId: id, args: [{ type: "TEXT_MESSAGE_CONTENT", delta: text }] });
}

async function attach(cookie: string, resumeKey?: string, sequence = 0, legacy = false) {
  const address = server.address();
  if (typeof address === "string" || !address) throw new Error("server missing");
  const socket = new WebSocket(`ws://127.0.0.1:${address.port}/ws`, legacy ? [] : [REALTIME_PROTOCOL], { headers: { cookie } });
  sockets.add(socket);
  const messages: any[] = [];
  socket.on("message", data => messages.push(JSON.parse(String(data))));
  const ready = once(socket, "message");
  if (!legacy) {
    await once(socket, "open");
    socket.send(JSON.stringify({ type: "attach", resumeKey, sequence }));
  }
  await ready;
  const header = messages[0];
  const client = clients.find(header.clientToken, cookie)!;
  expect(client).toBeDefined();
  return { socket, header, client, messages };
}

afterEach(async () => {
  clients.revoke();
  for (const socket of sockets) socket.terminate();
  for (const socket of server.clients) socket.terminate();
  sockets.clear();
  await new Promise<void>(resolve => server.close(() => resolve()));
  disconnect.mockClear();
});

describe("resume a Web workspace", () => {
  it("replays only the missing tail, rotates the HTTP token and protects an acknowledged run", async () => {
    await fixture();
    const a = await attach("alice");
    const receipt = "2a223ed8-24ed-4844-9911-d5cb189a070e";
    const start = vi.fn(async () => ({ success: true, runId: "only" }));
    await clients.receipt(a.client, receipt, start);
    publish(a.client.id, "before");
    await once(a.socket, "message");
    const oldSocket = a.client.socket!;
    const closed = once(oldSocket, "close");
    a.socket.terminate();
    await closed;
    expect(disconnect).not.toHaveBeenCalled();
    expect(clients.find(a.header.clientToken, "alice")).toBeUndefined();
    clients.publish({ channel: IPC.CALL_AUDIO_FRAME, clientId: a.client.id, args: ["stale"] });
    publish(a.client.id, "after");
    clients.publish({ channel: IPC.AGUI_EVENT, clientId: a.client.id, args: [{ type: "RUN_FINISHED" }] });
    const b = await attach("bob", a.header.resumeKey, 1);
    expect(b.header.resumed).toBe(false);
    expect(b.messages).toHaveLength(1);
    expect(clients.receipt(b.client, receipt)).toBeUndefined();
    const resumed = await attach("alice", a.header.resumeKey, 1);
    expect(resumed.header.resumed).toBe(true);
    expect(resumed.client.id).toBe(a.client.id);
    expect(resumed.header.clientToken).not.toBe(a.header.clientToken);
    await vi.waitFor(() => expect(resumed.messages).toHaveLength(3));
    expect(resumed.messages.slice(1)).toMatchObject([
      { sequence: 2, args: [{ delta: "after" }] }, { sequence: 3, args: [{ type: "RUN_FINISHED" }] },
    ]);
    await expect(clients.receipt(resumed.client, receipt)).resolves.toMatchObject({ runId: "only" });
    await clients.receipt(resumed.client, receipt, start);
    expect(start).toHaveBeenCalledTimes(1);
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("a delayed close cannot destroy the replacement, and logout invalidates the ticket", async () => {
    await fixture();
    const a = await attach("alice");
    publish(a.client.id, "already read");
    await once(a.socket, "message");
    const b = await attach("alice", a.header.resumeKey, 1);
    expect(b.header.resumed).toBe(true);
    publish(b.client.id, "live");
    await once(b.socket, "message");
    expect(b.messages[1].sequence).toBe(2);
    expect(disconnect).not.toHaveBeenCalled();
    clients.revoke("alice");
    expect(disconnect).toHaveBeenCalledWith(a.client.id);
    const c = await attach("alice", b.header.resumeKey, 1);
    expect(c.header.resumed).toBe(false);
    expect(c.messages).toHaveLength(1);
  });

  it("never presents a truncated event buffer as a complete answer", async () => {
    await fixture();
    const a = await attach("alice");
    const closed = once(a.client.socket!, "close");
    a.socket.terminate();
    await closed;
    publish(a.client.id, "x".repeat(2 * 1024 * 1024));
    publish(a.client.id, "tail");
    expect(a.client.bytes).toBeLessThan(1024);
    const b = await attach("alice", a.header.resumeKey);
    expect(b.header.resumed).toBe(false);
    expect(b.messages).toHaveLength(1);
    expect(disconnect).toHaveBeenCalledWith(a.client.id);
  });

  it("keeps the original immediate handshake for CLI and old Web clients", async () => {
    await fixture();
    const legacy = await attach("alice", undefined, 0, true);
    expect(legacy.header.resumeKey).toBeUndefined();
    const closed = once(legacy.client.socket!, "close");
    legacy.socket.terminate();
    await closed;
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
