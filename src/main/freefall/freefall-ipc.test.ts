import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IPC } from "../../shared/ipc-channels";
import type { FreefallAction, FreefallReply } from "../../shared/freefall";
import { registerFreefall } from "./freefall-ipc";
import { FreefallRuntimeHost } from "./freefall-runtime";
import { toastEvents } from "../toast/toast-events";
import type { DesktopControlMenu } from "../tray";

const env = vi.hoisted(() => ({
  root: "",
  windows: true,
  chat: true,
  active: vi.fn(),
  session: vi.fn(),
  create: vi.fn(),
  workspace: vi.fn(),
  user: vi.fn(),
  plan: vi.fn(),
  append: vi.fn(),
  copy: vi.fn(),
  menu: vi.fn<(entry?: DesktopControlMenu) => void>(),
  settings: vi.fn(),
  general: vi.fn(),
  enabled: vi.fn(),
  policy: vi.fn(),
  catalog: vi.fn(),
  spawn: vi.fn(),
  next: vi.fn(),
  confirm: vi.fn(async () => ({ response: 0 })),
  register: vi.fn(),
  unregister: vi.fn(),
  bind: vi.fn((_key: string, _callback: () => void) => true),
  unbind: vi.fn(),
}));
vi.mock("../opensky/model", () => ({ nextStep: env.next, planTask: async () => undefined }));
vi.mock("../opensky/work-planner.js", () => ({ planWithWork: env.plan }));
vi.mock("../windows/freefall-pointer", () => ({
  FreefallPointer: class {
    begin = vi.fn();
    show = vi.fn();
    pulse = vi.fn();
    dispose = vi.fn();
  },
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
vi.mock("../chats/chats-store", () => ({
  getSessionRecord: env.session,
  createSession: env.create,
  setWorkspaceBinding: env.workspace,
}));
vi.mock("../orchestrator/conversation-journal-service", () => ({
  ConversationJournalService: class {
    appendUser = env.user;
    appendBridgeNotification = env.append;
  },
}));
vi.mock("../orchestrator/conversation-transcript-store", () => ({ getConversationTranscriptStore: vi.fn() }));
vi.mock("../orchestrator/tools/registry/tool-registry", () => ({
  toolRegistry: { register: env.register, unregister: env.unregister, getEnabledToolsForMode: env.enabled },
}));
vi.mock("../settings/settings-facade", () => ({ loadGeneralSettings: env.general }));
vi.mock("../permission.js", () => ({ currentToolPermission: env.policy }));
vi.mock("../opensky/character-art", () => ({ characterArt: env.catalog }));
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
vi.mock("./freefall-runtime", async (original) => ({
  ...(await original<typeof import("./freefall-runtime")>()),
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
  webContents = contents("freefall-overlay");
  visible = false;
  focused = false;
  focus = vi.fn(() => {
    this.focused = true;
  });
  blur = vi.fn(() => {
    this.focused = false;
    this.emit("blur");
  });
  setFocusable = vi.fn();
  constructor() {
    super();
    overlay = this;
  }
  isVisible() {
    return this.visible;
  }
  isFocused() {
    return this.focused;
  }
  isDestroyed() {
    return false;
  }
  showInactive() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
    this.focused = false;
  }
  destroy() {
    this.emit("closed");
  }
  setAlwaysOnTop = vi.fn();
  setContentProtection = vi.fn();
  bounds = { x: 200, y: 50, width: 520, height: 82 };
  getBounds() {
    return { ...this.bounds };
  }
  setBounds(bounds: typeof this.bounds) {
    this.bounds = bounds;
  }
  setPosition(x: number, y: number) {
    Object.assign(this.bounds, { x, y });
  }
  setResizable = vi.fn();
  setMinimumSize = vi.fn();
  async loadURL() {}
}
const event = (sender = main.webContents) => ({ sender, senderFrame: sender.mainFrame });
type Handler = (from: ReturnType<typeof event>, input: FreefallAction) => Promise<FreefallReply>;
const handlers = new Map<string, Handler>();
const scope = { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) };
let dispose: ReturnType<typeof registerFreefall>;
function setup(missing?: () => void) {
  dispose = registerFreefall(scope as never, env.menu, missing);
}
const call = (input: FreefallAction, sender = main.webContents) =>
  handlers.get(IPC.FREEFALL_CONTROL)!(event(sender), input);
const fromOverlay = (input: FreefallAction) => call(input, overlay.webContents);
const wake = () => env.bind.mock.calls.find(([key]) => key === "Ctrl+Shift+K")![1]();
const select = (key: "source" | "profileId" | "modelId", value: string) =>
  call({ op: "configure", key, value });
const profile = {
  id: "desktop",
  provider: "custom",
  apiKey: "private-test-key",
  baseUrl: "https://desktop.example/v1",
  model: "first",
  models: ["first", "chosen"],
  explicitTransport: "openai",
  multimodal: true,
};
const target = { name: "Notes.exe", title: "Test", id: "123-456" };
async function setupProfiles() {
  setup();
  vi.spyOn(FreefallRuntimeHost.prototype, "detect").mockResolvedValue({
    installed: true,
    compatible: true,
  });
  vi.spyOn(FreefallRuntimeHost.prototype, "prepare").mockResolvedValue("mock-freefall.exe");
  env.settings.mockReturnValue({
    chatRequestTimeoutSec: 420,
    modelProfiles: [profile, { ...profile, id: "other", model: "second", models: ["last", "second"] }],
  });
  await select("source", "profile");
  await select("profileId", "desktop");
}
function mockDesktopTask(invoke?: () => ReturnType<typeof fromOverlay>) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  env.spawn.mockReturnValueOnce(child);
  const lines: unknown[] = [];
  let bound = false;
  let frame = 0;
  let decide: (value: object) => void;
  const first = new Promise<object>((r) => {
    decide = r;
  });
  env.next
    .mockReset()
    .mockImplementationOnce((_e, _f, _c, signal: AbortSignal) =>
      Promise.race([
        first,
        new Promise((_, reject) => signal.addEventListener("abort", () => reject(Error("中止")))),
      ]),
    );
  child.stdin.on("data", (chunk) => {
    const data = JSON.parse(String(chunk));
    lines.push(data);
    if (data.op === "bind") bound = true;
    const reply =
      data.target || data.op === "bind"
        ? { ready: true }
        : data.op === "observe"
          ? bound
            ? { frame: ++frame, size: [100, 100], elements: [], jpeg: frame === 1 ? "loading" : "ready" }
            : {
                frame: 0,
                screens: [{ display: 1, size: [100, 100], jpeg: "screen" }],
                windows: [{ ...target, display: 1 }],
              }
          : data.op === "plan"
            ? { points: [], hint: "删除", verb: "el_press", confirm: true }
            : { ok: true };
    queueMicrotask(() => child.stdout.write(JSON.stringify(reply) + "\n"));
  });
  const result = invoke ? invoke() : fromOverlay({ op: "task", task: "查看日历" });
  const ready = async () => {
    await vi.waitFor(() => expect(env.next).toHaveBeenCalled());
    const [endpoint, , context] = env.next.mock.calls[0];
    const complete = (label = "周一\n上午开会") => {
      const done = { done: label.trim() };
      env.next.mockResolvedValue(done);
      decide(done);
      return result;
    };
    return { lines, endpoint, context, complete, decide };
  };
  return { ready, child, result };
}
beforeEach(async () => {
  env.general.mockReturnValue({ language: "zh", searchEngine: "off" });
  env.enabled.mockReturnValue([]);
  env.windows = true;
  env.chat = true;
  env.active.mockReset();
  env.spawn.mockReset();
  env.session
    .mockReset()
    .mockImplementation(async (id: string) =>
      id === "desktop-work"
        ? { mode: "work", workspaceBinding: env.workspace.mock.calls.at(-1)?.[1] }
        : undefined,
    );
  env.create.mockResolvedValue({ id: "desktop-work" });
  env.workspace.mockResolvedValue({ id: "desktop-work" });
  env.plan.mockResolvedValue({ approach: "查看现有窗口", checks: ["核对日期"] });
  env.root = await mkdtemp(join(tmpdir(), "cyrene-control-"));
  vi.clearAllMocks();
  vi.spyOn(FreefallRuntimeHost.prototype, "detect").mockResolvedValue({ installed: true, compatible: true });
});
afterEach(async () => {
  vi.useRealTimers();
  await dispose?.();
  vi.restoreAllMocks();
  handlers.clear();
  await rm(env.root, { recursive: true, force: true });
});
it("切档时原子改为档案默认模型，运行时锁定，密钥只交给主进程视觉请求", async () => {
  await setupProfiles();
  expect((await select("modelId", "chosen")).state.prefs.modelId).toBe("chosen");
  expect((await select("profileId", "other")).state.prefs).toMatchObject({
    profileId: "other",
    modelId: "second",
  });
  expect((await select("modelId", "chosen")).error).toMatch(/不在档案/);
  expect((await select("profileId", "desktop")).state.prefs.modelId).toBe("first");
  await select("modelId", "chosen");
  await wake();
  const { lines, endpoint, complete } = await mockDesktopTask().ready();
  expect(endpoint).toMatchObject({ apiKey: profile.apiKey, model: "chosen", chatRequestTimeoutSec: 420 });
  expect((await select("profileId", "other")).error).toMatch(/先停止/);
  const reply = await complete("已打开日历");
  expect(reply.result).toContain("已打开日历");
  expect(JSON.stringify(lines)).not.toMatch(/private-test-key|desktop\.example/);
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
it.each(["profile", "cyrene"])("无主窗时 %s 来源可使用 Responses，原生进程不接触密钥", async (source) => {
  await setupProfiles();
  const endpoint =
    source === "profile"
      ? { ...profile, explicitTransport: "responses", responsesClient: { mode: "codex", version: "0.179.0" } }
      : { ...profile, baseUrl: profile.baseUrl + "/responses", responsesClient: { mode: "codex" } };
  env.settings.mockReturnValue({ ...endpoint, modelProfiles: [endpoint], defaultModelProfileId: profile.id });
  if (source === "profile") await select("modelId", "chosen");
  else await select("source", "cyrene");
  env.chat = false;
  main.webContents.send.mockClear();
  if (source === "profile") await wake();
  else await env.menu.mock.calls[0][0]!.open();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.setContentProtection).toHaveBeenCalledWith(true);
  expect(overlay.focus).toHaveBeenCalledOnce();
  const { lines, endpoint: resolved, complete } = await mockDesktopTask().ready();
  expect(resolved.model).toBe(source === "profile" ? "chosen" : "first");
  expect(resolved.responsesClient).toEqual(endpoint.responsesClient);
  expect(resolved.apiKey).toBe(profile.apiKey);
  expect(lines[0]).toEqual({ target: "desktop" });
  const value = await complete();
  expect(value.state.reply).toMatchObject({ kind: "done", steps: 0, text: "周一\n上午开会" });
  expect(overlay.focused).toBe(false);
  expect(overlay.focus).toHaveBeenCalledOnce();
  expect(overlay.visible).toBe(true);
  expect(main.webContents.send).not.toHaveBeenCalled();
  expect(env.session).not.toHaveBeenCalled();
  expect(env.create).toHaveBeenCalledWith(expect.objectContaining({ mode: "work" }));
  expect(env.workspace).toHaveBeenCalledWith(
    "desktop-work",
    expect.objectContaining({ workspaceRoot: expect.stringContaining(join("Cyrene", "桌面操控")) }),
  );
  expect(env.user).toHaveBeenCalledWith("desktop-work", expect.objectContaining({ text: "查看日历" }));
  expect(env.append).toHaveBeenCalledWith(
    "desktop-work",
    expect.objectContaining({ text: expect.stringContaining("周一") }),
  );
  expect(env.plan).not.toHaveBeenCalled();
  expect(env.next.mock.calls[0][0].responsesClient).toEqual(endpoint.responsesClient);
  expect(
    JSON.stringify([
      env.create.mock.calls,
      env.workspace.mock.calls,
      env.user.mock.calls,
      env.append.mock.calls,
    ]),
  ).not.toContain(profile.apiKey);
  const outside = JSON.stringify([value, env.spawn.mock.calls, overlay.webContents.send.mock.calls]);
  expect(outside + JSON.stringify(lines)).not.toMatch(/private-test-key|desktop\.example/);
});
it.each(["allow", "deny", "ask", "disabled"])(
  "搜索服务未配置时，浏览器助手仍遵守本机权限和开关 %s",
  async (mode) => {
    await setupProfiles();
    env.enabled.mockReturnValue([{ id: "web_search", effectKind: "read", risk: "network" }]);
    env.policy.mockReturnValue({ policy: mode === "disabled" ? "allow" : mode });
    if (mode === "disabled") await call({ op: "configure", key: "browserHelp", value: false });
    await wake();
    const { complete } = await mockDesktopTask(() =>
      fromOverlay({ op: "task", task: "对照日历并总结日程" }),
    ).ready();
    await complete();
    expect(env.plan.mock.calls[0][0].access).toEqual({ api: false, browser: mode === "allow" });
  },
);
it("任务开始前绑定停止组合键，接管时关闭输入进程并释放快捷键", async () => {
  await setupProfiles();
  await wake();
  overlay.webContents.emit("did-finish-load");
  const task = mockDesktopTask();
  await task.ready();
  const stop = env.bind.mock.calls.find(([key]) => key === "Ctrl+Shift+F12");
  expect(stop).toBeDefined();
  stop![1]();
  await task.result;
  expect(task.child.kill).toHaveBeenCalledOnce();
  expect(env.unbind).toHaveBeenCalledWith("Ctrl+Shift+F12");
  expect(env.bind.mock.calls.some(([key]) => key === "Escape")).toBe(false);
});
it("托盘随快捷键更新，失效的会话回退默认模型，任务写进独立 Work 对话", async () => {
  await setupProfiles();
  env.settings.mockReturnValue(profile);
  await select("source", "cyrene");
  await call({ op: "configure", key: "shortcut", value: "Ctrl+Shift+U" });
  const entry = env.menu.mock.calls.at(-1)![0]!;
  expect(entry.shortcut).toBe("Ctrl+Shift+U");
  env.active.mockReturnValue("gone");
  env.chat = false;
  await entry.open();
  const { endpoint, complete } = await mockDesktopTask().ready();
  expect(endpoint.apiKey).toBe(profile.apiKey);
  await complete();
  expect(env.append).toHaveBeenCalledWith("desktop-work", expect.anything());
  expect(env.append).not.toHaveBeenCalledWith("gone", expect.anything());
});
it("悬停暂停并恢复剩余八秒，底边向上展开，复制和追问都不需要主窗", async () => {
  await setupProfiles();
  env.chat = false;
  await wake();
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
  await wake();
  expect(overlay.bounds).toMatchObject({ y: 710, height: 82 });
  const next = await mockDesktopTask().ready();
  await next.complete("周二");
  await fromOverlay({ op: "followUp" });
  expect(overlay.focused).toBe(true);
  const follow = await mockDesktopTask().ready();
  expect(follow.context.previous).toContain("周二");
  expect(follow.context.previous).not.toContain("周一");
  expect((await fromOverlay({ op: "status" })).state.message).toContain("正在查看");
  await follow.complete();
});
it("提前收起保留单次任务，完成后只通知一次，追问复用独立的 Work 对话", async () => {
  await setupProfiles();
  env.active.mockReturnValue("original");
  env.session.mockResolvedValue({ mode: "chat" });
  const notify = vi.spyOn(toastEvents, "publishDesktopReply");
  await wake();
  overlay.webContents.emit("did-finish-load");
  const task = mockDesktopTask();
  const { complete } = await task.ready();
  await fromOverlay({ op: "hide" });
  expect(task.child.kill).not.toHaveBeenCalled();
  env.active.mockReturnValue("different");
  const full = "日程\n".repeat(120);
  await complete(full);
  expect(overlay.visible).toBe(false);
  expect(env.append).toHaveBeenCalledWith(
    "desktop-work",
    expect.objectContaining({ text: expect.stringContaining("已完成") }),
  );
  expect(env.append.mock.calls[0][1].text).toContain(full.trim());
  expect(env.append).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledOnce();
  const notice = notify.mock.calls[0][0];
  expect(notice.summary.length).toBeLessThanOrEqual(88);
  notice.open();
  expect(overlay.visible).toBe(true);
  expect(overlay.focused).toBe(false);
  expect((await fromOverlay({ op: "status" })).state.reply?.text).toBe(full.trim());
  env.session.mockResolvedValue({ mode: "work", workspaceBinding: env.workspace.mock.calls[0][1] });
  await fromOverlay({ op: "followUp" });
  const next = await mockDesktopTask().ready();
  expect(next.context.task).toBe("查看日历");
  await next.complete();
  expect(env.create).toHaveBeenCalledOnce();
  expect(env.user).toHaveBeenCalledTimes(2);
  expect(env.plan.mock.calls.at(-1)![0]).toMatchObject({ id: "desktop-work", previousTask: "查看日历" });
  await fromOverlay({ op: "hide" });
  expect(notify).toHaveBeenCalledOnce();
});
it("后台需要审批时立即恢复非激活确认卡，拒绝后保持停手", async () => {
  await setupProfiles();
  await wake();
  overlay.webContents.emit("did-finish-load");
  const task = mockDesktopTask();
  const { decide, lines } = await task.ready();
  await fromOverlay({ op: "hide" });
  const remove = { line: "press #1", label: "删除", risk: "delete" };
  env.next.mockResolvedValueOnce(remove).mockResolvedValueOnce(remove);
  decide({ window: 1 });
  await vi.waitFor(() => expect(overlay.visible).toBe(true));
  expect(overlay.visible).toBe(true);
  expect(overlay.focused).toBe(false);
  const { state } = await fromOverlay({ op: "status" });
  expect(state.phase).toBe("waiting_approval");
  // Initial selection, stale frame discarded, then the stable target.
  expect(env.next).toHaveBeenCalledTimes(3);
  expect(env.next.mock.calls[2][1].jpeg).toBe("ready");
  await handlers.get(IPC.FREEFALL_APPROVE)!(event(overlay.webContents), {
    op: "approve",
    id: state.approval!.id,
    allow: false,
  });
  expect((await task.result).state.reply?.kind).toBe("error");
  expect(lines).not.toContainEqual(expect.objectContaining({ op: "commit" }));
  expect(task.child.kill).toHaveBeenCalledOnce();
});
it("只有确认卡可以答复，只有主窗可以改设置或清理", async () => {
  setup();
  await wake();
  await expect(call({ op: "status" }, contents("unknown"))).rejects.toThrow();
  await expect(fromOverlay({ op: "clear" })).rejects.toThrow();
  await expect(call({ op: "copyReply" })).rejects.toThrow();
  await expect(call({ op: "replyHeight", height: 900 })).rejects.toThrow();
  await expect(fromOverlay({ op: "configure", key: "pay", value: false })).rejects.toThrow();
  expect(() =>
    handlers.get(IPC.FREEFALL_APPROVE)!(event(), { op: "approve", id: "old", allow: true }),
  ).toThrow();
  expect(env.confirm).not.toHaveBeenCalled();
});
it.each([
  ["anySearch", "allow", 1],
  ["off", "allow", 0],
  ["anySearch", "ask", 0],
  ["anySearch", "deny", 0],
] as const)("普通悬浮指令按搜索和读取权限查找画稿 %s %s", async (engine, permission, expected) => {
  await setupProfiles();
  await wake();
  overlay.webContents.emit("did-finish-load");
  env.general.mockReturnValue({ language: "zh", searchEngine: engine });
  const search = vi.fn(async () => JSON.stringify({ results: [] }));
  env.enabled.mockReturnValue(
    ["web_search", "fetch_url", "read_image_url"].map((id) => ({
      id,
      effectKind: "read",
      risk: "network",
      execute: search,
    })),
  );
  env.policy.mockImplementation(({ toolId }) => ({
    policy: toolId === "read_image_url" ? permission : "allow",
  }));
  const image = { getSize: () => ({ width: 125, height: 100 }), toJPEG: () => Buffer.from("reference") };
  env.catalog.mockResolvedValue({ notes: ["公开目录"], images: [image] });
  env.next
    .mockReset()
    .mockResolvedValueOnce({ lookup: "甲乙" })
    .mockResolvedValueOnce({ blocked: "用户已停止" });
  const reply = await fromOverlay({ op: "task", task: "打开画图，绘制一张甲乙的素描图，参照官方形象" });
  expect(reply.result).toContain("用户已停止");
  expect(env.catalog).toHaveBeenCalledTimes(expected);
  expect(env.next.mock.calls[1][4]).toHaveLength(expected);
  expect(env.next.mock.calls[1][1]).toBeUndefined();
  expect(env.spawn).not.toHaveBeenCalled();
  expect(env.confirm).not.toHaveBeenCalled();
  if (engine === "off" || expected) expect(search).not.toHaveBeenCalled();
});
it("独立画图只接受可见悬浮窗选择，主聊天不能拿走未发送的画纸", async () => {
  setup();
  await wake();
  vi.spyOn(FreefallRuntimeHost.prototype, "preparePencil").mockResolvedValue("local-painter");
  await expect(call({ op: "pencil", reference: false })).rejects.toThrow();
  await expect(call({ op: "pencil", reference: true, color: true })).rejects.toThrow();
  expect((await fromOverlay({ op: "pencil", reference: false })).error).toContain("绘图面板");
  await fromOverlay({ op: "drawingOptions" });
  expect((await fromOverlay({ op: "pencil", reference: false, color: true })).error).toContain("绘图面板");
  const selected = await fromOverlay({ op: "pencil", reference: false });
  expect(selected.state.target?.id).toBe("pencil");
  expect((await call({ op: "task", task: "画图" })).error).toContain("悬浮窗");
  await fromOverlay({ op: "hide" });
  expect((await call({ op: "status" })).state.target).toBeUndefined();
  expect(env.spawn).not.toHaveBeenCalled();
});
it("仅唤起不收集屏幕，旧的程序选择通道不再接受目标", async () => {
  setup();
  await wake();
  await expect(call({ op: "drawingOptions" })).rejects.toThrow();
  await expect(fromOverlay({ op: "selectTarget", id: "123-457" } as never)).rejects.toThrow();
  expect(env.next).not.toHaveBeenCalled();
  expect(env.spawn).not.toHaveBeenCalled();
});
it("组件不兼容时快捷键和托盘都转到桌面操控设置", async () => {
  const missing = vi.fn();
  setup(missing);
  vi.mocked(FreefallRuntimeHost.prototype.detect).mockResolvedValue({ installed: true, compatible: false });
  await wake();
  await env.menu.mock.calls.at(-1)![0]!.open();
  expect(missing).toHaveBeenCalledTimes(2);
  expect(env.spawn).not.toHaveBeenCalled();
});
it("托盘和快捷键共用停手逻辑，运行或暂停时点击立即停止", async () => {
  await setupProfiles();
  const current = () => env.menu.mock.calls.at(-1)![0]!;
  await current().open();
  const task = mockDesktopTask();
  await task.ready();
  expect(current().active).toBe(true);
  current().open();
  expect(task.child.kill).toHaveBeenCalledOnce();
  await task.result;
  expect(current().active).toBe(false);
  await fromOverlay({ op: "pause" });
  expect(current().active).toBe(true);
  await current().open();
  expect((await call({ op: "status" })).state.phase).toBe("stopped");
  expect(current().active).toBe(false);
});
it("设置页的唤起始终显示小窗，连续点击和加载中重复点击都不会收起", async () => {
  setup();
  await call({ op: "show" });
  const first = overlay;
  await call({ op: "show" });
  expect(overlay).toBe(first);
  expect(overlay.visible).toBe(true);
  overlay.webContents.emit("did-finish-load");
  await fromOverlay({ op: "overlayReady" });
  overlay.blur();
  await call({ op: "show" });
  expect(overlay.visible && overlay.focused).toBe(true);
  expect((await call({ op: "overlayReady" })).error).toBeTruthy();
  await expect(fromOverlay({ op: "compatText" })).rejects.toThrow();
});
it("悬浮页崩溃后停止原任务，只恢复空白文字窗。重复崩溃时提示并停止重试", async () => {
  setup();
  await wake();
  const first = overlay;
  first.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  expect(overlay).not.toBe(first);
  expect(overlay.visible).toBe(true);
  expect(overlay.setContentProtection).toHaveBeenCalledWith(true);
  expect((await call({ op: "status" })).state).toMatchObject({
    phase: "text",
    windowNotice: expect.stringContaining("不透明"),
  });
  const second = overlay;
  first.webContents.emit("render-process-gone");
  expect(overlay).toBe(second);
  second.webContents.emit("render-process-gone");
  expect(overlay).toBe(second);
  expect((await call({ op: "status" })).state.windowNotice).toContain("重新打开");
  expect(env.spawn).not.toHaveBeenCalled();
});
it("渲染进程消失时中断正在执行的指令，不恢复审批或自动重试", async () => {
  await setupProfiles();
  await wake();
  const task = mockDesktopTask();
  await task.ready();
  expect((await call({ op: "compatText" })).error).toContain("停止操控");
  overlay.webContents.emit("render-process-gone", {}, { reason: "crashed" });
  await task.result;
  expect(task.child.kill).toHaveBeenCalledOnce();
  expect(env.spawn).toHaveBeenCalledTimes(1);
  expect((await call({ op: "status" })).state).toMatchObject({ phase: "text", approval: undefined });
});
it("仅加载 HTML 而未挂载输入框会回退一次，正常挂载和主动收起均取消超时", async () => {
  vi.useFakeTimers();
  setup();
  await wake();
  const first = overlay;
  first.webContents.emit("did-finish-load");
  vi.advanceTimersByTime(8000);
  expect(overlay).not.toBe(first);
  const second = overlay;
  await fromOverlay({ op: "overlayReady" });
  vi.advanceTimersByTime(8100);
  expect(overlay).toBe(second);
  expect(overlay.visible).toBe(true);
  await call({ op: "compatText" });
  await fromOverlay({ op: "hide" });
  vi.advanceTimersByTime(9000);
  expect(overlay.visible).toBe(false);
});
it("首次文字唤起等到页面加载，收起后再唤起立即聚焦", async () => {
  setup();
  await wake();
  expect(overlay.focus).not.toHaveBeenCalled();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(true);
  expect(overlay.focus).toHaveBeenCalledTimes(1);
  await wake();
  expect(overlay.visible).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  await wake();
  expect(overlay.focus).toHaveBeenCalledTimes(2);
  await fromOverlay({ op: "hide" });
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
  expect(overlay.visible).toBe(false);
});
it("加载期间收起小窗会取消待处理的聚焦", async () => {
  setup();
  await wake();
  await wake();
  overlay.webContents.emit("did-finish-load");
  expect(overlay.focus).not.toHaveBeenCalled();
  expect(overlay.visible).toBe(false);
});
it("加载期间切换到语音，页面就绪时不会再聚焦", async () => {
  setup();
  await wake();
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
  await wake();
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
  await wake();
  const detect = vi.mocked(FreefallRuntimeHost.prototype.detect).mockClear();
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
  await wake();
  overlay.webContents.emit("did-finish-load");
  overlay.setAlwaysOnTop.mockClear();
  await fromOverlay({ op: "pause" });
  expect(overlay.setAlwaysOnTop.mock.calls).toEqual([[false], [true, "screen-saver"]]);
  expect(overlay.visible).toBe(true);
  expect(overlay.isFocused()).toBe(false);
  expect(overlay.setFocusable).toHaveBeenLastCalledWith(false);
});
it("只有设置页通过系统确认后才能启用前台，不能伪造气泡重试", async () => {
  await setupProfiles();
  const action = { op: "configure", key: "execution", value: "foreground" } as const;
  expect((await call(action)).state.prefs.execution).toBe("background");
  await expect(call({ op: "retryForeground" })).rejects.toThrow(/气泡/);
  await wake();
  overlay.webContents.emit("did-finish-load");
  await expect(fromOverlay(action)).rejects.toThrow(/设置/);
  expect((await fromOverlay({ op: "retryForeground" })).error).toMatch(/重新下达/);
  expect(env.spawn).not.toHaveBeenCalled();
  env.confirm.mockResolvedValueOnce({ response: 1 });
  expect((await call(action)).state.prefs).toMatchObject({
    execution: "foreground",
    send: true,
    delete: true,
    pay: true,
  });
  expect(env.confirm).toHaveBeenCalledTimes(2);
  expect((await call({ ...action, value: "background" })).state.prefs.execution).toBe("background");
  expect(env.confirm).toHaveBeenCalledTimes(2);
});
it("取消二次确认会保留原设置，同意时只更改选中的一项", async () => {
  setup();
  const action = { op: "configure", key: "delete", value: false } as const;
  expect((await call(action)).state.prefs.delete).toBe(true);
  env.confirm.mockResolvedValueOnce({ response: 1 });
  expect((await call(action)).state.prefs).toMatchObject({ send: true, delete: false, pay: true });
  expect(env.confirm).toHaveBeenCalledTimes(2);
});
it.each(["work", "code"])("授权后的本机 %s 任务沿用模型和工作区权限，直接执行到验收", async (mode) => {
  await setupProfiles();
  env.session.mockResolvedValue({ mode, workspaceBinding: { workspaceRoot: "D:\\work" } });
  await call({ op: "configure", key: "tools", value: true });
  const tool = env.register.mock.calls[0][0];
  const { complete, context } = await mockDesktopTask(async () => {
    const result = await tool.execute(
      { task: "查看日历" },
      { conversationId: "session", mode, userQuery: "查看日历", resolvedWorkspaceRoot: "D:\\work" },
    );
    return { ...(await call({ op: "status" })), result };
  }).ready();
  expect(context.task).toBe("查看日历");
  expect((await complete("核对完成")).result).toBe("核对完成");
  expect(env.confirm).not.toHaveBeenCalled();
  expect(env.create).not.toHaveBeenCalled();
  expect(env.plan).not.toHaveBeenCalled();
});
it("默认不注册桌面工具，启用后跟随工作区审批且拒绝远端和只读任务", async () => {
  setup();
  expect(env.register).not.toHaveBeenCalled();
  await call({ op: "configure", key: "tools", value: true });
  const tool = env.register.mock.calls[0][0];
  expect(tool).toMatchObject({
    id: "desktop_control",
    modes: ["work", "code"],
    requiresApproval: false,
    risk: "input-control",
  });
  for (const scope of [
    { readOnly: true },
    { mode: "chat" },
    { channelContext: {} },
    { permissionMode: "allow_all" },
    { writeRoot: "D:\\scratch" },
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
