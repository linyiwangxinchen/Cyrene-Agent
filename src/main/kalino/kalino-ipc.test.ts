import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC } from "../../shared/ipc-channels";
import type { KalinoAction, KalinoReply } from "../../shared/kalino";
import { registerKalino } from "./kalino-ipc";
import { KalinoRuntimeHost } from "./kalino-runtime";

const env = vi.hoisted(() => ({
  root: "",
  windows: true,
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
    getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1280 } }),
  },
  app: { getPath: () => env.root, getAppPath: () => env.root, on: vi.fn(), off: vi.fn() },
  net: {},
  dialog: { showMessageBox: env.confirm },
  globalShortcut: { register: env.bind, unregister: env.unbind },
  powerMonitor: { on: vi.fn(), off: vi.fn() },
}));
vi.mock("../chats/chat-ui-ipc", () => ({ getActiveChatSessionId: () => undefined }));
vi.mock("../chats/chats-store", () => ({ getSessionRecord: vi.fn() }));
vi.mock("../orchestrator/conversation-journal-service", () => ({}));
vi.mock("../orchestrator/conversation-transcript-store", () => ({}));
vi.mock("../orchestrator/tools/registry/tool-registry", () => ({
  toolRegistry: { register: env.register, unregister: env.unregister },
}));
vi.mock("../settings/settings-facade", () => ({ loadGeneralSettings: () => ({ language: "zh" }) }));
vi.mock("../settings/model-settings", () => ({}));
vi.mock("../env", () => ({ isDev: true }));
vi.mock("../windows/window-state", () => ({
  get reactChatWindow() {
    return main;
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
  setContentProtection() {}
  getContentBounds() { return { height: 82 }; }
  async loadURL() {}
}
const event = (sender = main.webContents) => ({ sender, senderFrame: sender.mainFrame });
type Handler = (from: ReturnType<typeof event>, input: KalinoAction) => Promise<KalinoReply>;
const handlers = new Map<string, Handler>();
const scope = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) };
let dispose: ReturnType<typeof registerKalino>;
function setup() {
  dispose = registerKalino(scope as never);
}
const call = (input: KalinoAction, sender = main.webContents) =>
  handlers.get(IPC.KALINO_CONTROL)!(event(sender), input);
const fromOverlay = (input: KalinoAction) => call(input, overlay.webContents);
const wake = () => env.bind.mock.calls.find(([key]) => key === "Ctrl+Shift+K")![1]();
beforeEach(async () => {
  env.windows = true;
  env.root = await mkdtemp(join(tmpdir(), "cyrene-control-"));
  vi.clearAllMocks();
});
afterEach(async () => {
  await dispose?.();
  vi.restoreAllMocks();
  handlers.clear();
  await rm(env.root, { recursive: true, force: true });
});
it("非 Windows 主机不注册通道、快捷键或工具", () => {
  env.windows = false;
  setup();
  expect(handlers.size).toBe(0);
  expect(env.bind).not.toHaveBeenCalled();
  expect(env.register).not.toHaveBeenCalled();
});
it("只有确认卡可以答复，只有主窗可以改设置或清理", async () => {
  setup();
  wake();
  await expect(call({ op: "status" }, contents("unknown"))).rejects.toThrow();
  await expect(fromOverlay({ op: "clear" })).rejects.toThrow();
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
