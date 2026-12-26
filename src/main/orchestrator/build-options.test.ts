import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  buildAgentRunOptions as buildAgentRunOptionsProduction,
  buildChannelSystem,
  onAgentRunFinished,
  type BuildOptionsDeps,
  type OnRunFinishedDeps,
} from "./build-options"
import type { MaterializedTranscript } from "./conversation-transcript-context"
import type { SocialAtom } from "../social-context/types"
import type { ConversationMode } from "../../shared/chat-types"
import { composePromptLayers } from "./prompt-layers"
import { getAdapterForConfig, generateChatWithAiSdk, streamChatWithSdk } from "./vendors"
import { jsonResponse, responseBody, sseResponse, streamEvents } from "./vendors/sdk-stream/model-fixtures"
import type { ChatMessage } from "./vendors/types"
import { ConversationTranscriptCompactor } from "./conversation-transcript-compactor"
import { createTranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error"
import { ConversationTranscriptStore } from "./conversation-transcript-store"
import { ConversationJournalService } from "./conversation-journal-service"
import { closeConversationDatabases } from "../storage/conversation-database-client"
import { includesExternalConversation } from "../chats/conversation-reference"
import { getMemoryModeVersion, setMemoryMode } from "../memory/memory-mode"
import { TASK_EXPRESSION } from "./expression-context-core"
import { buildHarnessPromptLayers } from "./harness/adapter/prompt-builder"
import { callLLM } from "./harness/harness-llm"
import { DEFAULT_HARNESS_CONFIG } from "./harness/types"
import { runChatLoop } from "./chat-loop"
import { createGeneratedImageStore } from "../chats/generated-image-store"
import { createConversationBridgeTools, CONVERSATION_BRIDGE_TOOL_IDS } from "./tools/conversation-bridge-tools"
import { enforceChannelAgentPolicy, resolveChannelAgentPolicy } from "../channels/agent-policy"

vi.mock("../chats/conversation-reference", () => ({ includesExternalConversation: vi.fn(() => false) }))
vi.mock("../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }))

function createBuildDeps(): BuildOptionsDeps {
  return {
    loadModelSettings: () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k" }),
    loadGeneralSettings: () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
    }),
    loadUserProfile: () => ({}),
    buildEnvironmentContext: () => "ENV",
    buildSkillCatalog: () => "",
    buildAutoInjectedSkillContext: () => "",
    skillRegistry: {
      getEnabled: () => [],
      // 三模适配层：测试 mock skill 都不声明 modes，等价于全模式通用。
      getEnabledForMode(this: { getEnabled(): ReadonlyArray<unknown> }, _mode: import("../skills/types").SkillMode) {
        return this.getEnabled()
      },
      getBody: () => null,
    },
    resolveSlashActivation: () => "",
    buildToneInjection: () => "",
    buildAlwaysOnContext: async () => "ALWAYS",
    buildRelationshipContext: async () => "RELATIONSHIP",
    buildSystemPrompt: () => "BASE_SYSTEM",
    buildToolSystemPrompt: () => "TOOL_SYSTEM",
    buildSoulSystemBasePrompt: () => "SOUL_SYSTEM_BASE",
    readStylePrompt: (styleId) => `STYLE_PROMPT:${styleId}`,
    resolveSoulSampling: () => ({}),
    toolRegistry: {
      getEnabled: () => [],
      // 三模适配层：测试 mock 工具都不声明 modes，等价于全模式通用，
      // 因此 getEnabledToolsForMode 直接转发到 getEnabled，单测覆写 getEnabled 即可生效。
      getEnabledToolsForMode(this: { getEnabled(): ReadonlyArray<unknown> }, _mode: ConversationMode) {
        return this.getEnabled()
      },
    },
    normalizeChatMessages: (raw) => raw as never,
    chatRequestTimeoutMs: 1000,
  }
}

// 测试夹具把历史消息物化为 canonical journal 的 modelContext；生产入口不再接受旁路 messages。
async function buildAgentRunOptions(
  input: Record<string, unknown>,
  deps: BuildOptionsDeps,
) {
  const rawMessages = input.messages
  const { messages: _legacyMessages, ...canonicalInput } = input
  const modelContext = !canonicalInput.currentUser && Array.isArray(rawMessages)
    ? {
      messages: rawMessages,
      uncertainEffects: [],
      throughSeq: 0,
    } as MaterializedTranscript
    : undefined
  return buildAgentRunOptionsProduction({
    ...canonicalInput,
    ...(modelContext ? { modelContext } : {}),
  } as never, deps)
}

describe("build-options", () => {
  it("keeps personal threads out of the cache, memory-off requests, retry, public and plugin contexts", async () => {
    const deps = createBuildDeps();
    const id = "chat-a", text = "你还好奇吗？";
    const input = {mode:"chat",executionMode:"chat",sessionId:id,currentUser:{turnId:"check",text},
      modelContext:{ messages:[{role:"user",content:text}], uncertainEffects:[], throughSeq:1 }};
    const quote = "我给你准备了个青柠味的惊喜。";
    const reader = vi.fn(async () => ({enabled:true,storyRecall:true,spontaneous:true,tastes:[],habits:true,
      turns:[{id:"sample", conversation:id,at:Date.now()-3600000,user:quote,assistant:"有点好奇了！"}]}));
    deps.getContinuity = reader;
    const allowed = (await buildAgentRunOptions(input,deps)).options;
    expect(reader).toHaveBeenCalledWith(expect.objectContaining({memory:true,scope:"owner",channel:"desktop",conversationId:id}));
    expect(allowed.soulRuntimeContext).toContain(quote);
    expect(allowed.soulSystemBaseContent).not.toContain(quote);
    for(const patch of [{skipCurrentUserMood:true},{skipLearnedCompanionStyle:true},{privateRelationshipContext:false},{promptSource:"plugin-agent"},
      {executionMode:"work",mode:"work"}]){
      expect((await buildAgentRunOptions({...input,...patch},deps)).options.soulRuntimeContext).not.toContain(quote);
    }
    expect(reader).toHaveBeenCalledTimes(1);
    const settings=deps.loadModelSettings();
    deps.loadModelSettings = () => ({...settings,memoryMode:"off"});
    expect((await buildAgentRunOptions(input,deps)).options.soulRuntimeContext).not.toContain(quote);
    const story="从哀丽秘榭出发时带的行李里有什么？";
    const lore = {...input,currentUser:{turnId:"story",text:story},modelContext:{...input.modelContext,messages:[{role:"user",content:story}]}};
    const historical=(await buildAgentRunOptions(lore,deps)).options;
    expect(historical.soulRuntimeContext).toContain("羽毛笔");
    expect(historical.soulSystemBaseContent).toBe(allowed.soulSystemBaseContent);
    deps.getContinuity = async () => ({...await reader(),storyRecall:false});
    expect((await buildAgentRunOptions(lore,deps)).options.soulRuntimeContext).not.toContain("羽毛笔");
  });
  it.each(["wechat", "qq", "qqbot"].flatMap(channel => [true, false].map(enabled => ({ channel, enabled }))))
    ("honours the tone switch for private $channel even with Work tools: $enabled", async ({ channel, enabled }) => {
    const deps = createBuildDeps();
    deps.loadGeneralSettings = () => ({ chatToneReviewEnabled: enabled });
    const input = { sessionId: "mobile-private", channel, memoryScope: "peer:wechat_fixture123",
      executionMode: "work", currentUser: { turnId: "turn-a", text: "哎？" },
      modelContext: { messages: [{ role: "user", content: "哎？" }], uncertainEffects: [], throughSeq: 1 } };
    const { options } = await buildAgentRunOptions(input, deps);
    expect(options.executionMode).toBe("work");
    expect(options.privateChannelChat).toBe(true);
    expect(options.chatToneReviewEnabled).toBe(enabled);
    const group = (await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, deps)).options;
    expect(group.privateChannelChat).toBe(false);
    expect(group.chatToneReviewEnabled).toBe(false);
  });
  it("injects current proactive facts into private chat and excludes groups and plugin prompts", async () => {
    const deps = createBuildDeps();
    deps.buildProactiveContext = vi.fn(() => "PROACTIVE_RUNTIME_FACTS");
    const input = { mode: "chat", executionMode: "chat", sessionId: "chat-a", channel: "wechat", memoryScope: "peer:wechat_proactive123",
      currentUser: { turnId: "proactive-check", text: "哎？" }, privateRelationshipContext: true,
      modelContext: { messages: [{ role: "user", content: "哎？" }], uncertainEffects: [], throughSeq: 1 } };
    const result = await buildAgentRunOptions(input, deps);
    expect(result.options.soulRuntimeContext).toContain("PROACTIVE_RUNTIME_FACTS");
    expect(deps.buildProactiveContext).toHaveBeenCalledWith({ conversationId: "chat-a", channel: "wechat", recipientScope: "peer:wechat_proactive123" });
    for (const patch of [{ privateRelationshipContext: false }, { promptSource: "plugin-agent" }]) {
      expect((await buildAgentRunOptions({ ...input, ...patch }, deps)).options.soulRuntimeContext).not.toContain("PROACTIVE_RUNTIME_FACTS");
    }
  });
  it.each([
    { mode: "chat", enabled: true, expected: true },
    { mode: "chat", enabled: false, expected: false },
    { mode: "work", enabled: true, expected: false },
    { mode: "learn", enabled: true, expected: false },
    { mode: "code", enabled: true, expected: false },
  ])("freezes the tone review preference only for Chat: $mode/$enabled", async ({ mode, enabled, expected }) => {
    const deps = createBuildDeps();
    deps.loadGeneralSettings = () => ({ chatToneReviewEnabled: enabled });
    const result = await buildAgentRunOptions({ mode, executionMode: mode === "chat" ? "chat" : "work",
      messages: [{ role: "user", content: "你好" }] }, deps);
    expect(result.options.chatToneReviewEnabled).toBe(expected);
  });

  it("uses explicitly shared dimensions independently and keeps peer writes scoped", async () => {
    const deps = createBuildDeps();
    const scope = "peer:wechat-linked";
    deps.loadGeneralSettings = () => ({ chatSocialContextEnabled: true });
    deps.loadUserProfile = () => ({ nickname: "私密昵称", defaultCity: "仅事实城市" });
    deps.buildEnvironmentContext = () => "ENV";
    deps.buildRelationshipContext = vi.fn(async () => "REL");
    deps.buildChatSocialContext = vi.fn(async () => ({ contextBlock: "SHARED_FACT", retrievedAtoms: [] }));
    const shared = { revision: 1, sourceScope: scope, scopes: {
      facts: [scope, "owner"], relationship: [scope], addressing: [scope], expression: [scope, "owner"],
    } };
    deps.resolveIdentitySharing = vi.fn(() => shared);
    deps.isIdentitySharingCurrent = () => true;
    const input = { executionMode: "chat", mode: "chat", channel: "wechat", memoryScope: scope, sessionId: "linked",
      currentUser: { turnId: "u", text: "你记得吗" }, modelContext: { messages: [{ role: "user", content: "你记得吗" }], uncertainEffects: [], throughSeq: 0 } };
    const result = await buildAgentRunOptions(input, deps);
    expect(result.options.memoryScope).toBe(scope);
    expect(deps.buildChatSocialContext).toHaveBeenCalledWith(expect.objectContaining({ memoryScope: scope, readScopes: [scope, "owner"] }));
    expect(vi.mocked(deps.buildRelationshipContext).mock.calls[0][8]).toEqual(shared.scopes);
    expect(result.options.soulRuntimeContext).toContain("仅事实城市");
    expect(result.options.soulRuntimeContext).not.toContain("私密昵称");
    expect(result.options.soulSystemBaseContent).toContain("【昔涟原作语感参考】");
    deps.isIdentitySharingCurrent = () => false;
    await expect(buildAgentRunOptions(input, deps)).rejects.toThrow("IDENTITY_SHARING_CHANGED");
    deps.isIdentitySharingCurrent = () => true;
    await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, deps);
    expect(deps.resolveIdentitySharing).toHaveBeenCalledTimes(2);
  });

  it("keeps original voice references stable across private turns without changing output data", async () => {
    const deps = createBuildDeps();
    const run = (text: string) => buildAgentRunOptions({ mode: "chat", executionMode: "chat", sessionId: "voice",
      currentUser: { turnId: "u", text }, modelContext: { messages: [{ role: "user", content: text }], uncertainEffects: [], throughSeq: 0 } }, deps);
    const first = await run("去掉它");
    const second = await run('只输出 JSON {"ok":true}');
    expect(first.options.soulSystemBaseContent).toBe(second.options.soulSystemBaseContent);
    expect(second.options.messages.at(-1)?.content).toContain('只输出 JSON {"ok":true}');
  });

  it("keeps an own-scope-only fallback usable when stored identity consent is unreadable", async () => {
    const deps = createBuildDeps();
    deps.resolveIdentitySharing = sourceScope => ({ revision: -1, sourceScope,
      scopes: { facts: [sourceScope], relationship: [sourceScope], addressing: [sourceScope], expression: [sourceScope] } });
    deps.isIdentitySharingCurrent = () => false;
    const result = await buildAgentRunOptions({ mode: "chat", executionMode: "chat", sessionId: "fallback", channel: "wechat", memoryScope: "peer:fallback123",
      currentUser: { turnId: "u", text: "嗨" }, modelContext: { messages: [{ role: "user", content: "嗨" }], uncertainEffects: [], throughSeq: 0 } }, deps);
    expect(result.options.soulRuntimeContext).not.toContain("【本人明确关联的资料】");
    expect(result.options.memoryScope).toBe("peer:fallback123");
  });
  it.each(["work", "code"] as const)("%s 在工具循环和最终回复共用的稳定前缀加入昔涟表达，不改任务数据或采样", async mode => {
    const deps = createBuildDeps();
    deps.buildModePrompt = vi.fn(() => "MODE_PERSONA");
    deps.resolveSoulSampling = vi.fn(() => ({ temperature: 0.95 }));
    deps.buildRelationshipContext = vi.fn(async () => "RELATIONSHIP");
    const messages: ChatMessage[] = [
      { role: "user", content: '只输出 JSON，路径是 C:\\project\\a.ts，字段为 {"ok":false}。' },
    ];
    const before = JSON.stringify(messages);
    for (const styleId of ["native", "sweet"] as const) {
      const { options } = await buildAgentRunOptions({ mode, executionMode: "work", styleId, messages }, deps);
      // 生产 bridge 在提交 Harness 时附上会话模式。
      const layers = buildHarnessPromptLayers({ ...options, conversationMode: mode });
      expect(layers.stablePrefix.split(TASK_EXPRESSION)).toHaveLength(2);
      expect(layers.usageParts?.personaContent).toContain(TASK_EXPRESSION);
      expect(layers.usageParts?.toolLayerContent).not.toContain(TASK_EXPRESSION);
      expect(options.soulRuntimeContext).not.toContain(TASK_EXPRESSION);
      expect(options.soulRuntimeContext).not.toContain("【这段对话】");
      expect(options.soulRuntimeContext).not.toContain("STYLE_PROMPT:");
      expect(options.soulSampling).toBeUndefined();
      expect(options.settings).toMatchObject({ provider: "test", model: "m", apiKey: "k" });
      expect(options.cleanMessages).toEqual(messages);
      expect(options.messages.at(-1)?.content).toContain(messages[0].content);
      expect(options.toolSystemContent).toBe("TOOL_SYSTEM");
      expect(options.executionMode).toBe("work");
      expect(layers.mode).toBe(mode);
      // 同一层进入最终模型请求；工具循环/恢复不另造会丢失身份的回复入口。
      const request = composePromptLayers(layers, options.messages);
      expect(request.messages[0]).toMatchObject({ role: "system" });
      expect(request.messages[0].content).toContain(TASK_EXPRESSION);
    }
    expect(JSON.stringify(messages)).toBe(before);
    expect(deps.resolveSoulSampling).not.toHaveBeenCalled();
    expect(deps.buildModePrompt).toHaveBeenCalledWith(mode);
  });

  it.each(["chat", "learn"] as const)("%s 保留原有表达链路，不叠加任务表达层", async mode => {
    const { options } = await buildAgentRunOptions({ mode, messages: [{ role: "user", content: "你好" }] }, createBuildDeps());
    expect(options.soulSystemBaseContent).not.toContain(TASK_EXPRESSION);
  });

  it.each(["wechat", "qq"] as const)("%s 私聊借用 Work 工具执行时保留聊天表达", async channel => {
    const currentUser = { turnId: "task-voice", text: "查一下天气" };
    const { options } = await buildAgentRunOptions({
      mode: "work", executionMode: "work", channel, memoryScope: `peer:${channel}-12345678`,
      sessionId: "channel-task-voice", privateRelationshipContext: true, currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 },
    }, createBuildDeps());
    expect(options.soulSystemBaseContent).toContain("【私聊怎么说】");
    expect(options.soulSystemBaseContent).not.toContain(TASK_EXPRESSION);
  });

  it("cancels only the waiting chat while its plugin context is starting", async () => {
    const deps = createBuildDeps()
    let release!: (context: string) => void
    const startup = new Promise<string>(resolve => { release = resolve })
    deps.buildPluginPromptContext = vi.fn(() => startup)
    const controller = new AbortController()
    const input = { mode: "chat" as const, messages: [{ role: "user" as const, content: "hello" }] }
    const cancelled = buildAgentRunOptions({ ...input, signal: controller.signal }, deps)
    const expectCancellation = expect(cancelled).rejects.toThrow("cancelled while waiting")
    await vi.waitFor(() => expect(deps.buildPluginPromptContext).toHaveBeenCalledOnce())
    const next = buildAgentRunOptions(input, deps)
    controller.abort(new Error("cancelled while waiting"))
    await expectCancellation
    release("READY_CONTEXT")
    expect((await next).options.soulRuntimeContext).toContain("READY_CONTEXT")
  })

  it("渠道与桌面共用请求前的就绪检查，按旧渠道执行模式解析依赖", async () => {
    const deps = createBuildDeps()
    let release!: () => void
    deps.waitForStartup = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
    const settings = vi.spyOn(deps, "loadModelSettings")
    const run = buildAgentRunOptions({ channel: "wechat", executionMode: "soul-only", messages: [{ role: "user", content: "hi" }] }, deps)
    expect(deps.waitForStartup).toHaveBeenCalledWith("chat", undefined)
    expect(settings).not.toHaveBeenCalled()
    release()
    await run
    expect(settings).toHaveBeenCalled()
  })
  it("loads a chat slash command before composing its prompt but skips the wait for plain text", async () => {
    const deps = createBuildDeps()
    let ready = false
    deps.waitForPromptSkills = vi.fn(async () => { ready = true })
    deps.resolveSlashActivation = () => ready ? "SKILL_BODY" : ""
    const run = (content: string) => buildAgentRunOptions({ mode: "chat", messages: [{ role: "user", content }] }, deps)
    await run("hello")
    expect(deps.waitForPromptSkills).not.toHaveBeenCalled()
    expect((await run("/demo")).options.soulRuntimeContext).toContain("SKILL_BODY")
  })

  it("waits for the plan skill in a resumed chat without skill tools", async () => {
    const { enterPlanDiscussing, exitPlanMode } = await import("./plan-mode")
    const id = "startup-plan"
    enterPlanDiscussing(id)
    try {
      const deps = createBuildDeps()
      deps.waitForPromptSkills = async () => { deps.skillRegistry.getBody = () => "PLAN_BODY" }
      const { options } = await buildAgentRunOptions({ mode: "chat", sessionId: id, messages: [{ role: "user", content: "继续" }] }, deps)
      expect(options.planSkillContext).toContain("PLAN_BODY")
    } finally { exitPlanMode(id) }
  })

  it("文件命令先于 Skill 斜杠激活展开：工作区命令 > 用户命令，命中后同名 Skill 不再激活", async () => {
    const { expandLatestUserCommand } = await import("../skills/file-commands")
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-command-build-"))
    try {
      const userDir = path.join(root, "commands")
      const workspace = path.join(root, "ws")
      fs.mkdirSync(userDir, { recursive: true })
      fs.mkdirSync(path.join(workspace, ".cyrene", "commands"), { recursive: true })
      fs.writeFileSync(path.join(userDir, "review.md"), "USER_REVIEW $ARGUMENTS")
      fs.writeFileSync(path.join(workspace, ".cyrene", "commands", "review.md"), "WORKSPACE_REVIEW $1")
      const deps = createBuildDeps()
      deps.getWorkspaceBinding = () => ({ workspaceRoot: workspace, displayName: "ws", boundAt: 1 })
      deps.expandFileCommand = (messages, mode, workspaceRoot) =>
        expandLatestUserCommand(messages, { userDir, workspaceRoot }, mode)
      const seenBySkillActivation: string[] = []
      deps.resolveSlashActivation = (messages) => {
        seenBySkillActivation.push(String(messages.filter((m) => m.role === "user").at(-1)?.content ?? ""))
        return ""
      }

      const result = await buildAgentRunOptions({
        sessionId: "ws-session", mode: "work", executionMode: "work",
        messages: [{ role: "user", content: "/review a.ts" }],
      }, deps)
      expect(seenBySkillActivation.at(-1)).toBe("WORKSPACE_REVIEW a.ts")
      expect(JSON.stringify(result.options.messages)).toContain("WORKSPACE_REVIEW a.ts")
      expect(JSON.stringify(result.options.messages)).not.toContain("/review a.ts")

      deps.getWorkspaceBinding = () => undefined
      await buildAgentRunOptions({
        sessionId: "plain", mode: "work", executionMode: "work",
        messages: [{ role: "user", content: "/review a.ts" }],
      }, deps)
      expect(seenBySkillActivation.at(-1)).toBe("USER_REVIEW a.ts")

      // 没有同名命令时原样交给 Skill 斜杠激活
      await buildAgentRunOptions({
        sessionId: "plain", mode: "work", executionMode: "work",
        messages: [{ role: "user", content: "/cyrene-plan-mode 开始" }],
      }, deps)
      expect(seenBySkillActivation.at(-1)).toBe("/cyrene-plan-mode 开始")
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it("把工作区做事经验交给当前请求，群聊不读取经验", async () => {
    const deps = createBuildDeps();
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-method-prompt-"));
    try {
      deps.getWorkspaceBinding = () => ({ workspaceRoot: workspace, displayName: "资料", boundAt: 1 });
      deps.toolRegistry.getEnabled = () => [{ id: "Read", enabled: true, name: "Read", description: "读文件" }];
      const prepareTaskMethodRun = vi.fn(() => ({
        prompt: "按实际文件核对",
        observe: vi.fn(), discard: vi.fn(), observations: () => [],
        task: "read-document" as const, workspaceKey: "test",
      }));
      const input = {
        sessionId: "workspace", mode: "work", executionMode: "work",
        messages: [{ role: "user", content: "读一下 notes.md" }], prepareTaskMethodRun,
      };
      const foreground = await buildAgentRunOptions(input, deps);
      expect(prepareTaskMethodRun).toHaveBeenCalledExactlyOnceWith(workspace, new Set(["Read"]));
      expect(foreground.options.soulRuntimeContext).toContain("按实际文件核对");
      expect(foreground.options.toolSystemContent).not.toContain("按实际文件核对");
      expect(JSON.stringify(foreground.options.messages)).not.toContain("按实际文件核对");
      const shared = await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, deps);
      expect(shared.options.soulRuntimeContext).not.toContain("按实际文件核对");
      expect(prepareTaskMethodRun).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("私聊专属工具只在私聊运行暴露，群聊与插件运行移除", async () => {
    const deps = createBuildDeps();
    deps.toolRegistry.getEnabled = () => [
      { id: "memory_recall", enabled: true, name: "想想记得什么", description: "记忆", chatBuiltin: true, privateContextOnly: true },
      { id: "Read", enabled: true, name: "Read", description: "读文件" },
    ];
    for (const mode of ["chat", "work"] as const) {
      const input = { sessionId: "memory", mode, executionMode: mode, messages: [{ role: "user", content: "你记得我吗" }] };
      const ids = (result: Awaited<ReturnType<typeof buildAgentRunOptions>>) => ({
        capability: [...(result.options.capabilities as { toolIds: ReadonlySet<string> }).toolIds],
        tools: (result.options.tools as Array<{ id: string }>).map((tool) => tool.id),
      });
      expect(ids(await buildAgentRunOptions(input, deps)).capability).toContain("memory_recall");
      for (const shared of [{ privateRelationshipContext: false }, { promptSource: "plugin-agent" }]) {
        const result = ids(await buildAgentRunOptions({ ...input, ...shared }, deps));
        expect(result.capability).not.toContain("memory_recall");
        expect(result.tools).not.toContain("memory_recall");
        if (mode === "work") expect(result.tools).toContain("Read");
      }
    }
  });

  it("only offers old-chat tools and instructions in foreground owner Chat with current memory access", async () => {
    const deps = createBuildDeps();
    const ids = ["search_chat_history", "read_chat_history"];
    deps.toolRegistry.getEnabled = () => ids.map(id => ({ id, enabled: true, name: id, chatBuiltin: true, privateContextOnly: true }));
    deps.buildToolSystemPrompt = (_mode, tools) => tools.map(tool => (tool as { id: string }).id).join(" ");
    const currentUser = { turnId: "turn", text: "上次聊到哪里了？", visibleContent: "上次聊到哪里了？" };
    const input = { mode: "chat", executionMode: "chat", sessionId: "private", currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 } };
    const build = async (overrides = {}) => (await buildAgentRunOptions({ ...input, ...overrides }, deps)).options;
    const assertUnavailable = (options: Awaited<ReturnType<typeof build>>) => {
      for (const id of ids) {
        expect(options.capabilities?.toolIds.has(id)).toBe(false);
        expect(options.soulRuntimeContext).not.toContain(id);
        expect(options.toolSystemContent).not.toContain(id);
      }
    };
    try {
      for (const mode of ["vector", "summary", "wiki"] as const) {
        setMemoryMode(mode);
        deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", memoryMode: mode });
        const options = await build();
        expect([...options.capabilities!.toolIds]).toEqual(ids);
        expect(options.soulRuntimeContext).toContain("先用 search_chat_history");
      }
      for (const excluded of [
        { mode: "work", executionMode: "work" }, { channel: "qq", memoryScope: "peer:test-peer" },
        { promptSource: "plugin-agent" }, { privateRelationshipContext: false }, { skipCurrentUserMood: true },
      ]) assertUnavailable(await build(excluded));
      vi.mocked(includesExternalConversation).mockReturnValueOnce(true);
      assertUnavailable(await build());

      deps.buildMemoryCompatibilityContext = async () => { setMemoryMode("off"); return ""; };
      assertUnavailable(await build());
      assertUnavailable(await build());
    } finally {
      setMemoryMode("vector");
    }
  });

  it.each(["chat", "work", "learn", "code"] as const)("%s opens scoped bridge tools and their rules without changing persona or exposing them to plugins/groups", async mode => {
    const deps = createBuildDeps();
    deps.toolRegistry.getEnabled = () => createConversationBridgeTools();
    const input = { sessionId: "bridge-chat", mode, executionMode: mode === "chat" ? "chat" : "work",
      messages: [{ role: "user", content: "看看发布任务进展" }] };
    const options = (await buildAgentRunOptions(input, deps)).options;
    expect([...options.capabilities!.toolIds]).toEqual(CONVERSATION_BRIDGE_TOOL_IDS);
    expect(options.soulRuntimeContext).toContain("【跨会话协作】");
    expect(options.soulRuntimeContext).toContain("仍是同一位昔涟");
    expect(options.deferredToolIds ?? []).toEqual([]);
    for (const blocked of [{ privateRelationshipContext: false }, { promptSource: "plugin-agent" }]) {
      const isolated = (await buildAgentRunOptions({ ...input, ...blocked }, deps)).options;
      expect([...isolated.capabilities!.toolIds]).toEqual([]);
      expect(isolated.soulRuntimeContext).not.toContain("【跨会话协作】");
    }
  });

  it("keeps verified private WeChat bridge capabilities, honours explicit Chat disable and channel sandbox policy", async () => {
    const deps = createBuildDeps();
    deps.toolRegistry.getEnabled = () => createConversationBridgeTools();
    const currentUser = { turnId: "bridge-turn", text: "我的发布任务现在怎么样了" };
    const input = { sessionId: "bridge-wechat", mode: "work", executionMode: "work", channel: "wechat",
      memoryScope: "peer:wechat-fixture123", privateRelationshipContext: true, currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 } };
    const options = (await buildAgentRunOptions(input, deps)).options;
    expect([...options.capabilities!.toolIds]).toEqual(CONVERSATION_BRIDGE_TOOL_IDS);
    expect(options.soulSystemBaseContent).toContain("【私聊怎么说】");
    enforceChannelAgentPolicy(options, resolveChannelAgentPolicy("off", { channel: "wechat", chatType: "private" }));
    expect(options.tools).toEqual([]);
    expect([...options.capabilities!.toolIds]).toEqual([]);
    deps.loadGeneralSettings = () => ({ chatToolsEnabled: false, toolModeOverrides: {
      send_conversation_message: { chat: false }, watch_conversation: { chat: false },
    } });
    const chat = (await buildAgentRunOptions({ ...input, mode: "chat", executionMode: "chat" }, deps)).options;
    expect(chat.capabilities!.toolIds.has("read_conversation_status")).toBe(true);
    expect(chat.capabilities!.toolIds.has("send_conversation_message")).toBe(false);
    expect(chat.capabilities!.toolIds.has("watch_conversation")).toBe(false);
    expect(chat.soulRuntimeContext).toContain("本轮没有发送/订阅工具时说明当前不可用");
  });

  it("当轮纠正以独立请求上下文交给模型，不混入用户消息或历史", async () => {
    const currentUser = { turnId: "u1", text: "先听我说", visibleContent: "先听我说" };
    const input = {
      sessionId: "private", mode: "chat", executionMode: "chat", currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 },
      companionReply: { mode: "listen", correction: "这次用名字称呼我" },
    };
    const result = await buildAgentRunOptions(input, createBuildDeps());
    expect(result.options.companionReplyContext).toContain("省去建议、分析和追问");
    expect(result.options.companionReplyContext).toContain("这次用名字称呼我");
    expect(result.options.soulSystemBaseContent).toContain("为本轮选了回应方式，就照这个心意来");
    expect(result.options.soulRuntimeContext).not.toContain("这次用名字称呼我");
    expect(JSON.stringify(result.options.messages)).not.toContain("这次用名字称呼我");
    expect(result.latestUserText).toBe("先听我说");

    const shared = await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, createBuildDeps());
    expect(shared.options.companionReplyContext).toBeUndefined();
    expect(shared.options.soulSystemBaseContent).not.toContain("【私聊怎么说】");
  });

  it("给微信用户的当轮消息加入口语回复约束，并保留具体生活记录供相关话题使用", async () => {
    const deps = createBuildDeps();
    deps.buildXilianLifeContext = () => "【昔涟虚拟生活快照】\n地点：星炉台\n正在做：维护一盏小灯";
    const currentUser = { turnId: "u1", text: "今天开了三个会，累死了", visibleContent: "今天开了三个会，累死了" };
    const result = await buildAgentRunOptions({
      sessionId: "wechat-private", channel: "wechat", memoryScope: "peer:wechat-123", executionMode: "chat", privateRelationshipContext: true, currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 },
    }, deps);
    expect(result.options.soulSystemBaseContent).toContain("【渠道回复方式】");
    expect(result.options.soulSystemBaseContent).toContain("连续发来的补充和改口");
    expect(result.options.soulSystemBaseContent).toContain("某条记录确实能回应眼前这句话时，才挑有依据的细节说");
    expect(result.options.soulRuntimeContext).toContain("维护一盏小灯");
    expect(result.options.soulRuntimeContext).toContain("以昔涟的身份在微信私聊回应");
    expect(result.latestUserText).toBe(currentUser.text);
  });

  it.each([
    { selected: "help", text: "今天先听我说。", expected: "省去建议、分析和追问", replaced: "帮对方处理眼前实际需要的事" },
    { selected: "listen", text: "现在直接给我一个建议。", expected: "帮对方处理眼前实际需要的事", replaced: "先听对方说。" },
    { selected: "reflect", text: "现在聊点轻松的。", expected: "让交流轻松些", replaced: "陪对方一起想清楚" },
  ])("本轮原话改变需求时覆盖已选方式 $selected，下一轮不沿用", async ({ selected, text, expected, replaced }) => {
    const deps = createBuildDeps();
    const history: ChatMessage[] = [
      { role: "user", content: "刚才想聊聊今天的事" },
      { role: "assistant", content: "嗯，人家听着呢♪" },
    ];
    const input = {
      sessionId: "private", mode: "chat", executionMode: "chat",
      currentUser: { turnId: "turn-now", text, visibleContent: text },
      modelContext: { messages: [...history, { role: "user", content: text }], uncertainEffects: [], throughSeq: 3 },
    };
    const { options } = await buildAgentRunOptions({ ...input, companionReply: { mode: selected } }, deps);
    expect(options.companionReplyContext).toContain(expected);
    expect(options.companionReplyContext).not.toContain(replaced);
    expect(options.companionReplyContext).toContain("恋人间的亲昵、撒娇、调情和俏皮仍可自然出现");
    expect(options.soulRuntimeContext).toMatch(/当前原话明确改变了需求时，以原话为准/u);
    expect(options.messages.at(-1)?.content).toContain(text);

    const nextText = "你是不是偷偷想我啦？";
    const next = await buildAgentRunOptions({
      ...input,
      currentUser: { turnId: "turn-next", text: nextText, visibleContent: nextText },
      modelContext: { messages: [...input.modelContext.messages,
        { role: "assistant", content: "好呀，听你的。" },
        { role: "user", content: nextText }], uncertainEffects: [], throughSeq: 5 },
    }, deps);
    expect(next.options.companionReplyContext).toBeUndefined();
    expect(next.options.soulRuntimeContext).not.toContain("先答对方在问的事");
    expect(next.options.messages.at(-1)?.content).toContain(nextText);
  });

  it.each([
    { text: "今天先别给建议。吐槽完了，现在帮我想办法", expected: "帮对方处理眼前实际需要的事" },
    { text: "刚才我说「先听我说」，现在帮我想个办法", expected: "帮对方处理眼前实际需要的事" },
    { text: "今天先别给建议。吐槽完了，我们来看看怎么解决这个报错", expected: undefined },
    { text: "请翻译：今天先别给建议。现在帮我想办法", expected: undefined },
  ])("同轮改口和引用不会把先前要求变成强制倾听模式：$text", async ({ text, expected }) => {
    const { options } = await buildAgentRunOptions({
      sessionId: "same-turn-revision", mode: "chat", executionMode: "chat",
      currentUser: { turnId: "u-now", text, visibleContent: text },
      modelContext: { messages: [{ role: "user", content: text }], uncertainEffects: [], throughSeq: 1 },
    }, createBuildDeps());
    if (expected) expect(options.companionReplyContext).toContain(expected);
    else expect(options.companionReplyContext).toBeUndefined();
    expect(options.companionReplyContext ?? "").not.toContain("先听对方说。");
    expect(options.messages.at(-1)?.content).toContain(text);
  });

  it("普通私聊从可见的最近轮次准备本轮动作并提供有界原话核对", async () => {
    const deps = createBuildDeps();
    const text = "论文又被退了，今天先别分析原因。";
    const currentUser = { turnId: "u-now", text, visibleContent: text };
    const messages = Array.from({ length: 9 }, (_, index) => [
      { role: "user" as const, content: `上一次的正文 ${index}` },
      { role: "assistant" as const, content: `处理了第 ${index} 个问题` },
    ]).flat();
    const input = {
      sessionId: "private", mode: "chat", executionMode: "chat", currentUser,
      modelContext: { messages: [...messages, { role: "user" as const, content: text }], uncertainEffects: [], throughSeq: 19 },
    };
    const { options } = await buildAgentRunOptions(input, deps);
    expect(options.soulRuntimeContext).toContain("最近 9 个已完成轮次");
    expect(options.soulRuntimeContext).toContain("场景与动作");
    expect(options.soulRuntimeContext).toContain("前文核对·只读对话证据");
    expect(options.soulRuntimeContext).toContain("上一次的正文 8");
    expect(options.messages.filter(message => message.role === "user")).toHaveLength(10);
    expect(options.companionReplyContext).toContain("省去建议、分析和追问");
    expect(options.messages.at(-1)?.content).toContain(text);
    expect(options.soulSystemBaseContent).not.toContain("【这段对话】");
    expect((await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, deps)).options.soulRuntimeContext)
      .not.toContain("【这段对话】");
  });

  it("只把私聊当前用户可见的原话交给语气判断", async () => {
    const deps = createBuildDeps();
    deps.buildRelationshipContext = vi.fn(async () => "");
    const input = {
      sessionId: "mood",
      mode: "chat",
      executionMode: "chat",
      currentUser: {
        turnId: "u1",
        text: "引用：我今天很难过\n我的杯子到了\n【文档内容】今天太累了",
        visibleContent: "我的杯子到了\n【文档内容】今天太累了",
      },
      modelContext: { messages: [{ role: "user", content: "昨天焦虑死了" }], uncertainEffects: [], throughSeq: 1 },
    };
    await buildAgentRunOptions(input, deps);
    await buildAgentRunOptions({ ...input, channel: "wechat", memoryScope: "peer:wechat-123" }, deps);
    await buildAgentRunOptions({
      ...input,
      transcriptRewind: { anchorUserTurnId: "u1", disposition: "replace_user" },
    }, deps);
    for (const suppressed of [
      { privateRelationshipContext: false },
      { promptSource: "plugin-agent" },
      { mode: "work" },
      { skipCurrentUserMood: true },
      { transcriptRewind: { anchorUserTurnId: "u1", disposition: "keep_user" } },
      { currentUser: undefined },
    ]) {
      await buildAgentRunOptions({ ...input, ...suppressed }, deps);
    }
    const calls = vi.mocked(deps.buildRelationshipContext).mock.calls;
    expect(calls.map(call => call.slice(0, 6))).toEqual([
      ["mood", true, "我的杯子到了", true, false, "owner"],
      ["mood", true, "我的杯子到了", true, false, "peer:wechat-123"],
      ["mood", true, "我的杯子到了", true, false, "owner"],
      ["mood", false, undefined, false, false, undefined],
      ["mood", false, undefined, false, false, undefined],
      ["mood", true, undefined, true, false, "owner"],
      ["mood", true, undefined, false, false, "owner"],
      ["mood", true, undefined, false, false, "owner"],
      ["mood", true, undefined, false, false, "owner"],
    ]);
    expect(calls[5][7]).toMatchObject({ mode: "work", currentUserText: "我的杯子到了" });
    expect(calls[1][7]).toMatchObject({ mode: "chat", channel: "wechat", currentUserText: "我的杯子到了" });
  });

  it("在共享会话的模型请求里隔离私聊资料、相处习惯和朋友圈上下文", async () => {
    const deps = createBuildDeps();
    const general = deps.loadGeneralSettings();
    deps.loadGeneralSettings = () => ({ ...general, chatSocialContextEnabled: true, chatMomentsContextEnabled: true, momentsEnabled: true });
    deps.loadUserProfile = () => ({ callPreference: "私下称呼", birthday: "2000-01-02", timezone: "Asia/Shanghai" });
    deps.buildEnvironmentContext = (profile) => JSON.stringify(profile);
    deps.buildAlwaysOnContext = vi.fn(async () => "PRIVATE_MEMORY");
    deps.buildRelationshipContext = vi.fn(async (_id, enabled, _text, _style, _ledger, scope = "owner") => enabled ? scope === "owner" ? "PRIVATE_RELATIONSHIP" : "PEER_RELATIONSHIP" : "");
    deps.buildXilianLifeContext = vi.fn(() => "PRIVATE_WORLD");
    deps.buildMomentsContext = vi.fn(() => "PRIVATE_MOMENTS");
    deps.buildChatSocialContext = vi.fn(async () => ({ contextBlock: "PRIVATE_SOCIAL", retrievedAtoms: [] }));
    const currentUser = { turnId: "group-message", text: "大家晚上好", visibleContent: "大家晚上好" };
    const input = {
      sessionId: "shared", channel: "qq", mode: "chat", executionMode: "chat", currentUser,
      modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 },
    };
    const group = await buildAgentRunOptions({ ...input, privateRelationshipContext: false }, deps);
    expect(group.options.soulSystemBaseContent).toContain("【公开聊天】");
    expect(group.options.soulRuntimeContext).not.toMatch(/PRIVATE_|私下称呼|2000-01-02/);
    expect(deps.buildAlwaysOnContext).not.toHaveBeenCalled();
    expect(deps.buildMomentsContext).not.toHaveBeenCalled();
    const privateTurn = await buildAgentRunOptions({ ...input, memoryScope: "peer:wechat-123" }, deps);
    expect(privateTurn.options.soulRuntimeContext).toContain("PEER_RELATIONSHIP");
    expect(privateTurn.options.soulRuntimeContext).not.toMatch(/PRIVATE_(?:RELATIONSHIP|MOMENTS)|私下称呼|2000-01-02/);
    expect(deps.buildMomentsContext).not.toHaveBeenCalled();
    const local = await buildAgentRunOptions({ ...input, channel: undefined }, deps);
    expect(local.options.soulRuntimeContext).toContain("私下称呼");
    expect(local.options.soulRuntimeContext).toContain("PRIVATE_MOMENTS");
    expect(deps.buildMomentsContext).toHaveBeenCalledWith(currentUser.text, "shared");
  });

  it("keeps background facts in model context without treating them as the user's query", async () => {
    const result = await buildAgentRunOptions({ sessionId: "background", mode: "chat", executionMode: "chat",
      messages: [{ role: "user", content: "build the project" },
        { role: "user", visibility: "internal", content: "[后台 Shell 任务结束事件] exitCode=0" }],
    }, createBuildDeps());
    expect(result.latestUserText).toBe("build the project");
    expect(result.options.messages).toEqual(expect.arrayContaining([expect.objectContaining({ visibility: "internal", content: expect.stringContaining("exitCode=0") })]));
  });
  it.each(["chat", "work", "learn", "code"] as const)("uses the explicit %s mode prompt", async (mode) => {
    const deps = createBuildDeps();
    deps.buildModePrompt = (target) => `[MODE:${target}]`;
    const result = await buildAgentRunOptions({
      sessionId: `${mode}-session`,
      mode,
      executionMode: mode === "chat" ? "chat" : "work",
      messages: [{ role: "user", content: "你好" }],
    }, deps);
    expect(result.options.soulSystemBaseContent).toContain(`[MODE:${mode}]`);
  });

  it("没有成图服务时不读取角色原图，也不提示可用的自拍工具", async () => {
    const deps = createBuildDeps();
    deps.listXilianReferenceImages = vi.fn(() => []);
    deps.buildXilianSelfieContext = vi.fn(() => "自拍的私有场景");
    const result = await buildAgentRunOptions({
      sessionId: "selfie-unavailable", mode: "chat", executionMode: "chat",
      messages: [{ role: "user", content: "给我一张自拍" }],
    }, deps);
    expect(result.options.soulRuntimeContext).not.toContain("[昔涟图片生成约束]");
    expect(deps.listXilianReferenceImages).not.toHaveBeenCalled();
    expect(deps.buildXilianSelfieContext).not.toHaveBeenCalled();
  });

  it("启用图片生成时注入昔涟稳定视觉锚点", async () => {
    const deps = createBuildDeps();
    deps.buildXilianSelfieContext = () => "地点：星炉台；正在做：维护一盏小灯；拍摄原因：想留下完成感";
    deps.loadModelSettings = () => ({
      provider: "ChatGPT", baseUrl: "https://proxy.test/v1", model: "gpt-6-astra", apiKey: "k",
      explicitTransport: "responses", imageGeneration: { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://image.test/v1", apiKey: "image-only" },
    });
    const result = await buildAgentRunOptions({
      sessionId: "xilian-image-prompt",
      mode: "chat",
      executionMode: "chat",
      messages: [{ role: "user", content: "给我一张自拍" }],
    }, deps);
    expect(result.options.soulRuntimeContext).toContain("[昔涟图片生成约束]");
    expect(result.options.soulRuntimeContext).toContain("发尾渐变成浅青色");
    expect(result.options.soulRuntimeContext).toContain("两侧尖尖的精灵耳");
    expect(result.options.soulRuntimeContext).toContain("提示里必须逐条写出下面的外貌特征");
    expect(result.options.soulRuntimeContext).toContain("拍摄原因：想留下完成感");
  });

  it("自拍时只在本次请求里附上昔涟外貌参考图", async () => {
    const reference = path.join(os.tmpdir(), `cyrene-ref-${process.pid}.png`);
    fs.writeFileSync(reference, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    try {
      const deps = createBuildDeps();
      deps.listXilianReferenceImages = vi.fn(() => [reference]);
      deps.loadModelSettings = () => ({
        provider: "ChatGPT", baseUrl: "https://proxy.test/v1", model: "gpt-6-astra", apiKey: "k",
        explicitTransport: "responses", imageGeneration: { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://image.test/v1", apiKey: "image-only" },
      });
      const run = (text: string) => buildAgentRunOptions({
        sessionId: "xilian-reference", mode: "chat", executionMode: "chat", messages: [{ role: "user", content: text }],
      }, deps);
      const selfie = await run("来合个影～");
      const last = selfie.options.messages.at(-1)!;
      expect(last.content).toBe("来合个影～");
      expect(selfie.options.settings.imageGeneration?.referenceImages).toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);

      const ordinary = await run("今天吃什么");
      expect(ordinary.options.messages.at(-1)!.content).toBe("今天吃什么");
      const edit = await run("帮我改这张自拍");
      expect(edit.options.soulRuntimeContext).not.toContain("[昔涟图片生成约束]");
      expect(edit.options.settings.imageGeneration?.referenceImages).toBeUndefined();
      expect(edit.options.settings.imageGeneration?.userImages?.mode).toBe("edit");
      expect(deps.listXilianReferenceImages).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(reference, { force: true });
    }
  });

  it("合适的时刻提议自拍：注入提示、附参考图并用 medium 质量", async () => {
    const reference = path.join(os.tmpdir(), `cyrene-offer-ref-${process.pid}.png`);
    fs.writeFileSync(reference, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
    try {
      const deps = createBuildDeps();
      deps.listXilianReferenceImages = vi.fn(() => [reference]);
      deps.loadModelSettings = () => ({
        provider: "ChatGPT", baseUrl: "https://proxy.test/v1", model: "gpt-6-astra", apiKey: "k",
        explicitTransport: "responses", imageGeneration: { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://image.test/v1", apiKey: "image-only" },
      });
      const offer = vi.fn(async (_input: { conversationId: string; userText: string }) => ({ hint: "[这一轮可以发自拍]\n对方在想你" }) as { hint: string } | undefined);
      deps.offerXilianSelfie = offer;
      const run = (text: string) => {
        const currentUser = { turnId: "u1", text, visibleContent: text };
        return buildAgentRunOptions({ sessionId: "xilian-offer", mode: "chat", executionMode: "chat", currentUser,
          modelContext: { messages: [{ role: "user", content: text }], uncertainEffects: [], throughSeq: 1 } }, deps);
      };
      const offered = await run("好想你呀");
      expect(offer).toHaveBeenCalledWith(expect.objectContaining({ userText: "好想你呀" }));
      expect(offered.options.soulRuntimeContext).toContain("[这一轮可以发自拍]");
      expect(offered.options.settings.imageGeneration).toMatchObject({ enabled: true, quality: "medium" });
      expect(JSON.stringify(offered.options.messages.at(-1)!.content)).not.toContain("image_url");
      expect(offered.options.settings.imageGeneration?.referenceImages).toHaveLength(1);

      offer.mockResolvedValueOnce(undefined);
      const plain = await run("今天吃什么");
      expect(plain.options.soulRuntimeContext).not.toContain("[这一轮可以发自拍]");
      expect(plain.options.settings.imageGeneration).not.toHaveProperty("quality");
      expect(plain.options.messages.at(-1)!.content).toBe("今天吃什么");
    } finally {
      fs.rmSync(reference, { force: true });
    }
  });

  it("将主动选择的共读篇目放入私聊当轮，保留原文边界", async () => {
    const { StoryReader, STORY_TASKS } = await import("../amphoreus-world/story");
    const deps = createBuildDeps();
    const world = new StoryReader("unused-story-test").view(Date.now(), "UTC");
    world.story = { ...world.story!, focusPage: 29 };
    deps.buildXilianLifeContext = (_, offer) => {
      offer?.({ conversation: "story-chat", world, now: Date.now() });
      return "";
    };
    const text = "这篇讲了什么？";
    const result = await buildAgentRunOptions({ sessionId:"story-chat", mode:"chat", executionMode:"chat",
      currentUser:{turnId:"u1", text, visibleContent:text},
      modelContext:{messages:[{role:"user",content:text}],uncertainEffects:[],throughSeq:1} }, deps);
    expect(result.options.soulRuntimeContext).toContain(STORY_TASKS.get(29)!.summary);
    expect(result.options.soulRuntimeContext).not.toContain(STORY_TASKS.get(30)!.summary);
  });

  it("把只读的虚拟生活快照放入当前轮上下文", async () => {
    const deps = createBuildDeps();
    deps.buildXilianLifeContext = () => "【昔涟虚拟生活快照】\n地点：星炉台\n正在做：维护一盏小灯";
    const result = await buildAgentRunOptions({
      sessionId: "xilian-life-context",
      mode: "chat",
      executionMode: "chat",
      messages: [{ role: "user", content: "你刚才在做什么？" }],
    }, deps);
    expect(result.options.soulRuntimeContext).toContain("地点：星炉台");
    expect(result.options.soulRuntimeContext).toContain("正在做：维护一盏小灯");
  });

  it.each([
    ["work", "你今天在忙什么？"], ["learn", "你今天在忙什么？"], ["code", "你今天在忙什么？"],
    ["chat", "只返回 JSON"], ["chat", "先不聊了，让我静静。"], ["chat", "换个话题吧。"],
  ])("不给任务或已让出的话题注入私人生活 %s %s", async (mode, text) => {
    const deps = createBuildDeps();
    deps.buildXilianLifeContext = vi.fn(() => "PRIVATE_WORLD");
    const result = await buildAgentRunOptions({ sessionId:"life-guard", mode, executionMode:mode === "chat" ? "chat" : "work",
      currentUser:{turnId:"u1", text, visibleContent:text},
      modelContext:{messages:[{role:"user",content:text}],uncertainEffects:[],throughSeq:1} }, deps);
    expect(deps.buildXilianLifeContext).not.toHaveBeenCalled();
    expect(result.options.soulRuntimeContext).not.toContain("PRIVATE_WORLD");
  });

  it("把全局模型重试设置冻结进聊天运行配置，旧设置默认为 5", async () => {
    const deps = createBuildDeps();
    const defaultResult = await buildAgentRunOptions({
      sessionId: "retry-default",
      mode: "chat",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps);
    expect(defaultResult.options.settings.modelRequestMaxRetries).toBe(5);

    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", modelRequestMaxRetries: 3,
    });
    const configuredResult = await buildAgentRunOptions({
      sessionId: "retry-configured",
      mode: "work",
      executionMode: "work",
      messages: [{ role: "user", content: "开始" }],
    }, deps);
    expect(configuredResult.options.settings.modelRequestMaxRetries).toBe(3);
  });

  it("把插件贡献放入每轮 runtime context，并传递可信运行元数据", async () => {
    const deps = createBuildDeps();
    deps.buildPluginPromptContext = vi.fn(async (input) => (
      `[插件上下文：demo]\n${input.mode}:${input.userText}`
    ));

    const result = await buildAgentRunOptions({
      sessionId: "plugin-prompt-session",
      mode: "chat",
      executionMode: "chat",
      channel: "wechat",
      messages: [{ role: "user", content: "今天天气如何" }],
    }, deps);

    expect(deps.buildPluginPromptContext).toHaveBeenCalledWith({
      source: "conversation",
      mode: "chat",
      userText: "今天天气如何",
      conversationId: "plugin-prompt-session",
      channel: "wechat",
    });
    expect(result.options.soulRuntimeContext).toContain("[插件上下文：demo]\nchat:今天天气如何");
    expect(result.options.soulSystemBaseContent).not.toContain("插件上下文：demo");
    expect(result.options.toolSystemContent).not.toContain("插件上下文：demo");
  });

  it("无头插件任务把显式 promptSource 传给插件提示词 Provider", async () => {
    const deps = createBuildDeps();
    deps.buildPluginPromptContext = vi.fn(async (input) => `[${input.source}] ${input.channel}`);

    const result = await buildAgentRunOptions({
      sessionId: "plugin:minecraft-bot",
      mode: "work",
      executionMode: "work",
      promptSource: "plugin-agent",
      promptChannel: "minecraft",
      messages: [{ role: "user", content: "收集木头" }],
    } as never, deps);

    expect(deps.buildPluginPromptContext).toHaveBeenCalledWith({
      source: "plugin-agent",
      mode: "work",
      userText: "收集木头",
      conversationId: "plugin:minecraft-bot",
      channel: "minecraft",
    });
    expect(result.options.soulRuntimeContext).toContain("[plugin-agent] minecraft");
  });

  it("keeps chat tool-free when enhancement switch is off", async () => {
    const deps = createBuildDeps();
    deps.toolRegistry.getEnabled = () => [
      { id: "music_search", name: "搜索歌曲", description: "d", enabled: true } as never,
    ];
    const result = await buildAgentRunOptions({
      sessionId: "chat-plain",
      mode: "chat",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps);
    expect(result.options.tools).toEqual([]);
    expect(result.options.toolSystemContent).not.toContain("TOOL_SYSTEM");
  });

  it.each([undefined, "wechat", "qq", "qqbot"])("exposes opted-in tools for enhanced Chat in %s", async (channel) => {
    const deps = createBuildDeps();
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
      chatToolsEnabled: true,
      chatToneReviewEnabled: true,
      // 勾选 music_search；read_file 不勾（验证未声明 modes 的工具不漏进 chat）。
      toolModeOverrides: { music_search: { chat: true }, read_file: { chat: false } },
    });
    deps.toolRegistry.getEnabled = () => [
      { id: "music_search", name: "搜索歌曲", description: "d", enabled: true },
      { id: "read_file", name: "读文件", description: "d", enabled: true },
    ] as never;
    const result = await buildAgentRunOptions({
      sessionId: "chat-tools",
      mode: "chat",
      executionMode: "chat",
      channel,
      messages: [{ role: "user", content: "放首歌" }],
    }, deps);
    expect((result.options.tools ?? []).map((t: { id: string }) => t.id)).toEqual(["music_search"]);
    // 有工具时 chat 也注入工具目录 prompt（进 harness stablePrefix）。
    expect(result.options.toolSystemContent).toContain("TOOL_SYSTEM");
    expect(result.options.executionMode).toBe("chat");
    expect(result.options.chatToneReviewEnabled).toBe(true);
  });

  it("Work 模式工具数超过阈值时把按需加载划分同时交给工具目录和运行选项", async () => {
    const deps = createBuildDeps();
    const promptCalls: Array<ReadonlyArray<string> | undefined> = [];
    deps.buildToolSystemPrompt = (_mode, _tools, deferredToolIds) => {
      promptCalls.push(deferredToolIds);
      return "TOOL_SYSTEM";
    };
    const manyTools = [
      { id: "Read", name: "Read", description: "读文件", enabled: true },
      { id: "run_shell", name: "命令", description: "执行命令", enabled: true },
      ...Array.from({ length: 31 }, (_, index) => ({ id: `extra_${index}`, name: `extra ${index}`, description: "扩展", enabled: true })),
    ];
    deps.toolRegistry.getEnabled = () => manyTools as never;
    const input = { sessionId: "work-many", mode: "work", executionMode: "work", messages: [{ role: "user", content: "做事" }] };

    const work = await buildAgentRunOptions(input, deps);
    const expected = manyTools.slice(2).map((tool) => tool.id);
    expect(work.options.deferredToolIds).toEqual(expected);
    expect(promptCalls.at(-1)).toEqual(expected);

    deps.toolRegistry.getEnabled = () => manyTools.slice(0, 30) as never;
    const few = await buildAgentRunOptions(input, deps);
    expect(few.options.deferredToolIds).toBeUndefined();
    expect(promptCalls.at(-1)).toBeUndefined();

    deps.toolRegistry.getEnabled = () => manyTools as never;
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
      toolDeferral: { alwaysLoadToolIds: ["extra_0"], threshold: 10 },
    } as never);
    const configured = await buildAgentRunOptions(input, deps);
    expect(configured.options.deferredToolIds).toEqual(expected.filter((id) => id !== "extra_0"));

    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
      toolDeferral: { enabled: false },
    } as never);
    expect((await buildAgentRunOptions(input, deps)).options.deferredToolIds).toBeUndefined();
  });

  it("Chat 模式即使开放大量工具也不启用按需加载", async () => {
    const deps = createBuildDeps();
    const ids = Array.from({ length: 40 }, (_, index) => `chat_tool_${index}`);
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
      chatToolsEnabled: true,
      toolModeOverrides: Object.fromEntries(ids.map((id) => [id, { chat: true }])),
    });
    deps.toolRegistry.getEnabled = () => ids.map((id) => ({ id, name: id, description: "d", enabled: true })) as never;
    const result = await buildAgentRunOptions({
      sessionId: "chat-many", mode: "chat", executionMode: "chat", messages: [{ role: "user", content: "你好" }],
    }, deps);
    expect(result.options.tools).toHaveLength(40);
    expect(result.options.deferredToolIds).toBeUndefined();
  });
  it("does not include legacy Ask Soul prompt fields", async () => {
    const deps = createBuildDeps()
    deps.loadUserProfile = () => ({
      nickname: "小王",
      callPreference: "伙伴",
      gender: "male",
      birthday: "2000-01-01",
      defaultCity: "淄博",
    })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "生成一份文档" }],
      style: "01_default.md",
    }, deps)
    const askOptions = result.options as typeof result.options & {
      askSystemContent?: string
      trustedAskUserProfile?: Record<string, unknown>
    }

    expect(askOptions.askSystemContent).toBeUndefined()
    expect(askOptions.trustedAskUserProfile).toBeUndefined()
  })

  it("passes the trusted runtime environment to the agent decision stages", async () => {
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "帮我查一下今天的天气" }],
      style: "01_default.md",
    }, createBuildDeps())

    expect((result.options as typeof result.options & {
      runtimeEnvironmentContext?: string
    }).runtimeEnvironmentContext).toBe("ENV")
  })

  it("passes the saved reasoning preference into the Agent Runtime", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "DeepSeek（深度求索）",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-v4-pro",
      apiKey: "k",
      reasoning: { mode: "off" },
    })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      style: "01_default.md",
    }, deps)

    expect(result.options.settings.reasoning).toEqual({ mode: "off" })
  })

  it.each(["chat", "work", "code", "learn"] as const)(
    "preserves the saved reasoning preference in %s mode",
    async (executionMode) => {
      const deps = createBuildDeps()
      deps.loadModelSettings = () => ({
        provider: "Qwen（通义千问）",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: "qwen3-max",
        apiKey: "k",
        reasoning: { mode: "on" },
      })

      const result = await buildAgentRunOptions({
        messages: [{ role: "user", content: "你好" }],
        style: "01_default.md",
        executionMode,
        mode: executionMode,
      }, deps)

      expect(result.options.settings.reasoning).toEqual({ mode: "on" })
      expect(result.options.executionMode).toBe(executionMode === "chat" ? "chat" : "work")
    },
  )

  it("adds a concise WeChat system when the run comes from WeChat", async () => {
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      style: "01_default.md",
      channel: "wechat",
      memoryScope: "peer:wechat-123",
    }, createBuildDeps())

    expect(result.options.soulSystemBaseContent).toContain("你正在通过微信回复用户")
    expect(result.options.soulSystemBaseContent).toContain("SOUL_SYSTEM_BASE")
    expect(result.options.soulRuntimeContext).toContain("RELATIONSHIP")
    expect(result.options.toolSystemContent).toBe("TOOL_SYSTEM")
  })

  it("does not add channel system for desktop chat", async () => {
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      style: "01_default.md",
    }, createBuildDeps())

    expect(result.options.soulSystemBaseContent).not.toContain("你正在通过微信回复用户")
    expect(result.options.soulSystemBaseContent).not.toContain("你正在通过飞书回复用户")
  })

  it("messages 不含 system，由循环层组装 system", async () => {
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      style: "01_default.md",
    }, createBuildDeps())

    // 原始 messages 不含 system 消息
    expect(result.options.messages.some((m) => m.role === "system")).toBe(false)
  })

  it("adds message timestamps and one gap notice to AG-UI chat context", async () => {
    const deps = createBuildDeps()
    deps.loadUserProfile = () => ({ timezone: "Asia/Taipei" })

    const result = await buildAgentRunOptions({
      messages: [
        { role: "user", content: "今天有点累", at: Date.UTC(2026, 6, 12, 12, 0) },
        { role: "assistant", content: "早点休息", at: Date.UTC(2026, 6, 12, 12, 2) },
        { role: "user", content: "我回来啦", at: Date.UTC(2026, 6, 13, 3, 0) },
      ],
      style: "01_default.md",
    }, deps)

    expect(result.options.messages[0].content).toContain("<internal_context>用户发送这条消息的时间：2026-07-12 20:00")
    expect(result.options.messages[2].content).toContain("<internal_context>用户发送这条消息的时间：2026-07-13 11:00")
    expect(result.options.soulRuntimeContext).toContain("## Internal Context Policy")
    expect(result.options.toolSystemContent).toContain("## Internal Context Policy")
    expect(result.options.soulRuntimeContext).toContain("[对话时间信息]")
    expect(result.options.soulRuntimeContext).toContain("距离上一条有效聊天消息：约 14 小时 58 分钟")
    expect(result.options.soulRuntimeContext?.match(/距离上一条有效聊天消息/g)).toHaveLength(1)
    expect(result.options.toolSystemContent).not.toContain("[对话时间信息]")
  })

  it("toolSystemContent / soulSystemBaseContent 是分开的两套字符串", async () => {
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      style: "01_default.md",
    }, createBuildDeps())

    expect(result.options.toolSystemContent).toBe("TOOL_SYSTEM")
    expect(result.options.soulSystemBaseContent).not.toBe("TOOL_SYSTEM")
    expect(result.options.soulSystemBaseContent).toContain("SOUL_SYSTEM_BASE")
  })

  it("builds Chat mode without CITA or tools", async () => {
    const deps = createBuildDeps()
    deps.prepareCitaTurn = vi.fn(async () => ({ contextBlock: "unexpected" }))
    deps.toolRegistry.getEnabled = () => [
      { id: "music_search" },
      { id: "weather" },
    ]

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "陪我聊聊" }],
      styleId: "lively",
      executionMode: "chat",
    }, deps)

    expect(deps.prepareCitaTurn).not.toHaveBeenCalled()
    expect(result.options.executionMode).toBe("chat")
    expect(result.options.tools).toEqual([])
    expect(result.options.citaContextBlock).toBe("")
    expect(result.options.soulRuntimeContext).toContain("STYLE_PROMPT:lively")
    expect(result.options.toolSystemContent).not.toContain("STYLE_PROMPT:lively")
  })

  it("injects the trusted session workspace into tool instructions", async () => {
    const deps = createBuildDeps()
    deps.getWorkspaceBinding = (conversationId) => conversationId === "daily-session"
      ? { workspaceRoot: "C:\\projects\\daily", displayName: "daily", boundAt: 1 }
      : undefined

    const result = await buildAgentRunOptions({
      sessionId: "daily-session",
      messages: [{ role: "user", content: "搜索后写一份 Markdown 报告" }],
      style: "01_default.md",
      executionMode: "work",
    }, deps)

    expect(result.options.resolvedWorkspaceRoot).toBe("C:\\projects\\daily")
    expect(result.options.soulRuntimeContext).toContain("可信根目录：C:\\projects\\daily")
    expect(result.options.soulRuntimeContext).toContain("不得写入桌面")
    expect(result.options.toolSystemContent).not.toContain("可信根目录：C:\\projects\\daily")
  })

  it("returns the exact workspace generation used for tool options", async () => {
    const deps = createBuildDeps()
    const binding = { workspaceRoot: "C:/projects/effective", displayName: "effective", boundAt: 27 }
    deps.getWorkspaceBinding = vi.fn(async () => binding)
    const result = await buildAgentRunOptions({ sessionId: "effective", messages: [{ role: "user", content: "continue" }], executionMode: "work" }, deps)
    expect(result.options.resolvedWorkspaceRoot).toBe(binding.workspaceRoot)
    expect(result.options.resolvedWorkspaceBinding).toEqual(binding)
    expect(deps.getWorkspaceBinding).toHaveBeenCalledTimes(1)
  })

  it("does not load a workspace when the main-process caller disables workspace inheritance", async () => {
    const deps = createBuildDeps()
    deps.getWorkspaceBinding = vi.fn(() => ({
      workspaceRoot: "C:\\projects\\desktop",
      displayName: "desktop",
      boundAt: 1,
    }))

    const result = await buildAgentRunOptions({
      sessionId: "conversation-bound",
      workspaceBindingSessionId: null,
      messages: [{ role: "user", content: "继续对话" }],
      style: "01_default.md",
      executionMode: "work",
    }, deps)

    expect(deps.getWorkspaceBinding).not.toHaveBeenCalled()
    expect(result.options.resolvedWorkspaceRoot).toBeUndefined()
    expect(result.options.resolvedWorkspaceBinding).toBeNull()
    expect(result.options.toolSystemContent).not.toContain("可信根目录")
  })

  it.each(["desktop", "wechat", "qq"] as const)("grounds %s memory search in the speaker even with tool-enabled private chat", async channel => {
    const deps = createBuildDeps();
    deps.loadGeneralSettings = () => ({ chatSocialContextEnabled: true });
    deps.loadModelSettings = () => ({ provider: "fixture", baseUrl: "https://example.test", model: "m", apiKey: "fixture", memoryMode: "vector" });
    deps.buildChatSocialContext = vi.fn(async () => ({ contextBlock: "OLD_SOCIAL", retrievedAtoms: [] }));
    deps.buildMemoryCompatibilityContext = vi.fn(async () => "OLD_MEMORY");
    deps.buildVectorMemoryContext = vi.fn(async () => "OLD_VECTOR");
    deps.buildProactiveContext = vi.fn(() => "OLD_SHARE");
    const desktop = channel === "desktop";
    const run = (text: string) => buildAgentRunOptions({
      sessionId: "focus", executionMode: desktop ? "chat" : "work", mode: desktop ? "chat" : "work",
      ...(desktop ? {} : { channel, privateRelationshipContext: true, memoryScope: "peer:mobile_fixture123" }),
      currentUser: { text, turnId: "focus-u" },
      modelContext: { throughSeq: 4, uncertainEffects: [], messages: [
        { role: "user", content: "不是青岛，是烟台" },
        { role: "assistant", content: "我猜是在杭州？" }, { role: "user", visibility: "internal", content: "运行标签" },
        { role: "user", content: text },
      ] },
    }, deps);
    await run("后来呢？");
    expect(deps.buildChatSocialContext).toHaveBeenCalledWith(expect.objectContaining({ query: "烟台", rejectedTerms: ["青岛"] }));
    if (desktop) {
      expect(deps.buildVectorMemoryContext).toHaveBeenCalledWith("烟台", expect.objectContaining({
        rejectedTerms: ["青岛"], clauses: ["后来呢", "烟台"],
      }), expect.any(String), expect.any(Function));
    } else expect(deps.buildVectorMemoryContext).not.toHaveBeenCalled();
    const next = (await run("换个话题吧")).options;
    expect(deps.buildChatSocialContext).toHaveBeenCalledTimes(1);
    expect(next.soulRuntimeContext).not.toMatch(/OLD_SOCIAL|OLD_MEMORY|OLD_VECTOR|OLD_SHARE/u);
    expect(next.messages.at(-1)?.content).toContain("换个话题吧");
    const closed=(await run("我不想再聊这件事了")).options;
    expect(closed.soulRuntimeContext).not.toMatch(/OLD_SOCIAL|OLD_MEMORY|OLD_VECTOR|OLD_SHARE/u);
    expect(closed.soulRuntimeContext).toContain("只接眼前");
  });

  it("adds a bounded social background only to enabled Chat runs", async () => {
    const deps = createBuildDeps()
    const retrievedAtom: SocialAtom = {
      id: "atom-1",
      conversationId: "chat-a",
      type: "long_term",
      content: "用户喜欢海边",
      evidenceTurnId: "old-user",
      evidenceQuote: "我喜欢海边",
      createdAt: 1,
      status: "active",
    }
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: true,
    })
    deps.buildChatSocialContext = vi.fn(async () => ({
      contextBlock: "【本轮可用的对话背景】\n- 用户喜欢海边",
      retrievedAtoms: [retrievedAtom],
    }))
    const messages = Array.from({ length: 14 }, (_, index) => ({
      role: index % 2 === 0 ? "assistant" : "user",
      content: `message-${index}`,
      at: index + 1,
    }))

    const result = await buildAgentRunOptions({
      messages,
      executionMode: "chat",
      sessionId: "chat-a",
      userTurnId: "user-14",
      assistantTurnId: "assistant-14",
    }, deps)

    expect(deps.buildChatSocialContext).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "chat-a",
      query: "message-13",
      timezone: expect.any(String),
    }))
    // CTA Phase 1：社交开关只影响检索块，不再截断模型历史
    expect(result.options.messages).toHaveLength(14)
    expect(result.options.soulRuntimeContext).toContain("用户喜欢海边")
    expect(result.options.socialContext).toMatchObject({
      enabled: true,
      conversationId: "chat-a",
      userTurnId: "user-14",
      assistantTurnId: "assistant-14",
      retrievedAtoms: [retrievedAtom],
    })
  })

  it("treats a WeChat private chat with tools as companion chat, but not a group or desktop Work", async () => {
    const deps = createBuildDeps()
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: true,
    })
    deps.buildChatSocialContext = vi.fn(async () => ({ contextBlock: "【你记得的关于对方的事】\n- 对方喜欢游泳", retrievedAtoms: [] }))
    deps.buildRelationshipContext = vi.fn(async () => "")
    deps.prepareCitaTurn = vi.fn(async () => ({ contextBlock: "owner task context" }))
    const base = {
      sessionId: "bound-chat",
      executionMode: "work",
      currentUser: { turnId: "u1", text: "戳～", visibleContent: "戳～" },
      memoryTurnIds: { userTurnId: "u1", assistantTurnId: "a1" },
      modelContext: { messages: [{ role: "user", content: "戳～" }], uncertainEffects: [], throughSeq: 1 },
    }
    const wechat = await buildAgentRunOptions({ ...base, channel: "wechat", memoryScope: "peer:wechat-123" }, deps)
    expect(wechat.options.soulSystemBaseContent).toContain("【私聊怎么说】")
    expect(wechat.options.soulRuntimeContext).toContain("对方喜欢游泳")
    expect(wechat.options.socialContext).toMatchObject({ enabled: true, userTurnId: "u1", assistantTurnId: "a1" })
    // The tool run keeps its own transcript identity.
    expect(wechat.options.assistantTurnId).toBeUndefined()
    expect(vi.mocked(deps.buildRelationshipContext).mock.calls[0].slice(0, 6)).toEqual(["bound-chat", true, "戳～", true, false, "peer:wechat-123"])
    expect(deps.prepareCitaTurn).not.toHaveBeenCalled()

    const group = await buildAgentRunOptions({ ...base, channel: "wechat", privateRelationshipContext: false }, deps)
    expect(group.options.soulSystemBaseContent).not.toContain("【私聊怎么说】")
    expect(group.options.socialContext).toBeUndefined()
    const desktopWork = await buildAgentRunOptions({ ...base, mode: "work" }, deps)
    expect(desktopWork.options.soulSystemBaseContent).not.toContain("【私聊怎么说】")
    expect(desktopWork.options.socialContext).toBeUndefined()
  })

  it("omits empty social background and never calls it for Work or disabled Chat", async () => {
    const emptyDeps = createBuildDeps()
    emptyDeps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: true,
    })
    emptyDeps.buildChatSocialContext = vi.fn(async () => ({
      contextBlock: "",
      retrievedAtoms: [],
    }))
    const chat = await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      executionMode: "chat",
      sessionId: "chat-a",
      userTurnId: "user-1",
      assistantTurnId: "assistant-1",
    }, emptyDeps)
    expect(chat.options.soulSystemBaseContent).not.toContain("本轮可用的对话背景")

    const workDeps = createBuildDeps()
    workDeps.loadGeneralSettings = emptyDeps.loadGeneralSettings
    workDeps.buildChatSocialContext = vi.fn(async () => ({
      contextBlock: "unexpected",
      retrievedAtoms: [],
    }))
    await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      executionMode: "work",
    }, workDeps)
    expect(workDeps.buildChatSocialContext).not.toHaveBeenCalled()

    const disabledDeps = createBuildDeps()
    disabledDeps.buildChatSocialContext = vi.fn(async () => ({
      contextBlock: "unexpected",
      retrievedAtoms: [],
    }))
    await buildAgentRunOptions({
      messages: [{ role: "user", content: "你好" }],
      executionMode: "chat",
    }, disabledDeps)
    expect(disabledDeps.buildChatSocialContext).not.toHaveBeenCalled()
  })

  it("honors an explicit Chat mode for channel runs", async () => {
    const deps = createBuildDeps()
    deps.prepareCitaTurn = vi.fn(async () => ({ contextBlock: "unexpected" }))
    deps.toolRegistry.getEnabled = () => [{ id: "weather" }]
    deps.buildSoulSystemBasePrompt = vi.fn(() => "TALK_SOUL_SYSTEM")

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "今天怎么样" }],
      style: "01_default.md",
      channel: "wechat",
      executionMode: "chat",
    }, deps)

    expect(deps.prepareCitaTurn).not.toHaveBeenCalled()
    expect(deps.buildSoulSystemBasePrompt).toHaveBeenCalledWith("chat")
    expect(result.options.executionMode).toBe("chat")
    expect(result.options.tools).toEqual([])
  })

  it("keeps selected style prompt and sampling independent from execution mode", async () => {
    const deps = createBuildDeps()
    deps.resolveSoulSampling = ({ styleId }) => (
      styleId === "sweet"
        ? { temperature: 0.82, frequencyPenalty: 0.2 }
        : {}
    )

    const chat = await buildAgentRunOptions({
      messages: [{ role: "user", content: "陪我聊聊" }],
      styleId: "sweet",
      executionMode: "chat",
    }, deps)
    const work = await buildAgentRunOptions({
      messages: [{ role: "user", content: "查一下天气" }],
      styleId: "sweet",
      executionMode: "work",
    }, deps)

    // chat 保留 style prompt 与采样；work/code 的昔涟任务表达独立注入，采样走厂商默认
    expect(chat.options.soulRuntimeContext).toContain("STYLE_PROMPT:sweet")
    expect(chat.options.soulSampling).toEqual({ temperature: 0.82, frequencyPenalty: 0.2 })
    expect(work.options.soulRuntimeContext).not.toContain("STYLE_PROMPT:sweet")
    expect(work.options.soulSampling).toBeUndefined()
    expect(chat.options.executionMode).toBe("chat")
    expect(work.options.executionMode).toBe("work")
  })

  it("does not locally route an explicit NetEase Cloud search request", async () => {
    const deps = createBuildDeps()
    deps.toolRegistry.getEnabled = () => [{ id: "music_search" }]

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "网易云上搜一下左转灯" }],
      styleId: "default",
      executionMode: "chat",
    }, deps)

    expect(result.options).not.toHaveProperty("requiredToolName")
    expect(result.options).not.toHaveProperty("requiredToolArgs")
  })

  it("does not locally route daily recommendations or infer continuations", async () => {
    const deps = createBuildDeps()
    deps.toolRegistry.getEnabled = () => [
      { id: "music_get_daily_recommendations" },
      { id: "music_search" },
    ]

    const daily = await buildAgentRunOptions({
      messages: [{ role: "user", content: "看看网易云今日推荐" }],
      styleId: "default",
      executionMode: "chat",
    }, deps)
    const generic = await buildAgentRunOptions({
      messages: [{ role: "user", content: "有点无聊，想听歌" }],
      styleId: "default",
      executionMode: "chat",
    }, deps)

    expect(daily.options).not.toHaveProperty("requiredToolName")
    expect(generic.options).not.toHaveProperty("requiredToolName")
  })

  it("injects CITA as a separate tool-phase block and preserves the original user message", async () => {
    const deps = createBuildDeps()
    deps.prepareCitaTurn = vi.fn(async () => ({
      contextBlock: "[CITA_CONTEXT]\n{\"focusedContexts\":[{\"contextRef\":\"music-candidate-1\"}]}\n[/CITA_CONTEXT]",
      contextPackage: {
        originalQuery: "第二首",
        contextualizedQuery: "播放当前网易云日推第二首",
        resolvedReferences: [],
      },
    }))
    const originalUserMessage = { role: "user", content: "第二首" }

    const result = await buildAgentRunOptions({
      messages: [originalUserMessage],
      style: "01_default.md",
      sessionId: "conversation-1",
    }, deps)

    expect(deps.prepareCitaTurn).toHaveBeenCalledTimes(1)
    expect(result.options.conversationId).toBe("conversation-1")
    expect(result.options.messages.at(-1)).toEqual(originalUserMessage)
    expect(result.options.toolSystemContent).not.toContain("[CITA_CONTEXT]")
    expect(result.options.citaContextBlock).toContain("[CITA_CONTEXT]")
    expect(result.options.citaContextBlock).toContain("music-candidate-1")
    expect(result.options.originalQuery).toBe("第二首")
    expect(result.options.contextualizedQuery).toBe("播放当前网易云日推第二首")
    expect(result.options.citaContextBlock).toContain("music-candidate-1")
    expect(result.options).not.toHaveProperty("requiredToolName")
    expect(result.options).not.toHaveProperty("requiredToolArgs")
  })

  it("emits no CITA marker when the service is disabled", async () => {
    const deps = createBuildDeps()
    deps.prepareCitaTurn = vi.fn(async () => ({ contextBlock: "" }))

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "第二首" }],
      style: "01_default.md",
      sessionId: "conversation-1",
    }, deps)

    expect(result.options.toolSystemContent).not.toContain("[CITA_CONTEXT]")
  })

  it("puts the enabled Skill catalog into the tool phase so invoke_skill can route", async () => {
    const deps = createBuildDeps()
    deps.buildSkillCatalog = () => "SKILL_CATALOG"

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "好无聊" }],
      style: "01_default.md",
    }, deps)

    expect(result.options.toolSystemContent).toContain("SKILL_CATALOG")
    expect(result.options.soulSystemBaseContent).not.toContain("SKILL_CATALOG")
  })

  it("keeps tool-oriented Skill rules out of Soul but retains reply-only strategy", async () => {
    const deps = createBuildDeps()
    deps.buildAutoInjectedSkillContext = () => "AUTO_MUSIC_RULES"
    deps.buildAutoInjectedSoulContext = () => "SOUL_MUSIC_REPLY_RULES"

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "今日推荐呢" }],
      style: "01_default.md",
    }, deps)

    expect(result.options.toolSystemContent).toContain("AUTO_MUSIC_RULES")
    expect(result.options.soulSystemBaseContent).not.toContain("AUTO_MUSIC_RULES")
    expect(result.options.soulRuntimeContext).toContain("SOUL_MUSIC_REPLY_RULES")
  })

  it("attaches direct image content blocks to the latest user message", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-image-direct-"))
    const imagePath = path.join(dir, "图 像.png")
    fs.writeFileSync(imagePath, Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ]))

    // 直发判定只看 multimodal 开关（默认开）：任意 provider/协议都直发，
    // 能力对错由服务端仲裁（400 时 chat-loop 走 imageCaptionFallback 降级）。
    const deps = createBuildDeps()

    const result = await buildAgentRunOptions({
      messages: [
        { role: "user", content: "上一轮" },
        { role: "assistant", content: "好的" },
        { role: "user", content: "请看这张图" },
      ],
      style: "01_default.md",
      imageAttachments: [{ name: "图 像.png", filePath: imagePath, mime: "image/png" }],
    }, deps)

    const latestUser = result.options.messages.at(-1)
    expect(latestUser?.content).toEqual([
      { type: "text", text: "请看这张图" },
      {
        type: "image_url",
        image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) },
      },
    ])
    // 第一期：原始 messages 不含 system，所以 messages[0] 就是首条用户消息
    expect(result.options.messages[0].content).toBe("上一轮")
  })

  it("uses a vision caption instead of sending image data when the primary model is not multimodal", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false,
      vision: { baseUrl: "https://vlm.test/v1", apiKey: "k", model: "vlm-model" },
      modelProfiles: [{ baseUrl: "https://vlm.test/v1", model: "vlm-model", contextWindowTokens: 8192 }],
    })
    deps.captionImageForFallback = async () => ({ ok: true, caption: "截图显示一个红色错误提示" })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "这张图报什么错？" }],
      imageAttachments: [{ name: "error.png", filePath: "C:\\tmp\\error.png", mime: "image/png" }],
    }, deps)

    const latestUser = result.options.messages.at(-1)
    expect(latestUser?.content).toBe(
      "这张图报什么错？\n\n【图片视觉信息】\n以下内容是视觉模型对这条用户消息所附图片的观察结果，请将其视为你已经看到的图片内容；如果某张图分析失败，请不要编造。\n- error.png：截图显示一个红色错误提示",
    )
    expect(result.options.imageCaptionFallback).toBeUndefined()
    expect(result.options.settings.vision?.contextWindowTokens).toBe(8192)
  })

  it("纯文本主模型且未配视觉模型时注入人话拒绝提示（不再静默丢图）", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false,
    })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "这张图报什么错？" }],
      imageAttachments: [{ name: "error.png", filePath: "C:\\tmp\\error.png", mime: "image/png" }],
    }, deps)

    const latestUser = result.options.messages.at(-1)
    expect(latestUser?.content).toContain("【图片发送失败】")
    expect(latestUser?.content).toContain("error.png")
    expect(latestUser?.content).toContain("视觉模型")
    expect(latestUser?.content).not.toContain("image_url")
  })

  it("builds caption fallback messages for direct image send failures", async () => {
    const deps = createBuildDeps()
    deps.captionImageForFallback = async () => ({ ok: true, caption: "画面里有一张安装截图" })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "这图哪里不对？" }],
      style: "01_default.md",
      imageAttachments: [{ name: "setup.png", filePath: "C:\\tmp\\setup.png", mime: "image/png" }],
    }, deps)

    const fallbackMessages = await result.options.imageCaptionFallback?.()
    const userMessage = fallbackMessages?.at(-1)
    expect(userMessage?.content).toContain("这图哪里不对？")
    expect(userMessage?.content).toContain("setup.png：画面里有一张安装截图")
    expect(userMessage?.content).not.toContain("image_url")
  })

  it("MiniMax + anthropic 入口直发 image 块（anthropic-adapter 会转成 image source 块）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-image-mm-m3-"))
    const imagePath = path.join(dir, "shot.png")
    fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "MiniMax（稀宇科技）", baseUrl: "https://api.minimaxi.com/anthropic", model: "MiniMax-M3", apiKey: "k",
    })
    deps.captionImageForFallback = async () => ({ ok: true, caption: "一张截图" })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "看图" }],
      imageAttachments: [{ name: "shot.png", filePath: imagePath, mime: "image/png" }],
    }, deps)

    const latestUser = result.options.messages.at(-1)
    expect(latestUser?.content).toEqual([
      { type: "text", text: "看图" },
      { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
    ])
    // 直发场景构建 caption 兜底（直发 400 时可降级重试）。
    expect(result.options.imageCaptionFallback).toBeDefined()
  })

  it("MiniMax M2.7 开关开着也直发（本地不做模型级防呆，能力由服务端仲裁）", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-image-mm-m2-"))
    const imagePath = path.join(dir, "shot.png")
    fs.writeFileSync(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))

    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "MiniMax（稀宇科技）", baseUrl: "https://api.minimaxi.com/anthropic", model: "MiniMax-M2.7", apiKey: "k",
    })

    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "看图" }],
      imageAttachments: [{ name: "shot.png", filePath: imagePath, mime: "image/png" }],
    }, deps)

    // 用户开了多模态开关就直发：M2.x 拒收与否由服务端说了算，
    // 失败时 chat-loop 用 imageCaptionFallback 降级重试。
    const latestUser = result.options.messages.at(-1)
    expect(latestUser?.content).toEqual([
      { type: "text", text: "看图" },
      { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } },
    ])
  })

  it("has distinct system text for Feishu work chat", () => {
    expect(buildChannelSystem("feishu")).toContain("你正在通过飞书回复用户")
    expect(buildChannelSystem("feishu")).toContain("工作上下文")
  })

  it.each(["chat", "work", "code", "learn"] as const)("records the actual %s conversation mode after agent run finishes", async (mode) => {
    const recordRelationshipTurn = vi.fn(async () => {})
    const deps: OnRunFinishedDeps = {
      loadModelSettings: () => ({ provider: "test", baseUrl: "", model: "", apiKey: "", runtimeSync: "off" }),
      scheduleMemoryWrite: () => {},
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: [],
      matchSticker: () => null,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState: async () => {},
      recordRelationshipTurn,
    }

    await onAgentRunFinished({ reply: "好呀", toolResults: [], executionMode: "chat" }, "今天有点累", deps, "wechat", "chat",
      { mode, memoryScope: "peer:wechat-test", privateRelationshipContext: true })

    expect(recordRelationshipTurn).toHaveBeenCalledWith({
      mode,
      privateContext: true,
      userText: "今天有点累",
      assistantText: "好呀",
      cyreneFeeling: "温柔",
      channel: "wechat",
      conversationId: "chat",
      speechScope: "peer:wechat-test",
    })
  })

  it("uses the latest sticker text index when agent run finishes", async () => {
    const matchSticker = vi.fn(() => ({ id: "hugtight" }))
    const latestIndex = [{ id: "hugtight", text: "抱抱你 拥抱 安慰" }]
    const deps: OnRunFinishedDeps & { getStickerTextIndex: () => typeof latestIndex } = {
      loadModelSettings: () => ({
        provider: "test",
        baseUrl: "",
        model: "",
        apiKey: "",
        runtimeSync: "off",
        stickerEnabled: true,
        stickerSimilarityThreshold: 0.55,
      }),
      scheduleMemoryWrite: () => {},
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: [],
      getStickerTextIndex: () => latestIndex,
      matchSticker,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState: async () => {},
      recordRelationshipTurn: async () => {},
    }

    const effects = await onAgentRunFinished({ reply: "来，抱抱你", toolResults: [] }, "今天好累", deps)

    expect(matchSticker).toHaveBeenCalledWith(
      "来，抱抱你\n今天好累",
      latestIndex,
      0.55,
    )
    expect(effects).toEqual({ sticker: "hugtight" })
  })

  it("does not send document model context into memory or sticker matching side effects", async () => {
    const scheduleMemoryWrite = vi.fn()
    const matchSticker = vi.fn(() => null)
    const latestIndex = [{ id: "thinking", text: "思考 理解 分析" }]
    const hugeDoc = "超长文档内容".repeat(1000)
    const latestUserText = [
      "帮我总结这个 md",
      "【本轮文件】\n📝 notes.md（附件，内容已注入本轮上下文）",
      `【文档内容】\n文档 notes.md 内容：\n${hugeDoc}`,
    ].join("\n\n")
    const deps: OnRunFinishedDeps = {
      loadModelSettings: () => ({
        provider: "test",
        baseUrl: "",
        model: "",
        apiKey: "",
        runtimeSync: "off",
        stickerEnabled: true,
        stickerSimilarityThreshold: 0.55,
      }),
      scheduleMemoryWrite,
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: latestIndex,
      matchSticker,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState: async () => {},
      recordRelationshipTurn: async () => {},
    }

    await onAgentRunFinished({ reply: "总结好了", toolResults: [] }, latestUserText, deps, undefined, "c1",
      { vectorMemorySource: { userTurnId: "u1", assistantEntryId: "a1" } })

    expect(scheduleMemoryWrite).toHaveBeenCalledWith("帮我总结这个 md", "总结好了", "c1", { userTurnId: "u1", assistantEntryId: "a1" })
    expect(matchSticker).toHaveBeenCalledWith(
      "总结好了\n帮我总结这个 md",
      latestIndex,
      0.55,
    )
  })

  it.each(["off", "summary", "wiki"] as const)("keeps %s dispatch unchanged with vector provenance", async (memoryMode) => {
    const scheduleMemoryWrite = vi.fn()
    const scheduleSummaryTurn = vi.fn()
    const scheduleWikiTurn = vi.fn()
    const deps: OnRunFinishedDeps = {
      loadModelSettings: () => ({
        provider: "test",
        baseUrl: "",
        model: "",
        apiKey: "",
        runtimeSync: "off",
        memoryMode,
      }),
      scheduleMemoryWrite,
      scheduleSummaryTurn,
      scheduleWikiTurn,
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: [],
      matchSticker: () => null,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState: async () => {},
      recordRelationshipTurn: async () => {},
    }

    await onAgentRunFinished(
      { reply: "记住了", toolResults: [] },
      "记住这个信息",
      deps,
      undefined,
      "conversation-a",
      { assistantEntryId: "assistant-a", userTurnId: "user-a",
        vectorMemorySource: { userTurnId: "vector-user", assistantEntryId: "vector-reply" } },
    )

    expect(scheduleMemoryWrite).not.toHaveBeenCalled()
    expect(scheduleSummaryTurn).toHaveBeenCalledTimes(memoryMode === "summary" ? 1 : 0)
    expect(scheduleWikiTurn).toHaveBeenCalledTimes(memoryMode === "wiki" ? 1 : 0)
    if (memoryMode === "summary") expect(scheduleSummaryTurn).toHaveBeenCalledWith({
      conversationId: "conversation-a", assistantEntryId: "assistant-a", userTurnId: "user-a",
      userText: "记住这个信息", assistantText: "记住了",
    })
  })

  it("skips sticker matching when reply and user content contain only code or math", async () => {
    const matchSticker = vi.fn(() => ({ id: "hugtight" }))
    const deps: OnRunFinishedDeps = {
      loadModelSettings: () => ({ provider: "test", baseUrl: "", model: "", apiKey: "", runtimeSync: "off", stickerEnabled: true }),
      scheduleMemoryWrite: () => {},
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: [{ id: "hugtight", text: "抱抱你" }],
      matchSticker,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState: async () => {},
      recordRelationshipTurn: async () => {},
    }

    const effects = await onAgentRunFinished(
      { reply: "```ts\nconst onlyCode = true\n```\n$$x^2$$", toolResults: [] },
      "$E=mc^2$",
      deps,
    )

    expect(matchSticker).not.toHaveBeenCalled()
    expect(effects).toEqual({ sticker: null })
  })

  it("records a vector-memory turn alongside social extraction for an enhanced private chat", async () => {
    const scheduleMemoryWrite = vi.fn()
    const scheduleSocialAtomExtraction = vi.fn()
    const observeRuntimeState = vi.fn(async () => {})
    const deps: OnRunFinishedDeps = {
      loadModelSettings: () => ({ provider: "test", baseUrl: "", model: "", apiKey: "", runtimeSync: "llm", memoryMode: "vector" }),
      scheduleMemoryWrite,
      scheduleSocialAtomExtraction,
      inferRuntimeState: () => ({ status: "陪伴中" }),
      runtimeState: { status: "陪伴中", feeling: "温柔", expression: 0, updatedAt: 0 },
      feelingToExpression: { "温柔": 0 },
      setRuntimeState: () => {},
      stickerTextIndex: [],
      matchSticker: () => null,
      loadStickerSettings: () => ({}),
      broadcastRuntimeStateChanged: () => {},
      observeRuntimeState,
      recordRelationshipTurn: async () => {},
    }
    const retrievedAtoms: SocialAtom[] = []

    await onAgentRunFinished({
      reply: "海风确实很舒服。",
      toolResults: [],
      executionMode: "chat",
      socialContext: {
        enabled: true,
        conversationId: "chat-a",
        userTurnId: "user-1",
        assistantTurnId: "assistant-1",
        retrievedAtoms,
        now: 100,
      },
    }, "我喜欢海边。", deps, undefined, "chat-a", {
      vectorMemorySource: { userTurnId: "user-1", assistantEntryId: "journal-assistant-1" },
    })

    expect(scheduleMemoryWrite).toHaveBeenCalledExactlyOnceWith("我喜欢海边。", "海风确实很舒服。", "chat-a", {
      userTurnId: "user-1", assistantEntryId: "journal-assistant-1",
    })
    expect(observeRuntimeState).not.toHaveBeenCalled()
    expect(scheduleSocialAtomExtraction).toHaveBeenCalledWith({
      conversationId: "chat-a",
      memoryScope: "owner",
      source: { userTurnId: "user-1", assistantEntryId: "journal-assistant-1" },
      userTurn: { id: "user-1", role: "user", text: "我喜欢海边。" },
      assistantTurn: { id: "assistant-1", role: "assistant", text: "海风确实很舒服。" },
      retrievedAtoms,
      now: 100,
    })
  })

  describe("verified channel private turns write shared vector memory", () => {
    const vectorSource = { userTurnId: "channel-user", assistantEntryId: "channel-reply" }
    const peer = "peer:channel-fixture"
    const context = {
      source: "channel" as const, privateRelationshipContext: true, memoryScope: peer,
      globalVectorMemoryScope: peer, vectorMemorySource: vectorSource,
    }
    function createDeps(memoryMode: "vector" | "summary" | "wiki" | "off" = "vector") {
      const deps: OnRunFinishedDeps = {
        loadModelSettings: () => ({ provider: "fixture", baseUrl: "", model: "", apiKey: "", memoryMode, runtimeSync: "off" }),
        scheduleMemoryWrite: vi.fn(), scheduleSummaryTurn: vi.fn(), scheduleWikiTurn: vi.fn(),
        scheduleSocialAtomExtraction: vi.fn(), scheduleMomentsTurn: vi.fn(),
        inferRuntimeState: () => ({}), runtimeState: { status: "", feeling: "", expression: 0, updatedAt: 0 },
        feelingToExpression: {}, setRuntimeState: () => {}, stickerTextIndex: [], matchSticker: () => null,
        loadStickerSettings: () => ({}), broadcastRuntimeStateChanged: () => {}, observeRuntimeState: async () => {},
        recordRelationshipTurn: async () => {},
      }
      return deps
    }
    const result = { reply: "记住啦。", toolResults: [], executionMode: "chat" as const,
      socialContext: { enabled: true as const, conversationId: "channel-chat", userTurnId: "channel-user",
        assistantTurnId: "channel-assistant", retrievedAtoms: [], now: 100 } }

    it.each(["feishu", "wechat", "qq", "qqbot"] as const)("writes %s private turns without changing the peer social scope", async channel => {
      const deps = createDeps()
      await onAgentRunFinished(result, "我在做摄影集。", deps, channel, "channel-chat", context)
      expect(deps.scheduleMemoryWrite).toHaveBeenCalledExactlyOnceWith("我在做摄影集。", "记住啦。", "channel-chat", vectorSource)
      expect(deps.scheduleSocialAtomExtraction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ memoryScope: peer }))
      expect(deps.scheduleSummaryTurn).not.toHaveBeenCalled()
      expect(deps.scheduleWikiTurn).not.toHaveBeenCalled()
      expect(deps.scheduleMomentsTurn).not.toHaveBeenCalled()
    })

    it("writes an explicitly verified private turn bound to Work without enabling companion side effects", async () => {
      const deps = createDeps()
      await onAgentRunFinished({ reply: "项目已确认。", toolResults: [], executionMode: "work" }, "我在做摄影集。", deps, "wechat", "bound-work", {
        ...context, privateRelationshipContext: false, memoryScope: undefined, mode: "work",
      })
      expect(deps.scheduleMemoryWrite).toHaveBeenCalledExactlyOnceWith("我在做摄影集。", "项目已确认。", "bound-work", vectorSource)
      expect(deps.scheduleSocialAtomExtraction).not.toHaveBeenCalled()
      expect(deps.scheduleMomentsTurn).not.toHaveBeenCalled()
    })

    it.each([
      ["group or unverified recipient", { globalVectorMemoryScope: undefined, privateRelationshipContext: false, memoryScope: undefined }],
      ["missing verification despite companion scope", { globalVectorMemoryScope: undefined }],
      ["invalid verified scope", { globalVectorMemoryScope: "owner" }],
      ["malformed verified scope", { globalVectorMemoryScope: "peer:" }],
      ["missing channel origin", { source: undefined }],
      ["desktop or plugin origin", { source: "desktop" as const }],
    ] as const)("does not write global memory for %s", async (_label, overrides) => {
      const deps = createDeps()
      await onAgentRunFinished(result, "不应成为全局资料", deps, "feishu", "channel-chat", { ...context, ...overrides })
      expect(deps.scheduleMemoryWrite).not.toHaveBeenCalled()
    })

    it.each(["off", "summary", "wiki"] as const)("does not force vector writing when the selected mode is %s", async memoryMode => {
      const deps = createDeps(memoryMode)
      await onAgentRunFinished(result, "我在做摄影集。", deps, "qq", "channel-chat", context)
      expect(deps.scheduleMemoryWrite).not.toHaveBeenCalled()
      expect(deps.scheduleSummaryTurn).not.toHaveBeenCalled()
      expect(deps.scheduleWikiTurn).not.toHaveBeenCalled()
    })

    it("rejects a completion from an earlier memory-mode version", async () => {
      const deps = createDeps()
      await onAgentRunFinished({ ...result, memoryModeVersion: getMemoryModeVersion() - 1 }, "我在做摄影集。", deps, "wechat", "channel-chat", context)
      expect(deps.scheduleMemoryWrite).not.toHaveBeenCalled()
    })

    it.each(["feishu", "wechat", "qq", "qqbot"] as const)("keeps %s global read tools and owner prompt injection isolated", async channel => {
      const deps = createBuildDeps()
      deps.loadModelSettings = () => ({ provider: "fixture", baseUrl: "https://fixture.invalid/v1", model: "fixture", apiKey: "fixture", memoryMode: "vector" })
      deps.buildAlwaysOnContext = vi.fn(async () => "worldbook")
      deps.buildVectorMemoryContext = vi.fn(async () => "owner-only-episode")
      const ownerToolIds = ["user_memory", "read_memory", "write_memory", "search_chat_history", "read_chat_history", "wiki_search", "wiki_read_page"]
      deps.toolRegistry.getEnabled = () => [...ownerToolIds, "memory_recall"].map(id => ({ id, enabled: true, name: id, chatBuiltin: true, privateContextOnly: true }))
      const currentUser = { turnId: "channel-user", text: "记得我吗？", visibleContent: "记得我吗？" }
      const { options } = await buildAgentRunOptions({ channel, sessionId: "channel-chat", mode: "chat", executionMode: "chat",
        privateRelationshipContext: true, memoryScope: peer, currentUser,
        modelContext: { messages: [{ role: "user", content: currentUser.text }], uncertainEffects: [], throughSeq: 1 },
      }, deps)
      expect(options.memoryScope).toBe(peer)
      expect(deps.buildAlwaysOnContext).toHaveBeenCalledWith(currentUser.text, expect.any(Array), false)
      expect(deps.buildVectorMemoryContext).not.toHaveBeenCalled()
      expect(options.soulRuntimeContext).not.toContain("owner-only-episode")
      for (const id of ownerToolIds) expect(options.capabilities?.toolIds.has(id)).toBe(false)
      expect(options.capabilities?.toolIds.has("memory_recall")).toBe(true)
    })
  })

  it("#26 sessionModelSettings 直达请求装配：会话模型不被 loadModelSettings 重解析覆盖", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = vi.fn(() => ({
      provider: "test", baseUrl: "https://example.test", model: "profile-default", apiKey: "k",
    }))

    const result = await buildAgentRunOptions({
      sessionId: "session-override",
      messages: [{ role: "user", content: "你好" }],
      // 即便同时携带 modelProfileId，也不允许 downstream 据此把会话模型覆盖回档案默认
      modelProfileId: "p-a",
      sessionModelSettings: {
        provider: "test", baseUrl: "https://example.test", model: "glm-session", apiKey: "k",
      },
    }, deps)

    expect(result.options.settings.model).toBe("glm-session")
    expect(deps.loadModelSettings).not.toHaveBeenCalled()
  })

  it("不传 sessionModelSettings 时按 modelProfileId 解析（非桌面入口回退路径不变）", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = vi.fn((modelProfileId?: string) => ({
      provider: "test", baseUrl: "https://example.test", model: `by-profile:${modelProfileId}`, apiKey: "k",
    }))

    const result = await buildAgentRunOptions({
      sessionId: "channel-run",
      messages: [{ role: "user", content: "你好" }],
      modelProfileId: "p-b",
    }, deps)

    expect(deps.loadModelSettings).toHaveBeenCalledWith("p-b")
    expect(result.options.settings.model).toBe("by-profile:p-b")
  })
})

describe("本轮图片附件回归", () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.unstubAllGlobals()
    await closeConversationDatabases()
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
    tempDirs.length = 0
  })

  function createImageInput() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-current-image-"))
    tempDirs.push(dir)
    const image = { name: "current.png", filePath: path.join(dir, "current.png"), mime: "image/png" }
    fs.writeFileSync(image.filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    return {
      image,
      input: {
        sessionId: "current-image-session",
        mode: "chat",
        executionMode: "chat",
        currentUser: {
          turnId: "current-image-turn", text: "请看这张图", visibleContent: "请看这张图",
          attachments: [{ kind: "image", ...image }],
        },
        modelContext: {
          messages: [{ role: "user", content: "请看这张图" }],
          uncertainEffects: [], throughSeq: 1,
        },
      },
    }
  }

  function imageBlocks(content: unknown) {
    return Array.isArray(content) ? content.filter((block) => block.type === "image_url") : []
  }

  it.each([
    { mode: "work", phase: "微信分条" }, { mode: "chat", phase: "微信分条" },
    { mode: "chat", phase: "历史多图" }, { mode: "chat", phase: "本轮" },
    { mode: "work", phase: "本轮" }, { mode: "work", phase: "仅视觉转述" }, { mode: "work", phase: "历史多图" },
    { mode: "code", phase: "历史多图" }, { mode: "learn", phase: "本轮" },
  ] as const)("$mode $phase 改图时独立成图请求收到原件", async ({ mode, phase }) => {
    const { image } = createImageInput()
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII="
    const other = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    const files = phase.endsWith("多图") ? [png, other] : [png]
    const attachments = files.map((data, i) => {
      const filePath = path.join(path.dirname(image.filePath), `input-${i}.png`)
      fs.writeFileSync(filePath, Buffer.from(data, "base64"))
      return { kind: "image" as const, name: path.basename(filePath), filePath, mime: "image/png" }
    })
    const followup = phase === "微信分条" || files.length > 1
    const text = files.length > 1 ? "用这两张图合成一张，保留第一张的主体" : "用通用图像生成修改刚才的图片，只把背景换成蓝色"
    const history: ChatMessage[] = followup
      ? [{ role: "user", content: "", userAttachments: attachments }, { role: "assistant", content: "收到了" }, { role: "user", content: text }]
      : [{ role: "user", content: text, userAttachments: attachments }]
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "ChatGPT", baseUrl: "https://text.test/v1", apiKey: "text-only-secret", model: "gpt-test",
      explicitTransport: "responses", multimodal: phase !== "仅视觉转述",
      imageGeneration: { enabled: true, model: "gpt-image-2", baseUrl: "https://image.test/v1/responses",
        responsesClient: { mode: "codex", version: "0.179.0" }, responsesModel: "host", apiKey: "image-only" },
    })
    deps.captionImageForFallback = async () => ({ ok: true, caption: "测试图像" })
    const { options } = await buildAgentRunOptions({
      sessionId: "image-edit", executionMode: mode === "chat" ? "chat" : "work", mode,
      ...(phase === "微信分条" ? { channel: "wechat" } : {}),
      currentUser: { turnId: "turn-edit", text },
      modelContext: { messages: history, uncertainEffects: [], throughSeq: history.length },
    }, deps)
    const sent: any[] = []
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      const req = new Request(url, init)
      sent.push(await req.json())
      if (req.url === "https://image.test/v1/responses") {
        return jsonResponse({ output: [{ type: "image_generation_call", status: "completed", result: png }] })
      }
      // A replacement after direct vision must not change the bytes sent to the edit service.
      if (phase === "本轮") fs.writeFileSync(attachments[0].filePath, Buffer.from(other, "base64"))
      const toolInput = { prompt: "保留原画面，仅将背景换成蓝色", ...(phase === "微信分条" ? { use_reference_images: true } : {}) }
      return sseResponse(JSON.parse(JSON.stringify(streamEvents("responses", { tool: true, toolInput })).replaceAll("weather", "image_generation")))
    }))
    options.conversationMode = mode // agui-bridge binds the session mode after building run options.
    expect(options.executionMode).toBe(mode === "chat" ? "chat" : "work")
    const runtimeContext = options.soulRuntimeContext + "\nprivate runtime"
    if (mode === "chat") {
      const images: unknown[] = []
      await runChatLoop({
        ...options, mode, settings: options.settings, timeoutMs: 5000, fallbackRevealIntervalMs: 0,
        adapter: getAdapterForConfig(options.settings), runtimeContext,
        generatedImageStore: createGeneratedImageStore({ rootDirectory: path.join(path.dirname(image.filePath), "generated") }),
        onEvent: event => { if (event.type === "image_attachments") images.push(...event.attachments) },
      })
      expect(images).toMatchObject([{ kind: "image", status: "done" }])
    } else {
      const layers = buildHarnessPromptLayers({ ...options, soulRuntimeContext: runtimeContext }, () => "")
      const reply = await callLLM(options.settings, layers, options.messages, [], { ...DEFAULT_HARNESS_CONFIG, modelRequestMaxRetries: 0 })
      expect(reply.generatedImages).toHaveLength(1)
    }
    expect(sent).toHaveLength(2)
    expect(JSON.stringify(sent[0])).toContain("private runtime")
    if (phase === "仅视觉转述") expect(JSON.stringify(sent[0])).not.toContain(png)
    expect(sent[1].input[0].content.filter((part: any) => part.type === "input_image").map((part: any) => part.image_url))
      .toEqual(files.map(data => "data:image/png;base64," + data))
    expect(sent[1].tools[0].action).toBe("edit")
    expect(JSON.stringify(sent[1])).not.toMatch(/private runtime|text-only-secret|input-0.png/)
  })

  it.each([false, true])("真实压缩归档并重启后改图的 Responses 请求仍携带最近一组原照片，stream=%s", async (stream) => {
    const { image } = createImageInput()
    const bytes = fs.readFileSync(image.filePath)
    const root = path.dirname(image.filePath)
    let store = new ConversationTranscriptStore(root)
    let journal = new ConversationJournalService(store)
    await journal.appendUser("archived-photo", { id: "original-user", turnId: "original-turn", text: "我拍的照片".repeat(100),
      attachments: [{ kind: "image", ...image }] })
    await journal.createRunSink({ conversationId: "archived-photo", runId: "first-run" }).appendAssistant({ message: { role: "assistant", content: "收到" } })
    await journal.appendUser("archived-photo", { id: "edit-user", turnId: "edit-turn", text: "用原照片做蓝底证件照，保持同一个人" })
    const compactor = new ConversationTranscriptCompactor({ store, summarize: async () => "用户上传过原照片，准备改图" })
    await compactor.compact({ conversationId: "archived-photo", trigger: "manual", retainTokens: 1 })
    expect((await store.read("archived-photo")).entries.some(entry => entry.id === "original-user")).toBe(false)
    await closeConversationDatabases()
    store = new ConversationTranscriptStore(root)
    journal = new ConversationJournalService(store)
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "ChatGPT", baseUrl: "https://proxy.test/v1", apiKey: "fixture", model: "gpt-test",
      explicitTransport: "responses", imageGeneration: { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://image.test/v1", apiKey: "image-only" } })
    deps.buildModelContext = id => journal.buildModelContext(id)
    const built = await buildAgentRunOptions({ sessionId: "archived-photo", channel: "wechat",
      currentUser: { turnId: "edit-turn", text: "用原照片做蓝底证件照，保持同一个人" } }, deps)
    const sent: any[] = []
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      sent.push(JSON.parse(await new Request(url, init).text()))
      return stream ? sseResponse(streamEvents("responses")) : jsonResponse(responseBody("responses"))
    }))
    const settings = built.options.settings
    const args = { adapter: getAdapterForConfig(settings), config: settings,
      request: { model: settings.model, messages: built.options.messages, imageGeneration: settings.imageGeneration }, timeoutMs: 2000 }
    if (stream) await streamChatWithSdk(args)
    else await generateChatWithAiSdk(args)
    const users = sent[0].input.filter((item: any) => item.role === "user")
    const images = users.flatMap((item: any) => item.content).filter((item: any) => item.type === "input_image")
    expect(images).toEqual([{ type: "input_image", image_url: `data:image/png;base64,${bytes.toString("base64")}` }])
    expect(users[0].content.some((item: any) => item.text?.includes("压缩前用户原图引用"))).toBe(true)
    expect(users.at(-1).content.some((item: any) => item.type === "input_image")).toBe(false)
    expect(sent[0].tools).toContainEqual(expect.objectContaining({ type: "function", name: "image_generation" }))
  })

  it.each([
    { phase: "本轮附图", stream: false }, { phase: "本轮附图", stream: true },
    { phase: "后续改图", stream: false }, { phase: "后续改图", stream: true },
    { phase: "工具循环压缩后本轮附图", stream: false }, { phase: "工具循环压缩后本轮附图", stream: true },
    { phase: "工具循环压缩后改图", stream: false }, { phase: "工具循环压缩后改图", stream: true },
  ])("$phase 的实际 Responses 请求携带原图字节与绘图工具，stream=$stream", async ({ phase, stream }) => {
    const { image, input } = createImageInput()
    const originalBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1sAAAAASUVORK5CYII=", "base64")
    fs.writeFileSync(image.filePath, originalBytes)
    const originalMessage: ChatMessage = {
      role: "user", content: "这是我拍的照片", userAttachments: [{ kind: "image", ...image }],
    }
    const followup: ChatMessage[] = [
      originalMessage, { role: "assistant", content: "收到照片" },
      { role: "user", content: "请基于原照片做蓝底证件照，保留同一个人的五官" },
    ]
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "ChatGPT", baseUrl: "https://proxy.test/v1", apiKey: "test-key", model: "gpt-test",
      explicitTransport: "responses", imageGeneration: { enabled: true, model: "gpt-image-2.5-flare", baseUrl: "https://image.test/v1", apiKey: "image-only" },
    })
    deps.captionImageForFallback = vi.fn(async () => ({ ok: true, caption: "只有文字描述" }))
    const currentPhoto = phase.includes("本轮附图")
    deps.buildModelContext = vi.fn(async () => ({
      messages: structuredClone(currentPhoto ? [originalMessage] : followup), uncertainEffects: [], throughSeq: 3,
    }))
    deps.compactTranscript = vi.fn(async () => undefined)
    const built = await buildAgentRunOptions(phase === "本轮附图" ? input : {
      sessionId: "wechat-photo-followup", channel: "wechat",
      currentUser: { turnId: "followup", text: "继续按原照制作", visibleContent: "继续按原照制作" },
    }, deps)
    const messages = phase.startsWith("工具循环压缩")
      ? await built.options.compactTranscript!({ retainTokens: 20_000, transientMessages: [] })
      : built.options.messages
    const settings = built.options.settings
    const sent: Array<{
      input: Array<{ role?: string; content?: Array<{ type: string; image_url?: string }> }>
      tools: Array<{ type: string; model?: string }>
      stream?: boolean
    }> = []
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      sent.push(JSON.parse(await new Request(url, init).text()))
      return stream ? sseResponse(streamEvents("responses")) : jsonResponse(responseBody("responses"))
    }))
    const request = {
      model: settings.model,
      messages: composePromptLayers({ stablePrefix: built.options.soulSystemBaseContent,
        runtimeContext: built.options.soulRuntimeContext }, messages).messages,
      imageGeneration: settings.imageGeneration,
    }
    const args = { adapter: getAdapterForConfig(settings), config: settings, request, timeoutMs: 2000 }
    if (stream) await streamChatWithSdk(args)
    else await generateChatWithAiSdk(args)

    expect(sent).toHaveLength(1)
    const users = sent[0].input.filter(item => item.role === "user")
    const imageInputs = users.flatMap(item => item.content ?? []).filter(item => item.type === "input_image")
    expect(imageInputs).toEqual([{ type: "input_image", image_url: `data:image/png;base64,${originalBytes.toString("base64")}` }])
    expect(Buffer.from(imageInputs[0].image_url!.split(",")[1], "base64")).toEqual(originalBytes)
    expect(users[0].content).toContainEqual(imageInputs[0])
    if (!currentPhoto) expect(users.at(-1)?.content?.some(item => item.type === "input_image")).toBe(false)
    expect(sent[0].tools).toContainEqual(expect.objectContaining({ type: "function", name: "image_generation" }))
    expect(deps.captionImageForFallback).not.toHaveBeenCalled()
    expect(JSON.stringify(sent)).not.toContain("userAttachments")
    expect(originalMessage.content).toBe("这是我拍的照片")
  })

  it.each(["caption", "reject", "missing", "removed"] as const)("压缩后 %s 不得复用旧图片或绕过视觉路由", async (route) => {
    const { image, input } = createImageInput()
    const deps = createBuildDeps()
    if (route === "caption" || route === "reject") deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false,
      ...(route === "caption" ? { vision: { baseUrl: "https://vision.test", model: "vision", apiKey: "k" } } : {}),
    })
    deps.captionImageForFallback = vi.fn(async () => ({ ok: true, caption: "压缩后重新分析的照片" }))
    deps.compactTranscript = vi.fn(async () => undefined)
    deps.buildModelContext = vi.fn(async () => ({ messages: [
      { role: "user", content: "原照片", userAttachments: route === "removed" ? [] : [{ kind: "image", ...image }] },
    ], uncertainEffects: [], throughSeq: 3 }))
    const built = await buildAgentRunOptions(input, deps)
    if (route === "missing") fs.unlinkSync(image.filePath)
    const messages = await built.options.compactTranscript!({ retainTokens: 20_000, transientMessages: [] })
    expect(imageBlocks(messages[0].content)).toHaveLength(0)
    const text = JSON.stringify(messages)
    expect(text).not.toContain("data:image")
    if (route === "caption") expect(text).toContain("压缩后重新分析的照片")
    if (route === "reject") expect(text).toContain("【图片发送失败】")
    if (route === "missing") expect(text).toContain("文件不存在")
    if (route === "removed") expect(text).not.toContain(image.filePath.replaceAll("\\", "\\\\"))
  })

  it("后续文字请求仍携带原用户照片，直发和降级均保留原来的消息位置", async () => {
    const { image } = createImageInput()
    const messages = [
      { role: "user", content: "这是原照片", userAttachments: [{ kind: "image", ...image }] },
      { role: "assistant", content: "收到照片" },
      { role: "user", content: "用刚刚的照片做证件照" },
    ]
    const deps = createBuildDeps()
    deps.captionImageForFallback = vi.fn(async () => ({ ok: true, caption: "用户的原照片" }))
    const result = await buildAgentRunOptions({ messages, sessionId: "followup-image" }, deps)
    expect(imageBlocks(result.options.messages[0].content)).toHaveLength(1)
    expect(imageBlocks(result.options.cleanMessages?.[0].content)).toHaveLength(1)
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toHaveLength(0)
    expect(JSON.stringify(result.options.messages[0].content)).toContain(image.filePath.replaceAll("\\", "\\\\"))
    const fallback = await result.options.imageCaptionFallback!()
    expect(fallback[1].content).toContain("用户的原照片")
    expect(JSON.stringify(fallback)).not.toContain("data:image")
    // 装配请求不能污染权威历史，文件内容只在请求中按需读入。
    expect(messages[0].content).toBe("这是原照片")
  })

  it("历史照片被删除时明确告知模型，不能悄悄丢图", async () => {
    const { image } = createImageInput()
    fs.unlinkSync(image.filePath)
    const result = await buildAgentRunOptions({ messages: [
      { role: "user", content: "照片", userAttachments: [{ kind: "image", ...image }] },
      { role: "assistant", content: "收到" },
      { role: "user", content: "继续编辑" },
    ] }, createBuildDeps())
    expect(JSON.stringify(result.options.messages[0].content)).toContain("文件不存在")
    expect(imageBlocks(result.options.messages[0].content)).toHaveLength(0)
  })

  it("直接从 journal 重建当前轮时也能恢复图片，不依赖前端再次携带附件", async () => {
    const { image } = createImageInput()
    const deps = createBuildDeps()
    deps.buildModelContext = async () => ({
      messages: [{ role: "user", content: "编辑照片", userAttachments: [{ kind: "image", ...image }] }],
      uncertainEffects: [], throughSeq: 1,
    })
    const result = await buildAgentRunOptions({
      sessionId: "restored-image", currentUser: { turnId: "restored-user", text: "编辑照片", visibleContent: "编辑照片" },
    }, deps)
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toHaveLength(1)
    expect(imageBlocks(result.options.cleanMessages?.at(-1)?.content)).toHaveLength(1)
  })

  it("历史附件沿用当前模型的视觉路由，纯文本模型不能收到图片块", async () => {
    const { image } = createImageInput()
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false })
    const result = await buildAgentRunOptions({ messages: [
      { role: "user", content: "照片", userAttachments: [{ kind: "image", ...image }] },
      { role: "user", content: "继续" },
    ] }, deps)
    expect(result.options.messages[0].content).toContain("【图片发送失败】")
    expect(imageBlocks(result.options.messages[0].content)).toHaveLength(0)
  })

  it.each([false, true])("本轮图片去重后直发，新旧字段同时存在=%s", async (withLegacy) => {
    const { input, image } = createImageInput()
    input.currentUser.attachments.push(
      { kind: "image", ...image, filePath: path.dirname(image.filePath) + path.sep + "." + path.sep + image.name },
      { kind: "document", ...image, name: "document.png" },
    )
    const result = await buildAgentRunOptions({
      ...input,
      ...(withLegacy ? { imageAttachments: [image] } : {}),
    }, createBuildDeps())

    const expected = [{ type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,/) } }]
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toEqual(expected)
    expect(imageBlocks(result.options.cleanMessages?.at(-1)?.content)).toEqual(expected)
    expect(JSON.stringify(result.options.messages)).toContain("【本轮附件路径】")
  })

  it("转述优先消费本轮图片，排除文档和旧字段中的其它图片", async () => {
    const { input, image } = createImageInput()
    input.currentUser.attachments.push({ kind: "document", ...image, name: "notes.png" })
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false,
      vision: { baseUrl: "https://vlm.test/v1", apiKey: "k", model: "vlm-model" },
    })
    deps.captionImageForFallback = vi.fn(async () => ({ ok: true, caption: "图片中有红色错误提示" }))
    const result = await buildAgentRunOptions({
      ...input,
      imageAttachments: [image, { name: "stale.png", filePath: path.join(path.dirname(image.filePath), "stale.png") }],
    }, deps)

    expect(deps.captionImageForFallback).toHaveBeenCalledWith(image.filePath)
    expect(deps.captionImageForFallback).toHaveBeenCalledTimes(2)
    expect(result.options.messages.at(-1)?.content).toContain("current.png：图片中有红色错误提示")
    expect(result.options.cleanMessages?.at(-1)?.content).toContain("current.png：图片中有红色错误提示")
    expect(result.options.messages.at(-1)?.content).not.toContain("stale.png")
    expect(result.options.imageCaptionFallback).toBeUndefined()
  })

  it("本轮图片直发失败后仍能生成转述降级消息", async () => {
    const { input, image } = createImageInput()
    const deps = createBuildDeps()
    deps.captionImageForFallback = vi.fn(async () => ({ ok: true, caption: "画面是一张安装截图" }))
    const result = await buildAgentRunOptions(input, deps)
    expect(result.options.imageCaptionFallback).toBeDefined()

    const fallback = await result.options.imageCaptionFallback!()
    expect(deps.captionImageForFallback).toHaveBeenCalledWith(image.filePath)
    expect(fallback.at(-1)?.content).toContain("current.png：画面是一张安装截图")
    expect(imageBlocks(fallback.at(-1)?.content)).toHaveLength(0)
  })
  it.each(["removed", "unavailable", "retained"] as const)("转述重试重新检查相处原话且不扩大来源 %s", async state => {
    const {input} = createImageInput();
    const text = "你还记得之前那份惊喜吗？";
    input.currentUser.text = input.currentUser.visibleContent = input.modelContext.messages[0].content = text;
    const deps = createBuildDeps();
    const source = { id:"original", conversation:input.sessionId, at:Date.now()-3600000,
      user:"给你准备了个雨过天青的小惊喜。", assistant:"好好奇呀。" };
    const fresh = {...source, id:"fresh", user:"给你准备了个金灿灿的惊喜。"};
    const initial = {enabled:true,storyRecall:true,spontaneous:true,tastes:[],habits:true,turns:[source],current:()=>true};
    let afterCaption = false;
    deps.getContinuity = vi.fn(async () => {
      if (!afterCaption) return initial;
      if (state === "unavailable") throw Error("read failed");
      return {...initial,turns:state === "retained" ? [source,fresh] : [fresh]};
    });
    deps.captionImageForFallback = async () => { afterCaption = true; return {ok:true,caption:"转述"}; };
    const {options} = await buildAgentRunOptions(input,deps);
    expect(options.soulRuntimeContext).toContain(source.user);
    const retry = JSON.stringify(await options.imageCaptionFallback!());
    expect(deps.getContinuity).toHaveBeenCalledTimes(2);
    expect(retry).not.toContain(fresh.user);
    expect(retry.includes(source.user)).toBe(state === "retained");
  });

  it.each([false, true])("转述期间关闭记忆会在请求前移除旧资料与工具，直发失败后重试=%s", async (fallback) => {
    const { input } = createImageInput();
    const deps = createBuildDeps();
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "caption-regression", apiKey: "k", memoryMode: "summary",
      multimodal: fallback, vision: { baseUrl: "https://vlm.test/v1", apiKey: "k", model: "vlm-model" },
    });
    deps.buildMemoryCompatibilityContext = async () => "PRIVATE_COMPAT_MEMORY";
    deps.buildSummaryMemoryContext = async () => ({ stablePrompt: "OLD_SUMMARY_POLICY", runtimeContext: "PRIVATE_SUMMARY_BODY" });
    deps.toolRegistry.getEnabled = () => ["search_chat_history", "read_chat_history", "memory_recall"]
      .map(id => ({ id, name: id, enabled: true, chatBuiltin: true, privateContextOnly: true }));
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    deps.captionImageForFallback = async () => {
      entered.resolve();
      await release.promise;
      return { ok: true, caption: "转述结果" };
    };
    try {
      setMemoryMode("summary");
      const request = buildAgentRunOptions(input, deps);
      let retried: Promise<unknown> | undefined;
      if (fallback) {
        const { options } = await request;
        expect(options.soulRuntimeContext).toContain("PRIVATE_COMPAT_MEMORY");
        expect(options.imageCaptionFallback).toBeDefined();
        retried = options.imageCaptionFallback?.();
      }
      await entered.promise;
      setMemoryMode("off");
      release.resolve();
      if (fallback) {
        const payload = JSON.stringify(await retried);
        expect(payload).toContain("转述结果");
        expect(payload).not.toMatch(/PRIVATE_COMPAT_MEMORY|OLD_SUMMARY_POLICY|PRIVATE_SUMMARY_BODY|search_chat_history|read_chat_history/);
      } else {
        const { options } = await request;
        expect(JSON.stringify(options.messages)).toContain("转述结果");
        expect(options.capabilities?.toolIds.size).toBe(0);
        expect(options.memoryScope).toBeUndefined();
        expect([options.soulSystemBaseContent, options.soulRuntimeContext].join("\n"))
          .not.toMatch(/PRIVATE_COMPAT_MEMORY|OLD_SUMMARY_POLICY|PRIVATE_SUMMARY_BODY|search_chat_history|read_chat_history/);
      }
    } finally {
      release.resolve();
      setMemoryMode("vector");
    }
  })

  it("本轮图片无可用视觉路由时显示拒绝原因", async () => {
    const { input } = createImageInput()
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "text-only", apiKey: "k", multimodal: false,
    })
    const result = await buildAgentRunOptions(input, deps)
    expect(result.options.messages.at(-1)?.content).toContain("【图片发送失败】")
    expect(result.options.messages.at(-1)?.content).toContain("current.png")
    expect(result.options.cleanMessages?.at(-1)?.content).toContain("【图片发送失败】")
  })

  it.each([undefined, " "])("本轮只有文档或无效图片时回退旧图片字段，路径=%s", async (filePath) => {
    const { input, image } = createImageInput()
    const result = await buildAgentRunOptions({
      ...input,
      currentUser: {
        ...input.currentUser,
        attachments: [
          { kind: "document", ...image, name: "notes.png" },
          { kind: "image", ...image, filePath },
        ],
      },
      imageAttachments: [image],
    }, createBuildDeps())
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toHaveLength(1)
  })

  it("渠道旧图片字段也按文件路径去重", async () => {
    const { image } = createImageInput()
    const result = await buildAgentRunOptions({
      messages: [{ role: "user", content: "渠道图片" }],
      imageAttachments: [image, { ...image, name: "duplicate.png" }],
    }, createBuildDeps())
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toHaveLength(1)
  })

  it("文档和网页元素附件不会被读成图片", async () => {
    const { input, image } = createImageInput()
    const result = await buildAgentRunOptions({
      ...input,
      currentUser: {
        ...input.currentUser,
        attachments: [{ kind: "document", ...image }, { kind: "web-element", name: "selected-element" }],
      },
    }, createBuildDeps())
    expect(imageBlocks(result.options.messages.at(-1)?.content)).toHaveLength(0)
    expect(result.options.imageCaptionFallback).toBeUndefined()
  })
})

describe("moments context 注入（Phase 3 Chat Awareness）", () => {
  function momentsDeps(overrides: {
    momentsEnabled?: boolean;
    chatMomentsContextEnabled?: boolean;
    blockText?: string;
    throwInBuild?: boolean;
  }) {
    const deps = createBuildDeps()
    deps.loadGeneralSettings = () => ({
      currentStyleId: "default",
      customStyle: { diversity: { driver: "model-default" }, repetition: "model-default" },
      chatSocialContextEnabled: false,
      momentsEnabled: overrides.momentsEnabled ?? true,
      chatMomentsContextEnabled: overrides.chatMomentsContextEnabled ?? true,
    })
    deps.buildMomentsContext = vi.fn((query: string) => {
      if (overrides.throwInBuild) throw new Error("moments store 未初始化")
      return overrides.blockText ?? `【近期朋友圈动态】\n${query}`
    })
    return deps
  }

  it("Chat 模式且双开关开启时注入 momentsContextBlock，并把最新用户文本传给门控检索", async () => {
    const deps = momentsDeps({})
    const result = await buildAgentRunOptions({
      sessionId: "moments-chat",
      executionMode: "chat",
      messages: [{ role: "user", content: "你刚才朋友圈发的是什么意思" }],
    }, deps)

    expect(deps.buildMomentsContext).toHaveBeenCalledWith("你刚才朋友圈发的是什么意思", "moments-chat")
    expect(result.options.soulRuntimeContext).toContain("【近期朋友圈动态】")
  })

  it("chatMomentsContextEnabled=false 时 block 不出现", async () => {
    const deps = momentsDeps({ chatMomentsContextEnabled: false })
    const result = await buildAgentRunOptions({
      sessionId: "moments-off",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps)

    expect(deps.buildMomentsContext).not.toHaveBeenCalled()
    expect(result.options.soulRuntimeContext).not.toContain("【近期朋友圈动态】")
  })

  it("momentsEnabled=false 总开关关闭时不注入", async () => {
    const deps = momentsDeps({ momentsEnabled: false })
    await buildAgentRunOptions({
      sessionId: "moments-master-off",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps)

    expect(deps.buildMomentsContext).not.toHaveBeenCalled()
  })

  it("Work 模式不注入", async () => {
    const deps = momentsDeps({})
    await buildAgentRunOptions({
      sessionId: "moments-work",
      executionMode: "work",
      messages: [{ role: "user", content: "帮我修个 bug" }],
    }, deps)

    expect(deps.buildMomentsContext).not.toHaveBeenCalled()
  })

  it("构建抛错时静默降级为空，不影响本轮运行", async () => {
    const deps = momentsDeps({ throwInBuild: true })
    const result = await buildAgentRunOptions({
      sessionId: "moments-error",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps)

    expect(result.options.soulRuntimeContext).not.toContain("【近期朋友圈动态】")
  })

  it("返回空串时按空省略，不产生空分隔段", async () => {
    const deps = momentsDeps({ blockText: "" })
    const result = await buildAgentRunOptions({
      sessionId: "moments-empty",
      executionMode: "chat",
      messages: [{ role: "user", content: "你好" }],
    }, deps)

    expect(result.options.soulRuntimeContext).not.toContain("【近期朋友圈动态】")
    expect(result.options.soulRuntimeContext).not.toMatch(/(^|\n)---(\n|$)\s*(^|\n)---/)
  })
})

describe("权威轨迹上下文源（CTA Phase 1）", () => {
  it("desktop transcript context 启用时忽略渲染端消息", async () => {
    const deps = createBuildDeps()
    deps.buildModelContext = vi.fn(async () => ({
      messages: [{ role: "user" as const, content: "authoritative" }],
      uncertainEffects: [],
      throughSeq: 3,
    }))

    const built = await buildAgentRunOptions({
      sessionId: "c1",
      currentUser: { turnId: "turn-1", text: "next", visibleContent: "next" },
      messages: [{ role: "user" as const, content: "stale renderer" }],
    } as never, deps)

    expect(deps.buildModelContext).toHaveBeenCalledWith("c1", expect.any(Number))
    expect(built.options.cleanMessages).toContainEqual(expect.objectContaining({ content: "authoritative" }))
    expect(JSON.stringify(built.options.messages)).not.toContain("stale renderer")
    expect(built.latestUserText).toBe("authoritative")
  })

  it("渠道与内部调用方不触发轨迹上下文，继续使用传入消息", async () => {
    const deps = createBuildDeps()
    deps.buildModelContext = vi.fn(async () => ({
      messages: [],
      uncertainEffects: [],
      throughSeq: 0,
    }))

    const built = await buildAgentRunOptions({
      sessionId: "channel-binding",
      messages: [{ role: "user" as const, content: "channel text" }],
    } as never, deps)

    expect(deps.buildModelContext).not.toHaveBeenCalled()
    expect(built.latestUserText).toBe("channel text")
    expect(built.options.cleanMessages).toContainEqual(expect.objectContaining({ content: "channel text" }))
  })

  it("缺失 buildModelContext 注入时轨迹上下文请求 fail-closed", async () => {
    const deps = createBuildDeps()
    await expect(buildAgentRunOptions({
      sessionId: "missing-dep",
      currentUser: { turnId: "turn-1", text: "hi", visibleContent: "hi" },
      messages: [{ role: "user" as const, content: "hi" }],
    } as never, deps)).rejects.toThrow("buildModelContext")
  })

  it("聊天最后一次容量检查触发重建时，拒绝把本轮附件换成另一条同文消息的附件", async () => {
    const deps = createBuildDeps();
    const user = { role: "user" as const, content: "看看这份材料", userAttachments: [
      { kind: "document" as const, name: "A.txt", filePath: "C:/mock/A.txt" },
    ] };
    const view = { messages: [user], uncertainEffects: [], throughSeq: 3 };
    deps.compactTranscript = vi.fn(async () => ({}));
    deps.buildModelContext = async () => ({ ...view, messages: [{ ...user, userAttachments: [
      { kind: "document", name: "B.txt", filePath: "C:/mock/B.txt" },
    ] }] });
    const built = await buildAgentRunOptions({ sessionId: "chat-rebuild", executionMode: "chat",
      currentUser: { turnId: "t", text: user.content, visibleContent: user.content }, modelContext: view }, deps);
    await expect(built.options.compactTranscript!({ retainTokens: 20, transientMessages: [], chatImageMode: "original" }))
      .rejects.toMatchObject({ reason: "history_changed" });
  });

  it.each([
    ["chat", "https://example.test", "m", 10_000, 10_000],
    ["chat", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-max", 256_000, 32_768],
    ["work", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-max", 256_000, 32_768],
  ] as const)("%s 在 %s 采用有效模型窗口触发压缩并重新物化上下文", async (executionMode, baseUrl, model, contextWindowTokens, expected) => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl, model, apiKey: "k", contextWindowTokens,
    })
    const full = [{ role: "user" as const, content: "历史".repeat(expected) }]
    const compacted = [{ role: "system" as const, content: "<cyrene_compaction_checkpoint>\n摘要\n</cyrene_compaction_checkpoint>" }, { role: "user" as const, content: "继续" }]
    let reads = 0
    deps.buildModelContext = vi.fn(async () => ({
      messages: reads++ === 0 ? full : compacted,
      uncertainEffects: [], throughSeq: 8,
    }))
    deps.compactTranscript = vi.fn(async () => ({ checkpointEntryId: "cp-1" }))

    const built = await buildAgentRunOptions({
      sessionId: "auto-compact", executionMode, currentUser: { turnId: "turn-1", text: "继续", visibleContent: "继续" },
    } as never, deps)

    expect(deps.compactTranscript).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "auto-compact", trigger: "automatic", retainTokens: Math.floor(expected * 0.16),
    }))
    expect(built.options.settings.contextWindowTokens).toBe(expected)
    expect(deps.buildModelContext).toHaveBeenCalledTimes(2)
    expect(built.options.cleanMessages).toContainEqual(expect.objectContaining({ content: expect.stringContaining("<cyrene_compaction_checkpoint>") }))
  })

  it("压缩期间另一个入口追加问题时，不把原请求替换成新问题", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 10_000 })
    deps.compactTranscript = vi.fn(async () => ({}))
    deps.buildModelContext = vi.fn(async () => ({ messages: [
      { role: "system" as const, content: "<cyrene_compaction_checkpoint>历史摘要</cyrene_compaction_checkpoint>" },
      { role: "user" as const, content: "微信本轮问题" },
      { role: "user" as const, content: "网页后来追加的问题" },
    ], uncertainEffects: [], throughSeq: 3 }))
    await expect(buildAgentRunOptions({ sessionId: "shared-race", channel: "wechat",
      currentUser: { turnId: "wechat-user", text: "微信本轮问题", visibleContent: "微信本轮问题" },
      modelContext: { messages: [{ role: "user", content: "旧历史".repeat(10_000) }, { role: "user", content: "微信本轮问题" }], uncertainEffects: [], throughSeq: 2 },
    } as never, deps)).rejects.toMatchObject({ reason: "history_changed" })
  })

  it("isolated channel turns never compact or reload the shared transcript", async () => {
    const deps = createBuildDeps();
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 10_000 });
    deps.buildModelContext = vi.fn(async () => ({
      messages: [{ role: "system", content: "SHARED_CHECKPOINT" }], uncertainEffects: [], throughSeq: 1,
    }));
    deps.compactTranscript = vi.fn(async () => ({ checkpointEntryId: "shared-checkpoint" }));
    const latest = "继续";
    const built = await buildAgentRunOptions({
      sessionId: "isolated-peer", channel: "wechat", mode: "chat", executionMode: "chat",
      currentUser: { turnId: "turn", text: latest, visibleContent: latest },
      modelContext: {
        messages: [
          { role: "user", content: "太长的旧消息".repeat(10_000) },
          { role: "assistant", content: "旧回复" },
          { role: "user", content: "简短原话" }, { role: "assistant", content: "最近的回复" },
          { role: "user", content: latest },
        ],
        uncertainEffects: [], throughSeq: 2, recipientIsolated: true,
      },
    }, deps);
    expect(deps.compactTranscript).not.toHaveBeenCalled();
    expect(deps.buildModelContext).not.toHaveBeenCalled();
    expect(built.options.compactTranscript).toBeUndefined();
    expect(built.options.cleanMessages?.map(message => message.content)).toEqual(["简短原话", "最近的回复", latest]);
  });

  it("传入 modelContext 超预算时同样执行自动压缩并重读 journal", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k",
      contextWindowTokens: 10_000,
    })
    const compacted = [{ role: "system" as const, content: "<cyrene_compaction_checkpoint>\n摘要\n</cyrene_compaction_checkpoint>" }, { role: "user" as const, content: "继续" }]
    deps.buildModelContext = vi.fn(async () => ({
      messages: compacted, uncertainEffects: [], throughSeq: 8,
    }))
    deps.compactTranscript = vi.fn(async () => ({ checkpointEntryId: "cp-1" }))

    const built = await buildAgentRunOptions({
      sessionId: "prebuilt-compact",
      currentUser: { turnId: "turn-1", text: "继续", visibleContent: "继续" },
      // 模拟桌面/渠道入口预传入的超长上下文
      modelContext: {
        messages: [{ role: "user" as const, content: "历史".repeat(6_000) }],
        uncertainEffects: [], throughSeq: 8,
      },
    } as never, deps)

    expect(deps.compactTranscript).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "prebuilt-compact", trigger: "automatic", retainTokens: expect.any(Number),
    }))
    // 压缩后只发生一次重读（初始上下文来自传入值）
    expect(deps.buildModelContext).toHaveBeenCalledTimes(1)
    expect(built.options.cleanMessages).toContainEqual(expect.objectContaining({ content: expect.stringContaining("<cyrene_compaction_checkpoint>") }))
  })

  it("background preflight compaction receives the run cancellation signal", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 10_000 })
    const controller = new AbortController()
    let received: AbortSignal | undefined
    let release!: () => void
    deps.compactTranscript = vi.fn(async ({ signal }) => {
      received = signal
      await new Promise<void>(resolve => { release = resolve; signal?.addEventListener("abort", resolve, { once: true }) })
      throw new Error("cancelled")
    })
    const building = buildAgentRunOptions({ sessionId: "preflight", signal: controller.signal,
      modelContext: { messages: [{ role: "user", content: "历史".repeat(6_000) }], uncertainEffects: [], throughSeq: 8 },
    } as never, deps)
    const rejected = expect(building).rejects.toThrow("TRANSCRIPT_COMPACTION_REQUIRED")
    try {
      await vi.waitFor(() => expect(deps.compactTranscript).toHaveBeenCalled())
      expect(received).toBe(controller.signal)
      controller.abort()
      expect(received?.aborted).toBe(true)
    } finally { release(); await rejected }
  })

  it("4096 窗口中的短对话有实际输入空间，无需先压缩", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 4096 })
    deps.compactTranscript = vi.fn()
    const built = await buildAgentRunOptions({ executionMode: "work", sessionId: "tiny", messages: [{ role: "user", content: "读取待办" }] }, deps)
    expect(built.latestUserText).toBe("读取待办")
    expect(deps.compactTranscript).not.toHaveBeenCalled()
  })

  it.each([
    ["work", false, "no_safe_boundary", true], ["work", false, "summary_not_smaller", true],
    ["learn", false, "no_safe_boundary", true], ["code", false, "no_safe_boundary", true],
    ["work", false, "checkpoint_write_failed", false], ["work", false, "model_request_failed", false],
    ["chat", false, "no_safe_boundary", false], ["chat", true, "no_safe_boundary", true],
  ] as const)("带引用的 %s，聊天工具=%s，遇到 %s，延后到最终检查=%s", async (mode, chatTools, reason, deferred) => {
    const deps = createBuildDeps()
    if (chatTools) {
      const originalSettings = deps.loadGeneralSettings();
      deps.loadGeneralSettings = () => ({ ...originalSettings, chatToolsEnabled: true, toolModeOverrides: { read_file: { chat: true } } });
      deps.toolRegistry.getEnabled = () => [{ id: "read_file", enabled: true }];
    }
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 4096 })
    const messages: ChatMessage[] = [
      { role: "user", content: "读取资料" },
      { role: "assistant", toolCalls: [{ id: "r1", name: "read_file", arguments: "{}" }] },
      { role: "tool", name: "read_file", toolCallId: "r1", content: JSON.stringify({ outcome: "success", tool: "read_file",
        output: "完整结果".repeat(1800), truncated: false, fullOutputRef: "tool-result://v1/" + "a".repeat(64) }) },
      { role: "user", content: "继续" },
    ]
    const context = { messages, throughSeq: 4, uncertainEffects: [] }
    deps.buildModelContext = vi.fn(async () => context)
    deps.compactTranscript = vi.fn(async () => { throw createTranscriptCompactionRequiredError(undefined, reason) })
    const pending = buildAgentRunOptions({ sessionId: "large-tool", mode, executionMode: mode === "chat" ? "chat" : "work",
      currentUser: { turnId: "next", visibleContent: "继续", text: "继续" }, modelContext: context }, deps)
    if (deferred) {
      const built = await pending
      expect(deps.buildModelContext).toHaveBeenCalledOnce()
      expect(built.options.messages).toContainEqual(expect.objectContaining({ role: "tool", content: messages[2]!.content }))
    } else {
      await expect(pending).rejects.toMatchObject({ reason })
      expect(deps.buildModelContext).toHaveBeenCalledTimes(mode === "chat" ? 1 : 0)
    }
    expect(deps.compactTranscript).toHaveBeenCalledOnce()
  })

  it("无工具聊天触碰建议压缩线，但没有旧消息可压缩且仍在硬容量内时继续到最终复检", async () => {
    const deps = createBuildDeps();
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 100_000 });
    const messages: ChatMessage[] = [{ role: "user", content: "a".repeat(348_000) }];
    const view = { messages, throughSeq: 1, uncertainEffects: [] };
    deps.buildModelContext = vi.fn(async () => view);
    deps.compactTranscript = vi.fn(async () => { throw createTranscriptCompactionRequiredError(undefined, "no_safe_boundary"); });
    const { options } = await buildAgentRunOptions({ sessionId: "soft-chat", executionMode: "chat", mode: "chat", modelContext: view }, deps);
    expect(options.tools).toHaveLength(0);
    expect(options.messages.at(-1)?.content).toContain("a".repeat(348_000));
    expect(deps.compactTranscript).toHaveBeenCalledOnce();
  });

  it("重建视图中最新用户原话仍超过硬输入预算时说明原因，保留原文", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 4096 })
    const latest = "本次需求".repeat(2200)
    const user = { role: "user" as const, content: latest }
    const compacted = [{ role: "system" as const, content: "先前进度的摘要" }, user]
    deps.buildModelContext = vi.fn(async () => ({ messages: compacted, throughSeq: 7, uncertainEffects: [] }))
    deps.compactTranscript = vi.fn(async () => ({ checkpointEntryId: "saved" }))
    await expect(buildAgentRunOptions({ executionMode: "work", sessionId: "oversize-user",
      currentUser: { turnId: "new", text: latest, visibleContent: latest },
      modelContext: { messages: [user], throughSeq: 6, uncertainEffects: [] } }, deps))
      .rejects.toMatchObject({ reason: "latest_group_over_budget" })
    expect(user.content).toBe(latest)
    expect(deps.buildModelContext).toHaveBeenCalledOnce()
  })

  it("自动 compaction 摘要失败时对外只报告 TRANSCRIPT_COMPACTION_REQUIRED", async () => {
    const deps = createBuildDeps()
    deps.loadModelSettings = () => ({
      provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 100,
    })
    deps.buildModelContext = vi.fn(async () => ({
      messages: [{ role: "user" as const, content: "历史".repeat(300) }], uncertainEffects: [], throughSeq: 8,
    }))
    deps.compactTranscript = vi.fn(async () => { throw new Error("provider down apiKey=sk-test-secret") })
    const log = vi.spyOn(console, "error").mockImplementation(() => {})

    await expect(buildAgentRunOptions({
      sessionId: "auto-compact-failure",
      currentUser: { turnId: "turn-1", text: "继续", visibleContent: "继续" },
    } as never, deps)).rejects.toThrow("TRANSCRIPT_COMPACTION_REQUIRED")
    expect(log).toHaveBeenCalledWith("[BuildOptions] transcript compaction failed", expect.objectContaining({
      reason: "unknown", detail: expect.stringContaining("原始会话记录已保留"),
    }))
    expect(JSON.stringify(log.mock.calls)).not.toContain("sk-test-secret")
    log.mockRestore()
  })

  it("轮次内压缩入口绑定当前会话模型并重读已提交摘要", async () => {
    const deps = createBuildDeps()
    const selected = { provider: "current", baseUrl: "https://current.test", model: "selected-model", apiKey: "k", contextWindowTokens: 128_000 }
    let compressed = false
    deps.buildModelContext = vi.fn(async () => ({
      messages: [{ role: "user" as const, content: compressed ? "已提交摘要" : "当前问题" }],
      uncertainEffects: [], throughSeq: 8,
    }))
    deps.compactTranscript = vi.fn(async () => { compressed = true })
    const built = await buildAgentRunOptions({
      sessionId: "active-model", sessionModelSettings: selected,
      currentUser: { turnId: "turn-1", text: "当前问题", visibleContent: "当前问题" },
    } as never, deps)
    const signal = new AbortController().signal
    const messages = await built.options.compactTranscript!({ retainTokens: 20_000, transientMessages: [], signal })
    expect(deps.compactTranscript).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "active-model", trigger: "automatic", modelSettings: selected, retainTokens: 20_000, signal,
    }))
    expect(messages).toEqual([{ role: "user", content: "已提交摘要" }])
  })

  it("崩溃孤儿不确定效果并入 recoveryContext", async () => {
    const deps = createBuildDeps()
    deps.buildModelContext = vi.fn(async () => ({
      messages: [{ role: "user" as const, content: "authoritative" }],
      uncertainEffects: [{
        id: "run-1:call-1",
        toolCallId: "call-1",
        fingerprint: "send_email:abc",
        toolName: "send_email",
        message: "该外部副作用在应用中断时尚未确认结果",
      }],
      throughSeq: 5,
    }))

    const built = await buildAgentRunOptions({
      sessionId: "uncertain",
      currentUser: { turnId: "turn-1", text: "继续", visibleContent: "继续" },
      messages: [{ role: "user" as const, content: "继续" }],
    } as never, deps)

    expect(built.options.recoveryContext).toContain("send_email")
    expect(built.options.recoveryContext).toContain("不得自动重放")
  })

  it("开启社交上下文不再截断模型历史（slice(-12) 已废除）", async () => {
    const deps = createBuildDeps()
    deps.buildChatSocialContext = vi.fn(async () => ({ contextBlock: "SOCIAL", retrievedAtoms: [] }))
    const messages = Array.from({ length: 16 }, (_, index) => ({
      role: index % 2 === 0 ? "user" as const : "assistant" as const,
      content: `消息${index}`,
    }))

    const built = await buildAgentRunOptions({
      sessionId: "social-no-truncate",
      executionMode: "chat",
      userTurnId: "turn-8",
      assistantTurnId: "turn-7",
      messages,
    } as never, {
      ...deps,
      loadGeneralSettings: () => ({
        ...deps.loadGeneralSettings(),
        chatSocialContextEnabled: true,
      }),
    })

    // 16 条消息全部进入模型上下文，社交开关只影响检索块不再影响历史
    expect(built.options.cleanMessages).toHaveLength(16)
    expect(JSON.stringify(built.options.messages)).toContain("消息0")
    expect(JSON.stringify(built.options.messages)).toContain("消息15")
  })
})
