// channels/dispatcher —— 入站消息处理核心。
//
// 设计原则：
//   - 不知道任何具体平台。平台信息只用于查找适配器、记录日志和生成会话标识。
//   - 统一编排限速、智能体执行、响应发送与上下文提交，具体能力由外部依赖提供。
//
// sessionId 生成规则：
//   `channel:<channel>:<sha256(channel:senderId).slice(0,16)>`
//   加 channel 前缀防止跨平台 ID 冲突；hash 截断 16 字符节约空间且日志脱敏。
//
// capability 降级：
//   把 OutgoingMessage 按目标渠道的 cap 翻译 —— image→text 描述 / card→markdown / sticker 跳过。
import type {
  IncomingMessage,
  OutgoingMessage,
} from "./types";
import { createHash, randomUUID } from "node:crypto";
import { withConversationRun } from "../orchestrator/conversation-run-guard";
import type { MaterializedTranscript } from "../orchestrator/conversation-transcript-projection";
import type { ChannelRecipientContext } from "../orchestrator/conversation-journal-service";
import type { TranscriptSink } from "../orchestrator/transcript-sink";
import type { ChannelsSettings } from "./settings-store";
import { appendLog } from "./message-log";
import type { MobileMessageSegmentationMode } from "../../shared/preferences";
import type { GeneratedImageAttachment } from "../../shared/generated-image";
import { rememberProactiveChannelRecipient } from "./proactive-delivery";
import { getChannelRecoveryStore } from "./recovery-store";
import type { ChannelRateLimiter } from "./rate-limiter";
import type { KeyedQueue } from "./keyed-queue";
import type { ChannelDeliveryService } from "./delivery-service";
import type { OutgoingComposer } from "./outgoing-composer";
import { combineChatMessages, type ChannelChatBatch } from "./chat-message-batch";
import { isIdentitySharingCurrent, requiresIdentityRecipientIsolation, resolveIdentitySharing, watchIdentitySharing } from "./owner-identity-links";
import {
  makeSessionId,
  formatChannelUserText,
  type ChannelContext,
  type DispatchContext,
  type ChannelConversationTarget,
  resolveChannelConversationTarget,
} from "./channel-context";
import {
  formatChannelControlHelp,
  formatChannelRunId,
  makeChannelTextMessage,
  parseChannelControlCommand,
  type ChannelControlCommand,
} from "./control-commands";

export {
  formatChannelUserText,
  lookupOriginalSender,
  makeSessionId,
} from "./channel-context";
export type {
  DispatchContext,
  ChannelConversationTarget,
} from "./channel-context";

const LOG = "[ChannelDispatcher]";

/** Task 11 只依赖 journal 的业务入口，不引入新的存储或 outbox。 */
export interface ChannelConversationJournal {
  appendUser(conversationId: string, input: {
    id?: string;
    turnId: string;
    text: string;
    at?: number;
    imageScope?: string;
    attachments?: Array<{ kind: "image" | "document"; name: string; filePath: string; mime?: string; caption?: string }>;
  }): Promise<{ id: string; revision?: number }>;
  appendPresentation(conversationId: string, messageId: string, patchRevision: number, patch: Record<string, unknown>): Promise<unknown>;
  appendPresentationNext?(conversationId: string, messageId: string, mutationKey: string, patch: Record<string, unknown>): Promise<unknown>;
  appendRewind?(conversationId: string, input: { anchorUserTurnId: string; disposition: "keep_user"; runId: string }): Promise<unknown>;
  buildModelContext(conversationId: string, recipient?: ChannelRecipientContext): Promise<MaterializedTranscript>;
  getChannelTurnState?(conversationId: string, input: {
    userTurnId: string;
    assistantTurnId: string;
  }): Promise<{
    userEntry: unknown;
    stale?: boolean;
    assistantEntry?: unknown;
    latestReceipt?: unknown;
  } | null>;
  createRunSink(input: { conversationId: string; runId: string; assistantTurnId: string }): TranscriptSink;
  appendDeliveryReceipt(conversationId: string, input: {
    assistantTurnId: string;
    channel: IncomingMessage["channel"];
    status: "delivered" | "failed";
    errorCode?: string;
    runId?: string;
    revision?: number;
  }): Promise<unknown>;
}

export interface ChannelAgentInput {
  sessionId: string;
  target: ChannelConversationTarget;
  modelContext: MaterializedTranscript;
  transcriptSink?: TranscriptSink;
  userTurnId: string;
  userEntryId?: string;
  userRevision?: number;
  assistantTurnId: string;
  /** 渠道轮次运行标识：由 dispatcher 生成，贯通 sink、runStore 与生命周期事件。 */
  runId: string;
  /** 当前渠道轮次的取消信号；由 dispatcher 持有并由 /stop 触发。 */
  signal?: AbortSignal;
  /** Harness/Agent 阶段更新，供 /status 查询。 */
  onProgress?: (stage: string) => void;
  /** Only uncommitted pure Chat drafts may be revised by a following message. */
  isCurrentReply?: () => boolean;
  isContextCurrent?: () => boolean;
  onExecutionStarted?: () => void;
  sourceMessages?: Array<{ message: IncomingMessage; userEntryId: string; userTurnId: string; userRevision?: number }>;
}

/** Dispatcher 配置（依赖注入）。 */
export interface DispatcherDeps {
  /** 按外部会话和绑定桌面会话串行执行。 */
  readonly queue: KeyedQueue;
  /** 原子消费渠道和用户限速额度。 */
  readonly limiter: ChannelRateLimiter;
  /** 读取和提交渠道与绑定桌面会话上下文。 */
  readonly context: ChannelContext;
  /** Canonical journal; it is the sole model-history source. */
  readonly journal: ChannelConversationJournal;
  /** 根据渠道能力组装出站消息。 */
  readonly composer: OutgoingComposer;
  /** 统一渠道发送边界。 */
  readonly delivery: ChannelDeliveryService;
  /** 执行完整智能体调用。 */
  readonly buildAndRunAgent: (
    msg: IncomingMessage,
    inputOrSessionId: ChannelAgentInput,
  ) => Promise<{ text: string; sticker: string | null; attachments?: GeneratedImageAttachment[] }>;
  /** 延迟读取渠道设置，避免应用就绪前访问加密存储。 */
  readonly loadSettings: () => ChannelsSettings;
  /** 读取与渠道发送有关的通用设置。 */
  readonly loadGeneralSettings: () => {
    mobileMessageSegmentation?: MobileMessageSegmentationMode;
  };
  /** 记录最近见到的外部聊天，供设置页列出可绑定的来源。 */
  readonly observeExternalChat?: (sessionId: string, msg: IncomingMessage) => void;
  /** Host-verified channel account and contact. */
  readonly resolveTrustedRecipientScope?: (msg: IncomingMessage) => string | undefined;
  readonly hasOtherBinding?: (conversationId: string, sessionId: string) => boolean;
  /** 可选 — 桌面端镜像广播：bot 入站/出站消息通知给 chatWindow。 */
  readonly broadcastChat?: (event: {
    type: "bot:incoming" | "bot:outgoing";
    channel: string;
    senderId: string;
    senderName?: string;
    chatId: string;
    text: string;
    at: number;
  }) => void;
  /** 渠道控制权限；未提供时保持历史行为，安全配置可在组合根注入。 */
  readonly isControlAllowed?: (msg: IncomingMessage) => boolean;
  /** 是否发送额外的后台进度回执；生产渠道默认关闭，/status 和 /stop 始终可用。 */
  readonly sendProgressUpdates?: boolean;
  /** 软确认延迟；测试可缩短，生产默认 2500ms。 */
  readonly progressDelayMs?: number;
  readonly cancelPending?: (msg: IncomingMessage, includeRunning?: boolean) => number;
}

interface ActiveChannelRun {
  readonly key: string;
  readonly runId: string;
  readonly channel: IncomingMessage["channel"];
  readonly chatId: string;
  readonly sessionId: string;
  readonly startedAt: number;
  readonly controller: AbortController;
  stage: string;
  cancelRequested: boolean;
  progressSent: boolean;
  lastProgressAt: number;
}

export class ChannelDispatcher {
  private settingsCache: ChannelsSettings | null = null;
  private readonly activeRuns = new Map<string, ActiveChannelRun>();

  constructor(private readonly deps: DispatcherDeps) {}

  /** 首次处理消息时再读取设置，避免应用就绪前访问加密存储。 */
  private get settings(): ChannelsSettings {
    if (!this.settingsCache) {
      this.settingsCache = this.deps.loadSettings();
      this.deps.limiter.reconfigure({
        perUser: this.settingsCache.rateLimitPerUser,
        perChannel: this.settingsCache.rateLimitPerChannel,
      });
    }
    return this.settingsCache;
  }

  /** 重新加载设置，并按新配置清空和更新限速器。 */
  reloadSettings(): void {
    this.settingsCache = null;
    void this.settings;
  }

  /**
   * 处理一条入站消息。这是 manager 注入到 adapter.onMessage 的回调。
   *
   * 流程：计算会话标识 → 限速 → 加载历史滑窗 → 本条落历史 → 调用智能体 →
   * 组装并发送出站消息 → 确认成功后提交助手状态。
   * 返回的出站消息仅供调用方观测和测试，不要求适配器再次发送。
   */
  captureDispatchContext(msg: IncomingMessage): Promise<DispatchContext> {
    return Promise.resolve(this.deps.context.resolveDispatchContext(makeSessionId(msg.channel, msg.chatId)));
  }

  async handleIncoming(msg: IncomingMessage, options: { context?: DispatchContext; onFailure?: (error: string) => void; canContinue?: () => boolean; batch?: ChannelChatBatch } = {}): Promise<OutgoingMessage | null> {
    const sessionId = makeSessionId(msg.channel, msg.chatId);
    // 读取设置会同步刷新限速器，必须发生在本轮额度消费之前。
    void this.settings;
    const control = parseChannelControlCommand(msg.text);
    if (control) {
      if (this.deps.isControlAllowed && !this.deps.isControlAllowed(msg)) {
        return this.sendControlReply(msg, "当前渠道账号没有执行控制命令的权限。", `control:denied:${msg.channel}:${msg.chatId}:${msg.messageId ?? Date.now()}`);
      }
      // 控制命令不能进入同一会话队列，否则 /stop 会排在正在执行的模型后面。
      return this.handleControlCommand(msg, sessionId, control);
    }
    // Freeze the target on arrival, not after an earlier turn's compaction/model wait.
    // Both outcomes are handled immediately, even when the queue rejects this task.
    const pendingContext = Promise.resolve(options.context ?? this.deps.context.resolveDispatchContext(sessionId))
      .then(value => ({ value: { ...value } }), error => ({ error }));
    return this.deps.queue.run(`external:${sessionId}`, async () => {
      if (!this.deps.limiter.tryConsume(msg.channel, msg.senderId)) {
        console.warn(LOG, `限速: ${msg.channel}:${msg.senderId}`);
        options.onFailure?.("channel_rate_limited");
        return null;
      }

      try {
        this.deps.observeExternalChat?.(sessionId, msg);
      } catch (err) {
        console.warn(LOG, "observeExternalChat 失败（继续处理消息）:", err);
      }

      const resolved = await pendingContext;
      if ("error" in resolved) throw resolved.error;
      const context = resolved.value;
      const execute = async () => {
        if (options.canContinue && !options.canContinue()) return null;
        await this.deps.context.validateDispatchContext?.(context);
        return this.processIncomingCanonical(msg, context, options.onFailure, options.canContinue, options.batch);
      };
      return withConversationRun(resolveChannelConversationTarget(context).conversationId, execute);
    });
  }

  private async processIncoming(
    msg: IncomingMessage,
    context: DispatchContext,
    onFailure?: (error: string) => void,
    canContinue?: () => boolean,
  ): Promise<OutgoingMessage | null> {
    return this.processIncomingCanonical(msg, context, onFailure, canContinue);
  }

  /**
   * Canonical CTA channel path. The arrival-time target is validated in the
   * keyed queue; rebinding cannot move a message that is already waiting.
   */
  private async processIncomingCanonical(
    msg: IncomingMessage,
    context: DispatchContext,
    onFailure?: (error: string) => void,
    canContinue?: () => boolean,
    batch?: ChannelChatBatch,
    seenSources = new Set<string>(),
  ): Promise<OutgoingMessage | null> {
    const journal = this.deps.journal!;
    const sources = batch?.messages() ?? [msg];
    msg = combineChatMessages(sources);
    const target = resolveChannelConversationTarget(context);
    const turnId = makeChannelTurnId(msg, "user");
    const assistantTurnId = makeChannelTurnId(msg, "assistant");
    const runId = randomUUID();
    this.deps.context.recordIncomingSession(msg, context);
    rememberProactiveChannelRecipient(msg, context.sessionId);

    const sourceEntries = [];
    for (const message of sources) {
      const sourceTurn = makeChannelTurnId(message, "user");
      const entry = await journal.appendUser(target.conversationId, { id: `channel:${sourceTurn}`, turnId: sourceTurn,
        ...(message.attachments?.some(file => file.kind === "image") ? { imageScope: channelImageScope(message) } : {}),
        text: formatChannelUserText(message), at: message.at.getTime(), attachments: toJournalAttachments(message) });
      sourceEntries.push({ message, userEntryId: entry.id, userTurnId: sourceTurn, userRevision: entry.revision });
    }
    const userEntry = { id: sourceEntries[sourceEntries.length - 1].userEntryId, revision: sourceEntries[sourceEntries.length - 1].userRevision };
    const existingTurn = await journal.getChannelTurnState?.(target.conversationId, {
      userTurnId: turnId,
      assistantTurnId,
    });
    // A network replay of an archived/superseded unanswered message is not a new
    // instruction. It must not answer the newer user turn using old attachments.
    if (existingTurn?.stale && !existingTurn.assistantEntry) return null;
    if (existingTurn?.assistantEntry) {
      if (!existingTurn.latestReceipt) {
        try {
          await journal.appendDeliveryReceipt(target.conversationId, {
            assistantTurnId,
            channel: msg.channel,
            status: "failed",
            errorCode: "DELIVERY_UNCONFIRMED",
            runId,
            revision: 1,
          });
        } catch (error) {
          console.warn(LOG, "重放补写渠道未确认回执失败，保持 fail-safe:", error);
        }
      }
      const receiptStatus = (existingTurn.latestReceipt as { payload?: { status?: string } } | undefined)?.payload?.status;
      if (receiptStatus !== "delivered" && !getChannelRecoveryStore()?.get(`channel:${assistantTurnId}:delivery`)) {
        onFailure?.("已有助手记录，但缺少可恢复的发送计划。请检查原会话和工具执行结果后，在会话中继续任务；不会自动重新执行旧指令。");
      }
      return null;
    }
    const recipientScope = this.deps.resolveTrustedRecipientScope?.(msg);
    const identity = recipientScope ? resolveIdentitySharing(recipientScope) : undefined;
    const sharesIdentity = identity && Object.values(identity.scopes).some(scopes => scopes.length > 1);
    const identityRecipientIsolation = Boolean(recipientScope && requiresIdentityRecipientIsolation(recipientScope));
    let identityCancelled = false;
    const canSend = () => !identityCancelled && (!canContinue || canContinue()) && (!sharesIdentity || isIdentitySharingCurrent(identity!));
    if (!canSend()) { onFailure?.("channel_context_or_identity_sharing_changed"); return null; }
    for (const source of sourceEntries) {
      if (seenSources.has(source.userEntryId)) continue;
      seenSources.add(source.userEntryId);
      this.broadcastIncoming(source.message);
      this.appendIncomingAuditLog(source.message);
      const userPresentation = {
      content: source.message.text,
      channelSource: {
        channel: msg.channel,
        chatType: msg.chatType ?? "private",
        ...(msg.senderName ? { senderName: msg.senderName } : {}),
        ...(recipientScope ? { recipientScope } : {}),
      },
    } as const;
    try {
      if (journal.appendPresentationNext) await journal.appendPresentationNext(target.conversationId, source.userEntryId, "channel:user:delivery", userPresentation);
      else await journal.appendPresentation(target.conversationId, source.userEntryId, 1, userPresentation);
    } catch (error) { console.warn(LOG, "渠道用户展示更新失败:", error); }
    }
    const imageScope = channelImageScope(msg);
    const modelContext = this.deps.resolveTrustedRecipientScope
      ? await journal.buildModelContext(target.conversationId, {
        currentUserEntryId: userEntry.id,
        recipientScope,
        imageScope,
        otherBinding: identityRecipientIsolation || Boolean(this.deps.hasOtherBinding?.(target.conversationId, context.sessionId)),
      })
      : await journal.buildModelContext(target.conversationId);
    if (identityRecipientIsolation) modelContext.messages.unshift({ role: "system", content: "本人关联只按已选择的维度共享信息，不合并原始聊天。此渠道历史已隔离未投递的回复和工具细节；未投递不等于未执行。继续先前任务前应核对原执行记录，不得因为这里看不到结果而自动重跑任何操作。" });
    const transcriptSink = journal.createRunSink({
      conversationId: target.conversationId,
      runId,
      assistantTurnId,
    });

    const activeKey = makeActiveRunKey(msg.channel, msg.chatId, context.sessionId);
    const controller = new AbortController();
    const activeRun: ActiveChannelRun = {
      key: activeKey,
      runId,
      channel: msg.channel,
      chatId: msg.chatId,
      sessionId: context.sessionId,
      startedAt: Date.now(),
      controller,
      stage: "准备模型上下文",
      cancelRequested: false,
      progressSent: false,
      lastProgressAt: 0,
    };
    this.activeRuns.set(activeKey, activeRun);
    const stopWatchingIdentity = identity ? watchIdentitySharing(identity, () => {
      identityCancelled = true;
      activeRun.cancelRequested = true;
      activeRun.stage = "本人共享范围已更改，正在停止";
      controller.abort("identity_sharing_changed");
    }) : undefined;
    let executionStarted = false;
    let progressTimer: ReturnType<typeof setTimeout> | undefined;
    const sendProgress = (text: string, operation: string): void => {
      activeRun.progressSent = true;
      activeRun.lastProgressAt = Date.now();
      void this.sendControlReply(msg, text, operation, target.conversationId, runId).catch((error) => {
        console.warn(LOG, "渠道进度回复发送失败:", error);
      });
    };
    const updateProgress = (stage: string): void => {
      if (this.activeRuns.get(activeKey) !== activeRun) return;
      activeRun.stage = stage.slice(0, 120);
      if (
        this.deps.sendProgressUpdates
        && activeRun.progressSent
        && Date.now() - activeRun.lastProgressAt >= 10_000
      ) {
        sendProgress(
          `任务 ${formatChannelRunId(runId)}：${activeRun.stage}`,
          `channel:${runId}:progress:${activeRun.lastProgressAt}`,
        );
      }
    };
    if (this.deps.sendProgressUpdates) {
      progressTimer = setTimeout(() => {
        if (this.activeRuns.get(activeKey) !== activeRun || activeRun.progressSent) return;
        sendProgress(
          `已收到，开始执行任务 ${formatChannelRunId(runId)}。发送 /status 查看进度，/stop 停止任务。`,
          `channel:${runId}:progress:started`,
        );
      }, Math.max(0, this.deps.progressDelayMs ?? 2_500));
      progressTimer.unref?.();
    }

    try {
    let result: Awaited<ReturnType<DispatcherDeps["buildAndRunAgent"]>>;
    try {
      result = await this.deps.buildAndRunAgent(msg, {
        sessionId: context.sessionId,
        target,
        modelContext: { ...modelContext, channelImageScope: imageScope },
        transcriptSink,
        userTurnId: turnId,
        userEntryId: userEntry.id,
        userRevision: userEntry.revision,
        assistantTurnId,
        runId,
        signal: controller.signal,
        onProgress: updateProgress,
        isCurrentReply: () => !batch?.hasPending() && canSend(),
        isContextCurrent: canSend,
        onExecutionStarted: () => { executionStarted = true; batch?.disableRevision(); },
        ...(batch ? { sourceMessages: sourceEntries } : {}),
      });
    } catch (err) {
      this.logAgentFailure(msg, err);
      onFailure?.(err instanceof Error ? err.message : String(err));
      return null;
    }

    const abandonUnsent = async () => {
      if (!executionStarted && journal.appendRewind) await journal.appendRewind(target.conversationId, { anchorUserTurnId: turnId, disposition: "keep_user", runId: randomUUID() });
      onFailure?.("channel_context_or_identity_sharing_changed");
    };
    if (!canSend()) { await abandonUnsent(); return null; }
    const reviseDraft = async (): Promise<boolean> => {
      if (!batch?.hasPending() || activeRun.cancelRequested || !journal.appendRewind || !canSend()) return false;
      // CTA retains every original user entry and archives only the unsent draft.
      await journal.appendRewind(target.conversationId, { anchorUserTurnId: turnId, disposition: "keep_user", runId: randomUUID() });
      if (activeRun.cancelRequested || !canSend()) return false;
      batch.refresh();
      return true;
    };
    if (await reviseDraft()) return await this.processIncomingCanonical(msg, context, onFailure, () => (!canContinue || canContinue()) && !activeRun.cancelRequested, batch, seenSources);

    const prepared = await this.deps.composer.compose({
      incoming: msg,
      replyText: result.text,
      sticker: result.sticker,
      attachments: result.attachments,
      settings: {
        ttsEnabled: this.settings.ttsEnabled,
        stickerEnabled: this.settings.stickerEnabled,
      },
      mobileMessageSegmentation: this.deps.loadGeneralSettings().mobileMessageSegmentation,
    });
    try {
      if (await reviseDraft()) return await this.processIncomingCanonical(msg, context, onFailure, () => (!canContinue || canContinue()) && !activeRun.cancelRequested, batch, seenSources);
      if (!canSend()) { await abandonUnsent(); return null; }
      // 先落盘保守状态：若进程在远端发送窗口崩溃，下一轮只能看到
      // 未确认，不得把 assistant 的持久化误当成已送达并盲重发。
      try {
        await journal.appendDeliveryReceipt(target.conversationId, {
          assistantTurnId,
          channel: msg.channel,
          status: "failed",
          errorCode: "DELIVERY_UNCONFIRMED",
          runId,
          revision: 1,
        });
      } catch (error) {
        console.warn(LOG, "写入渠道送达预回执失败，已禁止发送:", error);
        onFailure?.("delivery_receipt_write_failed");
        return null;
      }

      // Freeze the exact prepared text and trusted recipient before sending. A
      // later outbox recovery may only append a receipt; generation is still
      // explicitly unconfirmed until all parts have been acknowledged.
      const assistantEntryId = transcriptSink.getLastAssistantEntryId?.();
      if (assistantEntryId) {
        const assistantPresentation = {
          content: prepared.assistantText,
          channelSource: {
            channel: msg.channel,
            chatType: msg.chatType ?? "private",
            ...(msg.senderName ? { senderName: msg.senderName } : {}),
            ...(recipientScope ? { recipientScope } : {}),
          },
          ...(result.sticker && prepared.message.parts.some((part) => part.kind === "sticker") ? { sticker: result.sticker } : {}),
        } as const;
        try {
          if (journal.appendPresentationNext) await journal.appendPresentationNext(target.conversationId, assistantEntryId, "channel:assistant:delivery", assistantPresentation);
          else await journal.appendPresentation(target.conversationId, assistantEntryId, 1, assistantPresentation);
        } catch (error) { console.warn(LOG, "渠道回复展示更新失败:", error); }
      }
      let deliveryResult: Awaited<ReturnType<ChannelDeliveryService["send"]>>;
      try {
        if (batch && !batch.seal()) {
          if (await reviseDraft()) return await this.processIncomingCanonical(msg, context, onFailure, () => (!canContinue || canContinue()) && !activeRun.cancelRequested, batch, seenSources);
          onFailure?.("chat_draft_superseded"); return null;
        }
        deliveryResult = await this.deps.delivery.send(prepared.message, {
          operationId: `channel:${assistantTurnId}:delivery`,
          conversationId: target.conversationId,
          assistantTurnId,
          runId,
          canContinue: canSend,
        });
      } catch (error) {
        deliveryResult = {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (!deliveryResult.ok) {
        try {
          await journal.appendDeliveryReceipt(target.conversationId, {
            assistantTurnId,
            channel: msg.channel,
            status: "failed",
            errorCode: deliveryResult.error,
            runId,
            revision: 2,
          });
        } catch (error) {
          console.warn(LOG, "写入渠道送达失败回执失败，保留未确认状态:", error);
        }
        this.logDeliveryFailure(msg, deliveryResult.error);
        return null;
      }

      try {
        await journal.appendDeliveryReceipt(target.conversationId, {
          assistantTurnId,
          channel: msg.channel,
          status: "delivered",
          runId,
          revision: 2,
        });
      } catch (error) {
        // 预回执仍在盘中，保守地保留未确认状态；调用方不得据此自动重发。
        console.warn(LOG, "写入渠道送达成功回执失败，保留未确认状态:", error);
      }
      this.broadcastOutgoing(msg, prepared.assistantText);
      this.appendOutgoingAuditLog(msg, prepared.assistantText, prepared.message);
      return prepared.message;
    } finally {
      try {
        await this.deps.composer.cleanupTransientFiles(prepared.transientFiles);
      } catch (err) {
        console.warn(LOG, "清理出站临时文件失败:", err);
      }
    }
    } finally {
      stopWatchingIdentity?.();
      if (progressTimer !== undefined) clearTimeout(progressTimer);
      if (this.activeRuns.get(activeKey) === activeRun) this.activeRuns.delete(activeKey);
    }
  }

  private async handleControlCommand(
    msg: IncomingMessage,
    sessionId: string,
    command: ChannelControlCommand,
  ): Promise<OutgoingMessage | null> {
    const key = makeActiveRunKey(msg.channel, msg.chatId, sessionId);
    const active = this.activeRuns.get(key);
    if (command === "help") {
      return this.sendControlReply(msg, formatChannelControlHelp(msg.channel), `control:help:${msg.channel}:${msg.chatId}:${msg.messageId ?? Date.now()}`);
    }
    if (command === "status") {
      const text = active
        ? `任务 ${formatChannelRunId(active.runId)} 正在执行。\n阶段：${active.stage}\n已运行：${formatDuration(Date.now() - active.startedAt)}${active.cancelRequested ? "\n状态：正在停止" : ""}`
        : "当前没有正在执行的渠道任务。";
      return this.sendControlReply(msg, text, `control:status:${msg.channel}:${msg.chatId}:${msg.messageId ?? Date.now()}`);
    }
    const cancelledPending = this.deps.cancelPending?.(msg, !active) ?? 0;
    if (!active) {
      return this.sendControlReply(msg, cancelledPending ? `已取消 ${cancelledPending} 条等待处理的消息。` : "当前没有正在执行的渠道任务。", `control:stop-empty:${msg.channel}:${msg.chatId}:${msg.messageId ?? Date.now()}`);
    }
    if (!active.cancelRequested) {
      active.cancelRequested = true;
      active.stage = "正在停止";
      active.controller.abort("channel_stop");
    }
    return this.sendControlReply(msg, `已请求停止任务 ${formatChannelRunId(active.runId)}。当前工具会在安全边界结束。`, `control:stop:${active.runId}:${msg.messageId ?? Date.now()}`);
  }

  private async sendControlReply(
    msg: IncomingMessage,
    text: string,
    operationId: string,
    conversationId?: string,
    runId?: string,
  ): Promise<OutgoingMessage | null> {
    const outgoing = makeChannelTextMessage(msg, text);
    const result = await this.deps.delivery.send(outgoing, {
      operationId,
      ...(conversationId ? { conversationId } : {}),
      ...(runId ? { runId } : {}),
    });
    if (!result.ok) {
      console.warn(LOG, "渠道控制回复发送失败:", result.error);
      return null;
    }
    return outgoing;
  }

  private broadcastIncoming(msg: IncomingMessage): void {
    if (!this.settings.mirrorToDesktop) return;
    try {
      this.deps.broadcastChat?.({ type: "bot:incoming", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text: msg.text, at: msg.at.getTime() });
    } catch (err) { console.warn(LOG, "broadcastChat (incoming) 失败:", err); }
  }

  private broadcastOutgoing(msg: IncomingMessage, text: string): void {
    if (!this.settings.mirrorToDesktop) return;
    try {
      this.deps.broadcastChat?.({ type: "bot:outgoing", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text, at: Date.now() });
    } catch (err) { console.warn(LOG, "broadcastChat (outgoing) 失败:", err); }
  }

  private appendIncomingAuditLog(msg: IncomingMessage): void {
    try { appendLog({ dir: "incoming", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text: msg.text, hasAttachments: (msg.attachments?.length ?? 0) > 0 }); }
    catch (err) { console.warn(LOG, "appendLog (incoming) 失败:", err); }
  }

  private appendOutgoingAuditLog(msg: IncomingMessage, text: string, outgoing: OutgoingMessage): void {
    try { appendLog({ dir: "outgoing", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text, hasAttachments: outgoing.parts.some((part) => part.kind !== "text" && part.kind !== "card") }); }
    catch (err) { console.warn(LOG, "appendLog (outgoing) 失败:", err); }
  }

  private logAgentFailure(msg: IncomingMessage, err: unknown): void {
    const error = err instanceof Error ? err.message : String(err);
    console.error(LOG, "agent 调用失败:", error);
    try { appendLog({ dir: "error", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text: `[agent 调用失败] ${error}` }); }
    catch (logErr) { console.warn(LOG, "appendLog (error) 失败:", logErr); }
  }

  private logDeliveryFailure(msg: IncomingMessage, error: string): void {
    console.warn(LOG, `发送失败 [${msg.channel}]:`, error);
    try { appendLog({ dir: "error", channel: msg.channel, senderId: msg.senderId, senderName: msg.senderName, chatId: msg.chatId, text: `[发送失败] ${error}` }); }
    catch (logErr) { console.warn(LOG, "appendLog (delivery error) 失败:", logErr); }
  }
}

export function makeChannelTurnId(msg: IncomingMessage, role: "user" | "assistant"): string {
  // 回退源（时间+正文）可能含换行：多行/附件正文会生成非法 entry ID 被拒绝写入 journal，
  // 这里压成单行空格，保证任何适配器都能得到合法的 turn ID
  const source = (msg.messageId || `${msg.at.getTime()}:${msg.text}`).replace(/[\r\n]+/g, " ");
  return `${msg.channel}:${msg.chatId}:${source}:${role}`;
}

export function makeActiveRunKey(channel: IncomingMessage["channel"], chatId: string, sessionId: string): string {
  return `${channel}:${chatId}:${sessionId}`;
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

// Binding a conversation shares context, not other senders' image uploads.
function channelImageScope(msg: IncomingMessage): string {
  return createHash("sha256").update(JSON.stringify([
    msg.channel, msg.accountId, msg.chatType ?? "private", msg.chatId, msg.threadId, msg.senderId,
  ])).digest("hex");
}

function toJournalAttachments(msg: IncomingMessage): Array<{ kind: "image" | "document"; name: string; filePath: string; mime?: string; caption?: string }> | undefined {
  const attachments = (msg.attachments ?? []).map((attachment, index) => ({
    kind: attachment.kind === "image" ? "image" as const : "document" as const,
    name: attachment.caption || attachment.filePath?.split(/[\\/]/).pop() || `${attachment.kind}-${index + 1}`,
    // A sender-controlled caption or URL is never a local image path.
    filePath: attachment.filePath || (attachment.kind === "image" ? "" : attachment.url || attachment.caption || attachment.kind),
    ...(attachment.mime ? { mime: attachment.mime } : {}),
    ...(attachment.caption ? { caption: attachment.caption } : {}),
  }));
  return attachments.length > 0 ? attachments : undefined;
}
