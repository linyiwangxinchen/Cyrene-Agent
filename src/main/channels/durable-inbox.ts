import { createKeyedQueue } from "./keyed-queue";
import type { DispatchContext } from "./channel-context";
import { getChannelRecoveryStore, type ChannelInboxRecord, type ChannelRecoveryStore } from "./recovery-store";
import type { ChannelId, IncomingMessage, OutgoingMessage, TrackChannelWork } from "./types";
import { parseChannelControlCommand } from "./control-commands";
import { combineChatMessages, isShortChatMessage, type ChannelChatBatch } from "./chat-message-batch";

export interface DurableChannelInboxDeps {
  store?: ChannelRecoveryStore;
  captureContext(message: IncomingMessage): Promise<DispatchContext>;
  process(message: IncomingMessage, context: DispatchContext, onFailure: (error: string) => void, canContinue: () => boolean, batch?: ChannelChatBatch): Promise<OutgoingMessage | null>;
  isEnabled(channel: ChannelId): boolean;
  /** Must use the same host policy as execution, never a model's claimed mode. */
  isPureChat?(message: IncomingMessage): boolean;
  chatDebounceMs?: number;
}

/** A receipt is persisted before acknowledging a transport; CTA owns the actual turn. */
export class DurableChannelInbox {
  private readonly queue = createKeyedQueue({ maxPendingPerKey: Number.MAX_SAFE_INTEGER });
  private readonly active = new Map<string, Promise<OutgoingMessage | null>>();
  constructor(private readonly deps: DurableChannelInboxDeps) {}
  private get store(): ChannelRecoveryStore {
    const store = this.deps.store ?? getChannelRecoveryStore();
    if (!store) throw new Error("channel_recovery_not_initialized");
    return store;
  }
  private async persist(message: IncomingMessage): Promise<ChannelInboxRecord> {
    if (!this.deps.isEnabled(message.channel)) throw new Error("channel_disabled");
    // Freeze the original binding before queuing. A later rebind must not reroute work.
    const context = await this.deps.captureContext(message);
    return this.store.accept(message, context).record;
  }
  async accept(message: IncomingMessage, trackWork?: TrackChannelWork): Promise<void> {
    const record = await this.persist(message);
    if (record.status !== "queued") return;
    const completion = this.schedule(record);
    void completion.catch(() => undefined);
    trackWork?.(completion);
  }
  async handleIncoming(message: IncomingMessage): Promise<OutgoingMessage | null> {
    const record = await this.persist(message);
    if (this.active.has(record.id)) return this.active.get(record.id)!;
    return record.status === "queued" ? this.schedule(record) : null;
  }
  isActive(id: string): boolean { return this.active.has(id); }
  cancelPending(message: IncomingMessage, includeRunning = false): number {
    let count = 0;
    for (const record of this.store.list()) {
      if (record.kind === "inbox" && (record.status === "queued" || (includeRunning && record.status === "running")) && record.channel === message.channel
        && record.message.accountId === message.accountId && record.message.chatId === message.chatId
        && record.message.senderId === message.senderId && !parseChannelControlCommand(record.message.text)) {
        this.store.setInboxStatus(record.id, "cancelled", "channel_stop"); count++;
      }
    }
    return count;
  }
  async recoverQueued(): Promise<void> {
    // Scheduling is deliberately non-blocking; channel startup must not wait for an LLM.
    for (const record of this.store.list()) {
      if (record.kind !== "inbox" || record.status !== "queued") continue;
      const leader = this.store.getBatchLeader(record.id);
      if (leader && leader.id !== record.id) continue;
      if (!this.deps.isEnabled(record.channel)) { this.store.setInboxStatus(record.id, "cancelled", "channel_disabled"); continue; }
      void this.schedule(record).catch(() => undefined);
    }
  }
  async retry(id: string, confirmed: boolean): Promise<void> {
    const record = this.store.get(id);
    if (!record || record.kind !== "inbox") throw new Error("inbox_not_found");
    const leader = this.store.getBatchLeader(id);
    if (leader && leader.id !== id) throw new Error("请在合并消息的首条收件记录上恢复，避免重复回复");
    if (this.isActive(id)) throw new Error("inbox_is_running");
    if (!this.deps.isEnabled(record.channel)) throw new Error("channel_disabled");
    if (record.status === "completed" || record.status === "cancelled") throw new Error("inbox_not_retryable");
    if (!confirmed) throw new Error("confirm_previous_tool_effects_before_retry");
    for (const memberId of record.batchIds ?? []) {
      const member = this.store.get(memberId);
      if (member?.kind !== "inbox" || member.status === "cancelled") throw new Error("合并消息已被取消或缺失，不能重新执行");
    }
    for (const memberId of record.batchIds ?? []) this.store.setInboxStatus(memberId, "queued");
    this.store.setInboxStatus(id, "queued");
    void this.schedule(record).catch(() => undefined);
  }
  private schedule(record: ChannelInboxRecord): Promise<OutgoingMessage | null> {
    const previous = this.active.get(record.id);
    if (previous) return previous;
    const key = record.context.boundConversationId || record.context.sessionId;
    const execute = async () => {
      const current = this.store.get(record.id) as ChannelInboxRecord;
      if (current.status !== "queued") return null;
      const leader = this.store.getBatchLeader(current.id);
      if (leader && leader.id !== current.id) return null;
      if (!this.deps.isEnabled(current.channel)) { this.store.setInboxStatus(current.id, "cancelled", "channel_disabled"); return null; }
      const coalesce = !parseChannelControlCommand(current.message.text) && isShortChatMessage({ ...current.message, at: new Date(current.message.at) })
        && this.deps.isPureChat?.({ ...current.message, at: new Date(current.message.at) });
      if (coalesce) await new Promise(resolve => setTimeout(resolve, Math.max(0, this.deps.chatDebounceMs ?? 450)));
      if ((this.store.get(current.id) as ChannelInboxRecord)?.status !== "queued") return null;
      let ids = current.batchIds ?? [current.id];
      let sealed = false;
      let revisionAllowed = Boolean(coalesce);
      const getRecords = () => ids.map(id => this.store.get(id)).filter((item): item is ChannelInboxRecord => item?.kind === "inbox");
      const pending = () => !revisionAllowed || sealed ? [] : this.store.list().filter((item): item is ChannelInboxRecord => {
        if (item.kind !== "inbox" || item.status !== "queued" || ids.includes(item.id) || item.batchLeaderId || item.batchIds?.length) return false;
        const msg = { ...item.message, at: new Date(item.message.at) };
        return item.context.sessionId === current.context.sessionId && item.context.boundConversationId === current.context.boundConversationId
          && msg.channel === current.channel && msg.accountId === current.message.accountId && msg.chatId === current.message.chatId
          && msg.senderId === current.message.senderId && msg.threadId === current.message.threadId
          && !parseChannelControlCommand(msg.text) && isShortChatMessage(msg) && this.deps.isPureChat?.(msg) === true;
      }).sort((left, right) => (left.receivedOrder ?? left.createdAt) - (right.receivedOrder ?? right.createdAt)).slice(0, Math.max(0, 20 - ids.length));
      const batch: ChannelChatBatch | undefined = coalesce ? {
        messages: () => getRecords().sort((left, right) => (left.receivedOrder ?? left.createdAt) - (right.receivedOrder ?? right.createdAt))
          .map(item => ({ ...item.message, at: new Date(item.message.at) })),
        refresh: () => {
          const additions = pending();
          ids = [...new Set([...ids, ...additions.map(item => item.id)])];
          this.store.claimChatBatch(current.id, ids);
          for (const item of getRecords()) if (item.status === "queued") this.store.setInboxStatus(item.id, "running");
        },
        hasPending: () => pending().length > 0,
        seal: () => { if (pending().length > 0) return false; sealed = true; return true; },
        disableRevision: () => { revisionAllowed = false; },
      } : undefined;
      if (batch) batch.refresh();
      else this.store.setInboxStatus(current.id, "running");
      let failure: string | undefined;
      try {
        const onFailure = (error: string) => { failure = error; };
        const canContinue = () => this.deps.isEnabled(current.channel) && getRecords().every(item => item.status === "running");
        const result = batch
          ? await this.deps.process(combineChatMessages(batch.messages()), current.context, onFailure, canContinue, batch)
          : await this.deps.process({ ...current.message, at: new Date(current.message.at) }, current.context, onFailure, canContinue);
        // A user cancellation while running remains cancelled. Sending checks the channel again.
        const cancelled = getRecords().some(item => item.status === "cancelled");
        for (const item of getRecords()) if (item.status === "running") this.store.setInboxStatus(item.id, cancelled ? "cancelled" : failure ? "failed" : "completed", cancelled ? "batch_cancelled" : failure);
        return result;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        for (const item of getRecords()) if (item.status === "running") this.store.setInboxStatus(item.id, "failed", detail);
        console.warn("[ChannelsInbox] processing stopped:", detail);
        return null;
      }
    };
    // Control messages bypass BOTH durable and dispatcher queues. They retain their receipt.
    const scheduled = parseChannelControlCommand(record.message.text) ? execute() : this.queue.run(key, execute);
    this.active.set(record.id, scheduled);
    void scheduled.finally(() => this.active.delete(record.id)).catch(() => undefined);
    return scheduled;
  }
}

let activeInbox: DurableChannelInbox | undefined;
export function setDurableChannelInbox(inbox: DurableChannelInbox): void { activeInbox = inbox; }
export function getDurableChannelInbox(): DurableChannelInbox | undefined { return activeInbox; }
