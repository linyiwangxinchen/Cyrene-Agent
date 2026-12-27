import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC } from "../../shared/ipc-channels";
import type { KalinoAction, KalinoReply } from "../../shared/kalino";
import { registerKalino } from "./kalino-ipc";

const env = vi.hoisted(() => ({
  root: "",
  windows: true,
  confirm: vi.fn(async () => ({ response: 0 })),
  register: vi.fn(),
  unregister: vi.fn(),
  bind: vi.fn(() => true),
  unbind: vi.fn(),
}));
vi.mock("electron", () => ({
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
vi.mock("../windows/window-state", () => ({ reactChatWindow: { isDestroyed: () => false } }));
vi.mock("../windows/kalino-overlay", () => ({
  KalinoOverlay: class {
    identify(role: string) {
      if (!["main", "overlay"].includes(role)) throw Error("无权");
      return role;
    }
    update() {}
    dispose() {}
  },
}));
vi.mock("./kalino-runtime", async (original) => ({
  ...(await original<typeof import("./kalino-runtime")>()),
  isWindowsHost: () => env.windows,
}));
type Handler = (role: string, input: KalinoAction) => Promise<KalinoReply>;
const handlers = new Map<string, Handler>();
const scope = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) };
let dispose: ReturnType<typeof registerKalino>;
function setup() {
  dispose = registerKalino(scope as never);
}
const call = (input: KalinoAction, role = "main") => handlers.get(IPC.KALINO_CONTROL)!(role, input);
beforeEach(async () => {
  env.windows = true;
  env.root = await mkdtemp(join(tmpdir(), "cyrene-control-"));
  vi.clearAllMocks();
});
afterEach(async () => {
  await dispose?.();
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
  await expect(call({ op: "status" }, "unknown")).rejects.toThrow();
  await expect(call({ op: "clear" }, "overlay")).rejects.toThrow();
  await expect(call({ op: "configure", key: "pay", value: false }, "overlay")).rejects.toThrow();
  expect(() => handlers.get(IPC.KALINO_APPROVE)!("main", { op: "approve", id: "old", allow: true })).toThrow();
  expect(env.confirm).not.toHaveBeenCalled();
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
