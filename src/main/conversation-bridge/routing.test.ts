import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as chats from "../chats/chats-store";
import { ChannelConversationBindingStore } from "../channels/conversation-binding-store";
import { OwnerIdentityStore } from "../channels/owner-identity-store";
import { ChannelRecoveryStore } from "../channels/recovery-store";
import { resolveChannelMemoryScope } from "../channels/memory-scope";
import type { ChannelAdapter } from "../channels/adapters/base";
import type { ChannelId, OutgoingMessage } from "../channels/types";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { TaskSessionStore } from "../tasks/task-session-store";
import type { ToolContext } from "../orchestrator/tools/registry/tool-context";
import type { BridgeSnapshot, BridgeTarget } from "./types";
import { createBridgeRouting, type BridgeRoutingDependencies } from "./routing";
import { createConversationBridge } from "./runtime";
import { BridgeWatchStore } from "./watch-store";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("../chats/chats-ipc", () => ({ broadcastChatsChanged: vi.fn() }));
vi.mock("./dispatch", () => ({}));
vi.mock("../permission", () => ({ hasPendingApprovalForRun: () => false }));
vi.mock("../user-choice", () => ({ hasPendingChoiceForRun: () => false }));
vi.mock("../orchestrator/pop-quiz", () => ({ hasPendingQuizForRun: () => false }));

let bindings: ChannelConversationBindingStore;
let identities: OwnerIdentityStore;
let recovery: ChannelRecoveryStore;
let journal: ConversationJournalService;
let tasks: TaskSessionStore;
let deps: BridgeRoutingDependencies;
let routing: ReturnType<typeof createBridgeRouting>;
let localId: string;
let account: string | undefined;
let online: boolean;
let send: ReturnType<typeof vi.fn<ChannelAdapter["send"]>>;
let broadcast: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  fixture.root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-bridge-routing-"));
  bindings = new ChannelConversationBindingStore(path.join(fixture.root, "bindings.json"));
  identities = new OwnerIdentityStore(path.join(fixture.root, "identity.json"));
  recovery = new ChannelRecoveryStore(path.join(fixture.root, "recovery"));
  journal = new ConversationJournalService(getConversationTranscriptStore(fixture.root));
  tasks = new TaskSessionStore(fixture.root);
  localId = (await chats.createSession({ mode: "chat", title: "本机聊天" })).id;
  account = "synthetic-account";
  online = true;
  send = vi.fn(async (_message: OutgoingMessage) => ({ ok: true as const }));
  broadcast = vi.fn();
  const adapter = { capability: { maxTextLength: 5 }, getMemoryAccountId: () => account,
    getStatus: () => ({ enabled: true, phase: online ? "running" : "offline" }), send } as unknown as ChannelAdapter;
  deps = {
    listSessions: () => chats.listSessions(), getSession: id => chats.getSessionRecord(id),
    isTaskSession: async id => Boolean(await tasks.get(id)),
    taskSessionIds: async () => new Set(await getConversationDatabase(fixture.root).call<string[]>("tasks.ids")),
    bindings: () => bindings.list(),
    identities: () => identities.list().links, subscribeIdentity: listener => identities.subscribe(listener),
    manager: { getAdapter: () => adapter }, recovery: () => recovery, journal: () => journal,
    segmentation: () => "off", broadcast,
  };
  routing = createBridgeRouting(deps);
});

afterEach(async () => {
  await getConversationDatabase(fixture.root).close();
  await fs.rm(fixture.root, { recursive: true, force: true });
});

function addContact(id = "self", owner = true, channel: ChannelId = "wechat", senderId = id) {
  const sessionId = `channel:${channel}:${id}`;
  const peerScope = resolveChannelMemoryScope({ channel, accountId: account, senderId, chatType: "private" })!;
  bindings.observe({ sessionId, channel, chatId: id, chatType: "private", recipientScope: peerScope, accountId: account, lastAt: 1 });
  if (owner) identities.save({ sessionId, channel, chatId: id, peerScope, accountId: account, label: id,
    sharing: { facts: true, relationship: true, addressing: true, expression: true }, updatedAt: 100 });
  return { sessionId, peerScope, id };
}
const ownerContext = (): ToolContext => ({ userQuery: "请完成后告诉我", conversationId: localId, memoryScope: "owner" });
async function channelTarget(): Promise<BridgeTarget> {
  const target = (await routing.listBridgeTargets(ownerContext())).find(item => item.kind === "channel");
  expect(target).toBeDefined();
  return target!;
}
async function desktopTarget(): Promise<BridgeTarget> {
  return (await routing.listBridgeTargets(ownerContext())).find(item => item.conversationId === localId)!;
}

describe("explicit conversation bridge routes", () => {
  it("offers ordinary modes and verified self contacts, excluding private task UUIDs, purpose and third-party bindings", async () => {
    const modes = await Promise.all((["work", "code", "learn"] as const).map(mode => chats.createSession({ mode, title: mode })));
    const special = await chats.createSession({ purpose: "proactive-chat" });
    const third = addContact("third", false);
    const bound = await chats.createSession({ mode: "chat", title: "第三方绑定" });
    bindings.bind(third.sessionId, bound.id);
    const task = await tasks.create({ parentConversationId: localId, parentRunId: "run", description: "私有子任务", prompt: "私有内容", subagentType: "general", mode: "work" });
    const list = deps.listSessions;
    deps.listSessions = async () => [...await list(), { id: task.id, title: "无前缀 UUID", mode: "work" }];
    const self = addContact();
    const result = await routing.listBridgeTargets(ownerContext());
    expect(result.map(item => item.conversationId).sort()).toEqual([localId, ...modes.map(item => item.id), self.sessionId].sort());
    expect(result.some(item => item.conversationId === special.id || item.conversationId === task.id)).toBe(false);
  });

  it("requires current owner fact-sharing for private contexts and never promotes a group, third party, or missing channel context", async () => {
    const self = addContact();
    const ctx: ToolContext = { userQuery: "进度呢", conversationId: self.sessionId, memoryScope: self.peerScope,
      channelContext: { channel: "wechat", targetId: self.id, sessionId: self.sessionId, chatType: "private" } };
    expect(await routing.isBridgeContextOwner(ctx)).toBe(true);
    expect(await routing.isBridgeContextOwner({ ...ctx, channelContext: { ...ctx.channelContext!, chatType: "group" } })).toBe(false);
    expect(await routing.isBridgeContextOwner({ ...ctx, channelContext: undefined })).toBe(false);
    expect(await routing.isBridgeContextOwner({ ...ownerContext(), memoryScope: self.peerScope })).toBe(false);
    const third = addContact("third", false);
    expect(await routing.listBridgeTargets({ ...ctx, conversationId: third.sessionId, memoryScope: third.peerScope,
      channelContext: { ...ctx.channelContext!, sessionId: third.sessionId, targetId: third.id } })).toEqual([]);
    identities.save({ ...identities.list().links[0], sharing: { facts: false, relationship: true, addressing: true, expression: true }, updatedAt: 101 });
    expect(await routing.isBridgeContextOwner(ctx)).toBe(false);
  });

  it("filters many conversation names in original order with one ID-only task lookup, not one worker roundtrip per conversation", async () => {
    const task = await tasks.create({ parentConversationId: localId, parentRunId: "run", description: "不要载入", prompt: "私有正文不得作为列表读取", subagentType: "general", mode: "work" });
    const synthetic = Array.from({ length: 10_000 }, (_, index) => ({ id: `ordinary-${index}`, title: `会话 ${index}`, mode: "work" as const }));
    deps.listSessions = async () => [...synthetic.slice(0, 30), { id: task.id, title: "子任务", mode: "work" }, ...synthetic.slice(30)];
    const batch = vi.fn(deps.taskSessionIds!);
    const individual = vi.fn(deps.isTaskSession);
    deps.taskSessionIds = batch;
    deps.isTaskSession = individual;
    const result = await routing.listBridgeTargets(ownerContext());
    expect(result.map(target => target.conversationId)).toEqual(synthetic.map(session => session.id));
    expect(batch).toHaveBeenCalledOnce();
    // Only the requesting conversation is checked before/after the list read.
    expect(individual.mock.calls.map(([id]) => id)).toEqual([localId, localId]);
  });

  it("freezes identity revision, account and conversation binding, rejecting revoke, relink and rebind", async () => {
    const self = addContact();
    const target = await channelTarget();
    const saved = identities.list().links[0];
    identities.revoke(self.sessionId);
    expect(await routing.validateBridgeTarget(target)).toBe(false);
    identities.save({ ...saved, updatedAt: 102 });
    expect(await routing.validateBridgeTarget(target)).toBe(false);
    const linked = await channelTarget();
    account = "other-account";
    expect(await routing.validateBridgeTarget(linked)).toBe(false);
    account = saved.accountId;
    bindings.bind(self.sessionId, localId, 500);
    expect(await routing.validateBridgeTarget(linked)).toBe(false);
    const bound = (await routing.listBridgeTargets({ userQuery: "", conversationId: localId, memoryScope: self.peerScope,
      channelContext: { channel: "wechat", targetId: self.id, sessionId: self.sessionId, chatType: "private" } })).find(item => item.kind === "channel")!;
    expect(bound.bindingUpdatedAt).toBe(500);
    bindings.bind(self.sessionId, localId, 501);
    expect(await routing.validateBridgeTarget(bound)).toBe(false);
  });

  it("restores a channel watch's requester from current verified host records and stops after revoke or rebind", async () => {
    const self = addContact();
    const restored = await routing.resolveBridgeRequesterContext(self.sessionId, self.peerScope);
    expect(restored?.channelContext).toEqual({ channel: "wechat", targetId: self.id, sessionId: self.sessionId,
      conversationId: self.sessionId, chatType: "private" });
    expect(await routing.isBridgeContextOwner(restored!)).toBe(true);
    expect(await routing.resolveBridgeRequesterContext(localId, "owner")).toMatchObject({ conversationId: localId, memoryScope: "owner" });
    expect(await routing.resolveBridgeRequesterContext(self.sessionId, "owner")).toBeNull();
    const link = identities.list().links[0];
    identities.revoke(self.sessionId);
    expect(await routing.resolveBridgeRequesterContext(self.sessionId, self.peerScope)).toBeNull();
    identities.save({ ...link, updatedAt: 101 });
    bindings.bind(self.sessionId, localId, 900);
    expect(await routing.resolveBridgeRequesterContext(self.sessionId, self.peerScope)).toBeNull();
    expect(await routing.resolveBridgeRequesterContext(localId, self.peerScope)).toMatchObject({ channelContext: { sessionId: self.sessionId } });
    account = "new-account";
    expect(await routing.resolveBridgeRequesterContext(localId, self.peerScope)).toBeNull();
  });

  it("blocks owner-bound transcripts that acquire a third-party binding", async () => {
    const self = addContact();
    const destination = await chats.createSession({ mode: "work" });
    bindings.bind(self.sessionId, destination.id, 10);
    const target = await channelTarget();
    const work = { ...ownerContext(), conversationId: destination.id };
    expect(await routing.isBridgeContextOwner(work)).toBe(true);
    expect(await routing.listBridgeTargets(work)).toContainEqual(target);
    expect(await routing.validateBridgeTarget({ id: `conversation:${destination.id}`, kind: "conversation",
      conversationId: destination.id, label: "Work" })).toBe(false);
    const third = addContact("third", false);
    bindings.bind(third.sessionId, destination.id, 20);
    expect(await routing.isBridgeContextOwner(work)).toBe(false);
    expect(await routing.validateBridgeTarget(target)).toBe(false);
    await expect(routing.deliverBridgeNotification(target, "私有完成结果", "bridge:unsafe")).rejects.toThrow("bridge_target_changed");
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["same account", "different account"])("recovers Feishu reports and watches from bound Work with %s", async resumedAccount => {
    const originalAccount = account;
    const { sessionId, id: chatId, peerScope } = addContact("oc_fixture", true, "feishu", "ou_fixture");
    const work = await chats.createSession({ mode: "work", title: "项目" });
    bindings.bind(sessionId, work.id, 10);
    const ctx: ToolContext = { conversationId: work.id, runId: "work-run", mode: "work", memoryScope: "owner",
      userQuery: "把结果发到飞书，完成后也在飞书通知我" };
    const snapshot: BridgeSnapshot = { conversationId: work.id, mode: "work", title: work.title, runId: ctx.runId,
      status: "running", updatedAt: 1, summary: "完成一项检查" };
    function openBridge() {
      const current = createBridgeRouting(deps);
      const store = new BridgeWatchStore(path.join(fixture.root, "watches.json"));
      const bridge = createConversationBridge({
        store, isOwner: current.isBridgeContextOwner, requesterContext: current.resolveBridgeRequesterContext,
        targets: current.listBridgeTargets, validateTarget: current.validateBridgeTarget,
        snapshot: async () => snapshot, deliver: current.deliverBridgeNotification,
        enqueue: vi.fn(), instructionExists: vi.fn(), steer: vi.fn(), kick: vi.fn(), changed: vi.fn(),
      });
      return { bridge, store };
    }
    const first = openBridge();
    expect(await first.bridge.list(ctx, { channel: "feishu" })).toMatchObject({
      targets: [{ kind: "channel", channel: "feishu", conversationId: work.id }],
    });
    expect(await routing.resolveBridgeRequesterContext(work.id, peerScope)).toMatchObject({ channelContext: { targetId: chatId } });
    const delivered = await first.bridge.send(ctx, { channel: "feishu", kind: "report", message: "已检查" });
    expect(delivered.state).toBe("delivered");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ targetId: chatId, channel: "feishu",
      parts: [{ kind: "text", text: "已检查" }] }), expect.anything());
    const watch = await first.bridge.watch(ctx, { channel: "feishu", events: ["completed"] });
    account = undefined;
    online = false;
    snapshot.status = "completed";
    const pending = await first.bridge.send(ctx, { channel: "feishu", kind: "report", message: "另一结果" });
    expect(pending).toMatchObject({ state: "pending" });
    expect(await first.store.get(watch.watchId)).toMatchObject({ state: "pending" });
    expect(send).toHaveBeenCalledOnce();

    recovery = new ChannelRecoveryStore(path.join(fixture.root, "recovery"));
    const next = openBridge();
    online = true;
    await next.bridge.pump();
    expect(await next.store.get(watch.watchId)).toMatchObject({ state: "pending" });
    expect(send).toHaveBeenCalledOnce();
    account = resumedAccount === "same account" ? originalAccount : "new-account";
    await next.bridge.pump();
    const state = resumedAccount === "same account" ? "delivered" : "cancelled";
    expect(await next.store.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: watch.watchId, state }),
      expect.objectContaining({ report: "另一结果", state }),
    ]));
    const sent = send.mock.calls;
    expect(sent.every(([message]) => message.targetId === chatId)).toBe(true);
    const sentText = (watchId: string) => sent.filter(([, options]) => options?.operationId === `bridge:watch:${watchId}`)
      .flatMap(([message]) => message.parts.map(part => part.kind === "text" ? part.text : "")).join("");
    expect(sentText(watch.watchId)).toBe(resumedAccount === "same account" ? "「项目」这轮结束了，尚未核实验收结果。\n完成一项检查" : "");
    expect(sent.slice(1).filter(([, options]) => options?.operationId !== `bridge:watch:${watch.watchId}`)
      .flatMap(([message]) => message.parts)).toEqual(resumedAccount === "same account" ? [{ kind: "text", text: "另一结果" }] : []);
    await next.bridge.pump();
    expect(send).toHaveBeenCalledTimes(sent.length);
  });

  it("persists one desktop reply across concurrent retry and restart, then broadcasts without starting a model", async () => {
    const target = await desktopTarget();
    expect(await Promise.all([routing.deliverBridgeNotification(target, "任务已经完成", "bridge:desktop"),
      routing.deliverBridgeNotification(target, "任务已经完成", "bridge:desktop")])).toEqual(["delivered", "delivered"]);
    await getConversationDatabase(fixture.root).close();
    routing = createBridgeRouting(deps);
    expect(await routing.deliverBridgeNotification(target, "任务已经完成", "bridge:desktop")).toBe("delivered");
    const view = await journal.readProjection(localId);
    expect(view.messages.map(message => message.content)).toEqual(["任务已经完成"]);
    expect(broadcast).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await expect(routing.deliverBridgeNotification(target, "不同内容", "bridge:desktop")).rejects.toThrow();
  });

  it("keeps offline delivery pending and resumes the same durable parts after restart despite segmentation changes", async () => {
    addContact();
    const target = await channelTarget();
    online = false;
    expect(await routing.deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:offline")).toBe("pending");
    expect(send).not.toHaveBeenCalled();
    recovery = new ChannelRecoveryStore(path.join(fixture.root, "recovery"));
    deps.segmentation = () => "natural";
    online = true;
    expect(await createBridgeRouting(deps).deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:offline")).toBe("delivered");
    expect(send.mock.calls.map(([message]) => message.parts)).toEqual([[{ kind: "text", text: "甲乙丙丁戊" }], [{ kind: "text", text: "己庚辛" }]]);
    expect(await routing.deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:offline")).toBe("delivered");
    expect(send).toHaveBeenCalledTimes(2);
    expect((await journal.readProjection(target.conversationId)).messages.filter(message => message.role === "model")).toHaveLength(1);
  });

  it("keeps uncertain remote acceptance unknown and never replays it after restart", async () => {
    addContact();
    const target = await channelTarget();
    send.mockImplementation(async () => { throw new Error("synthetic connection lost after accept"); });
    expect(await routing.deliverBridgeNotification(target, "完成", "bridge:unknown")).toBe("unknown");
    recovery = new ChannelRecoveryStore(path.join(fixture.root, "recovery"));
    expect(await createBridgeRouting(deps).deliverBridgeNotification(target, "完成", "bridge:unknown")).toBe("unknown");
    expect(send).toHaveBeenCalledOnce();
  });

  it("rechecks consent between segments and aborts the adapter signal when the identity is revoked", async () => {
    const self = addContact();
    const target = await channelTarget();
    let signal: AbortSignal | undefined;
    send.mockImplementation(async (_message, options) => {
      signal = options?.signal;
      identities.revoke(self.sessionId);
      return { ok: true };
    });
    await expect(routing.deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:revoke")).rejects.toThrow("bridge_target_changed");
    expect(send).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
    expect(recovery.get("bridge:revoke")).toMatchObject({ parts: [{ status: "sent" }, { status: "cancelled" }] });
  });

  it("checks target account and binding before every segment, not just at selection", async () => {
    addContact();
    const target = await channelTarget();
    send.mockImplementation(async () => { account = "switched-account"; return { ok: true }; });
    await expect(routing.deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:switch")).rejects.toThrow("bridge_target_changed");
    expect(send).toHaveBeenCalledOnce();
  });

  it("halts later parts when the requester loses sharing even though the destination remains authorized", async () => {
    const source = addContact("source");
    const destination = addContact("destination");
    const target = (await routing.listBridgeTargets(ownerContext())).find(item => item.sessionId === destination.sessionId)!;
    const sourceContext: ToolContext = { userQuery: "", conversationId: source.sessionId, memoryScope: source.peerScope,
      channelContext: { channel: "wechat", targetId: source.id, sessionId: source.sessionId, chatType: "private" } };
    send.mockImplementation(async () => { identities.revoke(source.sessionId); return { ok: true }; });
    await expect(routing.deliverBridgeNotification(target, "甲乙丙丁戊己庚辛", "bridge:source-revoked", {
      canContinue: () => routing.isBridgeContextOwner(sourceContext),
    })).rejects.toThrow("bridge_requester_changed");
    expect(await routing.validateBridgeTarget(target)).toBe(true);
    expect(send).toHaveBeenCalledOnce();
    expect(recovery.get("bridge:source-revoked")).toMatchObject({ parts: [{ status: "sent" }, { status: "cancelled" }] });
  });

  it("cancels while an async source authority gate is suspended, with zero sends and no subsequent journal write", async () => {
    addContact();
    const target = await channelTarget();
    let release!: (allowed: boolean) => void;
    const blocked = new Promise<boolean>(resolve => { release = resolve; });
    const entered = vi.fn(() => blocked);
    const controller = new AbortController();
    const pending = routing.deliverBridgeNotification(target, "私人结果", "bridge:gate-cancel", {
      signal: controller.signal, canContinue: entered,
    });
    const rejection = expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
    controller.abort();
    release(true);
    await rejection;
    expect(send).not.toHaveBeenCalled();
    expect((await journal.readProjection(target.conversationId)).messages).toEqual([]);
    expect(recovery.get("bridge:gate-cancel")).toBeUndefined();
  });

  it("checks source authority again after canonical persistence and before starting delivery", async () => {
    addContact();
    const target = await channelTarget();
    let allowed = true;
    const append = journal.appendBridgeNotification.bind(journal);
    vi.spyOn(journal, "appendBridgeNotification").mockImplementation(async (...args) => {
      const result = await append(...args);
      allowed = false;
      return result;
    });
    await expect(routing.deliverBridgeNotification(target, "私人结果", "bridge:after-save", {
      canContinue: async () => allowed,
    })).rejects.toThrow("bridge_requester_changed");
    expect(send).not.toHaveBeenCalled();
    expect(recovery.get("bridge:after-save")).toBeUndefined();
    expect((await journal.readProjection(target.conversationId)).messages).toMatchObject([
      { content: "私人结果", channelSource: { recipientScope: target.recipientScope, chatType: "private" } },
    ]);
  });

  it("rolls back the canonical body if its recipient presentation conflicts, and can retry atomically", async () => {
    addContact();
    const target = await channelTarget();
    const runId = "bridge:atomic";
    const entryId = `${runId}:assistant:notification`;
    await journal.appendPresentationNext(target.conversationId, entryId, `${runId}:presentation`, { content: "已有不同提交" });
    const store = getConversationTranscriptStore(fixture.root);
    const before = await store.read(target.conversationId);
    await expect(journal.appendBridgeNotification(target.conversationId, { runId, assistantTurnId: `${runId}:assistant`, text: "不能留下未标注私人正文",
      channelSource: { channel: "wechat", chatType: "private", recipientScope: target.recipientScope },
    })).rejects.toMatchObject({ code: "PRESENTATION_MUTATION_CONFLICT" });
    const after = await store.read(target.conversationId);
    expect(after.entries).toEqual(before.entries);
    expect((await journal.readProjection(target.conversationId)).messages).toEqual([]);
    await journal.appendBridgeNotification(target.conversationId, { runId, assistantTurnId: `${runId}:assistant`, text: "已有不同提交" });
    expect((await journal.readProjection(target.conversationId)).messages.map(message => message.content)).toEqual(["已有不同提交"]);
  });

  it("does not leak target names when owner consent is revoked during list's SQLite reads", async () => {
    const self = addContact();
    const ctx: ToolContext = { userQuery: "", conversationId: self.sessionId, memoryScope: self.peerScope,
      channelContext: { channel: "wechat", targetId: self.id, sessionId: self.sessionId, chatType: "private" } };
    const list = deps.listSessions;
    deps.listSessions = async () => { identities.revoke(self.sessionId); return list(); };
    expect(await routing.listBridgeTargets(ctx)).toEqual([]);
  });

  it("refuses non-durable fallback and invalid operation IDs without an external side effect", async () => {
    addContact();
    const target = await channelTarget();
    deps.recovery = () => undefined;
    expect(await routing.deliverBridgeNotification(target, "完成", "bridge:no-store")).toBe("pending");
    await expect(routing.deliverBridgeNotification(target, "完成", "random-id")).rejects.toThrow("bridge_invalid_operation_id");
    expect(send).not.toHaveBeenCalled();
  });
});
