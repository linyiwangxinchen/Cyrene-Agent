import { randomUUID } from "node:crypto";
import { resolve as resolvePath } from "node:path";
import type { CustomEvent, ToolCallArgsEvent, ToolCallStartEvent } from "@ag-ui/core";
import type { GeneratedImageAttachment } from "../../shared/generated-image";
import { app, type BrowserWindow } from "electron";
import { stageMemoryMentions } from "../memory/memory-mention-policy";
import { getMemoryModeVersion, isPersonalMemoryEnabled } from "../memory/memory-mode";
import type { IpcScope } from "../application/ipc-scope";
import { IPC } from "../../shared/ipc-channels";
import type { PluginPromptMode, PluginTurnStatus } from "../../plugins/api";
import { loadGeneralSettings } from "../settings/settings-facade";
import { loadModelSettings, resolveModelSettingsProfile, resolveSessionModelSettings } from "../settings/model-settings";
import type { LifecyclePublisher } from "../plugin-host/lifecycle-publisher";
import { CyreneAgent } from "../orchestrator/cyrene-agent";
import { toolRegistry } from "../orchestrator/tools/registry/tool-registry";
import { captionImageSafe, IMAGE_CAPTION_PROMPT } from "../chat/image-caption";
import { resolveCaptionVisionConfig, resolveImageRoute } from "../orchestrator/image-router";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { getHarnessRunStore } from "../orchestrator/harness/run-store";
import type { AgentRunFinishedContext, AgentRuntime } from "../orchestrator/agent-runtime";
import { getRelationshipStore } from "../relationship/relationship-log";
import type { TtsSynthesisService } from "../services/tts/tts-synthesis-service";
import { buildChannelAttachmentInputs } from "./agent-input";
import { resolveChannelMemoryScope } from "./memory-scope";
import { isChannelToolAuthorized, loadChannelsSettings, resolveChannelToolSandbox } from "./settings-store";
import { enforceChannelAgentPolicy, resolveChannelAgentPolicy } from "./agent-policy";
import { listSessions, getSessionRecord } from "../chats/chats-store";
import { getChannelConversationBindingStore, isGroupBoundConversation } from "./conversation-binding-store";
import { ChannelDispatcher, type ChannelAgentInput, type DispatcherDeps } from "./dispatcher";
import {
  createChannelContext,
  formatChannelUserText,
} from "./channel-context";
import { migrateHistory } from "./history-log";
import { createKeyedQueue } from "./keyed-queue";
import { createChannelRateLimiter } from "./rate-limiter";
import { createChannelDeliveryService } from "./delivery-service";
import { DurableChannelInbox, setDurableChannelInbox } from "./durable-inbox";
import { setChannelRecoveryReceiptWriter } from "./recovery-ipc";
import {
  createOutgoingComposer,
  type OutgoingComposer,
  type SynthesizeChannelTts,
} from "./outgoing-composer";
import { channelManager } from "./manager";
import {
  initializeChannels,
  startChannels,
  shutdownChannels,
  runChannelConversationWork,
} from "./init";

export interface ChannelsLifecycleAdapter {
  initialize(): void;
  start(signal?: AbortSignal): Promise<void>;
  shutdown(): Promise<void>;
}

export interface ChannelsSubsystem {
  initialize(): void;
  start(signal?: AbortSignal): Promise<void>;
  /** initialize() 同步注册全部内置 adapter 后解析，插件必须等待该边界。 */
  adaptersRegistered: Promise<void>;
  shutdown(): Promise<void>;
}

export interface ChannelsSubsystemDeps {
  agentRuntime: AgentRuntime;
  ttsSynthesisService: TtsSynthesisService;
  getReactChatWindow: () => BrowserWindow | null;
  /** 共享 IPC scope；传入后 channels IPC 由组合根统一注销。 */
  ipc?: IpcScope;
  /** 生命周期事件发布器：渠道轮次事件由此发布。 */
  publishLifecycle?: LifecyclePublisher;
  /** 可选注入共享 CTA journal；缺省复用主进程 transcript store 单例。 */
  conversationJournal?: ConversationJournalService;
}

/**
 * 组装渠道子系统。构造期只创建对象并连接依赖，
 * 不做任何初始化/启动 —— initialize / start / shutdown 必须显式调用。
 */
export function createChannelsSubsystem(
  deps: ChannelsSubsystemDeps,
  lifecycle?: ChannelsLifecycleAdapter,
): ChannelsSubsystem {
  const conversationJournal = deps.conversationJournal
    // runReader 接入 harness 运行存储：渠道会话同样需要把崩溃孤儿工具
    // 按运行状态归类为 unknown，避免被误判为 not_executed。
    ?? new ConversationJournalService({
      store: getConversationTranscriptStore(app.getPath("userData")),
      runReader: getHarnessRunStore(app.getPath("userData")),
    });

  const resolveTrustedRecipientScope: NonNullable<DispatcherDeps["resolveTrustedRecipientScope"]> = (msg) => msg.accountId
    && channelManager.getAdapter(msg.channel)?.getMemoryAccountId?.() === msg.accountId
    ? resolveChannelMemoryScope(msg) : undefined;
  const observeExternalChat: DispatcherDeps["observeExternalChat"] = (sessionId, msg) => {
    const scope = resolveTrustedRecipientScope(msg);
    getChannelConversationBindingStore().observe({
      sessionId,
      channel: msg.channel,
      chatId: msg.chatId,
      chatType: msg.chatType ?? "private",
      ...(scope ? { recipientScope: scope, accountId: msg.accountId } : {}),
      ...(msg.senderName ? { senderName: msg.senderName } : {}),
      lastAt: msg.at.getTime(),
    });
  };

  const resolveBoundConversationId = async (sessionId: string): Promise<string | null> => {
    const conversationId = getChannelConversationBindingStore().resolve(sessionId);
    return conversationId && (await listSessions()).some((session) => session.id === conversationId) ? conversationId : null;
  };

  const buildAndRunAgent: DispatcherDeps["buildAndRunAgent"] = async (
    msg,
    input,
  ) => {
    const channelInput: ChannelAgentInput = typeof input === "string"
      ? {
        sessionId: input,
        target: { conversationId: input },
        modelContext: { messages: [{ role: "user" as const, content: formatChannelUserText(msg) }], uncertainEffects: [], throughSeq: 0 },
        transcriptSink: undefined,
        userTurnId: `${msg.channel}:${msg.senderId}:${msg.at.toISOString()}:user`,
        assistantTurnId: `${msg.channel}:${msg.senderId}:${msg.at.toISOString()}:assistant`,
        runId: randomUUID(),
      } as ChannelAgentInput
      : input as ChannelAgentInput;
    const assertCurrentContext = () => {
      channelInput.signal?.throwIfAborted();
      if (channelInput.isContextCurrent?.() === false) throw new Error("channel_context_or_identity_sharing_changed");
    };
    assertCurrentContext();
    const channelResult: Awaited<ReturnType<DispatcherDeps["buildAndRunAgent"]>> = { text: "", sticker: null };
    const generatedImages = new Map<string, GeneratedImageAttachment>();
    const explicitImagePaths = new Set<string>();
    const fileSendArguments = new Map<string, string>();
    const imageKey = (filePath: string) => process.platform === "win32"
      ? resolvePath(filePath).toLowerCase() : resolvePath(filePath);

    const channelSettings = loadChannelsSettings();
    const sandbox = resolveChannelToolSandbox(channelSettings, msg.channel);
    const toolAuthorized = isChannelToolAuthorized(channelSettings, msg.channel, msg.senderId, msg.chatId);
    const policy = resolveChannelAgentPolicy(sandbox, {
      channel: msg.channel,
      chatType: msg.chatType,
    });
    if (!toolAuthorized) {
      policy.exposeTools = false;
      policy.executionMode = "chat";
      policy.permissionMode = "normal";
      policy.bypassCompanionApproval = false;
    }
    if (policy.executionMode !== "chat" || policy.exposeTools) channelInput.onExecutionStarted?.();
    const allTools = toolRegistry.getEnabledTools();
    const exposedTools = policy.exposeTools ? allTools : [];
    console.log(
      "[Channels] bot run:",
      `msg.channel=${msg.channel} sandbox=${sandbox} toolAuthorized=${toolAuthorized} tools=${exposedTools.length}/${allTools.length}`,
    );

    // Bound chats reuse the conversation's selected model; unbound chats use the default profile.
    // Captioning, compaction and the main reply consume the same frozen settings.
    const isBound = channelInput.target.conversationId !== channelInput.sessionId;
    const boundSession = isBound
      ? await getSessionRecord(channelInput.target.conversationId)
      : null;
    assertCurrentContext();
    let companionFeedback: AgentRunFinishedContext["companionFeedback"];
    let memoryScope: string | undefined;
    let globalVectorMemoryScope: string | undefined;
    // 开放工具的私聊仍是私聊：纠正和表达习惯照常学习。
    const trustedRecipientScope = resolveTrustedRecipientScope(msg);
    if (trustedRecipientScope && (!isBound || boundSession)) {
      try {
        const conversationId = channelInput.target.conversationId;
        const wasShared = isGroupBoundConversation(conversationId) || (boundSession
          ? ("messages" in boundSession ? boundSession.messages : (await conversationJournal.readProjection(conversationId)).messages)
            .some(message => message.channelSource?.chatType === "group")
          : false);
        if (!wasShared) {
          // 三层记忆接收可信私聊事实；Work 绑定不因此获得陪伴或全局读取权限。
          globalVectorMemoryScope = trustedRecipientScope;
          if (!isBound || (boundSession?.mode === "chat" && !boundSession.purpose)) {
            memoryScope = trustedRecipientScope;
            if (memoryScope && msg.text?.trim() && channelInput.userEntryId && channelInput.userRevision === 1) {
              const store = getRelationshipStore();
              // Keep feedback provenance on the actual source message, never a synthetic merged entry.
              const sourceInputs = channelInput.sourceMessages ?? [{ message: msg, userEntryId: channelInput.userEntryId, userTurnId: channelInput.userTurnId, userRevision: channelInput.userRevision }];
              for (const item of sourceInputs) if (item.userRevision === 1) await store.recordAcceptedCompanionFeedback({
                conversationId, userTurnId: item.userTurnId, userEntryId: item.userEntryId, userRevision: item.userRevision,
                speechScope: memoryScope, text: item.message.text, channel: msg.channel,
              });
              const source = { userEntryId: channelInput.userEntryId, userRevision: channelInput.userRevision };
              companionFeedback = { text: sourceInputs[sourceInputs.length - 1].message.text, userTurnId: channelInput.userTurnId, revision: store.getControls().learningRevision, source };
            }
          }
        }
      } catch {
        // 读取关系设置失败时仍照常回复。
      }
    }
    const channelModelSettings = boundSession
      ? resolveSessionModelSettings(loadModelSettings(), boundSession)
      : resolveModelSettingsProfile(loadModelSettings());
    const channelImageRoute = resolveImageRoute("channel", channelModelSettings);
    const attachmentInputs = await buildChannelAttachmentInputs(msg, {
      // reject 时走 caption 分支：每张图会拿到路由的人话错误并诚实告知用户
      imageMode: channelImageRoute.mode === "direct" ? "direct" : "caption",
      captionImage: async (filePath: string) => {
        const vision = resolveCaptionVisionConfig(channelModelSettings);
        if (!vision.ok) return { ok: false, error: vision.error };
        return captionImageSafe(filePath, IMAGE_CAPTION_PROMPT, vision.config);
      },
    });
    const agentUserText = formatChannelUserText(msg);
    assertCurrentContext();
    const { options } = await deps.agentRuntime.buildOptions({
      ...(channelInput.signal ? { signal: channelInput.signal } : {}),
      modelContext: channelInput.modelContext,
      currentUser: {
        turnId: channelInput.userTurnId,
        // Canonical/compaction identity stays on the actual last source; the full
        // burst is already present as consecutive user entries in modelContext.
        text: channelInput.sourceMessages?.length ? formatChannelUserText(channelInput.sourceMessages.at(-1)!.message) : agentUserText,
        visibleContent: msg.text,
      },
      sessionModelSettings: channelModelSettings,
      sessionId: channelInput.target.conversationId,
      // 渠道绑定只共享文字上下文，不继承桌面对话的工作区权限。
      workspaceBindingSessionId: null,
      privateRelationshipContext: memoryScope !== undefined,
      skipLearnedCompanionStyle: !memoryScope,
      speechScope: memoryScope,
      memoryScope,
      attachments: attachmentInputs.attachments,
      imageAttachments: attachmentInputs.imageAttachments,
      channel: msg.channel,
      executionMode: policy.executionMode,
      ...(policy.executionMode === "chat" ? {
        userTurnId: channelInput.userTurnId,
        assistantTurnId: channelInput.assistantTurnId,
      } : (msg.chatType ?? "private") === "private" ? {
        memoryTurnIds: { userTurnId: channelInput.userTurnId, assistantTurnId: channelInput.assistantTurnId },
      } : {}),
    });
    assertCurrentContext();
    if (channelInput.transcriptSink) options.transcriptSink = channelInput.transcriptSink;
    if (channelInput.signal) options.signal = channelInput.signal;
    options.channelContext = {
      channel: msg.channel,
      targetId: msg.chatId,
      ...(msg.chatType ? { chatType: msg.chatType } : {}),
      ...(msg.threadId ? { threadId: msg.threadId } : {}),
      sessionId: channelInput.sessionId,
      conversationId: channelInput.target.conversationId,
    };
    // 运行标识贯通：sink 写入、runStore 会话与生命周期事件使用同一 runId，
    // 崩溃孤儿工具才能按 assistant 条目上的 runId 查回运行状态。
    options.runId = channelInput.runId;
    // 渠道用户消息同样经过 UserPromptSubmit Hook（payload.channel 为渠道名）
    options.hookUserPrompt = msg.text ?? "";
    options.tools = policy.exposeTools
      ? [...(options.capabilities?.tools ?? exposedTools)]
      : [];
    enforceChannelAgentPolicy(options, policy);
    options.channelContext.allowedToolIds = (options.tools ?? []).map(tool => tool.id);

    const threadId = `thread-${channelInput.target.conversationId}-${Date.now()}`;
    const agent = new CyreneAgent({ threadId, description: `bot:${msg.channel}:${msg.senderId}` });
    // 轮次事件只带渠道会话标识，不提供桌面消息边界；绑定消息由 dispatcher 镜像写入。
    const mode: PluginPromptMode = options.conversationMode
      ?? (options.executionMode === "chat" ? "chat" : "work");
    const runId = channelInput.runId;
    const runStartedAt = Date.now();
    deps.publishLifecycle?.publishTurnStarted({
      source: "channel",
      channel: msg.channel,
      conversationId: channelInput.target.conversationId,
      runId,
      mode,
    });
    let lifecycleStatus: PluginTurnStatus = "runtime_error";
    try {
      let reply: string;
      try {
        reply = await new Promise<string>((resolve, reject) => {
          agent.runWithEvents(options).subscribe({
          next: (event) => {
            // Harness 的 tool_start 在权限检查与派发记账后产生；结果摘要不会
            // 保存工具实参，必须消费真实执行事件，不能依赖 lastResult.toolResults。
            if (event.runId === runId && event.type === "TOOL_CALL_START") {
              channelInput.onExecutionStarted?.();
              const started = event as ToolCallStartEvent;
              channelInput.onProgress?.(`正在使用工具：${started.toolCallName}`);
              if (started.toolCallName === "channel_send_file") fileSendArguments.set(started.toolCallId, "");
              return;
            }
            if (event.runId === runId && event.type === "TOOL_CALL_ARGS") {
              const argsEvent = event as ToolCallArgsEvent;
              const previous = fileSendArguments.get(argsEvent.toolCallId);
              if (previous === undefined) return;
              const serialized = previous + argsEvent.delta;
              fileSendArguments.set(argsEvent.toolCallId, serialized);
              try {
                const args = JSON.parse(serialized) as Record<string, unknown>;
                if (typeof args.filePath === "string" && args.filePath.trim()
                  && (!args.channel || args.channel === msg.channel)) {
                  // 成功、失败或未确认的显式派发都不能在收尾时隐式重发。
                  explicitImagePaths.add(imageKey(args.filePath.trim()));
                }
              } catch { /* 实参可能分块到达，等待完整 JSON。 */ }
              return;
            }
            if (event.runId === runId && event.type === "TOOL_CALL_END") {
              channelInput.onProgress?.("工具调用已完成，正在继续处理");
              return;
            }
            if (event.type !== "CUSTOM") return;
            const custom = event as CustomEvent;
            if (custom.name !== "cyrene.image_attachments") return;
            const value = custom.value as { attachments?: GeneratedImageAttachment[] } | undefined;
            for (const attachment of value?.attachments ?? []) {
              if (attachment.kind === "image" && attachment.source === "model"
                && attachment.status === "done" && attachment.filePath) {
                generatedImages.set(imageKey(attachment.filePath), attachment);
              }
            }
          },
          complete: () => {
            resolve(agent.lastResult?.reply ?? "");
          },
          error: (err) => reject(err instanceof Error ? err : new Error(String(err))),
          });
        });
      } catch (error) {
        if (!channelInput.signal?.aborted) throw error;
        lifecycleStatus = "cancelled";
        channelResult.text = "任务已停止。";
        return channelResult;
      }
      lifecycleStatus = agent.lastResult?.terminal?.status ?? "success";
      // /stop 通过渠道轮次 signal 触发 Harness 的 cancelled 终态。
      // 给渠道一个明确收尾，避免把空回复发送出去或让用户误以为任务仍在运行。
      channelResult.text = channelInput.signal?.aborted ? "任务已停止。" : reply;
      // Observable 在超时终态下也会正常 complete；只有成功终态才能进入记忆、表情等成功收尾。
      const terminalStatus = agent.lastResult?.terminal?.status;
      if (agent.lastResult && (terminalStatus === undefined || terminalStatus === "success") && channelInput.isCurrentReply?.() !== false) {
        const mentionEntryId = options.transcriptSink?.getLastAssistantEntryId?.();
        if (!channelInput.signal?.aborted && mentionEntryId && trustedRecipientScope && isPersonalMemoryEnabled()
          && options.memoryModeVersion === getMemoryModeVersion()) {
          try {
            await stageMemoryMentions(app.getPath("userData"), { conversationId: channelInput.target.conversationId,
              assistantEntryId: mentionEntryId, recipientScope: trustedRecipientScope, facts: options.memoryMentionFacts ?? [] });
          } catch { /* A later delivered CTA receipt is the only confirmation. */ }
        }
        // 显式附件发送（包括失败/未确认）由工具报告结果，不能在轮次结束后自动重发。
        for (const filePath of explicitImagePaths) generatedImages.delete(filePath);
        if (generatedImages.size > 0) channelResult.attachments = [...generatedImages.values()];
        const privateMemoryStillCurrent = Boolean(memoryScope || globalVectorMemoryScope)
          && channelManager.getAdapter(msg.channel)?.getMemoryAccountId?.() === msg.accountId
          && !isGroupBoundConversation(channelInput.target.conversationId);
        const finishedScope = privateMemoryStillCurrent ? memoryScope : undefined;
        const finishedGlobalVectorScope = privateMemoryStillCurrent ? globalVectorMemoryScope : undefined;
        const finished = await deps.agentRuntime.onRunFinished(agent.lastResult, agentUserText, {
          source: "channel",
          speechScope: finishedScope,
          memoryScope: finishedScope,
          ...(finishedGlobalVectorScope ? { globalVectorMemoryScope: finishedGlobalVectorScope } : {}),
          privateRelationshipContext: finishedScope !== undefined,
          runId,
          mode,
          conversationId: channelInput.target.conversationId,
          channel: msg.channel,
          userTurnId: channelInput.userTurnId,
          assistantEntryId: options.transcriptSink?.getLastAssistantEntryId?.(),
          ...(finishedScope && mode === "chat" && !channelInput.signal?.aborted && companionFeedback ? { companionFeedback } : {}),
        });
        channelResult.sticker = finished.sticker;
      }
      return channelResult;
    } finally {
      // 无论成功、超时还是异常退出，轮次结束事件都要发布一次
      deps.publishLifecycle?.publishTurnFinished({
        source: "channel",
        channel: msg.channel,
        conversationId: channelInput.target.conversationId,
        runId,
        mode,
        status: lifecycleStatus,
        durationMs: Date.now() - runStartedAt,
      });
    }
  };

  const synthesizeTts: SynthesizeChannelTts = async (text, context) => {
    const cfg = loadGeneralSettings();
    return await deps.ttsSynthesisService.synthesizeChannelTts(text, cfg, context.channel);
  };

  const broadcastChat: DispatcherDeps["broadcastChat"] = (event) => {
    const win = deps.getReactChatWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(IPC.AGUI_EVENT, {
        type: "CUSTOM",
        name: "cyrene.botMessage",
        value: event,
      });
    } catch (err) {
      console.warn("[Channels] botMessage 广播失败:", err);
    }
  };

  const context = createChannelContext({
    resolveBoundConversationId,
    isConversationAvailable: async (id) => Boolean(await getSessionRecord(id)),
    migrateHistory,
  });
  const baseComposer = createOutgoingComposer({ synthesizeTts });
  const composer: OutgoingComposer = {
    compose: (input) => baseComposer.compose({
      ...input,
      capability: channelManager.getAdapter(input.incoming.channel)?.capability,
    }),
    cleanupTransientFiles: (files) => baseComposer.cleanupTransientFiles(files),
  };
  // 首次处理消息前，调度器会用实际设置重新配置这两个占位上限。
  const limiter = createChannelRateLimiter({
    limits: {
      perUser: Number.MAX_SAFE_INTEGER,
      perChannel: Number.MAX_SAFE_INTEGER,
    },
  });
  const dispatcher: ChannelDispatcher = new ChannelDispatcher({
    queue: createKeyedQueue({ maxPendingPerKey: 20 }),
    limiter,
    context,
    composer,
    journal: conversationJournal,
    delivery: createChannelDeliveryService(channelManager),
    buildAndRunAgent,
    loadSettings: loadChannelsSettings,
    loadGeneralSettings,
    observeExternalChat,
    resolveTrustedRecipientScope,
    hasOtherBinding: (conversationId, sessionId) => getChannelConversationBindingStore().list().bindings
      .some(binding => binding.conversationId === conversationId && binding.sessionId !== sessionId),
    broadcastChat,
    isControlAllowed: (msg) => {
      const settings = loadChannelsSettings();
      return isChannelToolAuthorized(settings, msg.channel, msg.senderId, msg.chatId);
    },
    // 渠道默认不发送“已收到，开始执行任务”的额外回执；用户需要时可用
    // /status 查看当前阶段，用 /stop 请求取消。
    sendProgressUpdates: false,
    cancelPending: (msg, includeRunning): number => durableInbox.cancelPending(msg, includeRunning),
  });
  const durableInbox: DurableChannelInbox = new DurableChannelInbox({
    captureContext: msg => dispatcher.captureDispatchContext(msg),
    process: (msg, context, onFailure, canContinue, batch) => runChannelConversationWork(() => dispatcher.handleIncoming(msg, { context, onFailure, canContinue, batch })),
    isEnabled: channel => loadChannelsSettings()[channel]?.enabled === true,
    isPureChat: msg => {
      const settings = loadChannelsSettings();
      if (!isChannelToolAuthorized(settings, msg.channel, msg.senderId, msg.chatId)) return true;
      const policy = resolveChannelAgentPolicy(resolveChannelToolSandbox(settings, msg.channel), { channel: msg.channel, chatType: msg.chatType });
      return policy.executionMode === "chat" && !policy.exposeTools;
    },
  });
  setDurableChannelInbox(durableInbox);
  setChannelRecoveryReceiptWriter(async record => {
    if (!record.conversationId || !record.assistantTurnId) return;
    const delivered = record.parts.every(part => part.status === "sent");
    await conversationJournal.appendDeliveryReceipt(record.conversationId, {
      assistantTurnId: record.assistantTurnId, channel: record.channel,
      status: delivered ? "delivered" : "failed",
      ...(delivered ? {} : { errorCode: record.parts.some(part => part.status === "unknown") ? "DELIVERY_UNCONFIRMED" : "DELIVERY_PARTIAL" }),
      runId: record.runId, revision: Math.max(3, record.updatedAt),
    });
  });

  // 默认生命周期：委托到 init.ts 的显式操作（幂等）
  const defaultLifecycle: ChannelsLifecycleAdapter = {
    initialize: () => initializeChannels({
      ipc: deps.ipc,
      handleIncoming: (msg) => durableInbox.handleIncoming(msg),
      acceptIncoming: (msg, trackWork) => durableInbox.accept(msg, trackWork),
      reloadDispatcherSettings: () => dispatcher.reloadSettings(),
    }),
    start: (signal?: AbortSignal) => startChannels(signal),
    shutdown: () => shutdownChannels(),
  };
  const adapter = lifecycle ?? defaultLifecycle;

  let resolveAdaptersRegistered!: () => void;
  let rejectAdaptersRegistered!: (error: unknown) => void;
  const adaptersRegistered = new Promise<void>((resolve, reject) => {
    resolveAdaptersRegistered = resolve;
    rejectAdaptersRegistered = reject;
  });

  return {
    initialize: () => {
      try {
        adapter.initialize();
        resolveAdaptersRegistered();
      } catch (error) {
        rejectAdaptersRegistered(error);
        throw error;
      }
    },
    start: (signal?: AbortSignal) => adapter.start(signal),
    adaptersRegistered,
    shutdown: async () => {
      try {
        await adapter.shutdown();
      } finally {
        getChannelConversationBindingStore().flush();
      }
    },
  };
}
