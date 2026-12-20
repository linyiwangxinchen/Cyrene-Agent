import { closeConversationDatabases, getConversationDatabase } from "../storage/conversation-database-client";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { PluginManager } from "../../plugins/manager";
import { createPluginPromptRegistry } from "../../plugins/prompts";
import type { PluginRuntime } from "../../plugins/context";
import type { ScheduledTask } from "../scheduler/types";
import { createAgentRuntime, type AgentRuntimeDeps } from "./agent-runtime";
import { InitiativeOpportunityStore } from "../proactive/initiative-opportunities";
import { memoryFollowupOpportunities } from "../proactive/memory-initiative";
import type { SocialAtom } from "../social-context/types";
import { resolveChannelMemoryScope } from "../channels/memory-scope";
import { getRelationshipStore } from "../relationship/relationship-log";
import { CyreneAgent } from "./cyrene-agent";
import { ConversationTranscriptStore } from "./conversation-transcript-store";
import { ConversationJournalService } from "./conversation-journal-service";

const mocks = vi.hoisted(() => ({
  onAgentRunFinished: vi.fn(),
  buildAlwaysOnContext: vi.fn(),
  scheduleMemoryWrite: vi.fn(),
}));

// electron 模块 mock：agent-runtime 装配的轨迹 store 根目录指向可控临时目录
const electronMocks = vi.hoisted(() => ({ userDataRoot: "" }));
vi.mock("electron", () => ({ app: { getPath: () => electronMocks.userDataRoot } }));

let tmp = "";
let pluginManager: PluginManager | undefined;

vi.mock("./build-options", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./build-options")>();
  return { ...actual, onAgentRunFinished: mocks.onAgentRunFinished };
});

// 常驻上下文与记忆写入会触达真实磁盘 store，测试中统一替换为可控桩
vi.mock("./index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./index")>();
  return {
    ...actual,
    buildAlwaysOnContext: mocks.buildAlwaysOnContext,
    scheduleMemoryWrite: mocks.scheduleMemoryWrite,
  };
});

function createDeps(
  publishPluginHostEvent: AgentRuntimeDeps["publishPluginHostEvent"],
): AgentRuntimeDeps {
  return {
    waitForPromptSkills: async () => {},
    waitForStartup: vi.fn(async () => {}),
    runtimeStateService: {
      getState: () => ({ status: "idle", expression: 0, updatedAt: 0 }),
    },
    getStickerTextIndex: () => [],
    publishPluginHostEvent,
  } as unknown as AgentRuntimeDeps;
}

describe("AgentRuntime 插件宿主事件", () => {
  beforeEach(() => {
    mocks.onAgentRunFinished.mockReset();
    mocks.onAgentRunFinished.mockResolvedValue({ sticker: null });
  });

  afterEach(async () => {
    await pluginManager?.stop();
    pluginManager = undefined;
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    tmp = "";
    vi.restoreAllMocks();
  });

  it("成功收尾后仅发布轮次元数据且不等待插件监听器", async () => {
    let releaseListener!: () => void;
    const listenerPending = new Promise<void>((resolve) => { releaseListener = resolve; });
    const publishPluginHostEvent = vi.fn(() => listenerPending);
    const runtime = createAgentRuntime(createDeps(publishPluginHostEvent));

    await expect(runtime.onRunFinished(
      { reply: "回复", toolResults: [] },
      "问题",
      {
        source: "desktop",
        mode: "chat",
        conversationId: "conversation-1",
        runId: "run-1",
      },
    )).resolves.toEqual({ sticker: null });

    expect(publishPluginHostEvent).toHaveBeenCalledWith("turn:completed", {
      source: "desktop",
      mode: "chat",
      conversationId: "conversation-1",
      runId: "run-1",
    });
    releaseListener();
  });

  it("渠道来源的成功轮次事件携带 channel 字段", async () => {
    const publishPluginHostEvent = vi.fn(async () => {});
    const runtime = createAgentRuntime(createDeps(publishPluginHostEvent));

    await runtime.onRunFinished(
      { reply: "回复", toolResults: [] },
      "问题",
      {
        source: "channel",
        mode: "chat",
        conversationId: "conversation-channel",
        channel: "wechat",
      },
    );

    expect(publishPluginHostEvent).toHaveBeenCalledWith("turn:completed", {
      source: "channel",
      mode: "chat",
      conversationId: "conversation-channel",
      channel: "wechat",
    });
  });

  it("passes canonical source IDs through the runtime to memory completion", async () => {
    const runtime = createAgentRuntime(createDeps(vi.fn(async () => {})));
    const companionFeedback = { text: "用户原文", userTurnId: "u1", revision: 3 };
    await runtime.onRunFinished({ reply: "reply", toolResults: [] }, "user", {
      source: "desktop", mode: "chat", conversationId: "c1", runId: "r1",
      userTurnId: "u1", assistantEntryId: "a1",
      companionFeedback,
    });
    expect(mocks.onAgentRunFinished).toHaveBeenCalledWith(
      expect.anything(), "user", expect.anything(), undefined, "c1",
      expect.objectContaining({ vectorMemorySource: { userTurnId: "u1", assistantEntryId: "a1" }, companionFeedback }),
    );
  });

  it("透传渠道全局三层写入资格，同时保留 Work 的陪伴隔离", async () => {
    const runtime = createAgentRuntime(createDeps(vi.fn(async () => {})));
    const scope = "peer:" + "a".repeat(64);
    await runtime.onRunFinished({ reply: "已整理", toolResults: [] }, "我的项目", {
      source: "channel", channel: "feishu", mode: "work", conversationId: "bound-work", runId: "r1",
      privateRelationshipContext: false, globalVectorMemoryScope: scope,
      userTurnId: "channel-user", assistantEntryId: "channel-assistant",
    });
    expect(mocks.onAgentRunFinished).toHaveBeenCalledWith(
      expect.anything(), "我的项目", expect.anything(), "feishu", "bound-work",
      expect.objectContaining({
        privateRelationshipContext: false, memoryScope: undefined, globalVectorMemoryScope: scope,
        vectorMemorySource: { userTurnId: "channel-user", assistantEntryId: "channel-assistant" },
      }),
    );
  });

  it.each(["timeout", "cancelled", "runtime_error"] as const)(
    "非成功终态 %s 不发布轮次完成事件",
    async (status) => {
      const publishPluginHostEvent = vi.fn(async () => {});
      const runtime = createAgentRuntime(createDeps(publishPluginHostEvent));

      await runtime.onRunFinished(
        {
          reply: "未成功结束的部分回复",
          toolResults: [],
          terminal: {
            status,
            reason: "未成功结束",
            externalEffectsMayContinue: true,
          },
        },
        "问题",
        { source: "desktop", mode: "chat", conversationId: "conversation-not-completed" },
      );

      expect(publishPluginHostEvent).not.toHaveBeenCalled();
    },
  );

  it("成功收尾后通过真实 PluginManager 和 EventBus 到达插件监听器", async () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "cyrene-turn-event-"));
    const pluginDir = path.join(tmp, "listener");
    const marker = path.join(tmp, "received.json");
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(path.join(pluginDir, "manifest.json"), JSON.stringify({
      apiVersion: 1,
      id: "listener",
      name: "listener",
      version: "1.0.0",
      description: "test listener",
      author: "test",
      entry: "index.cjs",
      defaultEnabled: true,
    }), "utf8");
    writeFileSync(path.join(pluginDir, "index.cjs"), `
      const fs = require("node:fs");
      module.exports = { register(ctx) {
        ctx.events.on("host:turn:completed", (payload) => {
          fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify(payload));
        });
      } };
    `, "utf8");

    const runtime: PluginRuntime = {
      toolRegistry: { register: () => {}, unregister: () => true },
      channelManager: { has: () => false, register: () => {}, unregister: async () => true, startOne: async () => {} },
      registerIpc: () => {},
      unregisterIpc: () => {},
      promptRegistry: createPluginPromptRegistry(),
    };
    pluginManager = new PluginManager({
      scanRoots: [{ path: tmp, source: "builtin" }],
      storageRoot: path.join(tmp, "storage"),
      runtime,
      loadEnabledMap: () => ({}),
      saveEnabledMap: () => {},
    });
    await pluginManager.start();

    const agentRuntime = createAgentRuntime(createDeps(
      (event, payload) => pluginManager!.publishHostEvent(event, payload),
    ));
    await agentRuntime.onRunFinished(
      { reply: "真实回复", toolResults: [] },
      "真实问题",
      {
        source: "desktop",
        mode: "chat",
        conversationId: "conversation-real",
        runId: "run-real",
      },
    );

    await expect.poll(() => existsSync(marker)).toBe(true);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual({
      source: "desktop",
      mode: "chat",
      conversationId: "conversation-real",
      runId: "run-real",
    });
  });

  it("宿主收尾失败时不发布成功完成事件", async () => {
    mocks.onAgentRunFinished.mockRejectedValueOnce(new Error("收尾失败"));
    const publishPluginHostEvent = vi.fn(async () => {});
    const runtime = createAgentRuntime(createDeps(publishPluginHostEvent));

    await expect(runtime.onRunFinished(
      { reply: "不会发布", toolResults: [] },
      "问题",
      { source: "desktop", mode: "chat", conversationId: "conversation-failed" },
    )).rejects.toThrow("收尾失败");
    expect(publishPluginHostEvent).not.toHaveBeenCalled();
  });

  it("插件事件发布失败不改变宿主收尾结果", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const runtime = createAgentRuntime(createDeps(async () => {
      throw new Error("监听器失败");
    }));

    await expect(runtime.onRunFinished(
      { reply: "正常回复", toolResults: [] },
      "问题",
      { source: "desktop", mode: "chat", conversationId: "conversation-listener-failed" },
    )).resolves.toEqual({ sticker: null });
    await expect.poll(() => warn.mock.calls.length).toBe(1);
  });

  it("buildOptions 注入工具完成观察回调并转发给发布入口", async () => {
    const buildOptionsModule = await import("./build-options");
    const spy = vi.spyOn(buildOptionsModule, "buildAgentRunOptions").mockResolvedValue({
      options: { toolSystemContent: "", soulSystemBaseContent: "" },
      latestUserText: "问题",
    });
    try {
      const publishToolFinished = vi.fn();
      const runtime = createAgentRuntime({
        ...createDeps(vi.fn()),
        publishToolFinished,
      });

      const built = await runtime.buildOptions({} as never);
      expect(built.options.onToolFinished).toBeTypeOf("function");
      const event = {
        toolId: "write_file",
        toolCallId: "call-1",
        runId: "run-1",
        status: "success",
        risk: "fs-write",
        durationMs: 5,
      } as const;
      built.options.onToolFinished!(event);
      expect(publishToolFinished).toHaveBeenCalledWith(event);

      // 未配置发布入口时不注入，harness 侧零开销
      const runtimeWithoutPublisher = createAgentRuntime(createDeps(vi.fn()));
      const builtWithoutPublisher = await runtimeWithoutPublisher.buildOptions({} as never);
      expect(builtWithoutPublisher.options.onToolFinished).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });
});

/** 顶层镜像故意留空并配一个默认档案：验证各入口走档案展开而不是顶层三件套。 */
function modelSettingsFixture() {
  return {
    mode: "manual" as const,
    provider: "",
    baseUrl: "",
    model: "",
    apiKey: "",
    multimodal: false,
    perProvider: {},
    modelProfiles: [{
      id: "profile-1",
      provider: "测试厂商",
      baseUrl: "https://profile.example/v1",
      model: "profile-model",
      apiKey: "profile-key",
      explicitTransport: "anthropic",
    }],
  };
}

/** 覆盖装配链路的完整依赖桩：所有外部依赖都是可控的 vi.fn。 */
function createFullDeps(overrides?: Partial<AgentRuntimeDeps>): AgentRuntimeDeps {
  return {
    waitForPromptSkills: async () => {},
    waitForStartup: vi.fn(async () => {}),
    runtimeStateService: {
      getState: () => ({ status: "idle", expression: 0, updatedAt: 0 }),
      smoothFeeling: vi.fn(),
      inferFromText: vi.fn(() => ({ status: "idle" })),
      setStateWithoutNotify: vi.fn(),
    },
    llmClient: { chat: vi.fn() },
    enqueueLLMTask: vi.fn(async (_label: string, task: () => Promise<unknown>) => task()),
    loadModelSettings: () => modelSettingsFixture(),
    loadGeneralSettings: () => ({ skillModeOverrides: { chat: ["skill-a"] } }),
    loadUserProfile: () => ({}),
    toolRegistry: {
      getEnabledTools: vi.fn(() => []),
      getEnabledToolsForMode: vi.fn(() => []),
    },
    skillRegistry: {
      getEnabled: vi.fn(() => []),
      getEnabledForMode: vi.fn(() => []),
      getBody: vi.fn(() => null),
    },
    getStickerTextIndex: () => [],
    broadcastRuntimeStateChanged: vi.fn(),
    citaService: { prepareTurn: vi.fn(async () => "cita-turn") },
    socialContextScheduler: { schedule: vi.fn() },
    chatsStore: { getWorkspaceBinding: vi.fn(() => ({ workspaceRoot: "E:/ws", displayName: "ws", boundAt: 1 })) },
    socialAtomStore: { listActive: vi.fn(() => []) },
    buildPluginPromptContext: vi.fn(async () => "[插件提示词上下文]"),
    publishPluginHostEvent: vi.fn(async () => {}),
    ...overrides,
  } as unknown as AgentRuntimeDeps;
}

function createScheduledTask(input: Partial<ScheduledTask>): ScheduledTask {
  return {
    id: "task-1",
    title: "测试任务",
    prompt: "整理下载目录",
    enabled: true,
    schedule: { type: "daily", time: "09:00" },
    nextFireAt: null,
    toolMode: "disabled",
    allowedToolIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...input,
  } as ScheduledTask;
}

describe("AgentRuntime buildSchedulerOptions", () => {
  beforeEach(() => {
    mocks.buildAlwaysOnContext.mockReset();
    mocks.buildAlwaysOnContext.mockResolvedValue("[常驻上下文]");
  });

  it("默认按 work 模式装配：档案展开模型设置、skill 按模式过滤、提示词分层拼接", async () => {
    const deps = createFullDeps();
    const originalSettings = deps.loadModelSettings();
    const vision = { baseUrl: "https://vision.test/v1", model: "vlm", apiKey: "fixture", contextWindowTokens: 8192 };
    deps.loadModelSettings = () => ({ ...originalSettings, vision });
    const runtime = createAgentRuntime(deps);

    const options = await runtime.buildSchedulerOptions(createScheduledTask({ prompt: "整理下载目录" }));

    // 模型设置来自默认档案（顶层三件套为空也不能让定时任务调不到 LLM）
    expect(options.settings).toMatchObject({
      provider: "测试厂商",
      baseUrl: "https://profile.example/v1",
      model: "profile-model",
      apiKey: "profile-key",
      explicitTransport: "anthropic",
      multimodal: false,
      vision,
    });
    // work 模式：skill 按模式 + 用户覆盖层过滤
    expect(deps.skillRegistry.getEnabledForMode).toHaveBeenCalledWith("work", { chat: ["skill-a"] });
    // 系统提示词包含常驻上下文与插件上下文，分层用 --- 拼接
    const systemMessage = options.messages[0];
    expect(systemMessage.role).toBe("system");
    expect(systemMessage.content).toContain("[常驻上下文]");
    expect(systemMessage.content).toContain("[插件提示词上下文]");
    expect(systemMessage.content).toContain("---");
    expect(deps.buildPluginPromptContext).toHaveBeenCalledWith({
      source: "scheduler",
      mode: "work",
      userText: "整理下载目录",
    });
    // 用户消息原样透传任务 prompt
    expect(options.messages[1]).toEqual({ role: "user", content: "整理下载目录" });
    // 定时任务不因整轮耗时被中断
    expect(options.timeoutMs).toBe(0);
    // 未配置发布入口时不注入工具完成回调
    expect(options.onToolFinished).toBeUndefined();
  });

  it("chat 模式不暴露 skill，插件上下文跟随任务冻结的模式", async () => {
    const deps = createFullDeps();
    const runtime = createAgentRuntime(deps);

    await runtime.buildSchedulerOptions(createScheduledTask({ prompt: "说早安", mode: "chat" }));

    expect(deps.skillRegistry.getEnabledForMode).not.toHaveBeenCalled();
    expect(deps.buildPluginPromptContext).toHaveBeenCalledWith({
      source: "scheduler",
      mode: "chat",
      userText: "说早安",
    });
  });

  it("配置了发布入口时注入工具完成观察回调并转发", async () => {
    const publishToolFinished = vi.fn();
    const deps = createFullDeps({ publishToolFinished });
    const runtime = createAgentRuntime(deps);

    const options = await runtime.buildSchedulerOptions(createScheduledTask({}));
    expect(options.onToolFinished).toBeTypeOf("function");

    const event = {
      toolId: "run_shell",
      toolCallId: "call-9",
      runId: "run-9",
      status: "success",
      risk: "shell",
      durationMs: 12,
    } as const;
    options.onToolFinished!(event);
    expect(publishToolFinished).toHaveBeenCalledWith(event);
  });
});

describe("AgentRuntime buildOptions 依赖装配", () => {
  it("把外部依赖按契约透传给 buildAgentRunOptions", async () => {
    const buildOptionsModule = await import("./build-options");
    let captured: import("./build-options").BuildOptionsDeps | undefined;
    const spy = vi.spyOn(buildOptionsModule, "buildAgentRunOptions").mockImplementation(
      async (_input, deps) => {
        captured = deps;
        return { options: { toolSystemContent: "", soulSystemBaseContent: "" }, latestUserText: "问题" };
      },
    );
    try {
      const deps = createFullDeps();
      const runtime = createAgentRuntime(deps);
      await runtime.buildOptions({} as never);
      expect(captured).toBeDefined();

      // 工具注册表透传
      captured!.toolRegistry.getEnabled();
      expect(deps.toolRegistry.getEnabledTools).toHaveBeenCalled();
      captured!.toolRegistry.getEnabledToolsForMode("work");
      expect(deps.toolRegistry.getEnabledToolsForMode).toHaveBeenCalledWith("work", undefined);

      // cita、工作区绑定、插件提示词上下文透传
      await captured!.prepareCitaTurn({} as never);
      expect(deps.citaService.prepareTurn).toHaveBeenCalledWith({});
      captured!.getWorkspaceBinding("conversation-1");
      expect(deps.chatsStore.getWorkspaceBinding).toHaveBeenCalledWith("conversation-1");
      await captured!.buildPluginPromptContext({ source: "desktop", mode: "chat" } as never);
      expect(deps.buildPluginPromptContext).toHaveBeenCalledWith({ source: "desktop", mode: "chat" });

      // 社会背景：listActive 按会话查询，无活跃原子时返回空块
      const social = await captured!.buildChatSocialContext({ conversationId: "conversation-1", memoryScope: "owner", query: "最近在忙什么" });
      expect(deps.socialAtomStore.listActive).toHaveBeenCalledWith("conversation-1", expect.any(Number), "owner");
      expect(social).toEqual({ contextBlock: "", retrievedAtoms: [] });

      // 图片兜底：纯文本主模型且未配独立视觉模型时明确拒绝而不是给出注定失败的配置
      const caption = await captured!.captionImageForFallback("a.png");
      expect(caption).toMatchObject({ ok: false });
      expect((caption as { error: string }).error).toContain("未配置独立视觉模型");

      const captioner = await import("../chat/image-caption");
      const captionSafe = vi.spyOn(captioner, "captionImageSafe").mockResolvedValue({ ok: true, caption: "一盏灯" });
      try {
        const sessionModel = { provider: "test", baseUrl: "https://session.example.test/v1", model: "bound-vlm",
          apiKey: "fixture", multimodal: true, explicitTransport: "openai" as const, contextWindowTokens: 8192 };
        await runtime.buildOptions({ sessionModelSettings: sessionModel });
        expect(await captured!.captionImageForFallback!("bound.png")).toMatchObject({ ok: true });
        expect(captionSafe).toHaveBeenCalledWith("bound.png", expect.any(String), {
          baseUrl: sessionModel.baseUrl, model: sessionModel.model, apiKey: sessionModel.apiKey, contextWindowTokens: 8192,
        });
      } finally { captionSafe.mockRestore(); }
    } finally {
      spy.mockRestore();
    }
  });
});

it("分别向两个已验证私聊发送各自习惯，并保留公开人设、语种和时区", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-runtime-peer-prompt-"));
  electronMocks.userDataRoot = root;
  const prompts: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const { messages } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    prompts.push(JSON.stringify(messages));
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const answer = { id: "local-wire-fixture", choices: [{ index: 0, delta: { content: "知道了" }, finish_reason: null }] };
    const done = { ...answer, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
    response.end(`data: ${JSON.stringify(answer)}\n\ndata: ${JSON.stringify(done)}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const [peerA, peerB] = ["alice", "bob"].map(senderId => resolveChannelMemoryScope({
      channel: "wechat", accountId: "fixture-active-account", senderId, chatType: "private",
    })!);
    expect(peerA).not.toBe(peerB);
    const store = getRelationshipStore();
    const ownerProfile = {
      nickname: "桃园主人暗号", birthday: "1988-11-08", defaultCity: "主人专用天气城",
      gender: "female", replyLanguage: "ja-JP", timezone: "America/Toronto",
    };
    const publicTaste = "观察星图和维护小灯";
    await store.updatePreferences({
      userLabel: "主人专用关系称呼", sharedGoals: ["主人私下目标"], milestones: ["主人私下纪念日"],
      boundaries: ["主人专用边界"], tasteNotes: [publicTaste], relationshipMode: "partner",
      learnPrivateExpressions: true,
    });
    await store.command({ type: "repair", expectedRevision: store.getControls().revision, note: "主人全局纠正" });
    const conversationId = "wire-fixture-bound-conversation";
    const journal = new ConversationJournalService(new ConversationTranscriptStore(root));
    await store.command({ type: "repair", expectedRevision: store.getControls().revision, note: "主人旧会话纠正", conversationId });
    for (const [speechScope, phrase, correction] of [
      ["owner", "主人宵夜暗号", "纠正：以后别用主人专用结尾"],
      [peerA, "甲的宵夜暗号", "纠正：以后别用甲专用结尾"],
      [peerB, "乙的宵夜暗号", "纠正：以后别用乙专用结尾"],
    ]) {
      for (const [index, text] of [`以后把宵夜叫作“${phrase}”`, correction].entries()) {
        const id = `${speechScope}-${index}`;
        await journal.appendUser(conversationId, { id, turnId: id, revision: 1, text, at: Date.now() });
        await store.recordAcceptedCompanionFeedback({
          conversationId, userEntryId: id, userTurnId: id, userRevision: 1, speechScope,
          channel: speechScope === "owner" ? "desktop" : "wechat", text,
        });
      }
    }
    const runtime = createAgentRuntime(createFullDeps({
      loadUserProfile: () => ownerProfile,
      loadGeneralSettings: () => ({ chatToolsEnabled: false }) as never,
    }));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    for (const scope of [peerA, peerB, undefined]) {
      const text = "今天吃什么宵夜";
      const { options } = await runtime.buildOptions({
        sessionId: conversationId, mode: "chat", executionMode: "chat",
        ...(scope ? { channel: "wechat" as const, memoryScope: scope, speechScope: scope } : {}),
        workspaceBindingSessionId: null,
        privateRelationshipContext: true,
        sessionModelSettings: {
          provider: "ChatGPT", model: "gpt-fixture", baseUrl, apiKey: "local-fixture",
          explicitTransport: "openai", memoryMode: "off", modelRequestMaxRetries: 0,
        },
        currentUser: { turnId: `current-${scope ?? "owner"}`, text, visibleContent: text },
        modelContext: { messages: [{ role: "user", content: text }], uncertainEffects: [], throughSeq: 1 },
      });
      const agent = new CyreneAgent({ threadId: `fixture-${scope ?? "owner"}` });
      await new Promise<void>((resolve, reject) => agent.runWithEvents(options).subscribe({ complete: resolve, error: reject }));
      expect(agent.lastResult?.reply).toBe("知道了");
    }
    expect(prompts).toHaveLength(3);
    const privateItems = [
      ownerProfile.nickname, ownerProfile.birthday, ownerProfile.defaultCity, "性别：女",
      "主人专用关系称呼", "主人私下目标", "主人私下纪念日", "主人专用边界", "主人全局纠正", "主人旧会话纠正",
      "主人宵夜暗号", "主人专用结尾", "伴侣式相处", "内部亲近度 ", "当前用户名",
    ];
    const [a, b, owner] = prompts;
    for (const item of privateItems) {
      expect(a).not.toContain(item);
      expect(b).not.toContain(item);
      expect(owner).toContain(item);
    }
    for (const prompt of prompts) {
      expect(prompt).toContain(publicTaste);
      expect(prompt).toContain("America/Toronto");
      expect(prompt).toContain("日本語");
    }
    expect(a).toContain("甲的宵夜暗号");
    expect(a).toContain("甲专用结尾");
    expect(a).not.toMatch(/乙的宵夜暗号|乙专用结尾/);
    expect(b).toContain("乙的宵夜暗号");
    expect(b).toContain("乙专用结尾");
    expect(b).not.toMatch(/甲的宵夜暗号|甲专用结尾/);
    expect(owner).not.toMatch(/[甲乙]的宵夜暗号|[甲乙]专用结尾/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await closeConversationDatabases();
    electronMocks.userDataRoot = "";
    rmSync(root, { recursive: true, force: true });
  }
});

// The wire fixture only supplies the words. All journalling, source checks,
// persistence and prompt composition here are the production paths.
it.each([
  {channel:undefined,mode:"chat"},
  {channel:"wechat",mode:"chat"},
  {channel:"qq",mode:"work"},
  {channel:"qqbot",mode:"work"},
] as const)("重启后私聊从完整往返接回原话，撤回后立即停止使用 $channel / $mode", async ({channel,mode})=>{
  const root=mkdtempSync(path.join(os.tmpdir(),"cyrene-continuity-wire-"));
  electronMocks.userDataRoot=root;
  const conversationId="private-fixture";
  const scope=channel ? resolveChannelMemoryScope({channel,accountId:"fixture",senderId:"person-a",chatType:"private"})! : "owner";
  const other=channel ? resolveChannelMemoryScope({channel,accountId:"fixture",senderId:"person-b",chatType:"private"})! : undefined;
  const requests:string[]=[];
  const responses=["偏心藏青的那条，我想选它。","你最后选了松绿色。"];
  const server=createServer(async(request,response)=>{
    const chunks:Buffer[]=[];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const {messages}=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push(JSON.stringify(messages));
    response.writeHead(200,{"Content-Type":"text/event-stream"});
    const part={id:"local",choices:[{index:0,delta:{content:responses[requests.length-1] ?? "收到。"},finish_reason:null}]};
    const end={id:"local",choices:[{index:0,delta:{},finish_reason:"stop"}]};
    response.end("data: "+JSON.stringify(part)+"\n\ndata: "+JSON.stringify(end)+"\n\ndata: [DONE]\n\n");
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try {
    const actual=await vi.importActual<typeof import("./build-options")>("./build-options");
    mocks.onAgentRunFinished.mockImplementation((r,t,deps,c,id,context)=>actual.onAgentRunFinished(r,t,{
      ...deps, loadStickerSettings:()=>({}), scheduleMomentsTurn:undefined, observeRuntimeState:async()=>{},
    },c,id,context));
    const model={provider:"ChatGPT",model:"gpt-fixture",baseUrl:"http://127.0.0.1:"+(server.address() as AddressInfo).port+"/v1",
      apiKey:"local-fixture",explicitTransport:"openai",memoryMode:"vector",modelRequestMaxRetries:0,runtimeSync:"off"} as const;
    const boot=()=>createAgentRuntime(createFullDeps({
      loadGeneralSettings:()=>({chatToolsEnabled:false,chatToneReviewEnabled:false}) as never,
      loadModelSettings:()=>({...modelSettingsFixture(),...model,modelProfiles:[]}) as never,
    }));
    let runtime=boot(), journal=new ConversationJournalService(new ConversationTranscriptStore(root));
    const input=(text:string,turnId:string,memoryScope=scope)=>({
      sessionId:conversationId,mode,executionMode:mode,workspaceBindingSessionId:null,sessionModelSettings:model,
      ...(channel ? {channel} : {}),speechScope:memoryScope,memoryScope,privateRelationshipContext:true,
      currentUser:{text,visibleContent:text,turnId},
      // Simulate a compacted-away seed. No old text is in the live window.
      modelContext:{messages:[{role:"user" as const,content:text}],uncertainEffects:[],throughSeq:1},
    });
    await getRelationshipStore().updatePreferences({recordHistory:true,relationshipMode:"partner",conversationContinuity:"conversation"});
    const exchange=async(turnId:string,text:string)=>{
      const runId="run-"+turnId;
      const user=await journal.appendUser(conversationId,{turnId,id:"user:v1:"+turnId,text});
      const feedback={text,userTurnId:turnId,revision:getRelationshipStore().getControls().learningRevision,
        source:{userEntryId:user.id,userRevision:1}};
      const {options,latestUserText}=await runtime.buildOptions(input(text,turnId));
      const sink=journal.createRunSink({conversationId,runId});
      options.transcriptSink=sink;
      const agent=new CyreneAgent({threadId:conversationId});
      await new Promise<void>((resolve,reject)=>agent.runWithEvents(options).subscribe({complete:resolve,error:reject}));
      const assistantEntryId=sink.getLastAssistantEntryId?.();
      expect(assistantEntryId).toBeTruthy();
      expect(agent.lastResult?.reply).toBe(responses[requests.length-1]);
      await runtime.onRunFinished(agent.lastResult!,latestUserText,{
        source:channel ? "channel" : "desktop",conversationId,channel,speechScope:scope,memoryScope:scope,mode,runId,
        privateRelationshipContext:true,userTurnId:turnId,assistantEntryId,...(mode==="chat" ? {companionFeedback:feedback}:{}),
      });
    };
    const first="选条围巾吧，藏青还是松绿色？", answer="我最后选了松绿色的围巾。";
    await exchange("t1",first);
    await exchange("t2",answer);
    await closeConversationDatabases();
    electronMocks.userDataRoot=path.join(root,"empty"); getRelationshipStore();
    electronMocks.userDataRoot=root;
    runtime=boot();
    journal=new ConversationJournalService(new ConversationTranscriptStore(root));
    const query="上次说的围巾，我最后选了什么？";
    const context=async(recipient=scope)=> (await runtime.buildOptions(input(query,"question",recipient))).options;
    const built=await context();
    expect(built.soulRuntimeContext).toContain(answer);
    expect(built.soulSystemBaseContent).not.toContain(answer);
    if(other) expect((await context(other)).soulRuntimeContext).not.toContain(answer);
    const agent=new CyreneAgent({threadId:conversationId});
    await new Promise<void>((resolve,reject)=>agent.runWithEvents(built).subscribe({complete:resolve,error:reject}));
    expect(requests).toHaveLength(3);
    expect(requests[2]).toContain(answer);
    await journal.appendRewind(conversationId,{anchorUserTurnId:"t2",disposition:"keep_user",runId:"regenerate"});
    expect((await context()).soulRuntimeContext).not.toContain(answer);
  } finally {
    mocks.onAgentRunFinished.mockReset().mockResolvedValue({sticker:null});
    server.closeAllConnections();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    await closeConversationDatabases();
    electronMocks.userDataRoot="";
    rmSync(root,{recursive:true,force:true});
  }
},30_000);

it("统一陪伴状态只接收记忆开启的本人私聊，关闭或撤回后不回写", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-review-boundary-"));
  electronMocks.userDataRoot = root;
  try {
    const store = getRelationshipStore();
    await store.updatePreferences({innerLifeEnabled:true,paused:true,recordHistory:false,conversationContinuity:"off"});
    mocks.onAgentRunFinished.mockResolvedValue({sticker:null});
    const { createCompanionStateService } = await import("../companion/companion-state-service");
    const service = createCompanionStateService(root);
    const record = vi.spyOn(service, "recordConversationTurn");
    const runtime = createAgentRuntime(createFullDeps({companionStateService: service, loadGeneralSettings: () => ({chatToolsEnabled:false}) as never}));
    const text="我们聊点别的吧";
    await runtime.onRunFinished({reply:"SYNTHETIC_GROUP_ANSWER",toolResults:[],terminal:{status:"success",externalEffectsMayContinue:false}}, "SYNTHETIC_GROUP_INPUT", {
      source:"channel",channel:"qq",privateRelationshipContext:false,mode:"chat",conversationId:"synthetic-group",runId:"group-turn",userTurnId:"g1",assistantEntryId:"g2"
    });
    expect(record).not.toHaveBeenCalled();
    const build = (memoryMode: "off" | "vector", userText = text) => runtime.buildOptions({
      sessionId:"owner-new-chat",mode:"chat",executionMode:"chat",workspaceBindingSessionId:null,
      privateRelationshipContext:true, memoryScope:"owner",
      sessionModelSettings:{provider:"ChatGPT",model:"gpt-fixture",baseUrl:"http://127.0.0.1:1/v1",apiKey:"local-fixture",explicitTransport:"openai",memoryMode,modelRequestMaxRetries:0},
      currentUser:{turnId:"owner-turn",text:userText,visibleContent:userText},
      modelContext:{messages:[{role:"user",content:userText}],uncertainEffects:[],throughSeq:1}
    });
    const disabled = async (mode: "off" | "vector") => {
      const {options} = await build(mode);
      expect(options.soulRuntimeContext ?? "").not.toContain("[COMPANION_STATE]");
      expect(options.companionStateForRun?.()).toBeUndefined();
    };
    await disabled("vector");
    await store.updatePreferences({paused:false,recordHistory:true,conversationContinuity:"conversation"});
    await disabled("off");
    const {options} = await build("vector");
    expect(options.companionStateForRun?.()).toBe(service);
    expect(options.soulRuntimeContext).toContain("[COMPANION_STATE]");
    expect(options.soulRuntimeContext).not.toContain("SYNTHETIC_GROUP");
    expect((await build("vector", "只返回 JSON")).options.soulRuntimeContext ?? "").not.toContain("[COMPANION_STATE]");
    const finish = (runId:string) => runtime.onRunFinished({reply:"SYNTHETIC_ANSWER",toolResults:[]}, "SYNTHETIC_INPUT", {
      source:"desktop",mode:"chat",memoryScope:"owner",conversationId:"owner-new-chat",runId,userTurnId:"owner-turn",
      companionStateForRun: options.companionStateForRun,
    });
    await finish("private");
    expect(record).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(record.mock.calls)).not.toContain("SYNTHETIC");
    await store.updatePreferences({paused:true});
    await store.updatePreferences({paused:false});
    await finish("stale");
    expect(record).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    await closeConversationDatabases();
    electronMocks.userDataRoot="";
    rmSync(root, {recursive:true,force:true});
  }
});

it("Work 回复成功仍待验收，只有本会话的完整验收回执能关闭已授权的任务", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-companion-delivery-"));
  electronMocks.userDataRoot = root;
  try {
    const { createInMemoryCompanionStateService } = await import("../companion/companion-state-service");
    const { projectConfirmedDelivery } = await import("../companion/companion-run");
    const { createWorkContract } = await import("./harness/work-contract");
    const { createWorkPhaseState } = await import("./harness/work-state-machine");
    const { getHarnessRunStore } = await import("./harness/run-store");
    const service = createInMemoryCompanionStateService();
    const runs = getHarnessRunStore(root);
    const ids = { conversationId: "session", runId: "work-1" };
    const contract = createWorkContract({ ...ids, contractId: "c1", mode: "work", goal: "SYNTHETIC_PRIVATE_GOAL" });
    const phase = { ...createWorkPhaseState(), phase: "reviewing" as const, revision: 4, reason: "delivery_confirmation_pending" };
    await runs.create({ ...ids, workContract: contract, workPhase: phase });
    await runs.markTerminal(ids.runId, "completed");
    await getRelationshipStore().updatePreferences({ innerLifeEnabled: true, recordHistory: true, paused: false, conversationContinuity: "conversation" });
    await service.recordWorkPhase({ runId: ids.runId, phase: phase.phase, revision: phase.revision });
    const runtime = createAgentRuntime(createFullDeps({ companionStateService: service }));
    mocks.onAgentRunFinished.mockResolvedValue({ sticker: null });
    await runtime.onRunFinished({ reply: "已完成", toolResults: [], terminal: { status: "success", externalEffectsMayContinue: false } }, "请处理", {
      ...ids, source: "desktop", mode: "work", memoryScope: "owner", userTurnId: "u1", companionStateForRun: () => service,
    });
    expect((await service.getSnapshot()).attention.unresolvedThreads).toHaveLength(1);
    const receipt = await runs.confirmWorkDelivery({ ...ids, contractId: "c1", expectedRevision: contract.revision });
    await projectConfirmedDelivery(service, { ...receipt, workEvidence: [] });
    await projectConfirmedDelivery(service, { ...receipt, conversationId: "other" });
    expect((await service.getSnapshot()).attention.unresolvedThreads).toHaveLength(1);
    const unrelated = createInMemoryCompanionStateService();
    await projectConfirmedDelivery(unrelated, receipt);
    expect((await unrelated.getSnapshot()).revision).toBe(0);
    await projectConfirmedDelivery(service, receipt);
    const final = await service.getSnapshot();
    expect(final.attention.unresolvedThreads).toHaveLength(0);
    expect(final.desires).toContainEqual(expect.objectContaining({ id: "work:work-1", status: "satisfied" }));
    expect(JSON.stringify(final)).not.toContain("SYNTHETIC_PRIVATE_GOAL");
  } finally {
    await closeConversationDatabases();
    electronMocks.userDataRoot = "";
    rmSync(root, { recursive: true, force: true });
  }
});

describe("AgentRuntime 暂存念头的会话边界", () => {
  let root: string;
  const localThought = "本地私聊留下的念头：刚刚整理好一张书签";
  const privateThought = "只属于私聊甲的跟进事项";
  const otherThought = "只属于私聊乙的跟进事项";
  const pluginThought = "插件分享的阅读发现";

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "cyrene-runtime-thoughts-"));
    electronMocks.userDataRoot = root;
    const now = Date.now();
    const store = new InitiativeOpportunityStore(path.join(root, "initiative-opportunities.json"), () => 0.5);
    const entries = [
      { id: "local", source: "amphoreus", summary: localThought },
      { id: "private", source: "followup", summary: privateThought, conversationId: "private-uuid-a" },
      { id: "other", source: "followup", summary: otherThought, conversationId: "private-uuid-b" },
      { id: "plugin", source: "moment:plugin", summary: pluginThought },
    ];
    store.select({ now, opportunities: entries.map(entry => ({
      ...entry, sourceEventId: entry.id, evidenceVersion: 1, motive: "interesting" as const,
      occurredAt: now, expiresAt: now + 3_600_000, strengthPerHour: 1, replyBurden: "none" as const,
    })), eligible: true });
    for (const entry of entries) expect(store.resolve(entry.id, "hold", { now, resumeOn: "user_message" })).toBe(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    electronMocks.userDataRoot = "";
    await closeConversationDatabases();
    rmSync(root, { recursive: true, force: true });
  });

  async function lifeContext(input: Record<string, unknown>, pluginSharing = false, text = "有没有什么想跟我说的？", atoms: SocialAtom[] = []) {
    const buildOptionsModule = await import("./build-options");
    let captured: import("./build-options").BuildOptionsDeps | undefined;
    vi.spyOn(buildOptionsModule, "buildAgentRunOptions").mockImplementation(async (_input, deps) => {
      captured = deps;
      return { options: { toolSystemContent: "", soulSystemBaseContent: "" }, latestUserText: "最近在忙什么" };
    });
    const runtime = createAgentRuntime(createFullDeps({
      loadGeneralSettings: () => ({ companionPluginSharingEnabled: pluginSharing }) as never,
      loadUserProfile: () => ({ timezone: "Asia/Shanghai" }) as never,
      socialAtomStore: { listActive: () => atoms },
    }));
    await runtime.buildOptions(input as never);
    return captured!.buildXilianLifeContext!(text);
  }

  it("私聊保留本会话念头，排除旧世界模拟、其他私聊和停用的插件内容", async () => {
    const context = await lifeContext({ sessionId: "private-uuid-a", privateRelationshipContext: true });
    expect(context).not.toContain(localThought);
    expect(context).toContain("翁法罗斯 · 主线回忆");
    expect(context).toContain(privateThought);
    expect(context).not.toContain(otherThought);
    expect(context).not.toContain(pluginThought);
  });

  it("绑定到 UUID 的群聊不注入个人生活与暂存念头", async () => {
    expect(await lifeContext({ sessionId: "group-bound-uuid", channel: "wechat", privateRelationshipContext: false })).toBe("");
  });

  it("插件 agent 即使使用私聊 UUID 也不获得个人生活上下文", async () => {
    expect(await lifeContext({ sessionId: "private-uuid-a", promptSource: "plugin-agent" })).toBe("");
  });

  it("启用插件分享后可以在私聊自然提起其保留的发现", async () => {
    expect(await lifeContext({ sessionId: "private-uuid-a" }, true)).toContain(pluginThought);
    expect(await lifeContext({ sessionId: "private-uuid-a" }, true, "我到家了")).not.toContain(pluginThought);
  });

  it("暂存的记忆跟进只在 CTA 来源仍有效时进入本会话提示", async () => {
    const now = Date.now();
    const conversationId = "private-uuid-a";
    const atom: SocialAtom = {
      id: "pending-retraction", conversationId, memoryScope: "owner", type: "open_loop", status: "active",
      content: "周六要去看一场特别的展览", evidenceQuote: "周六要去看一场特别的展览", evidenceTurnId: "held-turn",
      sourceEntryId: "user:v1:held-turn:r1", createdAt: now - (12 * 60 + 1) * 60_000,
    };
    const database = getConversationDatabase(root);
    await database.call("transcript.append", conversationId, { id: atom.sourceEntryId, kind: "user", turnId: atom.evidenceTurnId,
      revision: 1, at: atom.createdAt, payload: { text: atom.evidenceQuote } });
    const store = new InitiativeOpportunityStore(path.join(root, "initiative-opportunities.json"));
    const opportunities = memoryFollowupOpportunities([atom], now, conversationId);
    store.select({ now, opportunities, eligible: true });
    expect(store.resolve(opportunities[0].id, "hold", { now, resumeOn: "user_message" })).toBe(true);

    const read = () => lifeContext({ sessionId: conversationId }, false, "有没有什么想跟我说的？", [atom]);
    expect(await read()).toContain(atom.content);
    await database.call("transcript.append", conversationId, { id: "withdraw-held-turn", kind: "turn_tombstone", at: now,
      payload: { targetUserTurnId: atom.evidenceTurnId, reason: "pending_withdrawn" } });

    expect(store.readThoughts(now).some(thought => thought.sourceEventId === atom.id)).toBe(true);
    expect(await read()).not.toContain(atom.content);
  });
});

describe("AgentRuntime 心情观察器", () => {
  beforeEach(() => {
    mocks.onAgentRunFinished.mockReset();
    mocks.onAgentRunFinished.mockImplementation(async () => ({ sticker: null }));
  });

  async function captureOnRunFinishedDeps() {
    const deps = createFullDeps();
    const runtime = createAgentRuntime(deps);
    await runtime.onRunFinished(
      { reply: "回复", toolResults: [] },
      "问题",
      { source: "desktop", mode: "chat", conversationId: "conversation-observer" },
    );
    const call = mocks.onAgentRunFinished.mock.calls.at(-1);
    return { deps, onRunFinishedDeps: call![2] as import("./build-options").OnRunFinishedDeps };
  }

  it("解析到合法心情时通过低优先级队列平滑注入", async () => {
    const { deps, onRunFinishedDeps } = await captureOnRunFinishedDeps();
    (deps.llmClient.chat as Mock).mockResolvedValue('{"feeling": "开心"}');

    await onRunFinishedDeps.observeRuntimeState({ provider: "p", baseUrl: "u", model: "m", apiKey: "k" }, [], "问题", "回复");

    // 观察器走 enqueueLLMTask 低优先级通道且不记日志
    expect(deps.enqueueLLMTask).toHaveBeenCalledWith("心情观察器", expect.any(Function), { log: false });
    expect(deps.llmClient.chat).toHaveBeenCalledTimes(1);
    // 判定的是昔涟的心情，system 提示词带人格设定，user 带最后一轮回复
    const chatArgs = (deps.llmClient.chat as Mock).mock.calls[0];
    expect(chatArgs[1][0].role).toBe("system");
    expect(chatArgs[1][0].content).toContain("情绪分析器");
    expect(chatArgs[1][1].content).toContain("回复");
    expect(deps.runtimeStateService.smoothFeeling).toHaveBeenCalledWith("开心");
  });

  it("观察器输出非法心情时保持当前心情不变", async () => {
    const { deps, onRunFinishedDeps } = await captureOnRunFinishedDeps();
    (deps.llmClient.chat as Mock).mockResolvedValue("我今天心情不错！");

    await onRunFinishedDeps.observeRuntimeState({ provider: "p", baseUrl: "u", model: "m", apiKey: "k" }, [], "问题", "回复");

    expect(deps.runtimeStateService.smoothFeeling).not.toHaveBeenCalled();
  });

  it("观察器失败只告警，不影响对话主流程", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = createFullDeps({
      enqueueLLMTask: vi.fn(async () => { throw new Error("队列已满"); }),
    });
    const runtime = createAgentRuntime(deps);
    await runtime.onRunFinished(
      { reply: "回复", toolResults: [] },
      "问题",
      { source: "desktop", mode: "chat", conversationId: "conversation-observer-error" },
    );
    const call = mocks.onAgentRunFinished.mock.calls.at(-1);
    const onRunFinishedDeps = call![2] as import("./build-options").OnRunFinishedDeps;

    await expect(onRunFinishedDeps.observeRuntimeState(
      { provider: "p", baseUrl: "u", model: "m", apiKey: "k" }, [], "问题", "回复",
    )).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      "[Cyrene] observe runtime failed; keeping current feeling:",
      expect.any(Error),
    );
  });
});

describe("AgentRuntime 轨迹上下文注入（CTA Phase 1）", () => {
  it("桌面轨迹上下文从真实 store 物化模型消息，忽略渲染端消息", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-runtime-transcript-"));
    electronMocks.userDataRoot = root;
    mocks.buildAlwaysOnContext.mockReset();
    mocks.buildAlwaysOnContext.mockResolvedValue("[常驻上下文]");
    try {
      // 种子：真实轨迹里先落一条权威 user 条目
      const { getConversationTranscriptStore } = await import("./conversation-transcript-store");
      await getConversationTranscriptStore(root).append("conversation-authoritative", {
        id: "seed-user-1",
        kind: "user",
        turnId: "turn-1",
        revision: 1,
        at: 1,
        payload: { text: "权威历史消息" },
      });

      const runtime = createAgentRuntime(createFullDeps());
      const built = await runtime.buildOptions({
        sessionId: "conversation-authoritative",
        currentUser: { turnId: "turn-2", text: "next", visibleContent: "next" },
      } as never);

      // 模型消息来自轨迹物化，渲染端陈旧消息不进入模型上下文
      expect(built.options.cleanMessages).toContainEqual(
        expect.objectContaining({ content: "权威历史消息" }),
      );
      expect(JSON.stringify(built.options.messages)).not.toContain("stale renderer");
    } finally {
      electronMocks.userDataRoot = "";
      await closeConversationDatabases();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
