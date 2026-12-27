import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC } from "../../shared/ipc-channels";
import type { KalinoAction, KalinoReply } from "../../shared/kalino";
import { registerKalino } from "./kalino-ipc";
import { KalinoRuntimeHost } from "./kalino-runtime";
import { toastEvents } from "../toast/toast-events";
import type { DesktopControlMenu } from "../tray";

const env = vi.hoisted(() => ({
  root: "",
  windows: true,
  chat: true,
  active: vi.fn(),
  session: vi.fn(),
  append: vi.fn(),
  copy: vi.fn(),
  menu: vi.fn<(entry?: DesktopControlMenu) => void>(),
  settings: vi.fn(),
  spawn: vi.fn(),
  confirm: vi.fn(async () => ({ response: 0 })),
  register: vi.fn(),
  unregister: vi.fn(),
  bind: vi.fn((_key: string, _callback: () => void) => true),
  unbind: vi.fn(),
}));
vi.mock("electron", () => ({
  get BrowserWindow() {
    return TestWindow;
  },
  screen: {
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }),
    getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }),
  },
  app: { getPath: () => env.root, getAppPath: () => env.root, on: vi.fn(), off: vi.fn() },
  net: {},
  clipboard: { writeText: env.copy },
  dialog: { showMessageBox: env.confirm },
  globalShortcut: { register: env.bind, unregister: env.unbind },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
}));
vi.mock("../chats/chat-ui-ipc", () => ({ getActiveChatSessionId: env.active }));
vi.mock("../chats/chats-store", () => ({ getSessionRecord: env.session }));
vi.mock("../orchestrator/conversation-journal-service", () => ({
  ConversationJournalService: class { appendBridgeNotification = env.append; },
}));
vi.mock("../orchestrator/conversation-transcript-store", () => ({ getConversationTranscriptStore: vi.fn() }));
vi.mock("../orchestrator/tools/registry/tool-registry", () => ({
  toolRegistry: { register: env.register, unregister: env.unregister },
}));
vi.mock("../settings/settings-facade", () => ({ loadGeneralSettings: () => ({ language: "zh" }) }));
vi.mock("../settings/model-settings", async (original) => ({
  ...(await original<typeof import("../settings/model-settings")>()),
  loadModelSettings: env.settings,
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: env.spawn,
}));
vi.mock("../env", () => ({ isDev: true }));
vi.mock("../windows/window-state", () => ({
  get reactChatWindow() {
    return env.chat ? main : null;
  },
}));
vi.mock("./kalino-runtime", async (original) => ({
  ...(await original<typeof import("./kalino-runtime")>()),
  isWindowsHost: () => env.windows,
}));
function contents(page: string) {
  return Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    getURL: () => "http://localhost:5173/" + page + "/",
    setWindowOpenHandler: vi.fn(),
    send: vi.fn(),
  });
}
const main = { isDestroyed: () => false, webContents: contents("react") };
let overlay: TestWindow;
class TestWindow extends EventEmitter {
  webContents = contents("kalino-overlay");
  visible = false;
  focused = false;
  focus = vi.fn(() => { this.focused = true; });
  blur = vi.fn(() => {
    this.focused = false;
    this.emit("blur");
  });
  setFocusable = vi.fn();
  constructor() {
    super();
    overlay = this;
  }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  isDestroyed() { return false; }
  showInactive() { this.visible = true; }
  hide() {
    this.visible = false;
    this.focused = false;
  }
  destroy() { this.emit("closed"); }
  setAlwaysOnTop = vi.fn();
  setContentProtection = vi.fn();
  bounds = { x: 200, y: 50, width: 520, height: 82 };
  getBounds() { return { ...this.bounds }; }
  setBounds(bounds: typeof this.bounds) { this.bounds = bounds; }
  setPosition(x: number, y: number) { Object.assign(this.bounds, { x, y }); }
  setResizable = vi.fn();
  setMinimumSize = vi.fn();
  async loadURL() {}
}
const event = (sender = main.webContents) => ({ sender, senderFrame: sender.mainFrame });
type Handler = (from: ReturnType<typeof event>, input: KalinoAction) => Promise<KalinoReply>;
const handlers = new Map<string, Handler>();
const scope = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) };
let dispose: ReturnType<typeof registerKalino>;
function setup() {
  dispose = registerKalino(scope as never, env.menu);
}
const call = (input: KalinoAction, sender = main.webContents) =>
  handlers.get(IPC.KALINO_CONTROL)!(event(sender), input);
const fromOverlay = (input: KalinoAction) => call(input, overlay.webContents);
const wake = () => env.bind.mock.calls.find(([key]) => key === "Ctrl+Shift+K")![1]();
const select = (key: "source" | "profileId" | "modelId", value: string) => call({ op: "configure", key, value });
const profile = {
  id: "desktop", provider: "custom", apiKey: "private-test-key", baseUrl: "https://desktop.example/v1",
  model: "first", models: ["first", "chosen"], explicitTransport: "openai", multimodal: true,
};
async function setupProfiles() {
  setup();
  vi.spyOn(KalinoRuntimeHost.prototype, "detect").mockResolvedValue({
    installed: true, compatible: true, configured: false, bridge: true, voice: true,
  });
  vi.spyOn(KalinoRuntimeHost.prototype, "prepare").mockResolvedValue("mock-kalino.exe");
  env.settings.mockReturnValue({ modelProfiles: [profile, { ...profile, id: "other", model: "second", models: ["last", "second"] }] });
  await select("source", "profile");
  await select("profileId", "desktop");
}
function mockDesktopTask() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: vi.fn(() => child.emit("close", null)),
  });
  env.spawn.mockReturnValueOnce(child);
  const result = fromOverlay({ op: "task", task: "查看日历" });
  const ready = async () => {
    await vi.waitFor(() => expect(child.stdin.readableLength).toBeGreaterThan(0));
    const request = JSON.parse(child.stdin.read().toString());
    const emit = (value: object) => child.stdout.write(request.nonce + JSON.stringify(value) + "\n");
    const complete = (label = "周一\n上午开会") => {
      emit({ state: "Result", label, detail: 2 });
      child.emit("close", 0);
      return result;
    };
    return { request, emit, complete };
  };
  return { ready, child, result };
}
beforeEach(async () => {
  env.windows = true;
  env.chat = true;
  env.active.mockReset();
  env.session.mockReset();
  env.root = await mkdtemp(join(tmpdir(), "cyrene-control-"));
  vi.clearAllMocks();
});
afterEach(async () => {
  vi.useRealTimers();
  await dispose?.();
  vi.restoreAllMocks();
  handlers.clear();
  await rm(env.root, { recursive: true, force: true });
});
it("切档时原子改为档案默认模型，运行时锁定，只有私有输入管道收到密钥", async () => {
  await setupProfiles();
  expect((await select("modelId", "chosen")).state.prefs.modelId).toBe("chosen");
  expect((await select("profileId", "other")).state.prefs).toMatchObject({ profileId: "other", modelId: "second" });
  expect((await select("modelId", "chosen")).error).toMatch(/不在档案/);
  expect((await select("profileId", "desktop")).state.prefs.modelId).toBe("first");
  await select("modelId", "chosen");
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => child.emit("close", null),
  });
  env.spawn.mockReturnValueOnce(child);
  const task = call({ op: "task", task: "打开日历" });
  await vi.waitFor(() => expect(child.stdin.readableLength).toBeGreaterThan(0));
  const request = JSON.parse(child.stdin.read().toString());
  expect(request.key).toBe(profile.apiKey);
  expect(env.spawn.mock.calls[0][1].slice(-4)).toEqual(["--server", profile.baseUrl, "--model", "chosen"]);
  expect(JSON.stringify(env.spawn.mock.calls)).not.toContain(profile.apiKey);
  expect((await select("profileId", "other")).error).toMatch(/先停止/);
  child.stdout.write(request.nonce + JSON.stringify({ state: "Result", label: "已打开日历", detail: 1 }) + "\n");
  child.emit("close", 0);
  const reply = await task;
  expect(reply.result).toContain("已打开日历");
  const saved = await readFile(join(env.root, "desktop-control", "settings.json"), "utf8");
  expect(JSON.parse(saved)).toMatchObject({ source: "profile", profileId: "desktop", modelId: "chosen" });
  expect(saved + JSON.stringify(reply)).not.toMatch(/private-test-key|desktop\.example/);
});
it("每次启动重查档案，删除、模型下架及不兼容接口均不启动进程", async () => {
  await setupProfiles();
  await select("modelId", "chosen");
  const run = async (modelProfiles: unknown[]) => {
    env.settings.mockReturnValue({ ...profile, modelProfiles });
    return (await call({ op: "task", task: "打开日历" })).result;
  };
  expect(await run([])).toContain("档案已不存在");
  expect(await run([{ ...profile, models: ["first"] }])).toContain("不在档案");
  expect(await run([{ ...profile, model: "", models: [] }])).toContain("没有可用模型");
  expect(await run([{ ...profile, explicitTransport: "anthropic" }])).toContain("Anthropic");
  expect(await run([{ ...profile, modelOptions: { chosen: { multimodal: false } } }])).toContain("图片输入");
  expect(env.spawn).not.toHaveBeenCalled();
});
it("非 Windows 主机不注册通道、快捷键或工具", () => {
  env.windows = false;
  setup();
  expect(handlers.size).toBe(0);
  expect(env.bind).not.toHaveBeenCalled();
  expect(env.register).not.toHaveBeenCalled();
  expect(env.menu).not.toHaveBeenCalled();
});
it.each(["profile", "cyrene"])("无主窗时 %s 来源可使用 Responses，令牌只进管道", async (source) => {
  await setupProfiles();
  const endpoint = source === "profile" ? { ...profile, explicitTransport: "responses" } :
    { ...profile, baseUrl: profile.baseUrl + "/responses" };
  env.settings.mockReturnValue({ ...endpoint, modelProfiles: [endpoint], defaultModelProfileId: profile.id });
  if (source === "profile") await select("modelId", "chosen");
  else await select("source", "cyrene");
  env.chat = false;
  main.webContents.send.mockClear();
  if (source === "profile") wake();
  else env.menu.mock.calls[0][0]!.open();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.setContentProtection).toHaveBeenCalledWith(true);
  expect(overlay.focus).toHaveBeenCalledOnce();
  const { request, complete } = await mockDesktopTask().ready();
  expect(request.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  expect(request.key).toMatch(/^[0-9a-f]{64}$/);
  expect(env.spawn.mock.calls[0][1].slice(-4)).toEqual(["--server", request.server, "--model", source === "profile" ? "chosen" : "first"]);
  const value = await complete();
  expect(value.state.reply).toMatchObject({ kind: "done", steps: 2, text: "周一\n上午开会" });
  expect(overlay.focused).toBe(false);
  expect(overlay.focus).toHaveBeenCalledOnce();
  expect(overlay.visible).toBe(true);
  expect(main.webContents.send).not.toHaveBeenCalled();
  expect(env.session).not.toHaveBeenCalled();
  expect(env.append).not.toHaveBeenCalled();
  const outside = JSON.stringify([value, env.spawn.mock.calls, overlay.webContents.send.mock.calls]);
  expect(outside).not.toContain(request.key);
  expect(outside + JSON.stringify(request)).not.toMatch(/private-test-key|desktop\.example/);
});
it("托盘随快捷键更新，已失效的活跃会话回退默认模型，不创建聊天或写入孤立摘要", async () => {
  await setupProfiles();
  env.settings.mockReturnValue(profile);
  await select("source", "cyrene");
  await call({ op: "configure", key: "shortcut", value: "Ctrl+Shift+U" });
  const entry = env.menu.mock.calls.at(-1)![0]!;
  expect(entry.shortcut).toBe("Ctrl+Shift+U");
  env.active.mockReturnValue("gone");
  env.chat = false;
  entry.open();
  const { request, complete } = await mockDesktopTask().ready();
  expect(request.key).toBe(profile.apiKey);
  await complete();
  expect(env.append).not.toHaveBeenCalled();
});
it("悬停暂停并恢复剩余八秒，底边向上展开，复制和追问都不需要主窗", async () => {
  await setupProfiles();
  env.chat = false;
  wake();
  overlay.webContents.emit("did-finish-load");
  overlay.bounds.y = 710;
  const { complete } = await mockDesktopTask().ready();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  await complete();
  await fromOverlay({ op: "replyHeight", height: 650 });
  expect(overlay.bounds).toMatchObject({ y: 492, height: 300 });
  expect((await fromOverlay({ op: "status" })).state.replyAbove).toBe(true);
  vi.advanceTimersByTime(5300);
  await fromOverlay({ op: "replyHover", inside: true });
  vi.advanceTimersByTime(30_000);
  expect(overlay.visible).toBe(true);
  await fromOverlay({ op: "copyReply" });
  expect(env.copy).toHaveBeenCalledWith("周一\n上午开会");
  await fromOverlay({ op: "copyReply", selection: "上午" });
  expect(env.copy).toHaveBeenLastCalledWith("上午");
  await fromOverlay({ op: "replyHover", inside: false });
  vi.advanceTimersByTime(2699);
  expect(overlay.visible).toBe(true);
  vi.advanceTimersByTime(1);
  expect(overlay.visible).toBe(false);
  vi.useRealTimers();
  wake();
  expect(overlay.bounds).toMatchObject({ y: 710, height: 82 });
  const next = await mockDesktopTask().ready();
  await next.complete("周二");
  await fromOverlay({ op: "followUp" });
  expect(overlay.focused).toBe(true);
  const follow = await mockDesktopTask().ready();
  expect(follow.request.task).toContain("周二");
  expect(follow.request.task).not.toContain("周一");
  expect((await fromOverlay({ op: "status" })).state.message).toBe("查看日历");
  await follow.complete();
});
it("提前收起保留单次任务，完成后通知只一次，点击可恢复回复且会话摘要只写回原会话", async () => {
  await setupProfiles();
  env.active.mockReturnValue("original");
  env.session.mockResolvedValue({ mode: "chat" });
  const notify = vi.spyOn(toastEvents, "publishDesktopReply");
  wake();
  overlay.webContents.emit("did-finish-load");
  const task = mockDesktopTask();
  const { complete } = await task.ready();
  await fromOverlay({ op: "hide" });
  expect(task.child.kill).not.toHaveBeenCalled();
  env.active.mockReturnValue("different");
  const full = "日程\n".repeat(120);
  await complete(full);
  expect(overlay.visible).toBe(false);
  expect(env.append).toHaveBeenCalledWith("original", expect.objectContaining({ text: expect.stringContaining("已执行 2 步") }));
  expect(env.append.mock.calls[0][1].text).not.toContain(full);
  expect(notify).toHaveBeenCalledOnce();
  const notice = notify.mock.calls[0][0];
  expect(notice.summary.length).toBeLessThanOrEqual(88);
  notice.open();
  expect(overlay.visible).toBe(true);
  expect(overlay.focused).toBe(false);
  expect((await fromOverlay({ op: "status" })).state.reply?.text).toBe(full.trim());
  await fromOverlay({ op: "followUp" });
  const next = await mockDesktopTask().ready();
  expect(next.request.task).toBe("查看日历");
  await next.complete();
  await fromOverlay({ op: "hide" });
  expect(notify).toHaveBeenCalledOnce();
});
it("后台需要审批时立即恢复非激活确认卡，拒绝后保持停手", async () => {
  await setupProfiles();
  wake();
  overlay.webContents.emit("did-finish-load");
  const task = mockDesktopTask();
  const { emit } = await task.ready();
  await fromOverlay({ op: "hide" });
  emit({ state: "Approval", label: "删除", detail: { id: 1, kinds: ["delete"] } });
  expect(overlay.visible).toBe(true);
  expect(overlay.focused).toBe(false);
  const { state } = await fromOverlay({ op: "status" });
  expect(state.phase).toBe("waiting_approval");
  await handlers.get(IPC.KALINO_APPROVE)!(event(overlay.webContents), { op: "approve", id: state.approval!.id, allow: false });
  expect((await task.result).state.reply?.kind).toBe("stopped");
  expect(task.child.kill).toHaveBeenCalledOnce();
});
it("只有确认卡可以答复，只有主窗可以改设置或清理", async () => {
  setup();
  wake();
  await expect(call({ op: "status" }, contents("unknown"))).rejects.toThrow();
  await expect(fromOverlay({ op: "clear" })).rejects.toThrow();
  await expect(call({ op: "copyReply" })).rejects.toThrow();
  await expect(call({ op: "replyHeight", height: 900 })).rejects.toThrow();
  await expect(fromOverlay({ op: "configure", key: "pay", value: false })).rejects.toThrow();
  expect(() => handlers.get(IPC.KALINO_APPROVE)!(event(), { op: "approve", id: "old", allow: true })).toThrow();
  expect(env.confirm).not.toHaveBeenCalled();
});
it("首次文字唤起等到页面加载，收起后再唤起立即聚焦", async () => {
  setup();
  wake();
  expect(overlay.focus).not.toHaveBeenCalled();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(true);
  expect(overlay.focus).toHaveBeenCalledTimes(1);
  wake();
  expect(overlay.visible).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  wake();
  expect(overlay.focus).toHaveBeenCalledTimes(2);
  await fromOverlay({ op: "hide" });
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  expect(overlay.visible).toBe(false);
});
it("加载期间收起小窗会取消待处理的聚焦", () => {
  setup();
  wake();
  wake();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.focus).not.toHaveBeenCalled();
  expect(overlay.visible).toBe(false);
});
it("加载期间切换到语音，页面就绪时不会再聚焦", async () => {
  setup();
  wake();
  const voice = fromOverlay({ op: "voice" });
  overlay.webContents.emit("did-finish-load");
  expect(overlay.visible).toBe(true);
  expect(overlay.focus).not.toHaveBeenCalled();
  expect(overlay.setFocusable).not.toHaveBeenCalledWith(true);
  await fromOverlay({ op: "stop" });
  await voice;
});
it("失焦后不会因状态刷新夺回焦点，点击输入框仍可编辑", async () => {
  setup();
  wake();
  overlay.webContents.emit("did-finish-load");
  overlay.blur();
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  await call({ op: "configure", key: "language", value: "en" });
  await call({ op: "edit" });
  expect(overlay.focus).toHaveBeenCalledTimes(1);
  await fromOverlay({ op: "edit" });
  expect(overlay.focus).toHaveBeenCalledTimes(2);
});
it("提交即释放焦点，改口恢复输入，切到语音再次释放", async () => {
  setup();
  const detect = vi.spyOn(KalinoRuntimeHost.prototype, "detect").mockResolvedValue({
    installed: false,
    compatible: false,
    configured: false,
    bridge: false,
    voice: false,
  });
  wake();
  overlay.webContents.emit("did-finish-load");
  const task = fromOverlay({ op: "task", task: "打开计算器" });
  expect(overlay.isFocused()).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  expect(detect).not.toHaveBeenCalled();
  await fromOverlay({ op: "text" });
  await task;
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(true);
  expect(overlay.focus).toHaveBeenCalledTimes(2);
  await fromOverlay({ op: "voice" });
  expect(overlay.isFocused()).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  await fromOverlay({ op: "edit" });
  expect(overlay.focus).toHaveBeenCalledTimes(2);
});
it("暂停时让出焦点，恢复置顶后仍可见且不占键盘", async () => {
  setup();
  wake();
  overlay.webContents.emit("did-finish-load");
  overlay.setAlwaysOnTop.mockClear();
  await fromOverlay({ op: "pause" });
  expect(overlay.setAlwaysOnTop.mock.calls).toEqual([[false], [true, "screen-saver"]]);
  expect(overlay.visible).toBe(true);
  expect(overlay.isFocused()).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
});
it("取消二次确认会保留原设置，同意时只更改选中的一项", async () => {
  setup();
  const action = { op: "configure", key: "delete", value: false } as const;
  expect((await call(action)).state.prefs.delete).toBe(true);
  env.confirm.mockResolvedValueOnce({ response: 1 });
  expect((await call(action)).state.prefs).toMatchObject({ send: true, delete: false, pay: true });
  expect(env.confirm).toHaveBeenCalledTimes(2);
});
it("默认不注册桌面工具，启用仍要求前台批准并拒绝远端和只读任务", async () => {
  setup();
  expect(env.register).not.toHaveBeenCalled();
  await call({ op: "configure", key: "tools", value: true });
  const tool = env.register.mock.calls[0][0];
  expect(tool).toMatchObject({ id: "desktop_control", modes: ["work", "code"], requiresApproval: true });
  for (const scope of [
    { readOnly: true },
    { mode: "chat" },
    { channelContext: {} },
    { securityContext: {} },
    { allowUserInteraction: false },
  ]) {
    await expect(
      tool.execute({ task: "核对" }, { conversationId: "a", mode: "work", ...scope }),
    ).rejects.toThrow();
  }
  await call({ op: "configure", key: "tools", value: false });
  await expect(tool.execute({ task: "核对" }, { conversationId: "a", mode: "work" })).rejects.toThrow();
  expect(env.unregister).toHaveBeenCalledWith("desktop_control");
});
