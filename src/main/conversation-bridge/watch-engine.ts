import type { BridgeSnapshot, BridgeWatch } from "./types";
import { BridgeWatchStore, type BridgeWatchInput, type BridgeWatchRequester } from "./watch-store";

export interface BridgeWatchEngineDeps {
  store: BridgeWatchStore;
  snapshot(conversationId: string, runId?: string): Promise<BridgeSnapshot | null>;
  active?(conversationId: string, runId: string): Promise<boolean>;
  authorize(watch: BridgeWatch): Promise<boolean>;
  /** pending means definitely NOT sent; an uncertain remote outcome must be unknown. */
  deliver(watch: BridgeWatch, text: string): Promise<"delivered" | "pending" | "unknown">;
  pollIntervalMs?: number;
  onError?(error: unknown): void;
}

const terminal = new Set(["completed", "failed", "cancelled", "interrupted"]);
const cleanText = (value: string, length: number) => Array.from(value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")).slice(0, length).join("");

/** A derived notification cannot outlive the public run result it captured. Explicit reports are independent messages. */
export function isBridgeWatchEventCurrent(watch: BridgeWatch, current: BridgeSnapshot | null): boolean {
  if (watch.report !== undefined) return true;
  const event = watch.event;
  return Boolean(event && current && current.conversationId === watch.sourceConversationId && current.runId === watch.sourceRunId
    && current.status === event.status && current.mode === event.mode && current.work?.delivery === event.work?.delivery
    && current.work?.accepted === event.work?.accepted && current.work?.inspectionOnly === event.work?.inspectionOnly
    && JSON.stringify(current.work?.outstanding) === JSON.stringify(event.work?.outstanding)
    && JSON.stringify(current.work?.checks) === JSON.stringify(event.work?.checks)
    && cleanText(current.title, 160) === event.title && cleanText(current.summary, 1_200) === event.summary);
}

export function formatBridgeWatchNotification(watch: BridgeWatch): string {
  if (watch.report !== undefined) return watch.report;
  const event = watch.event;
  if (!event) throw new Error("BRIDGE_WATCH_EVENT_MISSING");
  const checks = Object.values(event.work?.checks ?? {});
  const caution = checks.includes("failed") ? "还有检查未通过。"
    : checks.some(s => s === "unknown" || s === "incomplete") ? "有检查结果尚未确认。"
    : checks.includes("stale") ? "改动后还有检查要重跑。" : "";
  const completion = caution ? "这轮结束了，" + caution
    : event.work?.delivery === "awaiting_confirmation" ? "这轮跑完了，等你验收。"
    : event.work?.delivery === "blocked" ? "这轮停在了一个阻碍上，还没做完。"
    : event.work?.delivery === "accepted" ? "你已接受这版结果，未运行技术检查。"
    : event.work?.outstanding?.includes("full_test") ? "这轮结束了，还没有全量测试通过的记录。"
    : event.work?.delivery === "unverified" ? "这轮结束了，还有验收项没确认。"
    : event.work?.delivery === "verified" ? "这轮的验收项都过啦♪" : event.mode === "work" || event.mode === "code" ? "这轮结束了，尚未核实验收结果。" : "这轮已经做完啦♪";
  const status = { completed: completion, failed: "这轮没能完成，回去看看原因哦。", cancelled: "这轮已经停下来了。",
    interrupted: "这轮中途断开了，还没确认做完。", waiting_user: "现在需要你来定一下。" }[event.status as BridgeWatch["events"][number]];
  if (!status) throw new Error("BRIDGE_WATCH_EVENT_INVALID");
  const title = cleanText(event.title || "未命名任务", 40).replace(/[\r\n]+/g, " ");
  const summary = cleanText(event.summary, 241).trim();
  const clipped = Array.from(summary).length > 240;
  const limits = event.work?.inspectionOnly ? "当前任务只读。" : "";
  const accepted = event.work?.accepted && event.work.delivery==="unverified" ? "你已接受当前结果。" : "";
  return `「${title}」${status}${limits}${accepted}${summary ? `\n${Array.from(summary).slice(0, 240).join("")}${clipped ? "……详情在原对话" : ""}` : ""}`;
}

/** Polling is a wake-up mechanism; JSON receipts decide what can be delivered. */
export class BridgeWatchEngine {
  private initialized?: Promise<void>;
  private pumping?: Promise<void>;
  private starting?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = false;

  constructor(private readonly deps: BridgeWatchEngineDeps) {}

  private reportError(error: unknown): void {
    try { this.deps.onError?.(error); } catch { /* Diagnostic observers cannot stop other watches. */ }
  }

  private initialize(): Promise<void> {
    if (!this.initialized) {
      const pending = this.deps.store.recoverInterrupted();
      this.initialized = pending;
      void pending.catch(() => { if (this.initialized === pending) this.initialized = undefined; });
    }
    return this.initialized;
  }

  async watch(input: BridgeWatchInput, options: { idempotencyKey: string; reusePending?: boolean }): Promise<BridgeWatch> {
    await this.initialize();
    // The host resolves targets and grants; re-check before persisting this authority.
    const candidate = { ...input, id: "pending", state: "watching", createdAt: Date.now(), updatedAt: Date.now() } as BridgeWatch;
    if (!await this.deps.authorize(candidate)) throw new Error("BRIDGE_WATCH_FORBIDDEN");
    return this.deps.store.create(input, options.idempotencyKey, options.reusePending);
  }

  async get(id: string, requester: BridgeWatchRequester): Promise<BridgeWatch | null> {
    await this.initialize();
    const record = await this.deps.store.get(id);
    return record?.requesterConversationId === requester.conversationId && record.requesterScope === requester.scope ? record : null;
  }

  async list(requester: BridgeWatchRequester): Promise<BridgeWatch[]> {
    await this.initialize();
    return this.deps.store.list(requester);
  }

  async cancel(id: string, requester: BridgeWatchRequester): Promise<BridgeWatch | null> {
    const record = await this.get(id, requester);
    if (!record) return null;
    if (record.state === "sending") return await this.deps.store.transition(id, ["sending"], {
      state: "unknown", error: "cancellation_during_delivery_review_required",
    }) ?? this.get(id, requester);
    return await this.deps.store.transition(id, ["watching", "pending"], { state: "cancelled", error: "subscription_cancelled" }) ?? this.get(id, requester);
  }

  pump(): Promise<void> {
    if (this.pumping) return this.pumping;
    if (this.stopped) return Promise.resolve();
    const pending = this.runPump();
    this.pumping = pending;
    void pending.finally(() => { if (this.pumping === pending) this.pumping = undefined; }).catch(() => {});
    return pending;
  }

  private async runPump(): Promise<void> {
    await this.initialize();
    for (const record of await this.deps.store.list()) {
      if (this.stopped) break;
      if (!["watching", "pending"].includes(record.state)) continue;
      try { await this.process(record); }
      catch (error) {
        // Surface a transient check failure without storing raw paths/provider errors.
        await this.deps.store.transition(record.id, ["watching", "pending"], { error: "bridge_watch_check_failed" }).catch(() => {});
        this.reportError(error);
      }
    }
  }

  private async process(record: BridgeWatch): Promise<void> {
    if (!await this.deps.authorize(record)) {
      await this.deps.store.transition(record.id, ["watching", "pending"], { state: "cancelled", error: "authorization_revoked" });
      return;
    }
    if (this.stopped) return;
    if (record.state === "watching") {
      // Completion-only subscriptions can wait on the run index. Rebuild the
      // public transcript only for an actual event or an interactive wait.
      if (!record.events.includes("waiting_user") && await this.deps.active?.(record.sourceConversationId, record.sourceRunId)) return;
      const current = await this.deps.snapshot(record.sourceConversationId, record.sourceRunId);
      if (this.stopped) return;
      if (!current || current.conversationId !== record.sourceConversationId || current.runId !== record.sourceRunId) {
        await this.deps.store.transition(record.id, ["watching"], { state: "unknown", error: current ? "source_run_replaced" : "source_run_unavailable" });
        return;
      }
      if (!record.events.includes(current.status as BridgeWatch["events"][number])) {
        if (terminal.has(current.status)) await this.deps.store.transition(record.id, ["watching"], { state: "cancelled", error: "source_event_not_subscribed" });
        return;
      }
      const updated = await this.deps.store.transition(record.id, ["watching"], {
        state: "pending", event: { ...current, title: cleanText(current.title, 160), summary: cleanText(current.summary, 1_200) }, error: undefined,
      });
      if (!updated) return;
      record = updated;
    }
    // Authorization may have been revoked while the snapshot or atomic write awaited.
    if (this.stopped) return;
    if (!await this.deps.authorize(record)) {
      await this.deps.store.transition(record.id, ["pending"], { state: "cancelled", error: "authorization_revoked" });
      return;
    }
    if (this.stopped) return;
    if (!await this.verifyEvent(record, ["pending"])) return;
    if (this.stopped) return;
    const sending = await this.deps.store.transition(record.id, ["pending"], { state: "sending", error: undefined });
    if (!sending) return;
    // stop/cancel while the durable sending marker was being written has not sent anything.
    if (this.stopped) {
      await this.deps.store.transition(record.id, ["sending"], { state: "pending" });
      return;
    }
    const latest = await this.deps.store.get(record.id);
    if (latest?.state !== "sending") return;
    // The durable marker itself can take time; never let that await extend a revoked grant.
    let allowed: boolean;
    try { allowed = await this.deps.authorize(sending); }
    catch (error) {
      // No external call has started, so a transient authorization lookup can be retried.
      await this.deps.store.transition(record.id, ["sending"], { state: "pending", error: "authorization_unavailable" });
      throw error;
    }
    if (!allowed) {
      await this.deps.store.transition(record.id, ["sending"], { state: "cancelled", error: "authorization_revoked" });
      return;
    }
    try {
      if (!await this.verifyEvent(sending, ["sending"])) return;
    } catch (error) {
      // No transport call started. Keep a temporary source lookup failure retryable.
      await this.deps.store.transition(record.id, ["sending"], { state: "pending", error: "source_check_unavailable" });
      throw error;
    }
    if (this.stopped) {
      await this.deps.store.transition(record.id, ["sending"], { state: "pending" });
      return;
    }
    if ((await this.deps.store.get(record.id))?.state !== "sending") return;
    let result: "delivered" | "pending" | "unknown";
    try { result = await this.deps.deliver(sending, formatBridgeWatchNotification(sending)); }
    catch { result = "unknown"; }
    await this.deps.store.transition(record.id, ["sending"], {
      state: result,
      error: result === "unknown" ? "delivery_unknown_review_required" : result === "pending" ? "delivery_pending" : undefined,
    });
  }

  private async verifyEvent(record: BridgeWatch, expected: readonly BridgeWatch["state"][]): Promise<boolean> {
    if (record.report !== undefined) return true;
    const current = await this.deps.snapshot(record.sourceConversationId, record.sourceRunId);
    if (isBridgeWatchEventCurrent(record, current)) return true;
    await this.deps.store.transition(record.id, expected, { state: "unknown", error: "source_event_changed_review_required" });
    return false;
  }

  start(): Promise<void> {
    if (this.starting) return this.starting;
    if (this.timer) return Promise.resolve();
    this.stopped = false;
    const pending = (async () => {
      await this.initialize();
      if (this.stopped) return;
      const tick = () => { void this.pump().catch(error => this.reportError(error)); };
      this.timer = setInterval(tick, Math.max(100, this.deps.pollIntervalMs ?? 2_000));
      this.timer.unref?.();
      tick();
    })();
    this.starting = pending;
    void pending.finally(() => { if (this.starting === pending) this.starting = undefined; }).catch(() => {});
    return pending;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer); this.timer = undefined;
    await this.starting;
    await this.pumping;
  }
}
