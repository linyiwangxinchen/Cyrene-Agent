import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
vi.mock("electron", () => ({ app: { getPath: () => "unused" } }));
vi.mock("../chats/chats-store", () => ({}));
vi.mock("../chats/chats-ipc", () => ({ broadcastChatsChanged: vi.fn() }));
vi.mock("./routing", () => ({}));
vi.mock("../permission", () => ({ hasPendingApprovalForRun: () => false }));
vi.mock("../user-choice", () => ({ hasPendingChoiceForRun: () => false }));
vi.mock("../orchestrator/pop-quiz", () => ({ hasPendingQuizForRun: () => false }));
import { createConversationBridge, type BridgeRuntimeDeps } from "./runtime";
import { BridgeWatchStore } from "./watch-store";
import { createConversationBridgeTools } from "../orchestrator/tools/conversation-bridge-tools";
import type { ToolContext } from "../orchestrator/tools/registry/tool-context";
import type { BridgeSnapshot, BridgeTarget } from "./types";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const ctx: ToolContext = { userQuery: "看看work情况，做好告诉我", conversationId: "chat", memoryScope: "owner", runId: "ask-1", mode: "chat" };
const target = (id: string): BridgeTarget => ({ id: `conversation:${id}`, kind: "conversation", conversationId: id, label: id });
const feishu: BridgeTarget = { id: "channel:feishu:owner", kind: "channel", channel: "feishu", conversationId: "feishu-owner", label: "本人飞书", sessionId: "channel:feishu:owner", targetId: "oc_fixture" };
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "cyrene-bridge-runtime-")); roots.push(root);
  const snapshot: BridgeSnapshot = { conversationId: "work", mode: "work", title: "测试项目", runId: "work-1", status: "running", updatedAt: 1, summary: "正在检查结果" };
  const deps: BridgeRuntimeDeps = {
    store: new BridgeWatchStore(path.join(root, "watches.json")),
    isOwner: vi.fn(async () => true), requesterContext: vi.fn(async (conversationId, scope) => ({ ...ctx, conversationId, memoryScope: scope })),
    targets: vi.fn(async () => [target("chat"), target("work")]), validateTarget: vi.fn(async () => true),
    snapshot: vi.fn(async id => ({ ...snapshot, conversationId: id, mode: id === "chat" ? "chat" : "work", runId: id === "chat" ? "ask-1" : snapshot.runId })),
    deliver: vi.fn(async () => "delivered" as const), enqueue: vi.fn(async () => ({ ok: true })),
    instructionExists: vi.fn(async () => false), steer: vi.fn(async () => ({ ok: true })), kick: vi.fn(async () => ({})), changed: vi.fn(),
  };
  return { deps, snapshot, bridge: createConversationBridge(deps) };
}
describe("cross-mode conversation runtime", () => {
  const mobile = { ...ctx, userQuery: "昔涟小姐，你看当前的 work 干完之后，给我在 QQ 上发个信息吧",
    channelContext: { channel: "wechat" as const, sessionId: "phone", targetId: "self", chatType: "private" as const } };
  const qq: BridgeTarget = { ...feishu, channel: "qq", conversationId: "chat", id: "channel:qq:self", label: "本人 QQ" };

  it.each(["正在跑的 Work 干完后在 QQ 上发个信息", "那个 Work 好了给我在 QQ 上发消息", "手头工作做完通知我"])(
    "never attaches an implicit mobile task subscription to the requesting chat: %s", async userQuery => {
      const { deps, bridge } = await fixture();
      vi.mocked(deps.targets).mockResolvedValue([target("chat"), target("work"), qq]);
      expect(await bridge.watch({ ...mobile, userQuery }, { channel: "qq", events: ["completed"] }))
        .toMatchObject({ runId: "work-1", conversationId: "work" });
    });
  it("does not let Work execution of a private phone chat subscribe to itself",async()=>{
    const {deps,bridge}=await fixture();
    vi.mocked(deps.targets).mockResolvedValue([target("chat"),target("work"),qq]);
    const phone={...mobile,mode:"work" as const,privateChannelChat:true,userQuery:"那个 Work 跑完了在 QQ 上通知我"};
    expect(await bridge.watch(phone,{channel:"qq",events:["completed"]})).toMatchObject({conversationId:"work",runId:"work-1"});
    await expect(bridge.watch(phone,{channel:"qq",runId:phone.runId,conversationId:"chat"})).rejects.toMatchObject({code:"source_changed"});
  });
  it("rejects an outdated instruction without starting a different run and honors next-turn queues", async () => {
    const { deps, bridge } = await fixture();
    const args = { conversationId:"work", kind:"instruction", message:"不要写入" };
    await expect(bridge.send(mobile, { ...args, runId:"old", timing:"steer" })).rejects.toMatchObject({code:"source_changed"});
    expect(deps.enqueue).not.toHaveBeenCalled();
    expect(await bridge.send(mobile, { ...args, timing:"queue" })).toMatchObject({state:"queued", timing:"queue"});
    expect(deps.enqueue).toHaveBeenCalledOnce();
  });
  it("finds active Work behind pinned titles, scopes QQ separately and pins the original run", async () => {
    const { deps, snapshot } = await fixture();
    const old = Array.from({ length: 23 }, (_, i) => ({ ...snapshot, conversationId: "old" + i, status: "completed" as const, updatedAt: i + 10 }));
    vi.mocked(deps.targets).mockResolvedValue([...old.map(r => target(r.conversationId)), { ...target("work"), label: "修复公式" }, qq]);
    deps.heads = vi.fn(async () => [...old, snapshot]);
    deps.active = vi.fn(async () => snapshot.status === "running");
    const bridge = createConversationBridge(deps);
    const tools = createConversationBridgeTools(() => bridge);
    const call = async (id: string, args: Record<string, unknown>) => JSON.parse(await tools.find(tool => tool.id === id)!.execute(args, mobile));
    for (const args of [{ mode: "work", status: "active" }, { query: "当前的 Work" }, { query: "work" }]) {
      expect(await call("list_conversations", { ...args, limit: 1, channel: "qq" })).toMatchObject({
        conversations: [expect.objectContaining({ runId: "work-1" })], activeCount: 1, targets: [expect.objectContaining({ channel: "qq" })],
      });
    }
    expect(deps.snapshot).not.toHaveBeenCalled();
    expect(await call("watch_conversation", { targetId: "conversation:work", events: ["completed"] })).toMatchObject({ errorCode: "channel_target_mismatch" });
    expect(await call("watch_conversation", { conversationId: "work", runId: "wrong", channel: "qq", events: ["completed"] })).toMatchObject({ errorCode: "source_changed" });
    const args = { channel: "qq", events: ["completed"] };
    const watch = await call("watch_conversation", args);
    expect(watch).toMatchObject({ state: "watching", conversationId: "work", runId: "work-1" });
    expect(await call("watch_conversation", { ...args, conversationId: "work", runId: "work-1" })).toMatchObject({ watchId: watch.watchId });
    expect(await bridge.watch({ ...mobile, runId:"retry" }, args)).toMatchObject({ watchId: watch.watchId });
    vi.mocked(deps.snapshot).mockClear();
    await bridge.pump();
    expect(deps.snapshot).not.toHaveBeenCalled();
    snapshot.status = "completed";
    await bridge.pump(); await bridge.pump();
    expect(deps.deliver).toHaveBeenCalledOnce();
    expect(vi.mocked(deps.deliver).mock.calls[0][0]).toEqual(qq);
  });
  it("never auto-subscribes the asking chat or silently selects one of two Works", async () => {
    const { deps, snapshot } = await fixture();
    vi.mocked(deps.targets).mockResolvedValue([target("work"), target("work2"), qq]);
    deps.heads = vi.fn(async () => [snapshot, { ...snapshot, conversationId: "work2", status: "waiting_user" as const }]);
    const bridge = createConversationBridge(deps);
    expect(await bridge.list(mobile, { mode: "work", limit: 1 })).toMatchObject({ activeCount: 2 });
    await expect(bridge.watch(mobile, { channel: "qq" })).rejects.toMatchObject({ code: "source_ambiguous" });
    deps.heads = async () => [];
    await expect(bridge.watch(mobile, { channel: "qq" })).rejects.toMatchObject({ code: "source_unavailable" });
    expect(await deps.store.list()).toEqual([]);
  });
  it("routes both an immediate report and a completion watch to the named Feishu channel from Work", async () => {
    const { bridge, deps, snapshot } = await fixture();
    vi.mocked(deps.targets).mockResolvedValue([target("work"), feishu]);
    const work = { ...ctx, userQuery: "发到飞书，结束后也在那里通知我", conversationId: "work", runId: "work-1", mode: "work" as const };
    const tools = createConversationBridgeTools(() => bridge);
    const call = async (id: string, args: Record<string, unknown>) => JSON.parse(await tools.find(tool => tool.id === id)!.execute(args, work));
    const destination = { kind: "channel", channel: "feishu", targetId: feishu.id };

    expect(await call("list_conversations", { channel: "feishu" })).toMatchObject({ conversations: [], targets: [expect.objectContaining(destination)] });
    expect(await call("send_conversation_message", { channel: "feishu", kind: "report", message: "当前进度" })).toMatchObject({
      state: "delivered", target: destination,
    });
    expect(await call("watch_conversation", { channel: "feishu", events: ["completed"] })).toMatchObject({ state: "watching", target: destination });
    expect(deps.deliver).toHaveBeenCalledTimes(1);
    snapshot.status = "completed";
    await bridge.pump();
    expect(vi.mocked(deps.deliver).mock.calls.map(([target]) => target)).toEqual([feishu, feishu]);
  });

  it("keeps an explicitly named channel from falling back to the local Work conversation", async () => {
    const { bridge, deps } = await fixture();
    const tools = createConversationBridgeTools(() => bridge);
    const work = { ...ctx, userQuery: "给我的飞书发消息", conversationId: "work", runId: "work-1", mode: "work" as const };
    const report = tools.find(tool => tool.id === "send_conversation_message")!;
    const args = { channel: "feishu", kind: "report", message: "结果" };

    expect(JSON.parse(await report.execute(args, work))).toMatchObject({ success: false, errorCode: "channel_not_linked" });
    expect(JSON.parse(await report.execute({ ...args, targetId: "conversation:work" }, work))).toMatchObject({
      success: false, errorCode: "channel_target_mismatch",
    });
    vi.mocked(deps.targets).mockResolvedValue([target("work"), feishu, { ...feishu, id: "channel:feishu:another", targetId: "oc_another" }]);
    expect(JSON.parse(await report.execute(args, work))).toMatchObject({ success: false, errorCode: "channel_target_ambiguous" });
    expect(await deps.store.list()).toEqual([]);
    expect(deps.deliver).not.toHaveBeenCalled();
  });

  it.each(["把这个结果发到飞书", "给我的飞书发消息", "完成后从飞书告诉我", "这轮结束后去微信告诉我", "发到对应链接手机渠道"])(
    "rejects a desktop target for the mobile request %s even when channel is omitted", async userQuery => {
      const { bridge, deps } = await fixture();
      const work = { ...ctx, userQuery, conversationId: "work", runId: "work-1", mode: "work" as const };
      const tools = createConversationBridgeTools(() => bridge);
      const call = async (id: string, args: Record<string, unknown>) => JSON.parse(await tools.find(tool => tool.id === id)!.execute(args, work));
      for (const result of [
        await call("send_conversation_message", { conversationId: "work", kind: "report", message: "结果" }),
        await call("watch_conversation", { targetId: "conversation:work", events: ["completed"] }),
      ]) expect(result).toMatchObject({ success: false, errorCode: "channel_target_mismatch" });
      expect(await deps.store.list()).toEqual([]);
      expect(deps.deliver).not.toHaveBeenCalled();
    },
  );

  it("uses the actual bound destination when the request refers to the source Work's channel", async () => {
    const { bridge, deps } = await fixture();
    const bound = { ...feishu, id: "channel:feishu:bound", conversationId: "work" };
    vi.mocked(deps.targets).mockResolvedValue([target("work"), feishu, bound]);
    const work = { ...ctx, userQuery: "把报告发到当前 Work 绑定的飞书", conversationId: "work", runId: "work-1" };
    const report = { kind: "report", message: "结果", channel: "feishu" };
    await expect(bridge.send(work, { ...report, targetId: feishu.id })).rejects.toMatchObject({ code: "channel_target_mismatch" });
    await expect(bridge.send(work, { ...report, targetId: bound.id })).resolves.toMatchObject({
      state: "delivered", target: { targetId: bound.id, kind: "channel" },
    });
    expect(deps.deliver).toHaveBeenCalledOnce();
  });

  it.each(["把飞书里的内容发到桌面会话", "不要发到飞书，发到这里", "把“发到飞书”这句话转到 Chat", "发到这里，再发到飞书"])(
    "records a desktop report as written for %s", async userQuery => {
      const { bridge } = await fixture();
      expect(await bridge.send({ ...ctx, userQuery }, { conversationId: "work", kind: "report", message: "结果" })).toMatchObject({
        state: "written", target: { kind: "conversation", targetId: "conversation:work" },
      });
    },
  );

  it("reads current work status from chat with explicit source and no mode switch", async () => {
    const { bridge } = await fixture();
    expect(await bridge.read(ctx, { conversationId: "work" })).toMatchObject({ mode: "work", runId: "work-1", status: "running", summary: "正在检查结果" });
    expect(await bridge.list(ctx, { mode: "work" })).toMatchObject({ conversations: [expect.objectContaining({ conversationId: "work" })] });
  });
  it("queues instructions and marks them for the active work run without changing permissions", async () => {
    const { bridge, deps } = await fixture();
    expect(await bridge.send(ctx, { conversationId: "work", kind: "instruction", message: "先验证再打包" })).toMatchObject({ state: "queued" });
    expect(deps.steer).toHaveBeenCalledWith("work", expect.stringMatching(/^bridge:/), "work-1", expect.stringContaining("先验证再打包"));
    expect(deps.enqueue).not.toHaveBeenCalled();
    expect(deps.kick).not.toHaveBeenCalled();
  });
  it("does not execute a previously consumed instruction again", async () => {
    const { bridge, deps } = await fixture(); vi.mocked(deps.instructionExists).mockResolvedValue(true);
    expect(await bridge.send(ctx, { conversationId: "work", kind: "instruction", message: "继续" })).toMatchObject({ state: "already_recorded" });
    expect(deps.enqueue).not.toHaveBeenCalled(); expect(deps.kick).not.toHaveBeenCalled();
  });
  it.each(["abort", "revoke"])("stops late instruction %s before writing or waking another conversation", async action => {
    const { bridge, deps } = await fixture(); const controller = new AbortController();
    vi.mocked(deps.snapshot).mockImplementationOnce(async () => {
      if (action === "abort") controller.abort(); else vi.mocked(deps.isOwner).mockResolvedValue(false);
      return null;
    });
    await expect(bridge.send({ ...ctx, signal: controller.signal }, { conversationId: "work", kind: "instruction", message: "继续" })).rejects.toThrow();
    expect(deps.enqueue).not.toHaveBeenCalled(); expect(deps.kick).not.toHaveBeenCalled();
  });
  it("rechecks source visibility after asynchronous reads", async () => {
    const { bridge, deps } = await fixture();
    vi.mocked(deps.snapshot).mockImplementationOnce(async () => { vi.mocked(deps.targets).mockResolvedValue([target("chat")]); return { conversationId: "work", mode: "work", title: "private", status: "completed", updatedAt: 1, summary: "private result" }; });
    await expect(bridge.read(ctx, { conversationId: "work" })).rejects.toThrow("访问范围");
  });
  it("rejects unknown sources, raw target addresses and read-only mutation", async () => {
    const { bridge, deps } = await fixture();
    await expect(bridge.read(ctx, { conversationId: "third-party" })).rejects.toThrow("访问范围");
    await expect(bridge.send(ctx, { targetId: "wechat:someone", kind: "report", message: "结果" })).rejects.toThrow("目标不可用");
    await expect(bridge.send({ ...ctx, readOnly: true }, { conversationId: "work", kind: "instruction", message: "继续" })).rejects.toThrow("不能创建");
    expect(deps.deliver).not.toHaveBeenCalled();
  });
  it("restores an owner channel watch and delivers the subscribed run once", async () => {
    const { bridge, deps, snapshot } = await fixture();
    const peer = { ...ctx, conversationId: "wechat-owner", memoryScope: "peer:verified", channelContext: { channel: "wechat" as const, targetId: "owner", sessionId: "wechat-owner", chatType: "private" as const } };
    vi.mocked(deps.requesterContext).mockResolvedValue(peer);
    const watch = await bridge.watch(peer, { conversationId: "work", targetId: "conversation:chat", events: ["completed"] });
    expect(watch).toMatchObject({ state: "watching" });
    snapshot.status = "completed";
    const restored = createConversationBridge({ ...deps, store: new BridgeWatchStore(deps.store.filePath) });
    await restored.pump(); await restored.pump();
    expect(deps.requesterContext).toHaveBeenCalledWith("wechat-owner", "peer:verified");
    expect(deps.deliver).toHaveBeenCalledOnce();
  });
  it("revokes the actual transport guard if the captured public result changes after delivery starts", async () => {
    const { bridge, deps, snapshot } = await fixture();
    await bridge.watch(ctx, { conversationId: "work", targetId: "conversation:chat", events: ["completed"] });
    snapshot.status = "completed";
    const sent = vi.fn();
    vi.mocked(deps.deliver).mockImplementationOnce(async (_target, message, _id, guard) => {
      expect(await guard?.canContinue?.()).toBe(true);
      snapshot.summary = "";
      if (await guard?.canContinue?.()) sent(message);
      return "unknown";
    });
    await bridge.pump();
    expect(sent).not.toHaveBeenCalled();
    expect(await bridge.manage(ctx, { action: "list" })).toMatchObject({ watches: [expect.objectContaining({ state: "unknown" })] });
  });
  it("supports explicit cancellation and revocation before a completed result is delivered", async () => {
    const { bridge, deps, snapshot } = await fixture();
    const first = await bridge.watch(ctx, { conversationId: "work", targetId: "conversation:chat", events: ["completed"] });
    expect(await bridge.manage(ctx, { action: "cancel", watchId: first.watchId })).toMatchObject({ state: "cancelled" });
    await bridge.watch({ ...ctx, runId: "ask-2" }, { conversationId: "work", targetId: "conversation:chat", events: ["completed"] });
    snapshot.status = "completed"; vi.mocked(deps.requesterContext).mockResolvedValue(null);
    await bridge.pump(); expect(deps.deliver).not.toHaveBeenCalled();
  });
  it("persists a plain report offline and resumes the same delivery after restart", async () => {
    const { bridge, deps } = await fixture();
    vi.mocked(deps.deliver).mockResolvedValueOnce("pending");
    const queued = await bridge.send(ctx, { conversationId: "work", kind: "report", message: "验证结果已经在这里啦♪" });
    expect(queued).toMatchObject({ state: "pending" });
    const restored = createConversationBridge({ ...deps, store: new BridgeWatchStore(deps.store.filePath) });
    await restored.pump(); await restored.pump();
    expect(deps.deliver).toHaveBeenCalledTimes(2);
    expect(vi.mocked(deps.deliver).mock.calls[0].slice(0, 3)).toEqual(vi.mocked(deps.deliver).mock.calls[1].slice(0, 3));
    expect(deps.enqueue).not.toHaveBeenCalled();
  });
  it("lets the owner find and cancel a notification from another mode", async () => {
    const { bridge } = await fixture();
    const watch = await bridge.watch(ctx, { conversationId: "work", targetId: "conversation:chat", events: ["completed"] });
    const workContext = { ...ctx, conversationId: "work", mode: "work" as const, runId: "work-1" };
    expect(await bridge.manage(workContext, { action: "list" })).toMatchObject({ watches: [expect.objectContaining({ watchId: watch.watchId })] });
    expect(await bridge.manage(workContext, { action: "cancel", watchId: watch.watchId })).toMatchObject({ state: "cancelled" });
  });
  it("does not leave an aborted offline report scheduled for a later send", async () => {
    const { bridge, deps } = await fixture(); const controller = new AbortController();
    vi.mocked(deps.deliver).mockImplementationOnce(async () => { controller.abort(); return "pending"; });
    await bridge.send({ ...ctx, signal: controller.signal }, { conversationId: "work", kind: "report", message: "结果" });
    const restored = createConversationBridge({ ...deps, store: new BridgeWatchStore(deps.store.filePath) });
    await restored.pump();
    expect(deps.deliver).toHaveBeenCalledOnce();
    expect(await restored.manage(ctx, { action: "list" })).toMatchObject({ watches: [expect.objectContaining({ state: "cancelled" })] });
  });
});
