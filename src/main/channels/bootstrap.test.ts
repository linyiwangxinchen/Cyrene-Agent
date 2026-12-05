// channels/bootstrap 生命周期测试。
// 核心回归点：createChannelsSubsystem 在构造期只创建对象并连接依赖，
// 不做任何初始化/启动 —— initialize / start / shutdown 必须显式调用。
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import type { HarnessEvent } from "../orchestrator/harness/types";
import { sendHarnessEventAsAgui } from "../orchestrator/harness/adapter/event-mapper";

const channelMocks = vi.hoisted(() => ({
  resolveBoundConversation: undefined as ((sessionId: string) => string | null) | undefined,
  bindingResolve: vi.fn(),
  isGroupBoundConversation: vi.fn(),
  relationshipControls: vi.fn(),
  recordAcceptedCompanionFeedback: vi.fn(),
  getMemoryAccountId: vi.fn(),
  flush: vi.fn(),
  listSessions: vi.fn(),
  getSession: vi.fn(),
  getSessionRecord: vi.fn(),
  resolveSessionModelSettings: vi.fn(() => ({ provider: "bound-provider", model: "bound-model", contextWindowTokens: 16000, multimodal: true })),
  toolSandbox: vi.fn(() => "off"),
  toolAuthorized: vi.fn(() => true),
  runOptions: vi.fn(),
  buildAndRunAgent: undefined as ((...args: unknown[]) => Promise<unknown>) | undefined,
  dispatcherDeps: [] as Array<Record<string, any>>,
  agentError: undefined as Error | undefined,
  agentEvents: [] as unknown[],
  agentHarnessEvents: [] as HarnessEvent[],
  agentResult: { reply: "渠道回复", toolResults: [] } as {
    reply: string;
    toolResults: unknown[];
    terminal?: {
      status: "success" | "timeout";
      reason: string;
      externalEffectsMayContinue: boolean;
    };
  },
}));

vi.mock("../relationship/relationship-log", () => ({
  getRelationshipStore: () => ({
    getControls: channelMocks.relationshipControls,
    recordAcceptedCompanionFeedback: channelMocks.recordAcceptedCompanionFeedback,
  }),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", whenReady: async () => undefined },
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}));

// init.ts 会被 mock：bootstrap 默认 lifecycle 直接委托到这三个函数
vi.mock("./init", () => ({
  initializeChannels: vi.fn(),
  startChannels: vi.fn(async () => undefined),
  shutdownChannels: vi.fn(async () => undefined),
  runChannelConversationWork: (task: () => Promise<unknown>) => task(),
}));
vi.mock("./durable-inbox", () => ({
  setDurableChannelInbox: vi.fn(),
  DurableChannelInbox: class {
    constructor(private readonly deps: Record<string, any>) {}
    handleIncoming = (message: Record<string, unknown>) => this.deps.process(message, { sessionId: "test", boundConversationId: null }, () => undefined);
    accept = vi.fn(async () => undefined);
  },
}));

// 捕获每个调度器实例的构造依赖，以验证真实渠道完成路径和实例隔离。
vi.mock("./dispatcher", () => ({
  ChannelDispatcher: class {
    private readonly deps: Record<string, any>;

    constructor(deps: Record<string, any>) {
      this.deps = deps;
      channelMocks.dispatcherDeps.push(deps);
      channelMocks.buildAndRunAgent = deps.buildAndRunAgent;
    }

    handleIncoming = async (msg: Record<string, unknown>) => (
      this.deps.buildAndRunAgent(msg, `channel:${String(msg.channel)}:test`, [])
    );

    reloadSettings = vi.fn();
  },
}));

vi.mock("./channel-context", () => ({
  formatChannelUserText: vi.fn(() => "渠道问题"),
  createChannelContext: vi.fn((options: Record<string, any>) => {
    channelMocks.resolveBoundConversation = options.resolveBoundConversationId;
    return {
      resolveDispatchContext: vi.fn(),
      recordIncomingSession: vi.fn(),
    };
  }),
}));

vi.mock("./conversation-binding-store", () => ({
  getChannelConversationBindingStore: () => ({ resolve: channelMocks.bindingResolve, flush: channelMocks.flush }),
  isGroupBoundConversation: channelMocks.isGroupBoundConversation,
}));
vi.mock("./manager", () => ({
  channelManager: { getAdapter: () => ({ getMemoryAccountId: channelMocks.getMemoryAccountId }) },
}));
vi.mock("../chats/chats-store", () => ({
  listSessions: channelMocks.listSessions,
  getSession: channelMocks.getSession,
  getSessionRecord: channelMocks.getSessionRecord,
}));

// 避免拉起真实 tool registry（会级联 import RAG 等重依赖）
vi.mock("../orchestrator/tools/registry/tool-registry", () => ({
  toolRegistry: { getEnabledTools: () => [], getAllTools: () => [] },
}));
vi.mock("../orchestrator/tools/history-tools", () => ({
  indexConversationTurn: vi.fn(),
}));
vi.mock("../orchestrator/cyrene-agent", () => ({
  CyreneAgent: class {
    get lastResult() {
      return channelMocks.agentResult;
    }

    runWithEvents(options: { runId: string }) {
      channelMocks.runOptions(options);
      return { subscribe: ({ next, complete, error }: { next?: (event: unknown) => void; complete: () => void; error: (err: Error) => void }) => {
        for (const event of channelMocks.agentHarnessEvents) {
          sendHarnessEventAsAgui(event, "assistant-1", "thread-1", options.runId, (mapped) => next?.(mapped));
        }
        for (const event of channelMocks.agentEvents) next?.(event);
        if (channelMocks.agentError) error(channelMocks.agentError);
        else complete();
      } };
    }
  },
}));
vi.mock("./settings-store", () => ({
  loadChannelsSettings: () => ({ toolSandbox: "safe" }),
  resolveChannelToolSandbox: channelMocks.toolSandbox,
  isChannelToolAuthorized: channelMocks.toolAuthorized,
}));
vi.mock("../settings/settings-facade", () => ({
  loadGeneralSettings: () => ({}),
}));
vi.mock("../settings/model-settings", () => ({
  loadModelSettings: () => ({}),
  resolveModelSettingsProfile: () => ({ multimodal: false }),
  resolveSessionModelSettings: channelMocks.resolveSessionModelSettings,
}));
vi.mock("./agent-input", () => ({
  buildChannelAttachmentInputs: async () => ({ attachments: [], imageAttachments: [] }),
}));

// eslint-disable-next-line import/first
import { createChannelsSubsystem, type ChannelsSubsystemDeps } from "./bootstrap";
// eslint-disable-next-line import/first
import { initializeChannels, startChannels, shutdownChannels } from "./init";

function makeChannelsDeps(): ChannelsSubsystemDeps {
  return {
    agentRuntime: {} as ChannelsSubsystemDeps["agentRuntime"],
    ttsSynthesisService: {} as ChannelsSubsystemDeps["ttsSynthesisService"],
    getReactChatWindow: () => null,
  };
}

function makePublishLifecycle() {
  return {
    publishTurnStarted: vi.fn(),
    publishTurnFinished: vi.fn(),
    publishSchedulerFinished: vi.fn(),
  };
}

function makeAgentRuntime(onRunFinished = vi.fn(async () => ({ sticker: null }))) {
  return {
    buildOptions: vi.fn(async () => ({
      options: { executionMode: "chat", conversationMode: "chat" },
      latestUserText: "unused",
    })),
    onRunFinished,
    buildSchedulerOptions: vi.fn(),
  } as unknown as ChannelsSubsystemDeps["agentRuntime"];
}

beforeEach(() => {
  vi.clearAllMocks();
  channelMocks.agentError = undefined;
  channelMocks.agentEvents = [];
  channelMocks.agentHarnessEvents = [];
  channelMocks.agentResult = { reply: "渠道回复", toolResults: [] };
  channelMocks.dispatcherDeps.length = 0;
  channelMocks.getSessionRecord.mockResolvedValue(null);
  channelMocks.relationshipControls.mockReset().mockReturnValue({ learningRevision: 7 });
  channelMocks.getMemoryAccountId.mockReset().mockReturnValue(undefined);
  channelMocks.isGroupBoundConversation.mockReset().mockReturnValue(false);
  channelMocks.toolSandbox.mockReset().mockReturnValue("off");
  channelMocks.toolAuthorized.mockReset().mockReturnValue(true);
});

describe("createChannelsSubsystem lifecycle", () => {
  it.each(["wechat", "qq", "qqbot"])("%s 开启全部渠道工具仍按 Chat 运行并保留已选工具", async channel => {
    channelMocks.toolSandbox.mockReturnValue("all");
    const runtime = makeAgentRuntime();
    const tools = [{ id: "shell", enabled: true }];
    vi.mocked(runtime.buildOptions).mockResolvedValue({ options: { executionMode: "chat", conversationMode: "chat",
      tools, capabilities: { mode: "chat", tools, toolIds: new Set(["shell"]), skills: [], skillIds: new Set() } }, latestUserText: "看看工作进展" } as never);
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: runtime });
    await channelMocks.buildAndRunAgent!({ channel, senderId: "user", chatId: "user", chatType: "private", text: "看看工作进展", at: new Date() }, "mobile-chat");
    expect(runtime.buildOptions).toHaveBeenCalledWith(expect.objectContaining({ executionMode: "chat",
      userTurnId: expect.any(String), assistantTurnId: expect.any(String), workspaceBindingSessionId: null }));
    expect(channelMocks.runOptions).toHaveBeenCalledWith(expect.objectContaining({ executionMode: "chat", conversationMode: "chat", tools,
      harnessInteractiveTools: false, allowPermissionPrompt: false, channelContext: expect.objectContaining({ allowedToolIds: ["shell"] }) }));
  });
  it("绑定微信沿用目标会话模型档案，压缩与图片路由使用同一份设置", async () => {
    const session = { id: "desktop-1", modelProfileId: "bound-profile", model: "bound-model" };
    channelMocks.getSessionRecord.mockResolvedValue(session);
    const runtime = makeAgentRuntime();
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: runtime });
    await channelMocks.buildAndRunAgent!({ channel: "wechat", senderId: "user", chatId: "user", text: "本轮问题", at: new Date() }, {
      sessionId: "channel:wechat:test", target: { conversationId: "desktop-1" },
      modelContext: { messages: [{ role: "user", content: "本轮问题" }], uncertainEffects: [], throughSeq: 1 },
      runId: "bound-run", userTurnId: "bound-user", assistantTurnId: "bound-assistant",
    });
    expect(channelMocks.getSessionRecord).toHaveBeenCalledWith("desktop-1");
    expect(channelMocks.resolveSessionModelSettings).toHaveBeenCalledWith({}, session);
    expect(runtime.buildOptions).toHaveBeenCalledWith(expect.objectContaining({
      sessionModelSettings: expect.objectContaining({ model: "bound-model", contextWindowTokens: 16000 }),
      workspaceBindingSessionId: null,
    }));
    expect(vi.mocked(runtime.buildOptions).mock.calls[0]![0]).not.toHaveProperty("style");
  });
  it("为每个子系统保留独立的调度器依赖", async () => {
    const firstRuntime = makeAgentRuntime();
    const secondRuntime = makeAgentRuntime();
    const firstSend = vi.fn();
    const secondSend = vi.fn();
    const firstWindow = vi.fn(() => ({
      isDestroyed: () => false,
      webContents: { send: firstSend },
    } as never));
    const secondWindow = vi.fn(() => ({
      isDestroyed: () => false,
      webContents: { send: secondSend },
    } as never));
    const first = createChannelsSubsystem({
      ...makeChannelsDeps(),
      agentRuntime: firstRuntime,
      getReactChatWindow: firstWindow,
    });
    const second = createChannelsSubsystem({
      ...makeChannelsDeps(),
      agentRuntime: secondRuntime,
      getReactChatWindow: secondWindow,
    });

    first.initialize();
    second.initialize();
    const firstOptions = vi.mocked(initializeChannels).mock.calls[0]?.[0] as {
      handleIncoming?: (msg: Record<string, unknown>) => Promise<unknown>;
    } | undefined;
    const secondOptions = vi.mocked(initializeChannels).mock.calls[1]?.[0] as {
      handleIncoming?: (msg: Record<string, unknown>) => Promise<unknown>;
    } | undefined;

    expect(firstOptions?.handleIncoming).toBeTypeOf("function");
    expect(secondOptions?.handleIncoming).toBeTypeOf("function");
    const message = {
      channel: "qq",
      chatType: "private",
      senderId: "user-1",
      chatId: "chat-1",
      text: "你好",
      at: new Date(0),
    };
    await firstOptions?.handleIncoming?.(message);
    expect(firstRuntime.buildOptions).toHaveBeenCalledOnce();
    expect(secondRuntime.buildOptions).not.toHaveBeenCalled();

    await secondOptions?.handleIncoming?.(message);
    expect(firstRuntime.buildOptions).toHaveBeenCalledOnce();
    expect(secondRuntime.buildOptions).toHaveBeenCalledOnce();

    const event = {
      type: "bot:incoming" as const,
      channel: "qq",
      senderId: "user-1",
      chatId: "chat-1",
      text: "你好",
      at: 0,
    };
    channelMocks.dispatcherDeps[0]?.broadcastChat?.(event);
    expect(firstSend).toHaveBeenCalledOnce();
    expect(secondSend).not.toHaveBeenCalled();

    channelMocks.dispatcherDeps[1]?.broadcastChat?.(event);
    expect(firstSend).toHaveBeenCalledOnce();
    expect(secondSend).toHaveBeenCalledOnce();
  });

  it("把共享 journal 注入 dispatcher，绑定不再读取 chats-store 正式历史", async () => {
    createChannelsSubsystem(makeChannelsDeps());
    expect(channelMocks.dispatcherDeps[0]?.journal).toBeDefined();
    expect(channelMocks.getSession).not.toHaveBeenCalled();
  });

  it("resolves bindings from metadata without reading the full conversation", async () => {
    channelMocks.bindingResolve.mockReturnValue("desktop-1");
    channelMocks.listSessions.mockReturnValue([{ id: "desktop-1" }]);
    createChannelsSubsystem(makeChannelsDeps());
    expect(await channelMocks.resolveBoundConversation?.("channel:qq:a")).toBe("desktop-1");
    channelMocks.listSessions.mockReturnValue([]);
    expect(await channelMocks.resolveBoundConversation?.("channel:qq:a")).toBeNull();
    expect(channelMocks.getSession).not.toHaveBeenCalled();
  });

  it.each([false, true])("flushes binding observations after shutdown (failure=%s)", async (fail) => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(), shutdown: vi.fn(async () => {
      expect(channelMocks.flush).not.toHaveBeenCalled();
      if (fail) throw new Error("shutdown failed");
    }) };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    if (fail) await expect(subsystem.shutdown()).rejects.toThrow("shutdown failed");
    else await subsystem.shutdown();
    expect(channelMocks.flush).toHaveBeenCalledOnce();
  });

  it("does not initialize or start channels during construction", () => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(), shutdown: vi.fn() };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    expect(lifecycle.initialize).not.toHaveBeenCalled();
    expect(lifecycle.start).not.toHaveBeenCalled();
    subsystem.initialize();
    expect(lifecycle.initialize).toHaveBeenCalledOnce();
  });

  it("starts channels only after explicit start", async () => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(async () => undefined), shutdown: vi.fn() };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    await subsystem.start();
    expect(lifecycle.start).toHaveBeenCalledOnce();
  });

  it("resolves adaptersRegistered only after synchronous adapter initialization succeeds", async () => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(async () => undefined), shutdown: vi.fn() };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    let settled = false;
    void subsystem.adaptersRegistered.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    subsystem.initialize();
    await expect(subsystem.adaptersRegistered).resolves.toBeUndefined();
    expect(settled).toBe(true);
  });

  it("rejects adaptersRegistered when adapter initialization fails", async () => {
    const lifecycle = {
      initialize: vi.fn(() => { throw new Error("adapter registration failed"); }),
      start: vi.fn(async () => undefined),
      shutdown: vi.fn(),
    };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    expect(() => subsystem.initialize()).toThrow("adapter registration failed");
    await expect(subsystem.adaptersRegistered).rejects.toThrow("adapter registration failed");
  });

  it("forwards the abort signal to the lifecycle start", async () => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(async () => undefined), shutdown: vi.fn() };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    const controller = new AbortController();
    await subsystem.start(controller.signal);
    expect(lifecycle.start).toHaveBeenCalledOnce();
    expect(lifecycle.start).toHaveBeenCalledWith(controller.signal);
  });

  it("delegates shutdown to the lifecycle adapter", async () => {
    const lifecycle = { initialize: vi.fn(), start: vi.fn(async () => undefined), shutdown: vi.fn() };
    const subsystem = createChannelsSubsystem(makeChannelsDeps(), lifecycle);
    await subsystem.shutdown();
    expect(lifecycle.shutdown).toHaveBeenCalledOnce();
  });

  it("defaults to the channels init module when no lifecycle adapter is provided", () => {
    const subsystem = createChannelsSubsystem(makeChannelsDeps());
    expect(initializeChannels).not.toHaveBeenCalled();
    expect(startChannels).not.toHaveBeenCalled();
    subsystem.initialize();
    expect(initializeChannels).toHaveBeenCalledOnce();
    void startChannels;
    void shutdownChannels;
  });

  it("waits for authoritative accepted-feedback checks before building the channel prompt", async () => {
    const agentRuntime = makeAgentRuntime();
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime });
    channelMocks.getMemoryAccountId.mockReturnValue("fixture-account");
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    channelMocks.recordAcceptedCompanionFeedback.mockImplementationOnce(() => gate);
    const run = channelMocks.buildAndRunAgent!({ channel: "wechat", chatType: "private", senderId: "user-1", chatId: "user-1",
      accountId: "fixture-account", text: "以后回复详细一点", at: new Date() }, {
      sessionId: "channel-session", target: { conversationId: "channel-session" },
      modelContext: { messages: [], uncertainEffects: [], throughSeq: 0 }, userTurnId: "channel-user", userEntryId: "user-entry", userRevision: 1,
      assistantTurnId: "channel-assistant", runId: "channel-run", transcriptSink: { getLastAssistantEntryId: () => "reply-entry" },
    });
    try {
      await expect.poll(() => channelMocks.recordAcceptedCompanionFeedback.mock.calls.length).toBe(1);
      expect(agentRuntime.buildOptions).not.toHaveBeenCalled();
    } finally { release(); }
    await run;
    expect(agentRuntime.buildOptions).toHaveBeenCalledOnce();
  });

  it.each([
    { scenario: "确认账号的私聊", startPrivate: true, finishPrivate: true, accepted: true, feedback: true },
    { scenario: "群聊", chatType: "group" },
    { scenario: "缺少明确私聊类型", chatType: undefined },
    { scenario: "账号不匹配", currentAccount: "other-account" },
    { scenario: "适配器未确认账号", currentAccount: undefined },
    { scenario: "会话已绑定群聊", groupBinding: true },
    { scenario: "模型运行期间换账号", changedAccount: true, startPrivate: true, accepted: true },
    { scenario: "关系设置读取失败", settingsUnavailable: true, startPrivate: true, finishPrivate: true, accepted: true },
    { scenario: "没有权威用户条目", missingUserEntry: true, startPrivate: true, finishPrivate: true },
    { scenario: "用户消息经过编辑", userRevision: 2, startPrivate: true, finishPrivate: true },
  ])("渠道只从已验证的私聊原文学习：$scenario", async (fixture) => {
    const onRunFinished = vi.fn(async () => ({ sticker: null }));
    const agentRuntime = makeAgentRuntime(onRunFinished);
    const publishLifecycle = makePublishLifecycle();
    createChannelsSubsystem({
      ...makeChannelsDeps(),
      agentRuntime,
      publishLifecycle,
    });

    const buildAndRunAgent = channelMocks.buildAndRunAgent;
    if (!buildAndRunAgent) throw new Error("渠道 Agent 执行函数未注册");
    const accountId = "fixture-account";
    channelMocks.getMemoryAccountId.mockReturnValue("currentAccount" in fixture ? fixture.currentAccount : accountId);
    if (fixture.changedAccount) channelMocks.getMemoryAccountId.mockReturnValueOnce(accountId).mockReturnValueOnce("next-account");
    if (fixture.groupBinding) channelMocks.isGroupBoundConversation.mockReturnValue(true);
    if (fixture.settingsUnavailable) {
      channelMocks.relationshipControls.mockImplementationOnce(() => { throw new Error("read failed"); });
    }
    const senderId = "user-1";
    const memoryScope = "peer:" + createHash("sha256").update(JSON.stringify(["wechat", accountId, senderId])).digest("hex");
    const source = { userEntryId: "canonical-user-entry", userRevision: 1 };
    await buildAndRunAgent({
      channel: "wechat",
      chatType: "chatType" in fixture ? fixture.chatType : "private",
      senderId,
      chatId: senderId,
      accountId,
      text: "用户原文",
      at: new Date("2026-09-02T00:00:00Z"),
    }, {
      sessionId: "channel-session",
      target: { conversationId: "channel-session" },
      modelContext: { messages: [], uncertainEffects: [], throughSeq: 0 },
      userTurnId: "channel-user",
      ...(!fixture.missingUserEntry ? { ...source, userRevision: fixture.userRevision ?? 1 } : {}),
      assistantTurnId: "channel-assistant",
      runId: "channel-run",
      transcriptSink: { getLastAssistantEntryId: () => "channel-reply-entry" },
    });

    expect(agentRuntime.buildOptions).toHaveBeenCalledWith(expect.objectContaining({
      privateRelationshipContext: Boolean(fixture.startPrivate),
      skipLearnedCompanionStyle: !fixture.startPrivate,
      memoryScope: fixture.startPrivate ? memoryScope : undefined,
      speechScope: fixture.startPrivate ? memoryScope : undefined,
    }));
    if (fixture.accepted) expect(channelMocks.recordAcceptedCompanionFeedback).toHaveBeenCalledExactlyOnceWith({
      conversationId: "channel-session", userTurnId: "channel-user", ...source,
      speechScope: memoryScope, text: "用户原文", channel: "wechat",
    });
    else expect(channelMocks.recordAcceptedCompanionFeedback).not.toHaveBeenCalled();
    expect(onRunFinished).toHaveBeenCalledWith(
      { reply: "渠道回复", toolResults: [] },
      "渠道问题",
      {
        source: "channel",
        privateRelationshipContext: Boolean(fixture.finishPrivate),
        speechScope: fixture.finishPrivate ? memoryScope : undefined,
        memoryScope: fixture.finishPrivate ? memoryScope : undefined,
        ...(fixture.finishPrivate ? { globalVectorMemoryScope: memoryScope } : {}),
        runId: "channel-run",
        mode: "chat",
        conversationId: "channel-session",
        channel: "wechat",
        userTurnId: "channel-user",
        assistantEntryId: "channel-reply-entry",
        ...(fixture.feedback ? { companionFeedback: { text: "用户原文", userTurnId: "channel-user", revision: 7, source } } : {}),
      },
    );

    // 成功轮次：开始与结束事件各发布一次，携带渠道会话标识与运行 id
    expect(publishLifecycle.publishTurnStarted).toHaveBeenCalledTimes(1);
    const startedPayload = publishLifecycle.publishTurnStarted.mock.calls[0][0] as Record<string, unknown>;
    expect(startedPayload).toMatchObject({
      source: "channel",
      channel: "wechat",
      conversationId: "channel-session",
      mode: "chat",
    });
    expect(typeof startedPayload.runId).toBe("string");
    // 渠道不写桌面会话 Store，事件不提供消息边界
    expect("inputMessageId" in startedPayload).toBe(false);

    expect(publishLifecycle.publishTurnFinished).toHaveBeenCalledTimes(1);
    const finishedPayload = publishLifecycle.publishTurnFinished.mock.calls[0][0] as Record<string, unknown>;
    expect(finishedPayload).toMatchObject({
      source: "channel",
      channel: "wechat",
      conversationId: "channel-session",
      runId: startedPayload.runId,
      mode: "chat",
      status: "success",
    });
    expect(typeof finishedPayload.durationMs).toBe("number");
  });

  it.each(["feishu", "wechat", "qq", "qqbot"].flatMap(channel => [
    "未绑定私聊", "绑定 Work 私聊", "群聊", "账号未验证", "运行中换账号", "运行中绑定群聊", "历史包含群聊",
  ].map(scenario => ({ channel, scenario }))))("$channel 三层写入资格：$scenario", async ({ channel, scenario }) => {
    const onRunFinished = vi.fn(async () => ({ sticker: null }));
    const runtime = makeAgentRuntime(onRunFinished);
    const boundWork = scenario === "绑定 Work 私聊" || scenario === "历史包含群聊";
    if (boundWork) {
      channelMocks.getSessionRecord.mockResolvedValue({ id: "desktop-work", mode: "work", messages:
        scenario === "历史包含群聊" ? [{ channelSource: { chatType: "group" } }] : [] });
      vi.mocked(runtime.buildOptions).mockResolvedValue({ options: { executionMode: "work", conversationMode: "work" }, latestUserText: "unused" });
    }
    const accountId = "fixture-bot";
    channelMocks.getMemoryAccountId.mockReturnValue(scenario === "账号未验证" ? undefined : accountId);
    if (scenario === "运行中换账号") channelMocks.getMemoryAccountId.mockReturnValueOnce(accountId).mockReturnValue("changed-account");
    if (scenario === "运行中绑定群聊") channelMocks.isGroupBoundConversation.mockReturnValueOnce(false).mockReturnValue(true);
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: runtime });
    const conversationId = boundWork ? "desktop-work" : "channel-session";
    const senderId = "fixture-person";
    await channelMocks.buildAndRunAgent!({
      channel, chatType: scenario === "群聊" ? "group" : "private", accountId, senderId, chatId: senderId,
      text: "我最近在整理摄影集", at: new Date(0),
    }, {
      sessionId: "channel-session", target: { conversationId },
      modelContext: { messages: [], uncertainEffects: [], throughSeq: 0 },
      userTurnId: "user-turn", userEntryId: "channel:user-entry", userRevision: 1,
      assistantTurnId: "assistant-turn", runId: "private-run",
      transcriptSink: { getLastAssistantEntryId: () => "assistant-entry" },
    });
    const eligible = scenario === "未绑定私聊" || scenario === "绑定 Work 私聊";
    const scope = "peer:" + createHash("sha256").update(JSON.stringify([channel, accountId, senderId])).digest("hex");
    const context = onRunFinished.mock.calls[0]?.[2];
    expect(context).toMatchObject({ source: "channel", channel, conversationId,
      userTurnId: "user-turn", assistantEntryId: "assistant-entry",
      privateRelationshipContext: scenario === "未绑定私聊",
    });
    expect(context?.globalVectorMemoryScope).toBe(eligible ? scope : undefined);
    // Work 绑定只增加三层写入资格，不开启私聊陪伴、社交读取或反馈学习。
    if (boundWork) {
      expect(runtime.buildOptions).toHaveBeenCalledWith(expect.objectContaining({
        privateRelationshipContext: false, memoryScope: undefined, speechScope: undefined,
      }));
      expect(context?.memoryScope).toBeUndefined();
      expect(channelMocks.recordAcceptedCompanionFeedback).not.toHaveBeenCalled();
    }
  });

  it("渠道生成图片事件跨轮次去重后交给出站消息，不丢失 Web 已保存的附件", async () => {
    const image = {
      id: "image-1", kind: "image", source: "model", status: "done", byteLength: 8,
      name: "portrait.png", mime: "image/png", filePath: "/data/generated/portrait.png",
    };
    const second = { ...image, id: "image-2", filePath: "/data/generated/second.png" };
    channelMocks.agentEvents = [
      { type: "CUSTOM", name: "cyrene.image_attachments", value: { attachments: [image] } },
      { type: "CUSTOM", name: "cyrene.image_attachments", value: { attachments: [image, second] } },
      { type: "CUSTOM", name: "other.event", value: { attachments: [{ ...image, filePath: "/unrelated.png" }] } },
    ];
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: makeAgentRuntime() });
    const result = await channelMocks.buildAndRunAgent!({
      channel: "wechat", senderId: "user-1", at: new Date(0),
    }, "channel-session");
    expect(result).toMatchObject({ text: "渠道回复", attachments: [image, second] });
  });

  it("渠道超时终态不进入成功收尾", async () => {
    channelMocks.agentEvents = [{ type: "CUSTOM", name: "cyrene.image_attachments", value: { attachments: [{
      id: "partial", kind: "image", source: "model", status: "done", filePath: "/data/partial.png",
    }] } }];
    channelMocks.agentResult = {
      reply: "超时前的部分回复",
      toolResults: [],
      terminal: {
        status: "timeout",
        reason: "timeout",
        externalEffectsMayContinue: true,
      },
    };
    const onRunFinished = vi.fn(async () => ({ sticker: null }));
    const agentRuntime = makeAgentRuntime(onRunFinished);
    const publishLifecycle = makePublishLifecycle();
    createChannelsSubsystem({
      ...makeChannelsDeps(),
      agentRuntime,
      publishLifecycle,
    });

    const buildAndRunAgent = channelMocks.buildAndRunAgent;
    if (!buildAndRunAgent) throw new Error("渠道 Agent 执行函数未注册");
    const result = await buildAndRunAgent({
      channel: "telegram",
      chatType: "direct",
      senderId: "user-1",
      at: new Date("2026-09-02T00:00:00Z"),
    }, "channel-session", []) as { text: string };

    expect(result.text).toBe("超时前的部分回复");
    expect(result).not.toHaveProperty("attachments");
    expect(onRunFinished).not.toHaveBeenCalled();

    // 超时终态仍发布一次结束事件，状态与 agent 终态一致
    expect(publishLifecycle.publishTurnStarted).toHaveBeenCalledTimes(1);
    expect(publishLifecycle.publishTurnFinished).toHaveBeenCalledTimes(1);
    expect(publishLifecycle.publishTurnFinished.mock.calls[0][0]).toMatchObject({
      source: "channel",
      status: "timeout",
      conversationId: "channel-session",
    });
  });

  it.each(["success", "failure", "unknown"] as const)("真实 Harness 已派发文件时不再自动发图，工具结果=%s", async (outcome) => {
    const image = { id: "file-image", kind: "image", source: "model", status: "done", byteLength: 8,
      name: "portrait.png", mime: "image/png", filePath: "/data/portrait.png" } as const;
    // 使用生产事件映射器；真实 Harness adapter 不在 lastResult 聚合工具结果。
    channelMocks.agentHarnessEvents = [
      { type: "tool_start", toolCallId: "send-1", toolName: "channel_send_file",
        args: { filePath: ` ${image.filePath} `, kind: "file" } },
      { type: "tool_end", toolCallId: "send-1", outcome, preview: "发送结果" },
      { type: "image_attachments", messageId: "assistant-1", roundId: "round-2", attachments: [image] },
    ];
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: makeAgentRuntime() });
    const result = await channelMocks.buildAndRunAgent!({ channel: "wechat", senderId: "user-1", at: new Date(0) }, "channel-session");
    expect(channelMocks.agentResult.toolResults).toEqual([]);
    expect(result).not.toHaveProperty("attachments");
  });

  it.each(["other_tool", "other_channel", "custom_claim"])("未在当前渠道真实派发的声明不能吞掉生成图：%s", async (caseName) => {
    const image = { id: "unsent-image", kind: "image", source: "model", status: "done", byteLength: 8,
      name: "portrait.png", mime: "image/png", filePath: "/data/portrait.png" } as const;
    channelMocks.agentHarnessEvents = [{
      type: "tool_start", toolCallId: "unrelated-1", toolName: caseName === "other_tool" ? "read_file" : "channel_send_file",
      args: { filePath: image.filePath, ...(caseName === "other_channel" ? { channel: "feishu" } : {}) },
    }];
    if (caseName === "custom_claim") {
      channelMocks.agentHarnessEvents = [];
      channelMocks.agentEvents = [{ type: "CUSTOM", name: "channel_send_file", value: { filePath: image.filePath, success: true } }];
    }
    channelMocks.agentEvents.push({ type: "CUSTOM", name: "cyrene.image_attachments", value: { attachments: [image] } });
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: makeAgentRuntime() });
    const result = await channelMocks.buildAndRunAgent!({ channel: "wechat", senderId: "user-1", at: new Date(0) }, "channel-session");
    expect(result).toMatchObject({ attachments: [image] });
  });

  it("显式发送已开始但没有完成回执时，不能在成功收尾中隐式重发", async () => {
    const image = { id: "unconfirmed-image", kind: "image", source: "model", status: "done", byteLength: 8,
      name: "portrait.png", mime: "image/png", filePath: "/data/portrait.png" } as const;
    channelMocks.agentHarnessEvents = [
      { type: "image_attachments", messageId: "assistant-1", roundId: "round-1", attachments: [image] },
      { type: "tool_start", toolCallId: "send-unknown", toolName: "channel_send_file", args: { filePath: image.filePath } },
    ];
    channelMocks.agentResult.terminal = { status: "success", reason: "unknown_side_effect", externalEffectsMayContinue: true };
    createChannelsSubsystem({ ...makeChannelsDeps(), agentRuntime: makeAgentRuntime() });
    const result = await channelMocks.buildAndRunAgent!({ channel: "wechat", senderId: "user-1", at: new Date(0) }, "channel-session");
    expect(result).not.toHaveProperty("attachments");
  });

  it("渠道执行失败时不进入成功收尾路径", async () => {
    channelMocks.agentError = new Error("渠道执行失败");
    const onRunFinished = vi.fn(async () => ({ sticker: null }));
    const agentRuntime = makeAgentRuntime(onRunFinished);
    const publishLifecycle = makePublishLifecycle();
    createChannelsSubsystem({
      ...makeChannelsDeps(),
      agentRuntime,
      publishLifecycle,
    });

    const buildAndRunAgent = channelMocks.buildAndRunAgent;
    if (!buildAndRunAgent) throw new Error("渠道 Agent 执行函数未注册");
    await expect(buildAndRunAgent({
      channel: "telegram",
      chatType: "direct",
      senderId: "user-1",
      at: new Date("2026-09-02T00:00:00Z"),
    }, "channel-session", [])).rejects.toThrow("渠道执行失败");

    expect(onRunFinished).not.toHaveBeenCalled();

    // 异常退出也要发布一次 runtime_error 结束事件（finally 路径）
    expect(publishLifecycle.publishTurnStarted).toHaveBeenCalledTimes(1);
    expect(publishLifecycle.publishTurnFinished).toHaveBeenCalledTimes(1);
    expect(publishLifecycle.publishTurnFinished.mock.calls[0][0]).toMatchObject({
      source: "channel",
      status: "runtime_error",
      conversationId: "channel-session",
    });
  });
});
