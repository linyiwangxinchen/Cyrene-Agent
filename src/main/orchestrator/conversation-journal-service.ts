/**
 * The single business-level entrypoint for conversation facts.
 *
 * This service intentionally composes the canonical store, pure projection
 * reducers, and the existing run sink. It does not create a second transcript
 * format or duplicate run lifecycle writes.
 */

import type { PendingChatAttachment } from "../../shared/chat-types";
import type { ChatMessageChannel } from "../../shared/chat-types";
import {
  buildModelContextFromCompactedView,
  isUserTurnRewindableInModelView,
  reduceTranscriptProjection,
  type ConversationProjection,
  type MaterializedTranscript,
  type TranscriptRunReader,
} from "./conversation-transcript-projection";
import {
  ConversationTranscriptStore,
} from "./conversation-transcript-store";
import type {
  TranscriptEntry,
  TranscriptPresentationPatch,
} from "./conversation-transcript-types";
import { assertValidPresentationPatch } from "./conversation-transcript-types";
import { createTranscriptSink, type TranscriptSink } from "./transcript-sink";
import { recoverLegacyCompactionState } from "./compaction-recovery";
import { isDesktopBrowserTool } from "../browser/browser-tool-policy";

export interface JournalUserInput {
  imageScope?: string;
  turnId: string;
  text: string;
  id?: string;
  revision?: number;
  at?: number;
  runId?: string;
  attachments?: PendingChatAttachment[];
}

export interface ChannelRecipientContext {
  currentUserEntryId: string;
  imageScope?: string;
  recipientScope?: string;
  otherBinding: boolean;
}

export interface ChannelTurnState {
  userEntry: TranscriptEntry;
  stale?: boolean;
  assistantEntry?: Extract<TranscriptEntry, { kind: "assistant" }>;
  latestReceipt?: Extract<TranscriptEntry, { kind: "delivery_receipt" }>;
}

export interface JournalRewindInput {
  anchorUserTurnId: string;
  disposition: "keep_user" | "replace_user";
  runId: string;
  at?: number;
  replacementUser?: JournalUserInput;
}

export interface CreateRunSinkInput {
  conversationId: string;
  runId: string;
  assistantTurnId?: string;
  historyReadProvenance?: () => import("./conversation-transcript-types").TranscriptHistorySources;
}

export interface ProjectionPage {
  messages: ConversationProjection["messages"];
  messageCount: number;
  hasMore: boolean;
  nextBefore: number | null;
}

export interface ConversationJournalServiceOptions {
  runReader?: TranscriptRunReader;
  pendingStore?: ConversationPendingWithdrawalStore;
}

type PendingWithdrawalOperationResult =
  | { ok: true; withdrawalId: string }
  | { ok: false; error: "session-not-found" | "not-found" | "already-adjusting" | "withdrawal-in-progress" | "write-failed" };

type PendingWithdrawalCommitResult =
  | { ok: true; removed: boolean }
  | { ok: false; error: "session-not-found" | "not-found" | "already-adjusting" | "withdrawal-in-progress" | "write-failed" };

export interface ConversationPendingWithdrawalRecord {
  sessionId: string;
  messageId: string;
  withdrawalId: string;
}

/** chats-store 的窄接口：协调器只复用既有原子 metadata 读写，不创建第二套存储。 */
export interface ConversationPendingWithdrawalStore {
  beginPendingWithdrawal(sessionId: string, messageId: string): PendingWithdrawalOperationResult | Promise<PendingWithdrawalOperationResult>;
  commitPendingWithdrawal(sessionId: string, messageId: string, withdrawalId: string): PendingWithdrawalCommitResult | Promise<PendingWithdrawalCommitResult>;
  listPendingWithdrawals(): ConversationPendingWithdrawalRecord[] | Promise<ConversationPendingWithdrawalRecord[]>;
}

interface ConversationJournalServiceInput {
  store: ConversationTranscriptStore;
  runReader?: TranscriptRunReader;
  pendingStore?: ConversationPendingWithdrawalStore;
}

export class ConversationJournalService {
  private readonly store: ConversationTranscriptStore;
  private readonly runReader: TranscriptRunReader;
  private readonly pendingStore?: ConversationPendingWithdrawalStore;
  private readonly withdrawalLocks = new Map<string, Promise<PendingWithdrawalCommitResult>>();
  private crashAfterTombstone = false;

  constructor(
    storeOrInput: ConversationTranscriptStore | ConversationJournalServiceInput,
    options: ConversationJournalServiceOptions = {},
  ) {
    this.store = storeOrInput instanceof ConversationTranscriptStore
      ? storeOrInput
      : storeOrInput.store;
    this.runReader = options.runReader
      ?? (storeOrInput instanceof ConversationTranscriptStore ? undefined : storeOrInput.runReader)
      ?? { get: () => null };
    this.pendingStore = options.pendingStore
      ?? (storeOrInput instanceof ConversationTranscriptStore ? undefined : storeOrInput.pendingStore);
  }

  /** 测试与故障演练入口：模拟墓碑成功后、pending 提交前的进程退出。 */
  failAfterTombstoneOnce(): void {
    this.crashAfterTombstone = true;
  }

  async appendUser(conversationId: string, input: JournalUserInput): Promise<TranscriptEntry> {
    const revision = input.revision ?? 1;
    const entry = await this.store.append(conversationId, {
      kind: "user",
      id: input.id ?? `user:${input.turnId}:r${revision}`,
      at: input.at ?? Date.now(),
      turnId: input.turnId,
      revision,
      ...(input.runId ? { runId: input.runId } : {}),
      payload: {
        text: input.text,
        ...(input.imageScope ? { imageScope: input.imageScope } : {}),
        ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      },
    });
    return entry;
  }

  async appendPresentation(
    conversationId: string,
    messageId: string,
    patchRevision: number,
  patch: TranscriptPresentationPatch,
  ): Promise<TranscriptEntry> {
    if (!messageId || !Number.isInteger(patchRevision) || patchRevision < 1) {
      throw new Error("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
    }
    assertValidPresentationPatch(patch);
    const entry = await this.store.append(conversationId, {
      kind: "presentation_patch",
      id: `presentation:${messageId}:r${patchRevision}`,
      at: Date.now(),
      payload: { messageId, patchRevision, patch },
    });
    return entry;
  }

  async appendPresentationNext(
    conversationId: string,
    messageId: string,
    mutationKey: string,
    patch: TranscriptPresentationPatch,
  ): Promise<TranscriptEntry> {
    const entry = await this.store.appendPresentationNext(conversationId, messageId, mutationKey, patch);
    return entry;
  }

  /** 以单行 turn_rewind 原子提交 regenerate/edit，避免产生第二个 active user。 */
  async appendRewind(conversationId: string, input: JournalRewindInput): Promise<TranscriptEntry> {
    const snapshot = await this.store.read(conversationId);
    const entryId = `${input.runId}:rewind:${input.anchorUserTurnId}`;
    const existing = snapshot.entries.find((entry) => entry.id === entryId);
    if (existing) return existing;
    const projection = await this.readProjection(conversationId);
    const activeUser = projection.state?.nodes.some((node) => (
      node.kind === "user" && node.turnId === input.anchorUserTurnId
    )) === true;
    if (!activeUser) throw new Error("TRANSCRIPT_REWIND_ANCHOR_NOT_FOUND");
    // 锚点必须位于模型活动分支的压缩边界之后：已归档进压缩前缀的 user 不能被
    // 编辑/重新生成改写，否则 UI 截断旧尾部而模型视图仍保留摘要与旧回答。
    if (!isUserTurnRewindableInModelView(snapshot.entries, input.anchorUserTurnId)) {
      throw new Error("TRANSCRIPT_REWIND_ACROSS_COMPACTION");
    }
    const revision = input.disposition === "replace_user"
      ? snapshot.entries
        .filter((entry) => entry.turnId === input.anchorUserTurnId && typeof entry.revision === "number")
        .reduce((max, entry) => Math.max(max, entry.revision ?? 0), 0) + 1
      : undefined;
    const entry = await this.store.append(conversationId, {
      id: entryId,
      at: input.at ?? Date.now(),
      kind: "turn_rewind",
      runId: input.runId,
      turnId: input.anchorUserTurnId,
      ...(revision !== undefined ? { revision } : {}),
      payload: {
        anchorUserTurnId: input.anchorUserTurnId,
        disposition: input.disposition,
        reason: input.disposition === "replace_user" ? "edit" : "regenerate",
        ...(input.disposition === "replace_user" && input.replacementUser ? {
          replacementUser: {
            text: input.replacementUser.text,
            ...(input.replacementUser.attachments?.length ? { attachments: input.replacementUser.attachments } : {}),
          },
        } : {}),
      },
    });
    return entry;
  }

  createRunSink(input: CreateRunSinkInput): TranscriptSink {
    return createTranscriptSink({
      store: this.store,
      ...input,
    });
  }

  /** Publish a bridge reply and its recipient label in one transaction, including on retry. */
  async appendBridgeNotification(conversationId: string, input: {
    runId: string;
    assistantTurnId: string;
    text: string;
    channelSource?: TranscriptPresentationPatch["channelSource"];
  }): Promise<string> {
    const entry = await this.store.appendAssistantWithPresentation(conversationId, {
      id: `${input.runId}:assistant:notification`, kind: "assistant", runId: input.runId,
      turnId: input.assistantTurnId, roundId: "notification", at: Date.now(),
      payload: { role: "assistant", content: input.text },
    }, `${input.runId}:presentation`, {
      content: input.text, ...(input.channelSource ? { channelSource: input.channelSource } : {}),
    });
    return entry.id;
  }

  async withdrawUserTurn(conversationId: string, userTurnId: string): Promise<"written" | "absent"> {
    const projection = await this.readProjection(conversationId);
    const activeUser = projection.state?.nodes.some(
      (node) => node.kind === "user" && node.turnId === userTurnId,
    );
    if (!activeUser) return "absent";

    await this.store.append(conversationId, {
      kind: "turn_tombstone",
      id: `withdraw:${userTurnId}`,
      at: Date.now(),
      payload: { targetUserTurnId: userTurnId, reason: "pending_withdrawn" },
    });
    return "written";
  }

  /**
   * 可恢复的 pending 撤回三步协议：原子 begin → journal 墓碑 → 原子 commit。
   * begin/commit 与 journal 均按稳定 ID 幂等；墓碑失败时保留 withdrawing，供重启对账。
   */
  async withdrawPendingMessage(
    sessionId: string,
    messageId: string,
  ): Promise<PendingWithdrawalCommitResult> {
    if (!this.pendingStore) throw new Error("PENDING_WITHDRAWAL_STORE_UNAVAILABLE");
    const key = `${sessionId}\u0000${messageId}`;
    const previous = this.withdrawalLocks.get(key);
    if (previous) return previous;
    const operation = this.performPendingWithdrawal(sessionId, messageId);
    this.withdrawalLocks.set(key, operation);
    return operation.finally(() => {
      if (this.withdrawalLocks.get(key) === operation) this.withdrawalLocks.delete(key);
    });
  }

  private async performPendingWithdrawal(
    sessionId: string,
    messageId: string,
  ): Promise<PendingWithdrawalCommitResult> {
    const pendingStore = this.pendingStore;
    if (!pendingStore) throw new Error("PENDING_WITHDRAWAL_STORE_UNAVAILABLE");
    const begun = await pendingStore.beginPendingWithdrawal(sessionId, messageId);
    // 条目已被认领/删除时，撤回请求本身仍是幂等成功；不存在的会话仍需报错。
    if (!begun.ok && begun.error === "not-found") return { ok: true, removed: false };
    if (!begun.ok) return begun;
    try {
      await this.withdrawUserTurn(sessionId, messageId);
    } catch (error) {
      console.error("[ConversationJournalService] pending withdrawal journal write failed", {
        sessionId,
        messageId,
        withdrawalId: begun.withdrawalId,
        error,
      });
      return { ok: false, error: "write-failed" };
    }
    if (this.crashAfterTombstone) {
      this.crashAfterTombstone = false;
      throw new Error("TEST_CRASH");
    }
    return pendingStore.commitPendingWithdrawal(sessionId, messageId, begun.withdrawalId);
  }

  /** 启动对账按会话/队列稳定顺序续做；单条 journal 失败保留 pending 并继续其它条目。 */
  async reconcilePendingWithdrawals(): Promise<void> {
    if (!this.pendingStore || typeof this.pendingStore.listPendingWithdrawals !== "function") return;
    const records = await this.pendingStore.listPendingWithdrawals();
    for (const record of records) {
      try {
        await this.withdrawPendingMessage(record.sessionId, record.messageId);
      } catch (error) {
        console.error("[ConversationJournalService] pending withdrawal reconciliation failed", {
          sessionId: record.sessionId,
          messageId: record.messageId,
          withdrawalId: record.withdrawalId,
          error,
        });
      }
    }
  }

  async readProjection(conversationId: string): Promise<ConversationProjection> {
 return reduceTranscriptProjection(await this.store.readAuditEntries(conversationId));
 }

  async readProjectionPage(
    conversationId: string,
    before: number | null,
    limit: number,
  ): Promise<ProjectionPage> {
    return this.store.readProjectionPage(conversationId, before, limit);
  }

  async buildModelContext(conversationId: string, recipient?: ChannelRecipientContext): Promise<MaterializedTranscript> {
    await this.store.waitForIdle(conversationId);
    if (recipient) {
      const isolated = await this.buildChannelRecipientContext(conversationId, recipient);
      if (isolated) return isolated;
    }
    await this.runReader.refresh?.();
    const snapshot = await this.store.read(conversationId);
    const recovery = await recoverLegacyCompactionState(this.store, conversationId, snapshot.entries, this.runReader);
    return buildModelContextFromCompactedView(snapshot.entries, this.runReader, recovery);
  }

  private async buildChannelRecipientContext(conversationId: string, recipient: ChannelRecipientContext): Promise<MaterializedTranscript | undefined> {
    const { currentUserEntryId, recipientScope, otherBinding } = recipient;
    // The audit includes archived channel turns that may still be represented in a checkpoint.
    const entries = await this.store.readAuditEntries(conversationId);
    const projection = reduceTranscriptProjection(entries);
    const visible = new Map(projection.messages.map(message => [message.id, message]));
    const hasUnrelatedChannel = projection.messages.some(message => message.id !== currentUserEntryId && message.channelSource
      && message.channelSource.recipientScope !== recipientScope)
      || entries.some(entry => (entry.kind === "user" && entry.id.startsWith("channel:") && entry.id !== currentUserEntryId
        && recipientScope !== undefined && visible.get(entry.id)?.channelSource?.recipientScope !== recipientScope)
      || (entry.kind === "presentation_patch" && entry.payload.messageId !== currentUserEntryId
        && entry.payload.patch.channelSource?.recipientScope !== undefined
        && entry.payload.patch.channelSource.recipientScope !== recipientScope));
    const isolateRecipient = otherBinding || hasUnrelatedChannel;
    const hasDesktopBrowserActivity = entries.some(entry =>
      (entry.kind === "assistant" && entry.payload.toolCalls?.some(call => isDesktopBrowserTool(call.name)))
      || (entry.kind === "tool_started" && isDesktopBrowserTool(entry.payload.toolName))
      || (entry.kind === "tool_result" && entry.payload.message.name && isDesktopBrowserTool(entry.payload.message.name)));
    if (!isolateRecipient && !hasDesktopBrowserActivity) return;

    const current = entries.find(entry => entry.kind === "user" && entry.id === currentUserEntryId);
    if (current?.kind !== "user" || visible.get(current.id)?.role !== "user") throw new Error("CHANNEL_CURRENT_USER_NOT_ACTIVE");
    const messages: MaterializedTranscript["messages"] = [];
    const uploads = new Map(entries.flatMap(entry => entry.kind === "user" && recipient.imageScope
      && entry.payload.imageScope === recipient.imageScope && entry.payload.attachments?.length
      ? [[entry.id, entry] as const] : []));
    for (const message of projection.messages) {
      if (message.id === currentUserEntryId) break;
      if (isolateRecipient && (!recipientScope || message.channelSource?.recipientScope !== recipientScope)) continue;
      const upload = message.role === "user" ? uploads.get(message.id) : undefined;
      const images = upload?.payload.attachments?.filter(attachment => attachment.kind === "image");
      if (!message.content.trim() && !images?.length) continue;
      // A single explicit binding still shares visible turns. Rebuild from the
      // audit to leave desktop observations and their checkpoint summary out.
      messages.push({ role: message.role === "model" ? "assistant" : "user", content: message.content,
        ...(images?.length ? { userAttachments: images, userImageScope: recipient.imageScope, at: upload?.at } : {}) });
    }
    messages.push({ role: "user", content: current.payload.text, userAttachments: current.payload.attachments });
    return { messages, uncertainEffects: [], throughSeq: projection.throughSeq, recipientIsolated: true };
  }

  /**
   * Read the durable state for one channel turn. This intentionally stays
   * narrow: replay protection is derived from canonical journal order rather
   * than an in-memory seen set or a second persistence protocol.
   */
  async getChannelTurnState(
    conversationId: string,
    input: { userTurnId: string; assistantTurnId: string },
  ): Promise<ChannelTurnState | null> {
    const { entries, stale } = await this.store.readChannelTurnEntries(conversationId, input);
    const userEntry = entries.find(
      (entry) => entry.kind === "user" && entry.turnId === input.userTurnId,
    );
    if (!userEntry) return null;
    const assistantEntry = entries.find(
      (entry): entry is Extract<TranscriptEntry, { kind: "assistant" }> =>
        entry.kind === "assistant" && entry.turnId === input.assistantTurnId && entry.seq > userEntry.seq,
    );
    if (!assistantEntry) return { userEntry, ...(stale ? { stale: true } : {}) };
    const receipts = entries.filter(
      (entry): entry is Extract<TranscriptEntry, { kind: "delivery_receipt" }> =>
        entry.kind === "delivery_receipt" && entry.payload.assistantTurnId === input.assistantTurnId && entry.seq > assistantEntry.seq,
    );
    const latestReceipt = receipts.reduce<Extract<TranscriptEntry, { kind: "delivery_receipt" }> | undefined>(
      (latest, entry) => {
        if (!latest) return entry;
        const revision = entry.payload.revision ?? entry.revision ?? 0;
        const latestRevision = latest.payload.revision ?? latest.revision ?? 0;
        return revision > latestRevision || (revision === latestRevision && entry.seq > latest.seq)
          ? entry
          : latest;
      },
      undefined,
    );
    return { userEntry, ...(stale ? { stale: true } : {}), assistantEntry, ...(latestReceipt ? { latestReceipt } : {}) };
  }

  /** 记录外部渠道送达结果；失败回执只由模型投影合成为内部提示。 */
  async appendDeliveryReceipt(
    conversationId: string,
    input: {
      assistantTurnId: string;
      channel: ChatMessageChannel;
      status: "delivered" | "failed";
      errorCode?: string;
      runId?: string;
      at?: number;
      revision?: number;
    },
  ): Promise<TranscriptEntry> {
    const revision = input.revision ?? (input.errorCode === "DELIVERY_UNCONFIRMED" ? 1 : 2);
    return this.store.append(conversationId, {
      kind: "delivery_receipt",
      id: `delivery:${input.assistantTurnId}:${input.channel}:r${revision}`,
      at: input.at ?? Date.now(),
      ...(input.runId ? { runId: input.runId } : {}),
      turnId: input.assistantTurnId,
      revision,
      payload: {
        assistantTurnId: input.assistantTurnId,
        channel: input.channel,
        status: input.status,
        revision,
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      },
    });
  }

  deleteConversation(conversationId: string): Promise<void> {
    return this.store.deleteConversation(conversationId);
  }
}
