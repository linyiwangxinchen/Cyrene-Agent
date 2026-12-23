import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { BridgeSnapshot, BridgeWatch } from "./types";

export type BridgeWatchInput = Pick<BridgeWatch, "requesterConversationId" | "requesterScope" | "sourceConversationId" | "sourceRunId" | "target" | "events" | "report">;
export type BridgeWatchPatch = Pick<Partial<BridgeWatch>, "state" | "event" | "error">;
export interface BridgeWatchRequester { conversationId: string; scope: string }
const STATES = ["watching", "pending", "sending", "delivered", "cancelled", "unknown"];
const EVENTS = ["completed", "failed", "cancelled", "interrupted", "waiting_user"];
const MAX_RECORDS = 2_000;
const MAX_BYTES = 16 * 1024 * 1024;
const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 2_048 && !value.includes("\0");
const errorWithCode = (code: string) => Object.assign(new Error(code), { code });

function validInput(value: BridgeWatchInput): boolean {
  const target = value?.target;
  return !!value && [value.requesterConversationId, value.requesterScope, value.sourceConversationId, value.sourceRunId].every(validId)
    && !!target && [target.id, target.label, target.conversationId].every(validId)
    && ["conversation", "channel"].includes(target.kind)
    && (target.kind !== "channel" || validId(target.channel))
    && [target.sessionId, target.targetId, target.accountId, target.recipientScope].every(value => value === undefined || validId(value))
    && [target.identityUpdatedAt, target.bindingUpdatedAt].every(value => value === undefined || Number.isFinite(value))
    && (value.report === undefined || (typeof value.report === "string" && value.report.trim().length > 0 && value.report.length <= 16_000 && !value.report.includes("\0")))
    && Array.isArray(value.events) && value.events.length > 0 && value.events.length <= EVENTS.length
    && value.events.every(event => EVENTS.includes(event));
}

function validEvent(event: BridgeSnapshot | undefined, watch: BridgeWatch): boolean {
  return !!event && event.conversationId === watch.sourceConversationId && event.runId === watch.sourceRunId
    && typeof event.title === "string" && typeof event.summary === "string" && event.summary.length <= 16_000
    && typeof event.mode === "string" && EVENTS.includes(event.status) && Number.isFinite(event.updatedAt);
}

function validWatch(value: BridgeWatch): boolean {
  return validInput(value) && validId(value.id) && STATES.includes(value.state)
    && Number.isFinite(value.createdAt) && Number.isFinite(value.updatedAt)
    && (value.error === undefined || (typeof value.error === "string" && value.error.length <= 2_048))
    && (value.event === undefined || validEvent(value.event, value))
    && (!["pending", "sending", "delivered"].includes(value.state) || value.report !== undefined || validEvent(value.event, value));
}

function inputOf(watch: BridgeWatchInput): BridgeWatchInput {
  return { requesterConversationId: watch.requesterConversationId, requesterScope: watch.requesterScope,
    sourceConversationId: watch.sourceConversationId, sourceRunId: watch.sourceRunId,
    target: structuredClone(watch.target), events: [...new Set(watch.events)].sort(), ...(watch.report !== undefined ? { report: watch.report } : {}) };
}

// Property order must not turn an otherwise identical retry into a conflict.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value);
}

/** Operational subscriptions only; source task facts remain in the conversation database. */
export class BridgeWatchStore {
  private records = new Map<string, BridgeWatch>();
  private initialized = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(readonly filePath: string, private readonly now: () => number = Date.now) {}

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.queue.then(operation);
    this.queue = pending.catch(() => {});
    return pending;
  }

  private async load(): Promise<void> {
    if (this.initialized) return;
    try {
      const stat = await fs.lstat(this.filePath);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_BYTES) throw errorWithCode("BRIDGE_WATCH_STORE_UNREADABLE");
      const parsed = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      if (parsed?.version !== 1 || !Array.isArray(parsed.watches) || parsed.watches.length > MAX_RECORDS
        || !parsed.watches.every(validWatch) || new Set(parsed.watches.map((item: BridgeWatch) => item.id)).size !== parsed.watches.length)
        throw errorWithCode("BRIDGE_WATCH_STORE_UNREADABLE");
      this.records = new Map(parsed.watches.map((item: BridgeWatch) => [item.id, item]));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw errorWithCode("BRIDGE_WATCH_STORE_UNREADABLE");
    }
    this.initialized = true;
  }

  initialize(): Promise<void> { return this.serialized(() => this.load()); }

  private async persist(next: Map<string, BridgeWatch>): Promise<void> {
    const directory = path.dirname(this.filePath);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const assertSafe = async () => {
      const parent = await fs.lstat(directory);
      if (parent.isSymbolicLink() || !parent.isDirectory()) throw errorWithCode("BRIDGE_WATCH_STORE_UNSAFE");
      try {
        const target = await fs.lstat(this.filePath);
        if (target.isSymbolicLink() || !target.isFile()) throw errorWithCode("BRIDGE_WATCH_STORE_UNSAFE");
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    };
    await assertSafe();
    const text = JSON.stringify({ version: 1, watches: [...next.values()] });
    if (Buffer.byteLength(text) > MAX_BYTES) throw errorWithCode("BRIDGE_WATCH_STORE_FULL");
    const temporary = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(text, "utf8");
        await handle.sync();
      } finally { await handle.close(); }
      for (let attempt = 0; ; attempt++) {
        await assertSafe();
        try { await fs.rename(temporary, this.filePath); break; }
        catch (error) {
          if (!["EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "") || attempt >= 3) throw error;
          await delay([25, 75, 175][attempt]);
        }
      }
    } finally { await fs.unlink(temporary).catch(() => {}); }
    // A failed write never advances in-memory state or falsely acknowledges a send.
    this.records = next;
  }

  get(id: string): Promise<BridgeWatch | null> {
    return this.serialized(async () => { await this.load(); return structuredClone(this.records.get(id) ?? null); });
  }

  list(requester?: BridgeWatchRequester): Promise<BridgeWatch[]> {
    return this.serialized(async () => {
      await this.load();
      return [...this.records.values()].filter(item => !requester || (item.requesterConversationId === requester.conversationId && item.requesterScope === requester.scope))
        .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).map(item => structuredClone(item));
    });
  }

  create(input: BridgeWatchInput, idempotencyKey: string, reusePending = false): Promise<BridgeWatch> {
    return this.serialized(async () => {
      await this.load();
      if (!validInput(input) || !validId(idempotencyKey)) throw errorWithCode("BRIDGE_WATCH_INVALID_INPUT");
      const normalized = inputOf(input);
      const id = "watch-" + createHash("sha256").update(JSON.stringify([input.requesterConversationId, input.requesterScope, idempotencyKey])).digest("hex");
      const existing = this.records.get(id);
      if (existing) {
        if (canonical(inputOf(existing)) !== canonical(normalized)) throw errorWithCode("BRIDGE_WATCH_IDEMPOTENCY_CONFLICT");
        return structuredClone(existing);
      }
      if (reusePending && input.report === undefined) {
        const key = canonical(normalized);
        const live = [...this.records.values()].find(item => ["watching", "pending", "sending"].includes(item.state)
          && canonical(inputOf(item)) === key);
        if (live) return structuredClone(live);
      }
      if (this.records.size >= MAX_RECORDS) throw errorWithCode("BRIDGE_WATCH_STORE_FULL");
      const at = this.now();
      const record: BridgeWatch = { ...normalized, id, state: normalized.report !== undefined ? "pending" : "watching", createdAt: at, updatedAt: at };
      const next = new Map(this.records); next.set(id, record);
      await this.persist(next);
      return structuredClone(record);
    });
  }

  /** State CAS keeps asynchronous pump results from overwriting cancellation. */
  transition(id: string, expected: readonly BridgeWatch["state"][], patch: BridgeWatchPatch): Promise<BridgeWatch | null> {
    return this.serialized(async () => {
      await this.load();
      const current = this.records.get(id);
      if (!current || !expected.includes(current.state)) return null;
      const record = { ...current, ...structuredClone(patch), updatedAt: this.now() };
      if (!validWatch(record)) throw errorWithCode("BRIDGE_WATCH_INVALID_STATE");
      const next = new Map(this.records); next.set(id, record);
      await this.persist(next);
      return structuredClone(record);
    });
  }

  /** Call once per owning engine startup, never while a live delivery is in flight. */
  recoverInterrupted(): Promise<void> {
    return this.serialized(async () => {
      await this.load();
      const next = new Map(this.records);
      for (const [id, item] of next) if (item.state === "sending") next.set(id, { ...item, state: "unknown", error: "delivery_interrupted_review_required", updatedAt: this.now() });
      if ([...this.records].some(([id, item]) => next.get(id) !== item)) await this.persist(next);
    });
  }
}
