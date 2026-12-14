import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
import { IPC } from "../shared/ipc-channels";
import { HEARTBEAT_MS, REALTIME_PROTOCOL, RESUME_WINDOW_MS } from "../shared/web-realtime";

const MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
const MAX_BUFFERED_EVENTS = 4_096;
const MAX_DETACHED = 24;
const REPLAYABLE = new Set<string>([
  IPC.AGUI_EVENT, IPC.PERMISSION_APPROVAL_REQUEST, IPC.PERMISSION_APPROVAL_SETTLED,
  IPC.POP_QUIZ_REQUEST, IPC.POP_QUIZ_SETTLED, IPC.PLAN_STATE_CHANGED,
]);

interface Client {
  id: number;
  token: string;
  sessionToken: string;
  resumeKey: string;
  socket?: WebSocket;
  expires?: NodeJS.Timeout;
  sequence: number;
  droppedThrough: number;
  history: Array<{ sequence: number; data: string; bytes: number }>;
  bytes: number;
  receipts: Map<string, { at: number; result: Promise<unknown> }>;
}

function expireReceipts(client: Client): void {
  const before = Date.now() - RESUME_WINDOW_MS;
  for (const [key, entry] of client.receipts) if (entry.at <= before) client.receipts.delete(key);
}

function removeFirst(client: Client): void {
  const first = client.history.shift()!;
  client.bytes -= first.bytes;
  client.droppedThrough = first.sequence;
}

function acknowledge(client: Client, sequence: number): void {
  if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > client.sequence) return;
  while (client.history.length && client.history[0].sequence <= sequence) removeFirst(client);
}

/** Browser identity survives a short disconnect. Credentials and queued events never go to disk. */
export class CoreSocketSessions {
  private nextId = 1;
  private readonly clients = new Map<number, Client>();
  private readonly detached = new Set<Client>();

  constructor(
    private readonly authorized: (sessionToken: string) => boolean,
    private readonly disconnect: (id: number) => void,
  ) {}

  find(token: string, sessionToken: string): Client | undefined {
    if (!token) return;
    for (const client of this.clients.values()) {
      if (client.token === token && client.sessionToken === sessionToken && client.socket?.readyState === 1) return client;
    }
    return;
  }

  private release(client: Client): void {
    if (!this.clients.delete(client.id)) return;
    clearTimeout(client.expires);
    this.detached.delete(client);
    client.socket = undefined;
    client.history.length = 0;
    client.receipts.clear();
    this.disconnect(client.id);
  }

  private detach(client: Client, socket: WebSocket, code: number): void {
    if (client.socket !== socket) return;
    client.socket = undefined;
    client.token = "";
    if (!client.resumeKey || code === 1000 || code === 1008 || !this.authorized(client.sessionToken)) {
      this.release(client);
      return;
    }
    this.detached.add(client);
    if (this.detached.size > MAX_DETACHED) this.release(this.detached.values().next().value!);
    client.expires = setTimeout(() => this.release(client), RESUME_WINDOW_MS);
    client.expires.unref();
  }

  /** New tabs never inherit another tab's stream, even with the same login cookie. */
  private attach(socket: WebSocket, sessionToken: string, key: unknown, sequence: unknown): Client {
    const resumable = socket.protocol === REALTIME_PROTOCOL;
    const previous = resumable && typeof key === "string" && key
      ? [...this.clients.values()].find(c => c.sessionToken === sessionToken && c.resumeKey === key) : undefined;
    const cursor = typeof sequence === "number" && Number.isSafeInteger(sequence) ? sequence : -1;
    const resume = !!previous && cursor >= previous.droppedThrough && cursor <= previous.sequence;
    if (previous && !resume) {
      // Never send an incomplete suffix as a full answer.
      previous.socket?.terminate();
      this.release(previous);
    }
    const client: Client = previous && resume ? previous : {
      id: this.nextId++, sessionToken, token: "", sequence: 0, droppedThrough: 0, bytes: 0, history: [],
      resumeKey: resumable ? randomBytes(32).toString("base64url") : "", receipts: new Map(),
    };
    const superseded = client.socket;
    clearTimeout(client.expires);
    this.detached.delete(client);
    client.token = randomBytes(24).toString("base64url");
    client.socket = socket;
    this.clients.set(client.id, client);
    superseded?.terminate();
    if (resume) acknowledge(client, cursor);
    socket.send(JSON.stringify({
      type: "ready", authenticated: true, clientToken: client.token,
      ...(resumable ? { resumeKey: client.resumeKey, resumed: resume } : {}),
    }));
    for (const event of client.history) socket.send(event.data);
    return client;
  }

  connect(socket: WebSocket, sessionToken: string): void {
    let client: Client | undefined;
    let alive = true;
    const handshake = setTimeout(() => socket.terminate(), 10_000);
    handshake.unref();
    const attach = (key?: unknown, sequence?: unknown) => {
      clearTimeout(handshake);
      if (!this.authorized(sessionToken)) { socket.close(1008, "session expired"); return; }
      client = this.attach(socket, sessionToken, key, sequence);
    };
    if (socket.protocol !== REALTIME_PROTOCOL) attach();
    else socket.on("message", (data, binary) => {
      if (binary || socket.readyState !== socket.OPEN || data.toString().length > 512) return;
      let message;
      try { message = JSON.parse(data.toString()); } catch { return; }
      if (!client && message?.type === "attach") attach(message.resumeKey, message.sequence);
      else if (client?.socket === socket && message?.type === "ack") acknowledge(client, message.sequence);
    });
    socket.on("pong", () => { alive = true; });
    const expiry = setInterval(() => {
      if (!this.authorized(sessionToken)) { socket.close(1008, "session expired"); return; }
      if (!alive) { socket.terminate(); return; }
      if (socket.readyState !== socket.OPEN) return;
      alive = false;
      socket.ping();
      if (client) expireReceipts(client);
      if (client?.resumeKey) socket.send('{"type":"pulse"}');
    }, HEARTBEAT_MS);
    expiry.unref();
    socket.on("error", () => socket.terminate());
    socket.on("close", code => {
      clearInterval(expiry);
      clearTimeout(handshake);
      if (client) this.detach(client, socket, code);
    });
  }

  publish(event: { clientId?: number; channel: string; args: unknown[] }): void {
    for (const client of this.clients.values()) {
      if (event.clientId && event.clientId !== client.id) continue;
      if (!this.authorized(client.sessionToken)) {
        client.socket?.close(1008, "session expired");
        this.release(client);
        continue;
      }
      const buffered = !!client.resumeKey && REPLAYABLE.has(event.channel);
      if (!buffered && !client.socket) continue;
      const data = JSON.stringify({ type: "CORE_EVENT", channel: event.channel, args: event.args,
        ...(buffered ? { sequence: ++client.sequence } : {}) });
      if (buffered) {
        const bytes = Buffer.byteLength(data);
        client.history.push({ sequence: client.sequence, data, bytes });
        client.bytes += bytes;
        while (client.history.length > MAX_BUFFERED_EVENTS || client.bytes > MAX_BUFFERED_BYTES) removeFirst(client);
      }
      if (client.socket?.readyState === 1) client.socket.send(data);
    }
  }

  /** Only look up an earlier run acknowledgement. A lost HTTP response never dispatches a second run. */
  receipt(client: Client, id: string, start?: () => Promise<unknown>): Promise<unknown> | undefined {
    if (!client.resumeKey || !/^[\da-f-]{36}$/i.test(id)) return;
    expireReceipts(client);
    const existing = client.receipts.get(id);
    if (existing || !start) return existing?.result;
    if (client.receipts.size >= 64) client.receipts.delete(client.receipts.keys().next().value!);
    const result = start();
    client.receipts.set(id, { at: Date.now(), result });
    return result;
  }

  revoke(sessionToken?: string): void {
    for (const client of this.clients.values()) {
      if (sessionToken !== undefined && sessionToken !== client.sessionToken) continue;
      client.socket?.close(sessionToken === undefined ? 1012 : 1008, sessionToken === undefined ? "service restart" : "logged out");
      this.release(client);
    }
  }
}
