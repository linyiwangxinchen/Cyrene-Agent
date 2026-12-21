// dispatcher 核心单元测试：sessionId hash + 限速
import * as os from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
import {
  ChannelDispatcher,
  makeChannelTurnId,
  makeSessionId,
  type DispatcherDeps,
} from "./dispatcher";
import { appendHistory, migrateHistory } from "./history-log";
import { appendLog, reloadLogFromDisk } from "./message-log";
import { createOutgoingComposer } from "./outgoing-composer";
import { createChannelContext, type ChannelContext } from "./channel-context";
import { createKeyedQueue } from "./keyed-queue";
import { createChannelRateLimiter } from "./rate-limiter";
import { createChannelDeliveryService } from "./delivery-service";
import type { ChannelsSettings } from "./settings-store";
import type { IncomingMessage } from "./types";
import { ChannelConversationBindingStore } from "./conversation-binding-store";
import { resolveChannelMemoryScope } from "./memory-scope";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { ConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { ConversationTranscriptCompactor } from "../orchestrator/conversation-transcript-compactor";
import { planUserImages } from "../orchestrator/vendors/image-references";
import { imageToolInput } from "../orchestrator/vendors/image-service";
import { closeConversationDatabases } from "../storage/conversation-database-client";

vi.mock("electron", () => ({
  app: {
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    getName: () => "Cyrene",
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
  },
}));

vi.mock("./message-log", () => ({
  appendLog: vi.fn(),
  reloadLogFromDisk: vi.fn(),
}));

vi.mock("./history-log", () => ({
  appendHistory: vi.fn(),
  migrateHistory: vi.fn(),
}));

describe("channels/dispatcher", () => {
  it("排队期间修改绑定不会把已经到达的旧消息送入新会话", async () => {
    let bound = "conversation-A";
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    const seen: Array<[string, string]> = [];
    const dispatcher = makeDispatcher({
      resolveBoundConversationId: () => bound,
      buildAndRunAgent: async (msg, input) => {
        seen.push([msg.text, input.target.conversationId]);
        if (msg.text === "first") { started(); await new Promise<void>(resolve => { release = resolve; }); }
        return { text: "fixture", sticker: null };
      },
    });
    const first = dispatcher.handleIncoming(makeIncoming({ text: "first", messageId: "first" }));
    await ready;
    const second = dispatcher.handleIncoming(makeIncoming({ text: "second", messageId: "second" }));
    await flushMicrotasks();
    bound = "conversation-B";
    const third = dispatcher.handleIncoming(makeIncoming({ text: "third", messageId: "third" }));
    release();
    await Promise.all([first, second, third]);
    expect(seen).toEqual([["first", "conversation-A"], ["second", "conversation-A"], ["third", "conversation-B"]]);
  });
  function makeIncoming(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
    return {
      channel: "qq",
      chatType: "private",
      senderId: "user-1",
      senderName: "测试用户",
      chatId: "chat-1",
      text: "你好",
      at: new Date(0),
      ...overrides,
    };
  }

  function makeManager(send = vi.fn(async () => ({ ok: true }))) {
    return {
      getAdapter: () => ({
        getStatus: () => ({ enabled: true, phase: "running" }),
        capability: { text: true, image: true, audio: false, file: false, video: false, markdown: false, card: false, sticker: false, maxTextLength: 4000 },
        send,
      }),
    } as any;
  }

  type TestDispatcherOptions = Partial<DispatcherDeps> & {
    manager?: ReturnType<typeof makeManager>;
    journal?: DispatcherDeps["journal"];
    loadRecentChannelHistory?: unknown;
    resolveBoundConversationId?: Parameters<typeof createChannelContext>[0]["resolveBoundConversationId"];
    loadBoundConversationHistory?: unknown;
    appendBoundConversationMessage?: unknown;
  };

  function makeDispatcher(options: TestDispatcherOptions): ChannelDispatcher {
    const manager = options.manager ?? makeManager();
    const baseComposer = options.composer ?? createOutgoingComposer({
      resolveStickerImagePath: (stickerId) => stickerId === "OK" ? "C:/stickers/ok.png" : null,
    });
    return new ChannelDispatcher({
      queue: options.queue ?? createKeyedQueue({ maxPendingPerKey: 20 }),
      limiter: options.limiter ?? createChannelRateLimiter({
        limits: { perUser: 10, perChannel: 100 },
      }),
      context: options.context ?? createChannelContext({
        resolveBoundConversationId: options.resolveBoundConversationId,
        migrateHistory,
      }),
      journal: options.journal ?? {
        appendUser: vi.fn(async (_conversationId: string, input: { id?: string }) => ({ id: input.id ?? "user-1" })),
        appendPresentation: vi.fn(async () => undefined),
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({
          appendAssistant: vi.fn(async () => "assistant-1"),
          appendToolResult: vi.fn(async () => undefined),
          closeInterruption: vi.fn(async () => undefined),
          checkpoint: vi.fn(async () => undefined),
        })),
        appendDeliveryReceipt: vi.fn(async () => undefined),
      },
      composer: {
        compose: (input) => baseComposer.compose({
          ...input,
          capability: manager.getAdapter(input.incoming.channel)?.capability,
        }),
        cleanupTransientFiles: (files) => baseComposer.cleanupTransientFiles(files),
      },
      delivery: options.delivery ?? createChannelDeliveryService(manager),
      buildAndRunAgent: options.buildAndRunAgent ?? (async (msg) => ({
        text: `[回声][${msg.channel}][${msg.senderId}] ${msg.text}`,
        sticker: null,
      })),
      loadSettings: options.loadSettings ?? (() => ({
        rateLimitPerUser: 10,
        rateLimitPerChannel: 100,
        ttsEnabled: true,
        stickerEnabled: true,
        mirrorToDesktop: true,
      } as ChannelsSettings)),
      loadGeneralSettings: options.loadGeneralSettings ?? (() => ({})),
      observeExternalChat: options.observeExternalChat,
      resolveTrustedRecipientScope: options.resolveTrustedRecipientScope,
      hasOtherBinding: options.hasOtherBinding,
      broadcastChat: options.broadcastChat,
      isControlAllowed: options.isControlAllowed,
      sendProgressUpdates: options.sendProgressUpdates,
      progressDelayMs: options.progressDelayMs,
    });
  }

  async function flushMicrotasks(rounds = 12): Promise<void> {
    for (let index = 0; index < rounds; index += 1) {
      await Promise.resolve();
    }
  }

  it.each([false, true])("微信分条上传的原图只供同账号同发件人在同一会话改图，隔离投影=%s", async isolated => {
    const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-channel-uploads-"));
    const store = new ConversationTranscriptStore(root);
    const journal = new ConversationJournalService(store);
    const inputs: string[][] = [];
    const opened: string[] = [];
    const rejected: string[] = [];
    const dispatcher = makeDispatcher({
      journal, resolveBoundConversationId: () => "shared",
      resolveTrustedRecipientScope: message => resolveChannelMemoryScope(message),
      hasOtherBinding: () => isolated,
      buildAndRunAgent: async (msg, { modelContext, transcriptSink }) => {
        if (msg.text) {
          const userImages = planUserImages(modelContext.messages, {
            text: msg.text, scope: modelContext.channelImageScope, current: [],
            readFile: file => { opened.push(path.basename(file)); return path.basename(file); },
          });
          const send = () => imageToolInput({ id: "edit", name: "image_generation",
            arguments: JSON.stringify({ prompt: "只换背景" }) }, modelContext.messages,
          { model: "test", enabled: true, userImages });
          if (msg.senderId === "alice" && msg.accountId === "one" && !msg.threadId) inputs.push(send().references);
          else {
            try { send(); } catch (error) { rejected.push((error as Error).message); }
          }
        }
        await transcriptSink!.appendAssistant({ message: { role: "assistant", content: "收到" } });
        return { text: "收到", sticker: null };
      },
    });
    let index = 0;
    const receive = (changes: Partial<IncomingMessage>) => dispatcher.handleIncoming(makeIncoming({
      channel: "wechat", senderId: "alice", chatId: "chat", accountId: "one",
      messageId: "msg-" + (++index), at: new Date(1000 * index), text: "把刚才的两张图片合成一张", ...changes,
    }));
    try {
      for (const name of ["first.png", "second.png"]) {
        await receive({ text: "", attachments: [{ kind: "image", filePath: path.join(root, name) }] });
      }
      await receive({});
      await receive({ senderId: "bob" });
      await receive({ accountId: "two" });
      await receive({ threadId: "other" });
      expect(inputs).toEqual([["first.png", "second.png"]]);
      expect(opened).toEqual(["first.png", "second.png"]);
      expect(rejected).toEqual(Array(3).fill(expect.stringContaining("原图")));
    } finally {
      await closeConversationDatabases();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each([true, false])("微信连续两张图在压缩归档和重启后仍按顺序可编辑，压缩点在两图之间=%s", async split => {
    const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-channel-image-archive-"));
    const id = "archive-images";
    const store = new ConversationTranscriptStore(root);
    const journal = new ConversationJournalService(store);
    const imageScope = "a".repeat(64);
    const add = async (name: string, at: number) => {
      await journal.appendUser(id, { id: "channel:" + name, turnId: name, text: "", at, imageScope,
        attachments: [{ kind: "image", name, filePath: path.join(root, name) }] });
      if (split && name === "second.png") return; // compact on arrival, before this picture is acknowledged
      await journal.createRunSink({ conversationId: id, runId: "run-" + name })
        .appendAssistant({ message: { role: "assistant", content: "收到图片".repeat(120) } });
    };
    try {
      await add("first.png", 1000);
      await add("second.png", 2500);
      const edit = async () => journal.appendUser(id, { id: "channel:edit", turnId: "edit",
        text: "请用这两张图进行合成", at: 3000 });
      if (!split) await edit();
      const compactor = new ConversationTranscriptCompactor({ store, summarize: async () => "已收到前面的图片" });
      await compactor.compact({ conversationId: id, trigger: "manual", retainTokens: 1 });
      const entries = (await store.read(id)).entries;
      expect(entries.some(entry => entry.id === "channel:first.png")).toBe(false);
      expect(entries.some(entry => entry.id === "channel:second.png")).toBe(split);
      if (split) await edit();
      await closeConversationDatabases();
      const reopened = new ConversationJournalService(new ConversationTranscriptStore(root));
      const view = await reopened.buildModelContext(id);
      const resolve = (scope: string) => planUserImages(view.messages, {
        text: "请用这两张图进行合成", scope, current: [], readFile: file => path.basename(file),
      });
      const plan = resolve(imageScope);
      expect([plan.read(0), plan.read(1)]).toEqual(["first.png", "second.png"]);
      expect(resolve("b".repeat(64)).count).toBe(0);
    } finally {
      await closeConversationDatabases();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.each(["concurrent bindings", "former binding in an archived checkpoint"])("restricts the actual channel model history with %s", async scenario => {
    const root = mkdtempSync(path.join(os.tmpdir(), "cyrene-channel-recipient-"));
    const conversationId = "shared-desktop";
    const bindings = new ChannelConversationBindingStore(path.join(root, "bindings.json"));
    const ownScope = (msg: IncomingMessage) => msg.accountId === "bot-account" ? resolveChannelMemoryScope(msg) : undefined;
    const own = (peer: string, text: string, accountId = "bot-account") => makeIncoming({
      channel: "wechat", chatId: peer, senderId: peer, accountId, text, messageId: text,
    });
    const bindPeer = (peer: string) => {
      const msg = own(peer, "setup");
      const sessionId = makeSessionId(msg.channel, msg.chatId);
      bindings.observe({ sessionId, channel: msg.channel, chatId: peer, chatType: "private", recipientScope: ownScope(msg), lastAt: 1 });
      bindings.bind(sessionId, conversationId);
      return sessionId;
    };
    const runAgent = vi.fn<DispatcherDeps["buildAndRunAgent"]>(async (msg, input) => {
      const text = `reply ${msg.text}`;
      await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: text } });
      return { text, sticker: null };
    });
    let store = new ConversationTranscriptStore(root);
    let journal = new ConversationJournalService(store);
    const makeRealDispatcher = () => makeDispatcher({
      journal, resolveBoundConversationId: sessionId => bindings.resolve(sessionId), buildAndRunAgent: runAgent,
      resolveTrustedRecipientScope: ownScope,
      hasOtherBinding: (id, sessionId) => bindings.list().bindings.some(binding => binding.conversationId === id && binding.sessionId !== sessionId),
    });
    let dispatcher = makeRealDispatcher();
    try {
      await journal.appendUser(conversationId, { id: "desktop", turnId: "desktop", text: "OWNER_ONLY" });
      bindPeer("peer-a");
      await dispatcher.handleIncoming(own("peer-a", "a-first"));
      expect(runAgent.mock.lastCall?.[1].modelContext).toMatchObject({ messages: [
        expect.objectContaining({ content: "OWNER_ONLY" }), expect.objectContaining({ content: "a-first" }),
      ] });
      expect(runAgent.mock.lastCall?.[1].modelContext.recipientIsolated).toBeUndefined();

      const b = bindPeer("peer-b");
      const samePeerHistory = ["a-first", "reply a-first"];
      if (scenario === "concurrent bindings") {
        await dispatcher.handleIncoming(own("peer-a", "a-after-new-binding"));
        expect(runAgent.mock.lastCall?.[1].modelContext.recipientIsolated).toBe(true);
        expect(runAgent.mock.lastCall?.[1].modelContext.messages.map(message => message.content)).toEqual([...samePeerHistory, "a-after-new-binding"]);
        samePeerHistory.push("a-after-new-binding", "reply a-after-new-binding");
      }
      await dispatcher.handleIncoming(own("peer-b", "PEER_B_ONLY"));
      expect(runAgent.mock.lastCall?.[1].modelContext).toMatchObject({ recipientIsolated: true, messages: [
        expect.objectContaining({ content: "PEER_B_ONLY" }),
      ] });
      if (scenario === "former binding in an archived checkpoint") {
        bindings.unbind(b);
        await journal.appendUser(conversationId, { id: "tail", turnId: "tail", text: "DESKTOP_LATEST" });
        await new ConversationTranscriptCompactor({ store, summarize: async () => "SHARED_ARCHIVE_OWNER_AND_PEER_B" })
          .compact({ conversationId, trigger: "manual", retainTokens: 1 });
        expect((await store.read(conversationId)).entries.some(entry => entry.kind === "user" && entry.payload.text === "PEER_B_ONLY")).toBe(false);
        expect((await journal.buildModelContext(conversationId)).messages[0]?.content).toContain("SHARED_ARCHIVE_OWNER_AND_PEER_B");
        await closeConversationDatabases();
        store = new ConversationTranscriptStore(root);
        journal = new ConversationJournalService(store);
        dispatcher = makeRealDispatcher();
      }

      const request = { ...own("peer-a", "a-followup"), attachments: [{ kind: "image" as const, filePath: "D:/inbox/a.png" }] };
      await dispatcher.handleIncoming(request);
      const scoped = runAgent.mock.lastCall?.[1].modelContext;
      expect(scoped?.recipientIsolated).toBe(true);
      expect(scoped?.messages.map(message => message.content)).toEqual([...samePeerHistory, "a-followup"]);
      expect(scoped?.messages.at(-1)?.userAttachments).toEqual([expect.objectContaining({ filePath: "D:/inbox/a.png" })]);
      await dispatcher.handleIncoming(own("peer-a", "unverified followup", "wrong-account"));
      expect(runAgent.mock.lastCall?.[1].modelContext).toMatchObject({ recipientIsolated: true, messages: [
        expect.objectContaining({ content: "unverified followup" }),
      ] });
    } finally {
      await closeConversationDatabases();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("构造调度器时不读取消息日志", () => {
    vi.mocked(reloadLogFromDisk).mockClear();

    makeDispatcher({});

    expect(reloadLogFromDisk).not.toHaveBeenCalled();
  });

  it("status/stop 控制命令绕过运行队列并取消当前渠道任务", async () => {
    let signal: AbortSignal | undefined;
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { signal?: AbortSignal }) => {
      signal = input.signal;
      await new Promise<void>((resolve) => input.signal?.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("channel_stopped");
    });
    const dispatcher = makeDispatcher({ buildAndRunAgent: buildAndRunAgent as never });
    const running = dispatcher.handleIncoming(makeIncoming({ text: "执行一个长任务", messageId: "long-1" }));
    await vi.waitFor(() => expect(signal).toBeDefined());

    const status = await dispatcher.handleIncoming(makeIncoming({ text: "/status", messageId: "status-1" }));
    expect(status?.parts).toEqual([{ kind: "text", text: expect.stringContaining("正在执行") }]);
    const stopped = await dispatcher.handleIncoming(makeIncoming({ text: "/stop", messageId: "stop-1" }));
    expect(stopped?.parts).toEqual([{ kind: "text", text: expect.stringContaining("已请求停止") }]);
    expect(signal?.aborted).toBe(true);
    await expect(running).resolves.toBeNull();

    const after = await dispatcher.handleIncoming(makeIncoming({ text: "/status", messageId: "status-2" }));
    expect(after?.parts).toEqual([{ kind: "text", text: "当前没有正在执行的渠道任务。" }]);
  });

  it("quick channel runs do not emit a soft acknowledgement, while long runs do", async () => {
    vi.useFakeTimers();
    try {
      let release!: (value: { text: string; sticker: null }) => void;
      const pending = new Promise<{ text: string; sticker: null }>((resolve) => { release = resolve; });
      const delivery = { send: vi.fn(async () => ({ ok: true })) } as unknown as DispatcherDeps["delivery"];
      const dispatcher = makeDispatcher({
        delivery,
        sendProgressUpdates: true,
        progressDelayMs: 1_000,
        buildAndRunAgent: vi.fn(async () => pending),
      });
      const running = dispatcher.handleIncoming(makeIncoming({ text: "长任务", messageId: "slow-1" }));
      await flushMicrotasks();
      expect(delivery.send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(999);
      expect(delivery.send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      expect(delivery.send).toHaveBeenCalledTimes(1);
      release({ text: "完成", sticker: null });
      await running;
      expect(delivery.send).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not emit a soft acknowledgement when progress updates are not enabled", async () => {
    vi.useFakeTimers();
    try {
      let release!: (value: { text: string; sticker: null }) => void;
      const pending = new Promise<{ text: string; sticker: null }>((resolve) => { release = resolve; });
      const delivery = { send: vi.fn(async () => ({ ok: true })) } as unknown as DispatcherDeps["delivery"];
      const dispatcher = makeDispatcher({
        delivery,
        buildAndRunAgent: vi.fn(async () => pending),
      });
      const running = dispatcher.handleIncoming(makeIncoming({ text: "不发送回执", messageId: "silent-progress-1" }));
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(10_000);
      await flushMicrotasks();
      expect(delivery.send).not.toHaveBeenCalled();
      release({ text: "完成", sticker: null });
      await running;
      expect(delivery.send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("unknown /stop returns a bounded status and unauthorized control does not reach the agent", async () => {
    const send = vi.fn(async () => ({ ok: true }));
    const buildAndRunAgent = vi.fn(async () => ({ text: "不应执行", sticker: null }));
    const dispatcher = makeDispatcher({
      manager: makeManager(send),
      buildAndRunAgent: buildAndRunAgent as never,
      isControlAllowed: () => false,
    });
    const denied = await dispatcher.handleIncoming(makeIncoming({ text: "/status", messageId: "denied-1" }));
    expect(denied?.parts).toEqual([{ kind: "text", text: "当前渠道账号没有执行控制命令的权限。" }]);
    expect(buildAndRunAgent).not.toHaveBeenCalled();

    const allowedDispatcher = makeDispatcher({ manager: makeManager(send), buildAndRunAgent: buildAndRunAgent as never });
    const empty = await allowedDispatcher.handleIncoming(makeIncoming({ text: "/stop", messageId: "empty-1" }));
    expect(empty?.parts).toEqual([{ kind: "text", text: "当前没有正在执行的渠道任务。" }]);
  });

  it.each([true, false])("生成图真正进入微信发送边界，发送成功=%s", async (ok) => {
    const send = vi.fn(async () => ({ ok, error: ok ? undefined : "image upload failed" }));
    const appendDeliveryReceipt = vi.fn(async () => undefined);
    const dispatcher = makeDispatcher({
      manager: makeManager(send),
      journal: {
        appendUser: vi.fn(async () => ({ id: "user-image" })),
        appendPresentation: vi.fn(async () => undefined),
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({})),
        appendDeliveryReceipt,
      } as unknown as DispatcherDeps["journal"],
      buildAndRunAgent: async () => ({
        text: "已生成", sticker: null,
        attachments: [{ id: "generated", kind: "image", source: "model", status: "done", byteLength: 8,
          name: "portrait.png", mime: "image/png", filePath: "/data/generated/portrait.png" }],
      }),
    });
    const result = await dispatcher.handleIncoming(makeIncoming({ channel: "wechat" }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      channel: "wechat",
      parts: [{ kind: "text", text: "已生成" }, { kind: "image", filePath: "/data/generated/portrait.png" }],
    }), expect.objectContaining({ operationId: expect.any(String), assistantTurnId: expect.any(String), conversationId: expect.any(String) }));
    if (ok) expect(result?.parts).toHaveLength(2);
    else expect(result).toBeNull();
    expect(appendDeliveryReceipt).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
      status: ok ? "delivered" : "failed",
      ...(ok ? {} : { errorCode: "image upload failed" }),
    }));
  });

  it("turn ID 回退源中的换行会被压成空格，保证 entry ID 合法", () => {
    // 附件/多行正文在缺少 messageId 时走时间+正文回退，换行必须被清洗
    const withNewlines = makeChannelTurnId({
      ...makeIncoming({ text: "第一行\n第二行\r\n第三行" }),
    }, "user");
    expect(withNewlines).not.toMatch(/[\r\n]/);
    expect(withNewlines).toContain("第一行 第二行 第三行");
    // 透传 messageId 的消息直接使用平台 ID
    expect(makeChannelTurnId(makeIncoming({ messageId: "om_123" }), "user"))
      .toBe("qq:chat-1:om_123:user");
  });

  it("uses channel history and channel session when the chat is unbound", async () => {
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { sessionId: string }) => {
      expect(input.sessionId).toBe(makeSessionId("qq", "chat-1"));
      return { text: "渠道回复", sticker: null };
    });
    const dispatcher = makeDispatcher({ manager: makeManager(), buildAndRunAgent: buildAndRunAgent as never });

    const result = await dispatcher.handleIncoming(makeIncoming());

    expect(result?.targetId).toBe("chat-1");
    expect(buildAndRunAgent).toHaveBeenCalledOnce();
  });

  it("通过注入的上下文模块读取和提交会话状态", async () => {
    const contextService: ChannelContext = {
      resolveDispatchContext: vi.fn((sessionId: string) => ({
        sessionId,
        boundConversationId: null,
      })),
      recordIncomingSession: vi.fn(),
    };
    const buildAndRunAgent = vi.fn(async (
      _msg: IncomingMessage,
      _input: unknown,
    ) => {
      return { text: "模块回复", sticker: null };
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      context: contextService,
      buildAndRunAgent,
    });

    await dispatcher.handleIncoming(makeIncoming());

    expect(contextService.recordIncomingSession).toHaveBeenCalledOnce();
  });

  it.each(["qq", "wechat"] as const)("uses bound desktop history while keeping %s runtime identity separate", async (channel) => {
    const channelSessionId = makeSessionId(channel, "chat-1");
    const loadRecentChannelHistory = vi.fn(async () => [{ role: "user" as const, content: "不应读取" }]);
    const loadBoundConversationHistory = vi.fn(async () => [{ role: "user" as const, content: "桌面旧消息" }]);
    const appendBoundConversationMessage = vi.fn();
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { sessionId: string }) => {
      expect(input.sessionId).toBe(channelSessionId);
      return { text: "共享回复", sticker: null };
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      loadRecentChannelHistory,
      loadBoundConversationHistory,
      resolveBoundConversationId: vi.fn((sessionId: string) => sessionId === channelSessionId ? "conversation-7" : null),
      appendBoundConversationMessage,
      buildAndRunAgent,
    });

    const result = await dispatcher.handleIncoming(makeIncoming({ channel }));

    expect(result?.targetId).toBe("chat-1");
    expect(loadRecentChannelHistory).not.toHaveBeenCalled();
    expect(loadBoundConversationHistory).not.toHaveBeenCalled();
    expect(appendBoundConversationMessage).not.toHaveBeenCalled();
    expect(buildAndRunAgent).toHaveBeenCalledOnce();
  });

  it("keeps QQ group identity in model context without putting it in the visible bound message", async () => {
    const appendBoundConversationMessage = vi.fn();
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      resolveBoundConversationId: () => "conversation-group",
      loadBoundConversationHistory: vi.fn(async () => []),
      appendBoundConversationMessage,
      buildAndRunAgent: vi.fn(async () => ({ text: "收到", sticker: null })),
    });

    await dispatcher.handleIncoming(makeIncoming({
      channel: "qq",
      chatType: "group",
      senderId: "10001",
      senderName: "小明",
      chatId: "20001",
      text: "大家好",
    }));

    expect(appendBoundConversationMessage).not.toHaveBeenCalled();
  });

  it("persists the same selected built-in sticker in the bound desktop reply", async () => {
    const appendBoundConversationMessage = vi.fn();
    const dispatcher = makeDispatcher({
      manager: {
        getAdapter: () => ({
        getStatus: () => ({ enabled: true, phase: "running" }),
          capability: { text: true, image: true, audio: false, file: false, video: false, markdown: false, card: false, sticker: true, maxTextLength: 2048 },
          send: vi.fn(async () => ({ ok: true })),
        }),
      } as any,
      resolveBoundConversationId: () => "conversation-sticker",
      loadBoundConversationHistory: vi.fn(async () => []),
      appendBoundConversationMessage,
      buildAndRunAgent: vi.fn(async () => ({ text: "收到", sticker: "OK" })),
    });

    await dispatcher.handleIncoming(makeIncoming({ channel: "wechat" }));

    expect(appendBoundConversationMessage).not.toHaveBeenCalled();
  });

  it("does not persist a selected sticker when the channel capability rejects stickers", async () => {
    const appendBoundConversationMessage = vi.fn();
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      resolveBoundConversationId: () => "conversation-no-sticker",
      loadBoundConversationHistory: vi.fn(async () => []),
      appendBoundConversationMessage,
      buildAndRunAgent: vi.fn(async () => ({ text: "收到", sticker: "OK" })),
    });

    await dispatcher.handleIncoming(makeIncoming());

    expect(appendBoundConversationMessage).not.toHaveBeenCalled();
  });

  it("falls back to channel history when bound desktop history cannot be loaded", async () => {
    const channelSessionId = makeSessionId("qq", "chat-1");
    const loadRecentChannelHistory = vi.fn(async () => [{ role: "user" as const, content: "渠道回退" }]);
    const loadBoundConversationHistory = vi.fn(async () => { throw new Error("桌面对话已删除"); });
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { sessionId: string }) => {
      expect(input.sessionId).toBe(channelSessionId);
      return { text: "回复", sticker: null };
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      loadRecentChannelHistory,
      loadBoundConversationHistory,
      resolveBoundConversationId: () => "conversation-7",
      buildAndRunAgent,
    });

    await dispatcher.handleIncoming(makeIncoming());

    expect(loadRecentChannelHistory).not.toHaveBeenCalled();
    expect(loadBoundConversationHistory).not.toHaveBeenCalled();
    expect(buildAndRunAgent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ sessionId: channelSessionId }));
  });

  it("falls back to the unbound channel path when binding lookup fails", async () => {
    const loadRecentChannelHistory = vi.fn(async () => [{ role: "user" as const, content: "渠道历史" }]);
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { sessionId: string }) => {
      expect(input.sessionId).toBe(makeSessionId("qq", "chat-1"));
      return { text: "回复", sticker: null };
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      loadRecentChannelHistory,
      resolveBoundConversationId: () => { throw new Error("绑定存储暂不可用"); },
      buildAndRunAgent,
    });

    const result = await dispatcher.handleIncoming(makeIncoming());

    expect(result?.targetId).toBe("chat-1");
    expect(loadRecentChannelHistory).not.toHaveBeenCalled();
  });

  it("适配器明确发送失败时不提交助手状态", async () => {
    vi.mocked(appendHistory).mockClear();
    vi.mocked(appendLog).mockClear();
    const appendBoundConversationMessage = vi.fn();
    const broadcastChat = vi.fn();
    const send = vi.fn(async () => ({ ok: false, error: "offline" }));
    const dispatcher = makeDispatcher({
      manager: makeManager(send),
      resolveBoundConversationId: () => "conversation-1",
      loadBoundConversationHistory: vi.fn(async () => []),
      appendBoundConversationMessage,
      broadcastChat,
      buildAndRunAgent: vi.fn(async () => ({ text: "回复", sticker: null })),
    });

    const result = await dispatcher.handleIncoming(makeIncoming());

    expect(result).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    expect(appendBoundConversationMessage).not.toHaveBeenCalled();
    expect(appendHistory).not.toHaveBeenCalledWith(
      makeSessionId("qq", "chat-1"),
      "assistant",
      expect.any(String),
    );
    expect(appendLog).not.toHaveBeenCalledWith(
      expect.objectContaining({ dir: "outgoing" }),
    );
    expect(broadcastChat).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "bot:outgoing" }),
    );
  });

  it("通过注入的传输服务发送并在确认成功后提交", async () => {
    vi.mocked(appendHistory).mockClear();
    const dispatcher = makeDispatcher({
      manager: { getAdapter: () => undefined } as any,
      delivery: {
        send: vi.fn(async () => ({ ok: true })),
      },
      buildAndRunAgent: vi.fn(async () => ({ text: "传输成功", sticker: null })),
    });

    const result = await dispatcher.handleIncoming(makeIncoming());

    expect(result?.parts).toEqual([{ kind: "text", text: "传输成功" }]);
    expect(appendHistory).not.toHaveBeenCalled();
  });

  it.each([
    ["发送成功", { ok: true } as const, false],
    ["发送失败", { ok: false, error: "offline" } as const, true],
  ])("%s后清理本轮生成的临时音频", async (_name, deliveryResult, expectsNull) => {
    const files = new Map<string, Buffer>();
    let filePresentDuringSend = false;
    const composer = createOutgoingComposer({
      audioDirectory: "C:/virtual/channels/audio",
      createId: () => "reply-audio",
      writeFile: async (filePath, data) => {
        files.set(filePath, data);
      },
      removeFile: async (filePath) => {
        files.delete(filePath);
      },
      synthesizeTts: async () => Buffer.from("audio"),
      resolveStickerImagePath: () => null,
    });
    const manager = {
      getAdapter: () => ({
        getStatus: () => ({ enabled: true, phase: "running" }),
        capability: {
          text: true,
          image: true,
          audio: true,
          file: true,
          video: true,
          markdown: true,
          card: true,
          sticker: true,
          maxTextLength: 4000,
        },
      }),
    } as any;
    const dispatcher = makeDispatcher({
      manager,
      composer,
      delivery: {
        send: async (message) => {
          const audio = message.parts.find((part) => part.kind === "audio");
          filePresentDuringSend = Boolean(
            audio?.kind === "audio" && files.has(audio.filePath),
          );
          return deliveryResult;
        },
      },
      buildAndRunAgent: vi.fn(async () => ({ text: "语音回复", sticker: null })),
    });

    const result = await dispatcher.handleIncoming(makeIncoming({ channel: "feishu" }));

    expect(filePresentDuringSend).toBe(true);
    expect(files.size).toBe(0);
    expect(result === null).toBe(expectsNull);
  });

  it("同一个外部会话的消息必须串行执行完整处理链", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let runCount = 0;
    const dispatcher = makeDispatcher({
      manager: makeManager(vi.fn(async (outgoing) => {
        events.push(`${outgoing.targetId}:sent`);
        return { ok: true };
      })),
      buildAndRunAgent: vi.fn(async (msg) => {
        runCount += 1;
        events.push(`${msg.text}:agent:start`);
        if (runCount === 1) {
          markFirstStarted();
          await firstGate;
        }
        events.push(`${msg.text}:agent:end`);
        return { text: `回复:${msg.text}`, sticker: null };
      }),
    });

    const first = dispatcher.handleIncoming(makeIncoming({ text: "第一条" }));
    await firstStarted;
    const second = dispatcher.handleIncoming(makeIncoming({ text: "第二条" }));
    await flushMicrotasks();

    try {
      expect(events).not.toContain("第二条:agent:start");
    } finally {
      releaseFirst();
      await Promise.all([first, second]);
    }
    expect(events.indexOf("第二条:agent:start"))
      .toBeGreaterThan(events.indexOf("chat-1:sent"));
  });

  it("不同外部会话绑定到同一桌面会话时必须串行", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    let markFirstStarted!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(vi.fn(async (outgoing) => {
        events.push(`${outgoing.targetId}:sent`);
        return { ok: true };
      })),
      resolveBoundConversationId: () => "conversation-shared",
      loadBoundConversationHistory: vi.fn(async () => []),
      appendBoundConversationMessage: vi.fn(async (_conversationId, role, content) => {
        if (role === "assistant") events.push(`${content}:committed`);
      }),
      buildAndRunAgent: vi.fn(async (msg) => {
        events.push(`${msg.chatId}:agent:start`);
        if (msg.chatId === "chat-a") {
          markFirstStarted();
          await firstGate;
        }
        events.push(`${msg.chatId}:agent:end`);
        return { text: `回复:${msg.chatId}`, sticker: null };
      }),
    });

    const first = dispatcher.handleIncoming(makeIncoming({
      senderId: "user-a",
      chatId: "chat-a",
    }));
    await firstStarted;
    const second = dispatcher.handleIncoming(makeIncoming({
      senderId: "user-b",
      chatId: "chat-b",
    }));
    await flushMicrotasks();

    try {
      expect(events).not.toContain("chat-b:agent:start");
    } finally {
      releaseFirst();
      await Promise.all([first, second]);
    }
    expect(events.indexOf("chat-b:agent:start"))
      .toBeGreaterThan(events.indexOf("回复:chat-a:committed"));
  });

  it("不同桌面会话之间保持并行", async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sessionA = makeSessionId("qq", "chat-a");
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      resolveBoundConversationId: (sessionId) => (
        sessionId === sessionA ? "conversation-a" : "conversation-b"
      ),
      loadBoundConversationHistory: vi.fn(async () => []),
      buildAndRunAgent: vi.fn(async (msg) => {
        events.push(`${msg.chatId}:agent:start`);
        await gate;
        return { text: `回复:${msg.chatId}`, sticker: null };
      }),
    });

    const first = dispatcher.handleIncoming(makeIncoming({
      senderId: "user-a",
      chatId: "chat-a",
    }));
    const second = dispatcher.handleIncoming(makeIncoming({
      senderId: "user-b",
      chatId: "chat-b",
    }));
    await flushMicrotasks();

    try {
      expect(new Set(events)).toEqual(new Set([
        "chat-a:agent:start",
        "chat-b:agent:start",
      ]));
    } finally {
      release();
      await Promise.all([first, second]);
    }
  });

  it("同会话并发从 canonical journal 串行，且 agent 不接收历史旁路", async () => {
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let runCount = 0;
    const journal = {
      appendUser: vi.fn(async (_conversationId: string, input: { text: string; attachments?: unknown[] }) => {
        events.push(`${input.text}:user`);
        return { id: `user-${input.text}` };
      }),
      appendPresentation: vi.fn(async () => undefined),
      buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
      createRunSink: vi.fn(() => ({
        appendAssistant: vi.fn(async () => "assistant-1"),
        appendToolResult: vi.fn(async () => undefined),
        closeInterruption: vi.fn(async () => undefined),
        checkpoint: vi.fn(async () => undefined),
      })),
      appendDeliveryReceipt: vi.fn(async () => undefined),
    };
    const buildAndRunAgent = vi.fn(async (_msg: IncomingMessage, input: { transcriptSink: unknown }) => {
      expect(input.transcriptSink).toBeDefined();
      runCount += 1;
      if (runCount === 1) await firstGate;
      return { text: `回复-${runCount}`, sticker: null };
    });
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      journal: journal as never,
      buildAndRunAgent: buildAndRunAgent as never,
    });

    const first = dispatcher.handleIncoming(makeIncoming({ text: "first", messageId: "m-1" }));
    await flushMicrotasks();
    const second = dispatcher.handleIncoming(makeIncoming({ text: "second", messageId: "m-2" }));
    await flushMicrotasks();
    expect(journal.appendUser).toHaveBeenCalledTimes(1);
    expect(buildAndRunAgent).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([first, second]);
    expect(journal.appendUser).toHaveBeenCalledTimes(2);
    expect(buildAndRunAgent.mock.calls[0]?.[1]).not.toHaveProperty("messages");
    expect(journal.buildModelContext).toHaveBeenCalledTimes(2);
  });

  it("发送失败写入 failed receipt 且保留已落盘 assistant", async () => {
    const appendDeliveryReceipt = vi.fn(async () => undefined);
    const appendAssistant = vi.fn(async () => "assistant-turn-1");
    const journal = {
      appendUser: vi.fn(async () => ({ id: "user-1" })),
      appendPresentation: vi.fn(async () => undefined),
      buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
      createRunSink: vi.fn(() => ({
        appendAssistant,
        appendToolResult: vi.fn(async () => undefined),
        closeInterruption: vi.fn(async () => undefined),
        checkpoint: vi.fn(async () => undefined),
      })),
      appendDeliveryReceipt,
    };
    const dispatcher = makeDispatcher({
      manager: makeManager(),
      journal: journal as never,
      delivery: { send: vi.fn(async () => ({ ok: false as const, error: "offline" })) },
      buildAndRunAgent: vi.fn(async (_msg: IncomingMessage, input: { transcriptSink: { appendAssistant: (input: unknown) => Promise<string> } }) => {
        await input.transcriptSink.appendAssistant({ message: { role: "assistant", content: "回复" } });
        return { text: "回复", sticker: null };
      }) as never,
    });

    await expect(dispatcher.handleIncoming(makeIncoming({ messageId: "m-1" }))).resolves.toBeNull();
    expect(appendAssistant).toHaveBeenCalledOnce();
    expect(appendDeliveryReceipt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      assistantTurnId: "qq:chat-1:m-1:assistant",
      channel: "qq",
      status: "failed",
      errorCode: "offline",
    }));
  });

  it("预回执写失败时禁止发送", async () => {
    const delivery = vi.fn(async () => ({ ok: true as const }));
    const appendDeliveryReceipt = vi.fn(async () => { throw new Error("disk full"); });
    const dispatcher = makeDispatcher({
      journal: {
        appendUser: vi.fn(async () => ({ id: "user-1" })),
        appendPresentation: vi.fn(async () => undefined),
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({
          appendAssistant: vi.fn(async () => "assistant-1"),
          appendToolResult: vi.fn(async () => undefined),
          closeInterruption: vi.fn(async () => undefined),
          checkpoint: vi.fn(async () => undefined),
        })),
        appendDeliveryReceipt,
      } as never,
      delivery: { send: delivery },
    });

    await expect(dispatcher.handleIncoming(makeIncoming({ messageId: "pre-fail" }))).resolves.toBeNull();
    expect(appendDeliveryReceipt).toHaveBeenCalledOnce();
    expect(delivery).not.toHaveBeenCalled();
  });

  it("最终 failed receipt 写失败时保留 DELIVERY_UNCONFIRMED 保守状态", async () => {
    const delivery = vi.fn(async () => ({ ok: false as const, error: "offline" }));
    const appendDeliveryReceipt = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));
    const dispatcher = makeDispatcher({
      journal: {
        appendUser: vi.fn(async () => ({ id: "user-1" })),
        appendPresentation: vi.fn(async () => undefined),
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({
          appendAssistant: vi.fn(async () => "assistant-1"),
          appendToolResult: vi.fn(async () => undefined),
          closeInterruption: vi.fn(async () => undefined),
          checkpoint: vi.fn(async () => undefined),
        })),
        appendDeliveryReceipt,
      } as never,
      delivery: { send: delivery },
    });

    await expect(dispatcher.handleIncoming(makeIncoming({ messageId: "final-fail" }))).resolves.toBeNull();
    expect(delivery).toHaveBeenCalledOnce();
    expect(appendDeliveryReceipt).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({
      status: "failed", errorCode: "DELIVERY_UNCONFIRMED", revision: 1,
    }));
    expect(appendDeliveryReceipt).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
      status: "failed", errorCode: "offline", revision: 2,
    }));
  });

  it("发送成功但 delivered receipt 写失败时保持保守状态且不重发", async () => {
    const delivery = vi.fn(async () => ({ ok: true as const }));
    const appendDeliveryReceipt = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));
    const dispatcher = makeDispatcher({
      journal: {
        appendUser: vi.fn(async () => ({ id: "user-1" })),
        appendPresentation: vi.fn(async () => undefined),
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({
          appendAssistant: vi.fn(async () => "assistant-1"),
          appendToolResult: vi.fn(async () => undefined),
          closeInterruption: vi.fn(async () => undefined),
          checkpoint: vi.fn(async () => undefined),
        })),
        appendDeliveryReceipt,
      } as never,
      delivery: { send: delivery },
    });

    await expect(dispatcher.handleIncoming(makeIncoming({ messageId: "success-final-fail" }))).resolves.toEqual(expect.objectContaining({ targetId: "chat-1" }));
    expect(delivery).toHaveBeenCalledOnce();
    expect(appendDeliveryReceipt).toHaveBeenNthCalledWith(1, expect.any(String), expect.objectContaining({
      status: "failed", errorCode: "DELIVERY_UNCONFIRMED", revision: 1,
    }));
    expect(appendDeliveryReceipt).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
      status: "delivered", revision: 2,
    }));
  });

  it("canonical user 条目保留附件和渠道来源展示补丁", async () => {
    const appendUser = vi.fn(async (_conversationId: string, input: { id?: string }) => ({ id: input.id ?? "user-1" }));
    const appendPresentation = vi.fn(async () => undefined);
    const dispatcher = makeDispatcher({
      journal: {
        appendUser,
        appendPresentation,
        buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: 0 })),
        createRunSink: vi.fn(() => ({
          appendAssistant: vi.fn(async () => "assistant-1"),
          appendToolResult: vi.fn(async () => undefined),
          closeInterruption: vi.fn(async () => undefined),
          checkpoint: vi.fn(async () => undefined),
        })),
        appendDeliveryReceipt: vi.fn(async () => undefined),
      } as never,
      buildAndRunAgent: vi.fn(async () => ({ text: "收到", sticker: null })) as never,
    });

    await dispatcher.handleIncoming(makeIncoming({
      messageId: "m-attachment",
      text: "看这个",
      chatType: "group",
      attachments: [{ kind: "image", filePath: "C:/inbox/a.png", mime: "image/png" }],
    }));

    expect(appendUser).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      text: expect.stringContaining("看这个"),
      attachments: [{ kind: "image", name: "a.png", filePath: "C:/inbox/a.png", mime: "image/png" }],
    }));
    expect(appendPresentation).toHaveBeenCalledWith(expect.any(String), expect.any(String), 1, expect.objectContaining({
      content: "看这个",
      channelSource: { channel: "qq", chatType: "group", senderName: "测试用户" },
    }));
  });

  function makeReplayJournal(options: {
    finalStatus?: "delivered" | "failed";
    failFinalReceipt?: boolean;
    seedAssistant?: boolean;
  } = {}) {
    let seq = 0;
    const entries: any[] = [];
    const appendUser = vi.fn(async (_conversationId: string, input: { id?: string; turnId: string; text: string }) => {
      const existing = entries.find((entry) => entry.kind === "user" && entry.turnId === input.turnId);
      if (existing) return existing;
      const entry = { seq: ++seq, id: input.id ?? `user:${input.turnId}`, kind: "user", turnId: input.turnId, revision: 1, payload: { text: input.text } };
      entries.push(entry);
      return entry;
    });
    const getChannelTurnState = vi.fn(async (_conversationId: string, input: { userTurnId: string; assistantTurnId: string }) => {
      const userEntry = entries.find((entry) => entry.kind === "user" && entry.turnId === input.userTurnId);
      if (!userEntry) return null;
      const assistantEntry = entries.find((entry) => entry.kind === "assistant" && entry.turnId === input.assistantTurnId && entry.seq > userEntry.seq);
      if (!assistantEntry) return { userEntry };
      const receipts = entries.filter((entry) => entry.kind === "delivery_receipt" && entry.payload.assistantTurnId === input.assistantTurnId && entry.seq > assistantEntry.seq);
      const latestReceipt = receipts.at(-1);
      return { userEntry, assistantEntry, ...(latestReceipt ? { latestReceipt } : {}) };
    });
    const appendDeliveryReceipt = vi.fn(async (_conversationId: string, input: { assistantTurnId: string; status: string; errorCode?: string; revision?: number }) => {
      if (options.failFinalReceipt && input.revision === 2) throw new Error("disk full");
      entries.push({ seq: ++seq, id: `receipt:${input.assistantTurnId}:r${input.revision}`, kind: "delivery_receipt", revision: input.revision, payload: { ...input } });
    });
    const assistantTurnId = makeChannelTurnId(makeIncoming({ messageId: "replay-1" }), "assistant");
    if (options.seedAssistant) {
      const userTurnId = makeChannelTurnId(makeIncoming({ messageId: "replay-1" }), "user");
      entries.push({ seq: ++seq, id: "seed-user", kind: "user", turnId: userTurnId, revision: 1, payload: { text: "已有用户" } });
      entries.push({ seq: ++seq, id: "seed-assistant", kind: "assistant", turnId: assistantTurnId, payload: { role: "assistant", content: "已有回复" } });
    }
    const journal = {
      appendUser,
      getChannelTurnState,
      appendPresentation: vi.fn(async () => undefined),
      buildModelContext: vi.fn(async () => ({ messages: [], uncertainEffects: [], throughSeq: seq })),
      createRunSink: vi.fn((input: { assistantTurnId: string }) => ({
        appendAssistant: vi.fn(async () => {
          entries.push({ seq: ++seq, id: `assistant:${input.assistantTurnId}`, kind: "assistant", turnId: input.assistantTurnId, payload: { role: "assistant", content: "回复" } });
          return `assistant:${input.assistantTurnId}`;
        }),
        appendToolResult: vi.fn(async () => undefined),
        closeInterruption: vi.fn(async () => undefined),
        checkpoint: vi.fn(async () => undefined),
      })),
      appendDeliveryReceipt,
    };
    return { journal, entries, appendUser, getChannelTurnState, appendDeliveryReceipt };
  }

  it.each([
    ["delivered", { finalStatus: "delivered" as const }],
    ["failed", { finalStatus: "failed" as const }],
  ])("重复入站在 %s 最终回执后不再次执行或发送", async (_name, options) => {
    const replay = makeReplayJournal(options);
    const agent = vi.fn(async (_msg: IncomingMessage, input: { transcriptSink: { appendAssistant: () => Promise<string> } }) => {
      await input.transcriptSink.appendAssistant();
      return { text: "回复", sticker: null };
    });
    const delivery = vi.fn(async () => options.finalStatus === "delivered"
      ? { ok: true as const }
      : { ok: false as const, error: "offline" });
    const dispatcher = makeDispatcher({ journal: replay.journal as never, buildAndRunAgent: agent as never, delivery: { send: delivery } });
    const message = makeIncoming({ messageId: "replay-1" });

    await dispatcher.handleIncoming(message);
    await dispatcher.handleIncoming(message);

    expect(agent).toHaveBeenCalledOnce();
    expect(delivery).toHaveBeenCalledOnce();
    expect(replay.entries.filter((entry) => entry.kind === "assistant")).toHaveLength(1);
  });

  it("重复入站遇到最终回执写失败时只保留未确认，不再次执行或发送", async () => {
    const replay = makeReplayJournal({ finalStatus: "delivered", failFinalReceipt: true });
    const agent = vi.fn(async (_msg: IncomingMessage, input: { transcriptSink: { appendAssistant: () => Promise<string> } }) => {
      await input.transcriptSink.appendAssistant();
      return { text: "回复", sticker: null };
    });
    const delivery = vi.fn(async () => ({ ok: true as const }));
    const dispatcher = makeDispatcher({ journal: replay.journal as never, buildAndRunAgent: agent as never, delivery: { send: delivery } });

    await dispatcher.handleIncoming(makeIncoming({ messageId: "replay-1" }));
    await dispatcher.handleIncoming(makeIncoming({ messageId: "replay-1" }));

    expect(agent).toHaveBeenCalledOnce();
    expect(delivery).toHaveBeenCalledOnce();
    expect(replay.appendDeliveryReceipt).toHaveBeenCalledTimes(2);
  });

  it("已有 assistant 但没有 receipt 时只补 unconfirmed，不重跑或发送", async () => {
    const replay = makeReplayJournal({ seedAssistant: true });
    const agent = vi.fn(async () => ({ text: "不应执行", sticker: null }));
    const delivery = vi.fn(async () => ({ ok: true as const }));
    const dispatcher = makeDispatcher({ journal: replay.journal as never, buildAndRunAgent: agent as never, delivery: { send: delivery } });

    await dispatcher.handleIncoming(makeIncoming({ messageId: "replay-1" }));

    expect(agent).not.toHaveBeenCalled();
    expect(delivery).not.toHaveBeenCalled();
    expect(replay.appendDeliveryReceipt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      errorCode: "DELIVERY_UNCONFIRMED", revision: 1,
    }));
  });

  it("只有 user 轨迹时允许恢复一次模型处理", async () => {
    const replay = makeReplayJournal();
    const agent = vi.fn(async (_msg: IncomingMessage, input: { transcriptSink: { appendAssistant: () => Promise<string> } }) => {
      await input.transcriptSink.appendAssistant();
      return { text: "恢复", sticker: null };
    });
    const delivery = vi.fn(async () => ({ ok: true as const }));
    const dispatcher = makeDispatcher({ journal: replay.journal as never, buildAndRunAgent: agent as never, delivery: { send: delivery } });

    await dispatcher.handleIncoming(makeIncoming({ messageId: "replay-1" }));

    expect(agent).toHaveBeenCalledOnce();
    expect(delivery).toHaveBeenCalledOnce();
    expect(replay.entries.filter((entry) => entry.kind === "assistant")).toHaveLength(1);
  });
});
