import { HEARTBEAT_MS, REALTIME_PROTOCOL, RESUME_WINDOW_MS } from "../../shared/web-realtime";

export type RealtimeState = "online" | "reconnecting" | "offline" | "expired" | "lost";

interface Connection {
  socket: WebSocket;
  ready: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timeout?: ReturnType<typeof setTimeout>;
  watchdog?: ReturnType<typeof setInterval>;
  lastActivity: number;
  token?: string;
}

/** A connection owns its own timers. A late callback cannot retire its successor. */
export class RealtimeClient {
  private current?: Connection;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private graceTimer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private enabled = false;
  private stopped = false;
  private resumeKey = "";
  private sequence = 0;
  private generation = 0;

  constructor(
    private readonly onEvent: (channel: string, args: unknown[]) => void,
    private readonly onLost: () => void,
    private readonly onDisconnect: () => void,
    private readonly onState: (state: RealtimeState) => void,
  ) {}

  get token(): string { return this.current?.token ?? ""; }
  get session(): string { return this.resumeKey; }

  private readonly online = () => {
    if (!this.enabled || this.current?.token) return;
    this.attempt = 0;
    void this.connect().catch(() => {});
  };
  private readonly offline = () => {
    if (!this.enabled) return;
    if (this.current) this.retire(this.current, "网络离线");
    this.onState("offline");
  };

  start(): Promise<void> {
    this.enabled = true;
    this.stopped = false;
    window.addEventListener("online", this.online);
    window.addEventListener("offline", this.offline);
    return this.connect();
  }

  stop(): void {
    this.enabled = false;
    this.stopped = true;
    this.generation++;
    clearTimeout(this.retryTimer);
    clearTimeout(this.graceTimer);
    this.retryTimer = this.graceTimer = undefined;
    window.removeEventListener("online", this.online);
    window.removeEventListener("offline", this.offline);
    if (this.current) this.retire(this.current, "实时连接已停止", 1000);
    this.resumeKey = "";
    this.sequence = this.attempt = 0;
  }

  expire(): void {
    this.stop();
    this.onLost();
    this.onState("expired");
  }

  private schedule(): void {
    if (!this.enabled || this.retryTimer !== undefined) return;
    this.onState(navigator.onLine === false ? "offline" : "reconnecting");
    const delay = navigator.onLine === false ? HEARTBEAT_MS
      : Math.min(12_000, 700 * 2 ** Math.min(this.attempt++, 5)) * (0.75 + Math.random() * 0.25);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.enabled && !this.current) void this.connect().catch(() => {});
    }, delay);
    // A failed WebSocket upgrade hides HTTP 401 from JS. Check the cookie before retrying forever.
    if (this.attempt === 3 && navigator.onLine !== false) {
      const generation = this.generation;
      void fetch("/api/auth/status", { credentials: "same-origin", cache: "no-store" })
        .then(response => response.ok ? response.json() : null)
        .then(status => {
          if (generation === this.generation && !this.token && status?.authenticated === false) this.expire();
        }).catch(() => {});
    }
  }

  private retire(connection: Connection, message: string, code = 4001): void {
    if (this.current !== connection) return;
    this.current = undefined;
    clearTimeout(connection.timeout);
    clearInterval(connection.watchdog);
    connection.reject(new Error(message));
    try { connection.socket.close(code); } catch { /* 已经关闭 */ }
    if (connection.token) {
      this.onDisconnect();
      if (this.enabled && this.graceTimer === undefined) {
        this.graceTimer = setTimeout(() => {
          this.graceTimer = undefined;
          this.resumeKey = "";
          this.sequence = 0;
          this.onLost();
          this.onState("lost");
        }, RESUME_WINDOW_MS);
      }
    }
    if (code === 1008) this.expire();
    else this.schedule();
  }

  async reconnect(previousToken: string): Promise<void> {
    if (previousToken && this.current?.token === previousToken) this.retire(this.current, "实时连接已失效");
    return this.connect();
  }

  async connect(): Promise<void> {
    if (this.stopped) throw new Error("实时连接已停止");
    if (navigator.onLine === false && !this.current) { this.schedule(); throw new Error("网络离线"); }
    if (this.current) {
      if (this.current.socket.readyState <= WebSocket.OPEN) return this.current.ready;
      this.retire(this.current, "实时连接已关闭");
    }
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`, REALTIME_PROTOCOL);
    } catch (error) { this.schedule(); throw error; }
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const ready = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    const connection: Connection = { socket, ready, resolve, reject, lastActivity: Date.now() };
    this.current = connection;
    connection.timeout = setTimeout(() => this.retire(connection, "实时连接超时"), 10_000);
    socket.onopen = () => {
      if (this.current !== connection || socket.protocol !== REALTIME_PROTOCOL) return;
      socket.send(JSON.stringify({ type: "attach", resumeKey: this.resumeKey, sequence: this.sequence }));
    };
    socket.onclose = event => this.retire(connection, "实时连接已关闭", event.code === 1008 ? 1008 : 4001);
    socket.onerror = () => this.retire(connection, "无法连接实时服务");
    socket.onmessage = event => {
      if (this.current !== connection) return;
      let message;
      try { message = JSON.parse(String(event.data)); } catch { this.retire(connection, "实时数据不完整"); return; }
      if (!message || typeof message !== "object") return;
      connection.lastActivity = Date.now();
      if (message.type === "ready" && !connection.token) {
        if (typeof message.clientToken !== "string" || !message.clientToken) {
          this.retire(connection, "实时连接未就绪");
          return;
        }
        const resumed = !!this.resumeKey && message.resumed === true && message.resumeKey === this.resumeKey;
        const lost = !resumed && (this.graceTimer !== undefined || !!this.resumeKey);
        if (!resumed) this.sequence = 0;
        this.resumeKey = typeof message.resumeKey === "string" ? message.resumeKey : "";
        clearTimeout(this.graceTimer);
        clearTimeout(connection.timeout);
        this.graceTimer = undefined;
        this.attempt = 0;
        connection.token = message.clientToken;
        if (this.resumeKey) {
          connection.watchdog = setInterval(() => {
            if (Date.now() - connection.lastActivity >= 3 * HEARTBEAT_MS) this.retire(connection, "实时连接无响应");
          }, HEARTBEAT_MS);
        }
        connection.resolve();
        if (lost) this.onLost();
        this.onState(lost ? "lost" : "online");
        return;
      }
      if (!connection.token) return;
      if (message.type === "pulse") { this.acknowledge(connection); return; }
      if (message.type !== "CORE_EVENT" || typeof message.channel !== "string" || !Array.isArray(message.args)) return;
      if (message.sequence !== undefined) {
        if (!Number.isSafeInteger(message.sequence) || message.sequence <= this.sequence) return;
        if (message.sequence !== this.sequence + 1) { this.retire(connection, "实时事件缺失"); return; }
        this.sequence = message.sequence;
      }
      this.onEvent(message.channel, message.args);
      if (message.sequence && this.sequence % 32 === 0) this.acknowledge(connection);
    };
    return ready;
  }

  private acknowledge(connection: Connection): void {
    if (connection.socket.readyState === WebSocket.OPEN) {
      connection.socket.send(JSON.stringify({ type: "ack", sequence: this.sequence }));
    }
  }
}
