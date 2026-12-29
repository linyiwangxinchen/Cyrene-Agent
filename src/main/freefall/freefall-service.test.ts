import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freefallDefaults } from "../../shared/freefall";
import { confirmation, OpenSkyService } from "../opensky/service";
import { ExpiredReference, InvalidAction } from "../opensky/agent";
import { FreefallRuntimeHost } from "./freefall-runtime";
import { strokeChanged } from "./paint";
const m = vi.hoisted(() => ({
  goal: vi.fn(),
  next: vi.fn(),
  request: vi.fn(),
  show: vi.fn(),
  begin: vi.fn(),
  pulse: vi.fn(),
  disconnect: vi.fn(),
  dispose: vi.fn(),
  close: vi.fn(),
  bitmap: vi.fn(),
  resolveApp: vi.fn(),
  assessApp: vi.fn(),
  assessClick: vi.fn(),
  launch: vi.fn(),
  openExternal: vi.fn(),
  draw: vi.fn(),
  color: vi.fn(),
  generate: vi.fn(),
  preparePencil: vi.fn(),
  native: vi.fn(),
  prepareColor: vi.fn(),
  state: vi.fn(),
}));
vi.mock("./pencil-session", () => ({ paintSession: m.draw, colorSession: m.color }));
vi.mock("./freefall-apps", () => ({ resolveDesktopApp: m.resolveApp }));
vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: m.bitmap },
  shell: { openExternal: m.openExternal },
}));
vi.mock("../opensky/model", () => ({ nextStep: m.next, planTask: m.goal }));
vi.mock("../opensky/task-review", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../opensky/task-review")>();
  return { ...mod, reviewLaunch: m.assessApp, reviewClick: m.assessClick };
});
vi.mock("./freefall-client", () => ({
  FreefallClient: class {
    constructor(_exe: string, disconnect: (reason: Error) => void) {
      m.disconnect.mockImplementation(disconnect);
    }
    request = m.request;
    close = m.close;
  },
}));
vi.mock("../windows/freefall-pointer", () => ({
  FreefallPointer: class {
    begin = m.begin;
    show = m.show;
    pulse = m.pulse;
    dispose = m.dispose;
  },
}));
const target = { name: "demo.exe", id: "1-20", title: "test" };
const frame = { frame: 1, size: [16, 16] as [number, number], jpeg: "test", elements: [] };
const plan = { verb: "el_press", hint: "发送", confirm: false, points: [[500, 255]], check: true };
const step = { line: "press #1", label: "单击", risk: "none" as const };
const commit = () => m.request.mock.calls.filter(([req]) => req.op === "commit");
let s: OpenSkyService;
beforeEach(() => {
  vi.resetAllMocks();
  const host = new FreefallRuntimeHost("", "test.exe", m.native);
  vi.spyOn(host, "prepare").mockResolvedValue("test.exe");
  host.preparePencil = m.preparePencil.mockResolvedValue("RPaint.exe");
  host.prepareColor = m.prepareColor.mockResolvedValue("verified.exe");
  m.native.mockReturnValue({ paint: "mspaint.exe", folder: "pictures" });
  m.draw.mockResolvedValue({ pixels: Buffer.from("pixels"), text: "核对了轮廓和明暗", count: 654 });
  vi.spyOn(host, "record").mockResolvedValue();
  s = new OpenSkyService(
    { ...freefallDefaults },
    host,
    async () => ({
      model: "test",
      apiKey: "test",
      baseUrl: "https://model.example",
      renderReference: m.generate,
    }),
    (state) => m.state(state.phase),
  );
  s.set({ target });
  m.request.mockImplementation(async (req) => {
    if (req.target) return { ready: true };
    if (req.op === "observe") return frame;
    if (req.op === "plan") return plan;
    return { ok: true };
  });
  m.next.mockResolvedValue(step);
});
afterEach(() => {
  s.dispose();
  vi.restoreAllMocks();
});
const overview = {
  frame: 0,
  elements: null,
  screens: [
    { display: 1, size: [1280, 720], jpeg: "main" },
    { display: 2, size: [800, 600], jpeg: "side" },
  ],
  windows: [
    { ...target, display: 2 },
    { name: "notes.exe", id: "2-31", display: 1 },
  ],
};
const noApp = () => Object.assign(Error("C:\\local\\private.exe"), { code: "MISSING_APP" });
const click = {
  line: "click 10 8",
  label: "查看详情",
  risk: "none",
  sky: { action: "click", effect: "none", x: 625, y: 500 },
};
const clickPlan = { verb: "click", confirm: false, check: true, hint: "", points: [[10, 8]] };
const boundFrame = {
  ...frame,
  display: 2,
  region: [0, 0, 16, 16],
  windows: overview.windows,
  screens: [{ display: 2, region: [0, 0, 16, 16], size: [16, 16], jpeg: "shown" }],
};
it("必要的已签名关联应用和可见导航逐项核实，不弹窗也不向驱动冒充用户批准", async () => {
  s.set({ target: undefined });
  const identity = { name: "Studio Hub", product: "Studio Suite", publisher: "North Studio" };
  m.resolveApp.mockRejectedValueOnce(noApp()).mockResolvedValue({
    label: identity.name,
    target: "E:\\Studio\\Hub.exe",
    processes: ["demo.exe"],
    open: m.launch,
    automatic: false,
    identityForReview: identity,
  });
  m.assessApp.mockResolvedValue("proceed");
  m.next
    .mockResolvedValueOnce({ launch: "Studio" })
    .mockResolvedValueOnce({ launch: identity.name })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce(click)
    .mockResolvedValue({ done: "已核对" });
  let bound = false,
    seq = 0;
  m.request.mockImplementation(async (req) => {
    if (req.op === "bind") bound = true;
    if (req.op === "observe")
      return bound
        ? { ...boundFrame, frame: ++seq }
        : m.launch.mock.calls.length
          ? overview
          : { ...overview, windows: [] };
    if (req.op === "plan") return clickPlan;
    if (req.op === "commit") return { ok: true };
    return { ready: true };
  });
  const user = "打开 Studio 查看草稿";
  expect(await s.start("进入工作区", undefined, undefined, undefined, undefined, undefined, user)).toBe(
    "已核对",
  );
  expect(m.assessApp).toHaveBeenCalledWith(expect.anything(), user, identity, expect.any(AbortSignal));
  expect(m.assessClick).not.toHaveBeenCalled();
  expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
  expect(m.launch).toHaveBeenCalledOnce();
  expect(commit()).toEqual([[{ op: "commit", approved: false, frame: 2 }]]);
});
it("指针移动后目标位置变化，丢弃旧坐标，重新观察并执行在新画面核实的操作", async () => {
  m.next
    .mockResolvedValueOnce(click)
    .mockResolvedValueOnce({ ...click, line: "click 8 9", sky: { ...click.sky, x: 500, y: 562 } })
    .mockResolvedValue({ done: "已核对新位置" });
  let seq = 0;
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") return { ...boundFrame, frame: ++seq, region: [seq === 1 ? 1 : 0, 0, 16, 16] };
    if (req.op === "plan") return req.line === click.line ? clickPlan : { ...clickPlan, points: [[8, 9]] };
    return { ready: true, ok: true };
  });
  expect(await s.start("查看详情")).toBe("已核对新位置");
  expect(m.assessClick).not.toHaveBeenCalled();
  expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
  expect(commit()).toEqual([[{ op: "commit", approved: false, frame: 4 }]]);
  expect(s.state.reply?.steps).toBe(1);
});
it("单击后旧窗口无法取景，重连总览并继续查看新程序，不补点", async () => {
  s.set({ target: undefined });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce(click)
    .mockResolvedValueOnce({ window: 2 })
    .mockResolvedValue({ done: "新窗口已可见" });
  let seen = 0;
  m.request.mockImplementation(async (req) => {
    if (req.op !== "observe") return req.op === "plan" ? clickPlan : { ready: true, ok: true };
    switch (++seen) {
      case 1:
      case 5:
        return overview;
      case 2:
      case 3:
        return { ...boundFrame, frame: seen };
      case 4: {
        const lost = Object.assign(Error("切窗"), { desktopCode: "capture" });
        m.disconnect(lost);
        throw lost;
      }
      default:
        return { ...boundFrame, frame: seen, display: 1 };
    }
  });
  expect(await s.start("打开草稿并查看预览")).toBe("新窗口已可见");
  expect(commit()).toHaveLength(1);
  expect(m.pulse).toHaveBeenCalledOnce();
  expect(m.request.mock.calls.filter(([r]) => r.target === "desktop")).toHaveLength(2);
  expect(m.request.mock.calls.filter(([r]) => r.op === "bind").map(([r]) => r.id)).toEqual(["1-20", "2-31"]);
});
it("只在启动后新出现 Windows 授权提示时停手，不重发启动或代点", async () => {
  s.set({ target: undefined });
  m.resolveApp.mockResolvedValue({
    label: "viewer",
    target: "viewer.exe",
    processes: ["viewer.exe"],
    automatic: true,
    open: m.launch,
  });
  m.next.mockResolvedValue({ launch: "viewer" });
  m.request.mockImplementation(async (req) =>
    req.op === "observe"
      ? { ...overview, windows: [], authorizationPending: !!m.launch.mock.calls.length }
      : { ready: true },
  );
  expect(await s.start("打开查看器")).toContain("系统授权");
  expect(m.launch).toHaveBeenCalledOnce();
  expect(m.next).toHaveBeenCalledOnce();
  expect(commit()).toHaveLength(0);
});
it.each(["new", "hidden", "background"])(
  "只对刚启动且完全遮挡的窗口尝试一次显示，不凭请求判完成 %s",
  async (mode) => {
    s.set({ target: undefined });
    const app = {
      label: "Viewer",
      target: "C:\\Apps\\Viewer.exe",
      processes: ["viewer.exe"],
      automatic: true,
      open: m.launch,
    };
    m.resolveApp.mockResolvedValue(app);
    m.next.mockResolvedValueOnce({ launch: "Viewer" }).mockResolvedValue({ done: "看到预览" });
    let visible = false;
    m.request.mockImplementation(async (req) => {
      if (req.op === "observe")
        return visible
          ? { ...overview, windows: [{ id: "99-1", name: "viewer.exe", display: 1 }] }
          : overview;
      if (req.op === "reveal_new") {
        expect(req.executable).toBe(app.target);
        expect(req.processes).toEqual(app.processes);
        visible = mode === "new";
        return { raised: true };
      }
      return { ready: true, canReveal: true };
    });
    vi.useFakeTimers();
    try {
      const result = s.start(mode === "background" ? "仅后台打开 Viewer" : "打开 Viewer");
      await vi.advanceTimersByTimeAsync(16000);
      await result;
      expect(m.launch).toHaveBeenCalledOnce();
      expect(m.request.mock.calls.filter(([r]) => r.op === "reveal_new")).toHaveLength(
        mode === "background" ? 0 : 1,
      );
      expect(s.succeeded).toBe(mode === "new");
      expect(commit()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  },
);
it("总览使用系统给出的开始按钮位置，重新观察而不向系统输入", async () => {
  s.set({ target: undefined });
  m.next.mockResolvedValueOnce({ startMenu: true }).mockResolvedValue({ done: "看到了菜单" });
  m.request.mockImplementation(async (req) =>
    req.op === "observe"
      ? overview
      : req.op === "start_plan"
        ? { point: [-51, 35] }
        : { ready: true, ok: true },
  );
  expect(await s.start("查看开始菜单")).toBe("看到了菜单");
  expect(m.show).toHaveBeenCalledWith([[-51, 35]], expect.any(AbortSignal));
  expect(m.request.mock.calls.slice(1, 5).map(([r]) => r.op)).toEqual([
    "observe",
    "start_plan",
    "start_open",
    "observe",
  ]);
  expect(m.pulse).toHaveBeenCalledOnce();
  expect(commit()).toHaveLength(0);
});
it.each([true, false])(
  "开始菜单挡住要打开的窗口时先收起再观察，不向全局发送 Esc，按钮仍在 %s",
  async (same) => {
    s.set({ target: undefined });
    let visible = true;
    m.request.mockImplementation(async (req) => {
      if (req.op === "observe")
        return {
          ...overview,
          startVisible: visible,
          windows: [{ ...target, display: 2, covered: visible }],
        };
      if (req.op === "start_plan") {
        expect(req.dismiss).toBe(true);
        return { point: [22, 35] };
      }
      if (req.op === "start_open") {
        visible = false;
        return same ? { ok: true } : { changed: true };
      }
      if (!req.target) throw Error("不应复用选择或发送键盘指令");
      return { ready: true };
    });
    m.next.mockResolvedValueOnce({ window: 1 }).mockResolvedValue({ done: "已查看" });
    expect(await s.start("打开 demo，查看内容")).toBe("已查看");
    expect(m.request.mock.calls.slice(1, 5).map(([r]) => r.op)).toEqual([
      "observe",
      "start_plan",
      "start_open",
      "observe",
    ]);
    expect(m.pulse).toHaveBeenCalledTimes(same ? 1 : 0);
    expect(commit()).toHaveLength(0);
  },
);
it("指针移动时接管，不能再打开开始菜单", async () => {
  s.set({ target: undefined });
  m.next.mockResolvedValue({ startMenu: true });
  m.request.mockImplementation(async (req) =>
    req.op === "observe" ? overview : req.op === "start_plan" ? { point: [22, 35] } : { ready: true },
  );
  m.show.mockImplementationOnce(() => s.stop());
  expect(await s.start("查看开始菜单")).toBe("已停止");
  expect(m.request.mock.calls.every(([r]) => r.op !== "start_open")).toBe(true);
  expect(m.pulse).not.toHaveBeenCalled();
});
it("从已定位的窗口查看开始菜单前先撤销旧输入目标", async () => {
  s.set({ target: undefined });
  let bound = false;
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") return bound ? boundFrame : overview;
    if (req.op === "bind") bound = true;
    if (req.op === "overview") bound = false;
    if (req.op === "start_plan") return { visible: true };
    return { ready: true };
  });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ startMenu: true })
    .mockResolvedValue({ done: "已查看" });
  expect(await s.start("查看当前窗口，再查看开始菜单")).toBe("已查看");
  expect(m.request.mock.calls.map(([r]) => r.op).slice(2, 6)).toEqual([
    "bind",
    "observe",
    "overview",
    "start_plan",
  ]);
  expect(commit()).toHaveLength(0);
});
it.each(["visible", "unchanged", "not-authorized"])(
  "默认浏览器只发出一次公开检索，核对可见画面 %s",
  async (mode) => {
    s.set({ target: undefined });
    const task = "用浏览器搜索“纸张 型号”";
    m.openExternal.mockResolvedValue(undefined);
    m.request.mockImplementation(async (req) => {
      if (req.op !== "observe") return { ready: true };
      if (mode === "visible" && m.openExternal.mock.calls.length)
        return { ...overview, screens: [{ ...overview.screens[0], jpeg: "result" }] };
      return overview;
    });
    m.next
      .mockResolvedValueOnce({ browserSearch: true })
      .mockResolvedValueOnce({ browserSearch: true })
      .mockResolvedValue({ done: "核实了标题" });
    await s.start(
      task,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mode === "not-authorized" ? "检查本地文件" : task,
    );
    expect(m.openExternal).toHaveBeenCalledTimes(mode === "not-authorized" ? 0 : 1);
    if (mode !== "not-authorized") {
      const url = new URL(m.openExternal.mock.calls[0][0]);
      expect(url.origin + url.pathname).toEqual("https://www.bing.com/search");
      expect([...url.searchParams.entries()]).toEqual([["q", "纸张 型号"]]);
    }
    expect(s.succeeded).toBe(mode === "visible");
    expect(commit()).toHaveLength(0);
  },
);
it("回复只保留可读的实际障碍，不暴露提示模型的重试说明", async () => {
  m.next.mockResolvedValue({ blocked: "仍没有可见窗口。" });
  const result = await s.start("查找窗口");
  expect(result).toBe("未完成 · 仍没有可见窗口。已停止重复尝试。");
});
function workTask() {
  const work = {
    open: vi.fn().mockResolvedValue(undefined),
    access: vi.fn().mockResolvedValue({ api: false, browser: true }),
    plan: vi
      .fn()
      .mockResolvedValueOnce({ approach: "检查菜单", checks: ["预览页出现网格"], requiresChange: true })
      .mockResolvedValue({
        approach: "先查帮助，回到原文档",
        checks: ["看到搜索结果"],
        requiresChange: false,
        publicTopic: "网格预览",
      }),
    finish: vi.fn().mockResolvedValue(undefined),
  };
  const start = (task = "在 Studio 启用网格预览") =>
    s.start(task, undefined, undefined, undefined, undefined, undefined, task, work);
  s.set({ target: undefined });
  let bound = "";
  m.openExternal.mockResolvedValue(undefined);
  m.request.mockImplementation(async (r) => {
    if (r.op === "bind") bound = r.id;
    if (r.op === "overview") bound = "";
    if (r.op === "plan") return { ...plan, hint: "预览", confirm: false };
    if (r.op === "commit") return { ok: true };
    if (r.op !== "observe") return { ready: true };
    const page = m.openExternal.mock.calls.length
      ? {
          ...overview,
          screens: [{ ...overview.screens[0], jpeg: "results" }, overview.screens[1]],
          windows: [{ ...target, display: 2, covered: true }, overview.windows[1]],
        }
      : overview;
    return bound
      ? {
          ...page,
          ...frame,
          jpeg: commit().length ? "updated" : frame.jpeg,
          display: bound === target.id ? 2 : 1,
        }
      : page;
  });
  return { work, start };
}
it("Work 在受阻时规划一次公开搜索，读完返回原窗口复核原目标，搜索本身不算完成", async () => {
  const { work, start } = workTask();
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ blocked: "不知道在哪切换显示方式" })
    .mockResolvedValueOnce({ window: 2 })
    .mockResolvedValueOnce({ finding: "在视图菜单中核对网格" })
    .mockResolvedValueOnce({ done: "已打开帮助" })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ done: "已经启用网格" })
    .mockResolvedValueOnce({ ...step, label: "预览" })
    .mockResolvedValue({ done: "已检查原文档，网格可见" });
  expect(await start()).toBe("已检查原文档，网格可见");
  expect(m.begin).toHaveBeenCalledOnce();
  expect(m.dispose).toHaveBeenCalledOnce();
  expect(work.plan).toHaveBeenCalledTimes(2);
  expect(work.plan.mock.calls[1][1].obstacle).toContain("不知道");
  expect(m.goal).not.toHaveBeenCalled();
  expect(m.openExternal).toHaveBeenCalledOnce();
  expect(commit()).toHaveLength(1);
  const url = new URL(m.openExternal.mock.calls[0][0]);
  expect(url.host).toBe("www.bing.com");
  expect(url.searchParams.get("q")).toBe("网格预览 使用方法");
  expect(m.next.mock.calls.at(-1)![2].goal.checks).toEqual(["预览页出现网格"]);
  expect(m.next.mock.calls.at(-1)![2].browserHelp).toMatchObject({
    resumeApp: target.name,
    finding: "在视图菜单中核对网格",
  });
  expect(m.request.mock.calls.filter(([r]) => r.op === "bind").map(([r]) => r.id)).toEqual([
    target.id,
    "2-31",
    target.id,
  ]);
  expect(m.request.mock.calls).toContainEqual([{ op: "bind", display: 2, id: target.id, reveal: true }]);
  expect(work.finish).toHaveBeenCalledWith(expect.objectContaining({ kind: "done" }));
});
it("要求改变界面时，规划调整和两次口头确认不能代替原窗口的实际变化", async () => {
  const { work, start } = workTask();
  work.access.mockResolvedValue({ api: false, browser: false });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ blocked: "没有找到菜单" })
    .mockResolvedValue({ done: "已经启用网格" });
  expect(await start()).toContain("目标窗口仍和遇到障碍时一样");
  expect(s.succeeded).toBe(false);
  expect(commit()).toHaveLength(0);
});
it("默认浏览器不可用时不声称取得资料，回到原窗口继续且不反复打开", async () => {
  const { start } = workTask();
  m.openExternal.mockRejectedValueOnce(Error("missing browser"));
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ blocked: "找不到对应入口" })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ ...step, label: "预览" })
    .mockResolvedValue({ done: "在原窗口核对了预览" });
  expect(await start()).toBe("在原窗口核对了预览");
  expect(m.openExternal).toHaveBeenCalledOnce();
  expect(m.next.mock.calls.at(-1)![2].browserHelp).toBeUndefined();
  expect(commit()).toHaveLength(1);
  expect(s.state.reply?.summary).not.toContain("在浏览器搜索");
});
it.each(["权限", "离线", "撤回", "屏幕"])("受限时不会自动打开浏览器或重复执行 %s", async (mode) => {
  const { work, start } = workTask();
  if (mode === "撤回")
    work.access
      .mockResolvedValueOnce({ api: false, browser: true })
      .mockResolvedValueOnce({ api: false, browser: true })
      .mockResolvedValue({ api: false, browser: false });
  if (mode === "屏幕")
    work.plan.mockResolvedValue({ approach: "查资料", checks: ["核实结果"], publicTopic: "陌生窗口内容" });
  m.next.mockResolvedValue({ blocked: mode === "权限" ? "需要用户登录" : "没找到菜单" });
  await start((mode === "离线" ? "不要联网，" : "") + "在 Studio 启用网格预览");
  expect(s.succeeded).toBe(false);
  expect(m.openExternal).not.toHaveBeenCalled();
  expect(commit()).toHaveLength(0);
  if (mode === "权限") expect(work.plan).toHaveBeenCalledOnce();
});
it("重新规划时接管，迟到的方案不会触发搜索和输入", async () => {
  const { work, start } = workTask();
  m.next.mockResolvedValue({ blocked: "菜单里没找到入口" });
  work.plan.mockImplementation(async () => {
    s.stop();
    return { approach: "查网页", checks: ["核实结果"], publicTopic: "网格预览" };
  });
  expect(await start()).toBe("已停止");
  expect(work.finish).toHaveBeenCalledWith(expect.objectContaining({ kind: "stopped" }));
  expect(m.openExternal).not.toHaveBeenCalled();
  expect(commit()).toHaveLength(0);
  expect(m.dispose).toHaveBeenCalledOnce();
});
it("两次无效指令后只根据第三次新取景定位，不派发之前的动作", async () => {
  s.set({ target: undefined });
  let seq = 0;
  const frames: string[] = [];
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe")
      return { ...overview, screens: [{ display: 2, size: [16, 16], jpeg: "seen-" + ++seq }] };
    return { ready: true };
  });
  m.next.mockImplementation(async (_endpoint, f, ctx) => {
    frames.push(f.jpeg);
    if (seq === 1) throw new InvalidAction("overview");
    if (seq === 2) throw new InvalidAction("app");
    expect(ctx.history.join(" ")).toMatch(/尚未定位窗口.*显示名称/);
    return { done: "已核对当前画面" };
  });
  expect(await s.start("查看工作区")).toContain("已核对");
  expect(frames.slice(0, 3)).toEqual(["seen-1", "seen-2", "seen-3"]);
  expect(commit()).toHaveLength(0);
  expect(m.launch).not.toHaveBeenCalled();
});
it("连续三次无效动作就停止，不能无限询问模型", async () => {
  m.next.mockRejectedValue(new InvalidAction("window"));
  expect(await s.start("查看工作区")).toMatch(/连续三次.*窗口序号/);
  expect(m.next).toHaveBeenCalledTimes(3);
  expect(commit()).toHaveLength(0);
  expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
});
it("按钮外的内容不断刷新也不能重发同一次单击", async () => {
  let seq = 0;
  m.next.mockResolvedValue(click);
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe")
      return { ...boundFrame, frame: ++seq, elements: [{ n: seq + 100, x: 0, y: 0, w: 2, h: 2 }] };
    if (req.op === "plan") return { ...clickPlan, check: false };
    return { ready: true, ok: true };
  });
  expect(await s.start("查看详情")).toContain("重复");
  expect(commit()).toHaveLength(1);
  expect(m.assessClick).not.toHaveBeenCalled();
});
const userTerm = "绘画 色彩";
const termStep = {
  line: 'type "' + userTerm + '"',
  sky: { action: "type", text: userTerm, effect: "none" },
  risk: "none",
  label: "填写搜索词",
};
const enterStep = {
  line: "press enter",
  sky: { action: "press", text: "enter", effect: "none" },
  risk: "none",
  label: "搜索",
};
it.each(["ok", "different", "lost", "moved"])(
  "只在同一搜索控件核对原词后发送一次回车 %s",
  async (condition) => {
    let n = 0;
    m.next
      .mockResolvedValueOnce(termStep)
      .mockResolvedValueOnce(enterStep)
      .mockResolvedValue({ done: "已核对结果" });
    m.request.mockImplementation(async (req) => {
      if (req.op === "observe")
        return { ...boundFrame, frame: ++n, elements: [{ n, x: 0, y: 0, w: 2, h: 2 }] };
      if (req.op === "plan") {
        expect(req.query).toBe(userTerm);
        const submitting = req.line === "press enter";
        if (submitting && condition === "lost") return { unverifiedSearch: true };
        return {
          ...clickPlan,
          verb: submitting ? "press" : "type",
          points: [],
          searchBox: submitting && condition === "different" ? [5, 4, 12, 10] : [2, 3, 12, 10],
        };
      }
      if (req.op === "commit" && condition === "moved" && n > 2) return { notDispatched: true };
      return { ok: true, ready: true };
    });
    await s.start("搜索“" + userTerm + "”");
    expect(commit().length).toBe(condition === "ok" || condition === "moved" ? 2 : 1);
    expect(s.state.reply?.steps).toBe(condition === "ok" ? 2 : 1);
    expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
    expect(commit().every(([r]) => !r.approved)).toBe(true);
  },
);
it("没有本轮搜索输入凭据不能按回车", async () => {
  m.next.mockResolvedValue(enterStep);
  expect(await s.start("查找菜单")).toContain("回车");
  expect(commit()).toHaveLength(0);
});
it("图像未变但本机计划转为需要审批时，旧动作不得派发", async () => {
  let plans = 0;
  m.next.mockResolvedValueOnce(click).mockResolvedValue({ blocked: "需要用户授权" });
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") return boundFrame;
    if (req.op === "plan") return { ...clickPlan, confirm: ++plans > 1 };
    return { ready: true };
  });
  expect(await s.start("查看详情")).toContain("授权");
  expect(m.next).toHaveBeenCalledTimes(2);
  expect(commit()).toEqual([]);
});
it("无关应用不启动，复核中接管不能继续", async () => {
  const identity = { name: "Other", product: "Unrelated", publisher: "Example" };
  m.resolveApp.mockResolvedValue({
    label: identity.name,
    target: "Other.exe",
    processes: ["other.exe"],
    automatic: false,
    identityForReview: identity,
    open: m.launch,
  });
  m.next
    .mockResolvedValueOnce({ launch: "Other" })
    .mockResolvedValueOnce({ blocked: "没有权限" })
    .mockResolvedValue({ launch: "Other" });
  m.assessApp.mockResolvedValueOnce("observe").mockImplementationOnce(async () => {
    s.stop();
    return "proceed";
  });
  expect(await s.start("查看文档")).toContain("权限");
  expect(await s.start("查看文档")).toBe("已停止");
  expect(m.launch).not.toHaveBeenCalled();
  expect(commit()).toEqual([]);
});
it("找不到第一入口，自己核对现有窗口，第二处障碍仍能调整，保留检查项", async () => {
  s.set({ target: undefined });
  m.goal.mockResolvedValue({ approach: "比较工作区", checks: ["看到两份文档"] });
  m.resolveApp.mockRejectedValue(noApp());
  let bound = false;
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") return bound ? { ...overview, ...frame, display: 2 } : overview;
    if (req.op === "bind") bound = true;
    return { ready: true };
  });
  m.next
    .mockResolvedValueOnce({ launch: "Studio" })
    .mockImplementationOnce(async (_endpoint, _frame, ctx) => {
      expect(ctx.execution.observation).toContain("未发出启动请求");
      expect(JSON.stringify(ctx)).not.toContain("private.exe");
      return { window: 1 };
    })
    .mockResolvedValueOnce({ blocked: "原来的面板入口不在这里" })
    .mockResolvedValue({ done: "两份文档都已可见" });
  expect(await s.start("打开 Studio 比较两份文档")).toBe("两份文档都已可见");
  expect(m.next.mock.calls.at(-1)![2]).toMatchObject({
    execution: { recoveries: 2 },
    goal: { checks: ["看到两份文档"] },
  });
  expect(m.resolveApp).toHaveBeenCalledOnce();
  expect(m.launch).not.toHaveBeenCalled();
  expect(commit()).toHaveLength(0);
});
it("已发出启动请求但呈现的是另一个进程，等模型认出新窗口后才重新绑定", async () => {
  s.set({ target: undefined });
  m.resolveApp.mockRejectedValueOnce(noApp()).mockResolvedValue({
    label: "Studio Hub",
    target: "studio.exe",
    processes: ["studio.exe"],
    automatic: true,
    open: m.launch,
  });
  let bound = false;
  m.request.mockImplementation(async (req) => {
    if (req.op === "bind") bound = true;
    if (req.op === "observe")
      return m.launch.mock.calls.length
        ? {
            ...overview,
            windows: [{ id: "4-17", name: "viewer.exe", display: 1 }],
            ...(bound ? { ...frame, display: 1 } : {}),
          }
        : overview;
    return { ready: true };
  });
  m.next
    .mockResolvedValueOnce({ launch: "Studio" })
    .mockResolvedValueOnce({ launch: "Studio Hub" })
    .mockImplementationOnce(async (_endpoint, _frame, ctx) => {
      expect(ctx.execution.observation).toContain("其他进程");
      expect(m.request.mock.calls.some(([r]) => r.op === "bind")).toBe(false);
      return { window: 1 };
    })
    .mockResolvedValue({ done: "已核对内容" });
  expect(await s.start("查看 Studio 文档")).toBe("已核对内容");
  expect(m.launch).toHaveBeenCalledOnce();
  expect(m.request).toHaveBeenCalledWith({ op: "bind", id: "4-17", display: 1 });
  expect(s.state.reply?.steps).toBe(1);
});
it("窗口到达较晚时，继续观察，不能把已发出当作已打开或重复启动", async () => {
  s.set({ target: undefined });
  m.resolveApp.mockResolvedValue({
    label: "Studio",
    target: "viewer.exe",
    processes: ["viewer.exe"],
    automatic: true,
    open: m.launch,
  });
  m.request.mockImplementation(async (req) => (req.op === "observe" ? overview : { ready: true }));
  m.next
    .mockResolvedValueOnce({ launch: "Studio" })
    .mockResolvedValueOnce({ wait: true })
    .mockResolvedValue({ done: "已经完成" });
  vi.useFakeTimers();
  try {
    const result = s.start("打开 Studio");
    await vi.advanceTimersByTimeAsync(16000);
    expect(await result).toContain("缺少");
    expect(s.succeeded).toBe(false);
    expect(m.launch).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it("未找到应用且重复尝试时不重新扫描，也不把失败写成完成", async () => {
  m.resolveApp.mockRejectedValue(noApp());
  m.next.mockResolvedValue({ launch: "Studio" });
  expect(await s.start("打开 Studio")).toContain("不重复启动");
  expect(m.resolveApp).toHaveBeenCalledOnce();
  expect(m.next).toHaveBeenCalledTimes(3);
  expect(s.state.reply).toMatchObject({ steps: 0, kind: "error" });
});
it("当前引用过期后重新观察，不能把失效引用派发到新窗口", async () => {
  m.next.mockRejectedValueOnce(new ExpiredReference()).mockResolvedValue({ done: "已从当前画面读到内容" });
  expect(await s.start("查看界面")).toContain("已从当前画面");
  expect(m.request.mock.calls.filter(([req]) => req.op === "observe")).toHaveLength(3);
  expect(commit()).toEqual([]);
  expect(m.next.mock.calls[1][2].execution.obstacles[0]).toContain("尚未执行");
});
it("审批拒绝、身份发生变化和接管都不会给模型另试一次的机会", async () => {
  m.next.mockResolvedValue({ launch: "Studio" });
  m.resolveApp.mockRejectedValueOnce(Error("应用身份已变化"));
  expect(await s.start("打开 Studio")).toContain("已变化");
  m.resolveApp.mockImplementationOnce(async () => {
    s.stop();
    throw noApp();
  });
  expect(await s.start("打开 Studio")).toBe("已停止");
  expect(m.next).toHaveBeenCalledTimes(2);
  expect(m.launch).not.toHaveBeenCalled();
});
it.each([
  ["打开 demo 窗口", true],
  ["只在后台打开 demo", false],
  ["查看屏幕信息", false],
] as const)("部分遮挡的可见窗口只在请求打开时显示一次，随后重新取景 %s", async (task, reveal) => {
  s.set({ target: undefined });
  let display = 0;
  m.request.mockImplementation(async (req) => {
    if (req.target) return { ready: true };
    if (req.op === "bind") {
      display = req.display;
      return { ready: true, raised: req.reveal };
    }
    if (req.op === "observe")
      return {
        ...overview,
        ...(display ? { ...frame, display } : {}),
        windows: overview.windows.map((w, i) => ({ ...w, covered: !i })),
      };
    throw Error("不应派发输入");
  });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ window: 2 })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValue({ done: "已查看" });
  expect(await s.start(task)).toBe("已查看");
  const requests = m.request.mock.calls.map(([req]) => req);
  expect(requests.filter((req) => req.reveal)).toEqual(
    reveal ? [{ op: "bind", id: target.id, display: 2, reveal: true }] : [],
  );
  expect(requests.filter((req) => req.op === "observe")).toHaveLength(5);
});
it("默认观察所有屏幕，按最新窗口列表跨屏重新绑定，不把选择留给下一次", async () => {
  s.set({ target: undefined });
  let display = 0;
  m.request.mockImplementation(async (req) => {
    if (req.target) return { ready: true };
    if (req.op === "bind") {
      display = req.display;
      return { ready: true };
    }
    if (req.op === "observe") return display ? { ...overview, ...frame, display } : overview;
    throw Error("不应发送操作");
  });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ window: 2 })
    .mockResolvedValue({ done: "已核对" });
  expect(await s.start("对照两个窗口")).toBe("已核对");
  expect(m.request.mock.calls[0][0]).toEqual({ target: "desktop" });
  expect(m.request.mock.calls.filter(([r]) => r.op === "bind")).toEqual([
    [{ op: "bind", id: target.id, display: 2 }],
    [{ op: "bind", id: "2-31", display: 1 }],
  ]);
  expect(s.state.target).toBeUndefined();
  expect(commit()).toHaveLength(0);
});
it.each([{ window: 3 }, step])("没有有效窗口绑定时拒绝输入 %o", async (action) => {
  s.set({ target: undefined });
  m.request.mockResolvedValueOnce({ ready: true }).mockResolvedValue(overview);
  m.next.mockResolvedValue(action);
  expect(await s.start("查看")).toContain("窗口");
  expect(m.request.mock.calls.map(([req]) => req.op)).toEqual([undefined, "observe"]);
  expect(commit()).toHaveLength(0);
});
it.each([true, false])("打开其他软件先核对路径，只在实际出现新窗口后继续原任务，允许 %s", async (allow) => {
  s.set({ target: undefined });
  m.resolveApp.mockResolvedValue({
    label: "记事本",
    target: "C:\\Windows\\System32\\notepad.exe",
    processes: ["notepad.exe"],
    open: m.launch,
  });
  let observations = 0;
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") {
      observations++;
      return observations === 1
        ? overview
        : {
            ...overview,
            windows: [{ name: "Notepad.exe", display: 1, id: "3-10" }],
            ...(observations >= 4 ? { ...frame, display: 1 } : {}),
          };
    }
    return { ready: true };
  });
  m.next
    .mockResolvedValueOnce({ launch: "记事本" })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValue({ done: "核对完成" });
  const result = s.start("查看记事本");
  await vi.waitFor(() => expect(s.state.approval?.target).toContain("notepad.exe"));
  expect(m.launch).not.toHaveBeenCalled();
  s.approve(s.state.approval!.id, allow);
  if (allow) {
    expect(await result).toBe("核对完成");
    expect(m.launch).toHaveBeenCalledOnce();
    expect(m.request).toHaveBeenCalledWith({ op: "overview" });
    expect(m.request).toHaveBeenCalledWith({ op: "bind", id: "3-10", display: 1 });
    expect(s.state.reply?.steps).toBe(1);
  } else {
    expect(await result).toContain("未获允许");
    expect(m.launch).not.toHaveBeenCalled();
  }
  expect(commit()).toHaveLength(0);
});
it.each([true, false])("已绑定的窗口不能重复绑定，能否退出重复选择 %s", async (switches) => {
  s.set({ target: undefined });
  let display = 0;
  m.request.mockImplementation(async (req) => {
    if (req.op === "observe") return display ? { ...overview, ...frame, display } : overview;
    if (req.op === "bind") display = req.display;
    return { ready: true };
  });
  m.resolveApp.mockRejectedValue(noApp());
  m.next
    .mockResolvedValueOnce({ launch: "Viewer" })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce({ window: switches ? 2 : 1 })
    .mockResolvedValue({ done: "已核对内容" });
  const result = await s.start("打开 Viewer 对照两个页面");
  const bound = m.request.mock.calls.filter(([r]) => r.op === "bind").map(([r]) => r.id);
  expect(bound).toEqual(switches ? [target.id, "2-31"] : [target.id]);
  expect(result).toContain(switches ? "已核对" : "停止重复尝试");
  expect(s.succeeded).toBe(switches);
  expect(m.launch).not.toHaveBeenCalled();
  expect(commit()).toEqual([]);
});
it("应用已有可见窗口时不重复启动", async () => {
  s.set({ target: undefined });
  m.resolveApp.mockResolvedValue({
    label: "记事本",
    target: "notes.exe",
    processes: ["notes.exe"],
    open: m.launch,
  });
  m.request.mockResolvedValueOnce({ ready: true }).mockResolvedValue(overview);
  m.next.mockResolvedValue({ launch: "记事本" });
  expect(await s.start("查看记事本")).toContain("不重复启动");
  expect(m.launch).not.toHaveBeenCalled();
});
const drawingTask = "打开画图，绘制一张薇斯纳的素描图，要求符合二次元绘画规则，与官方形象几乎一致";
const missing = { blocked: "已定位到画图的空白画布。请提供薇斯纳的官方立绘参考图，或说明她出自哪部作品。" };
it("按原指令自动查图后直接绘制，不打开前台应用、不取桌面、不额外审批", async () => {
  s.set({ target: undefined });
  m.next.mockResolvedValueOnce(missing).mockResolvedValueOnce({ sketch: 1 });
  const image = { getSize: () => ({ width: 100, height: 100 }), toJPEG: () => Buffer.from("reference") };
  const research = vi.fn().mockResolvedValue({ images: [image], notes: ["工作区里匹配的图片"] });
  const text = await s.start(drawingTask, undefined, "task", undefined, undefined, research);
  expect(text).toContain("654 笔");
  expect(research).toHaveBeenCalledWith("薇斯纳", true, expect.any(AbortSignal));
  expect(m.next.mock.calls[1][4]).toEqual([Buffer.from("reference").toString("base64")]);
  expect(m.draw.mock.calls[0][4]).toBe(image);
  expect(m.request).not.toHaveBeenCalled();
  expect(m.launch).not.toHaveBeenCalled();
  expect(m.next.mock.calls.every((call) => !call[1])).toBe(true);
  expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
  expect(s.currentDrawing()).toEqual(Buffer.from("pixels"));
});
const stockTask = drawingTask.replace("打开画图", "打开 Windows 原生画图");
const fullTask = drawingTask.replace("的素描图", "的全身素描图");
const sampleArt = { getSize: () => ({ width: 300, height: 400 }), toJPEG: () => Buffer.from("preview") };
const colorTask =
  "打开 Windows 原生画图，绘制一张薇斯纳的全身彩铅图。先自行查找《原神》官网角色立绘资料，再用通用图像生成一张完整的全身参考图，然后照着参考图画完。保留头饰、翅膀、衣摆、鞋子和原作配色，逐层核对。";
it("原生全身彩铅从真实来源到生成再到四轮绘制，只用生成的参考，不截屏、不回退黑白", async () => {
  s.set({ target: undefined });
  const generated = { ...sampleArt, generated: true };
  const material = vi.fn().mockResolvedValue({ origin: "publisher", images: [sampleArt], notes: [] });
  m.generate.mockResolvedValue(generated);
  m.color.mockImplementation(async (target, task, _endpoint, _signal, ref, progress, fromGenerator) => {
    expect(target.paint).toBe("mspaint.exe");
    expect(ref).toBe(generated);
    expect(fromGenerator).toBe(true);
    await target.beforeOpen();
    for (const name of ["轮廓", "底色", "交叉排线", "精描"]) progress(name, name);
    return "彩铅完成";
  });
  vi.useFakeTimers();
  try {
    const result = s.start(colorTask, undefined, undefined, undefined, undefined, material);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await result).toContain("彩铅完成");
    expect(material).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, expect.any(AbortSignal));
    expect(m.generate).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, sampleArt, expect.any(AbortSignal));
    expect(m.color).toHaveBeenCalledOnce();
    expect(m.draw).not.toHaveBeenCalled();
    expect(m.request).not.toHaveBeenCalled();
    expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
  } finally {
    vi.useRealTimers();
  }
});
it("原生彩铅长时间等图后仍能核稿，超过十五分钟会中止", async () => {
  s.set({ target: undefined });
  const lookup = vi.fn().mockResolvedValue({ origin: "publisher", images: [sampleArt], notes: [] });
  vi.useFakeTimers();
  try {
    m.generate.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 590000));
      return sampleArt;
    });
    m.color.mockImplementation(async (_target, _task, _model, signal) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      signal.throwIfAborted();
    });
    const result = s.start(colorTask, undefined, undefined, undefined, undefined, lookup);
    await vi.advanceTimersByTimeAsync(600001);
    expect(m.color).toHaveBeenCalledOnce();
    expect(m.color.mock.calls[0][3].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(300000);
    expect(await result).toContain("十五分钟");
    expect(m.color.mock.calls[0][3].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it("只交代画稿目标时由模型选方法，程序负责查资料、构图和核对", async () => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, generateReference: true } });
  const task = "用 Windows 原生画图画一张薇斯纳的全身彩铅图。";
  m.goal.mockResolvedValue({ approach: "核对形象后重新构图", checks: ["全身入画"], reference: "compose" });
  const material = vi.fn().mockResolvedValue({ origin: "publisher", images: [sampleArt], notes: [] });
  const generated = { ...sampleArt, generated: true };
  m.generate.mockResolvedValue(generated);
  m.color.mockResolvedValue("完成");
  await s.start(task, undefined, undefined, undefined, undefined, material);
  expect(m.goal).toHaveBeenCalledWith(
    expect.anything(),
    task,
    { paper: true, canCompose: true, canResearch: true },
    expect.any(AbortSignal),
  );
  expect(material).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, expect.any(AbortSignal));
  expect(m.generate).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, sampleArt, expect.any(AbortSignal));
  expect(m.color.mock.calls[0][4]).toBe(generated);
  expect(m.request).not.toHaveBeenCalled();
});
it("若判断已有构图足够，就不额外调用付费生图", async () => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, generateReference: true } });
  m.goal.mockResolvedValue({ approach: "沿用原构图", checks: ["原图构图"], reference: "existing" });
  m.next.mockResolvedValue({ sketch: 1 });
  const lookup = vi.fn().mockResolvedValue({ origin: "publisher", images: [sampleArt], notes: [] });
  await s.start(fullTask, undefined, undefined, undefined, undefined, lookup);
  expect(m.generate).not.toHaveBeenCalled();
  expect(m.draw.mock.calls[0][4]).toBe(sampleArt);
});
it("不能忽略仅后台要求或跳过用户要求的资料查找", async () => {
  s.set({ target: undefined });
  expect(await s.start(colorTask + "仅后台")).toContain("前台");
  expect(
    await s.start(
      colorTask,
      undefined,
      undefined,
      undefined,
      undefined,
      vi.fn().mockResolvedValue({ images: [], notes: [] }),
    ),
  ).toContain("没找到");
  expect(m.generate).not.toHaveBeenCalled();
  expect(m.native).not.toHaveBeenCalled();
  expect(m.request).not.toHaveBeenCalled();
});
it("全身素描按所选档案生成一次参考，传给画笔核对且不冒充官网原图", async () => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, generateReference: true } });
  const generated = { ...sampleArt, generated: true };
  m.generate.mockResolvedValue(generated);
  const research = vi
    .fn()
    .mockResolvedValue({ images: [sampleArt], notes: ["官网局部"], origin: "publisher" });
  const text = await s.start(fullTask, undefined, undefined, undefined, undefined, research);
  expect(m.generate).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, sampleArt, expect.any(AbortSignal));
  expect(m.draw.mock.calls[0][4]).toBe(generated);
  expect(text).toContain("通用图像生成");
  expect(text).not.toContain("来自《原神》官网");
  expect(m.request).not.toHaveBeenCalled();
  expect(m.next).not.toHaveBeenCalled();
});
it("单次启用不改变偏好，不会把工作区图片送到生图服务", async () => {
  s.set({ target: undefined });
  m.next.mockResolvedValue({ sketch: 1 });
  const research = vi.fn().mockResolvedValue({ images: [sampleArt], notes: ["本地图片"] });
  const command = fullTask + "，先生成参考图";
  expect(await s.start(command, undefined, undefined, undefined, undefined, research)).toContain("654 笔");
  expect(m.generate).not.toHaveBeenCalled();
  expect(m.draw.mock.calls[0][4]).toBe(sampleArt);
  expect(s.state.prefs.generateReference).toBe(false);
});
it("工具任务不能自行要求生成参考，失败不重试付费请求", async () => {
  s.set({ target: undefined });
  m.next.mockResolvedValue({ sketch: 0 });
  const proposed = fullTask + "，先生成参考图";
  await s.start(proposed, undefined, undefined, undefined, undefined, undefined, fullTask);
  expect(m.generate).not.toHaveBeenCalled();
  m.generate.mockRejectedValue(new Error("private provider error"));
  const message = await s.start(proposed);
  expect(message).toContain("未能生成参考图");
  expect(message).not.toContain("private");
  expect(m.generate).toHaveBeenCalledExactlyOnceWith("薇斯纳", true, undefined, expect.any(AbortSignal));
  expect(m.draw).toHaveBeenCalledTimes(1);
});
it("生成期间接管，迟到的参考不会启动画笔", async () => {
  s.set({ target: undefined });
  m.generate.mockImplementation(async () => {
    s.stop();
    return sampleArt;
  });
  expect(await s.start(fullTask + "，先生成参考图")).toBe("已停止");
  expect(m.draw).not.toHaveBeenCalled();
  expect(m.request).not.toHaveBeenCalled();
});
it.each([
  [stockTask, stockTask, false],
  [drawingTask, drawingTask, true],
  [drawingTask + "，必要时可以抢占鼠标键盘", drawingTask + "，必要时可以抢占鼠标键盘", false],
] as const)("新画稿只在明确指定或获准回退后切换到系统画图 %s", async (task, original, allowPaintFocus) => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, allowPaintFocus } });
  m.next.mockResolvedValue({ sketch: 0 });
  m.preparePencil.mockRejectedValue(new Error("组件不可用"));
  m.draw.mockImplementation(async (target) => {
    expect(target.background).toBeUndefined();
    expect(await target.foreground()).toEqual({
      paint: "mspaint.exe",
      folder: "pictures",
      helper: "verified.exe",
    });
    return { pixels: Buffer.from("readback"), count: 55, text: "已核对" };
  });
  vi.useFakeTimers();
  try {
    const pending = s.start(task, undefined, undefined, undefined, undefined, undefined, original);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toContain("系统画图已画 55 笔");
    expect(m.preparePencil).toHaveBeenCalledTimes(task === stockTask ? 0 : 1);
    expect(m.request).not.toHaveBeenCalled();
    expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
    expect(s.state.reply?.drawing).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it.each([
  [stockTask, drawingTask],
  [stockTask, stockTask + "，仅后台"],
  [stockTask + "，不要动我的鼠标键盘", stockTask],
  [drawingTask, drawingTask + "，不要保存文件"],
])("不能由工具参数扩大前台权限，后台限制优先 %s", async (task, original) => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, allowPaintFocus: original !== drawingTask } });
  m.next.mockResolvedValue({ sketch: 0 });
  expect(await s.start(task, undefined, undefined, undefined, undefined, undefined, original)).toContain(
    "独立画图",
  );
  expect(m.draw.mock.calls[0][0]).toBe("RPaint.exe");
  expect(m.native).not.toHaveBeenCalled();
  expect(m.request).not.toHaveBeenCalled();
});
it("允许前台回退时仍优先后台，接管能取消切换", async () => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, allowPaintFocus: true } });
  m.next.mockResolvedValue({ sketch: 0 });
  expect(await s.start(drawingTask)).toContain("独立画图");
  expect(m.draw.mock.calls[0][0].background).toBe("RPaint.exe");
  expect(m.prepareColor).not.toHaveBeenCalled();
  const opened = vi.fn();
  m.draw.mockImplementation(async (target) => {
    await target.foreground();
    opened();
  });
  const result = s.start(stockTask);
  await vi.waitFor(() => expect(s.state.message).toContain("即将切到系统画图"));
  s.stop();
  expect(await result).toBe("已停止");
  expect(opened).not.toHaveBeenCalled();
  expect(s.state.reply?.kind).toBe("stopped");
});
it("没有联网条件时用已有信息自主构图，不能把空白画布报成成功", async () => {
  const research = vi.fn().mockResolvedValue({ images: [], notes: ["没有可用资料"] });
  m.next.mockResolvedValueOnce({ done: "画布已就绪" }).mockResolvedValue(missing);
  expect(await s.start(drawingTask, undefined, undefined, undefined, undefined, research)).toContain(
    "未验证官方相似度",
  );
  expect(m.draw.mock.calls[0][4]).toBeUndefined();
  expect(research).toHaveBeenCalledOnce();
  expect(m.next).toHaveBeenCalledTimes(3);
});
it("查资料时接管，迟到结果不得打开画纸", async () => {
  let release!: (v: unknown) => void;
  const research = vi.fn().mockImplementation(() => new Promise((resolve) => (release = resolve)));
  m.next.mockResolvedValue(missing);
  const job = s.start(drawingTask, undefined, undefined, undefined, undefined, research);
  await vi.waitFor(() => expect(research).toHaveBeenCalledOnce());
  s.stop();
  release({ images: [], notes: [] });
  expect(await job).toBe("已停止");
  expect(m.draw).not.toHaveBeenCalled();
  expect(m.launch).not.toHaveBeenCalled();
});
it("不能以查找资料为由绕过权限或替换当前画稿", async () => {
  const research = vi.fn();
  m.next
    .mockResolvedValueOnce({ blocked: "需要账号密码才能获取参考图" })
    .mockResolvedValueOnce({ sketch: 0 });
  expect(await s.start(drawingTask, undefined, undefined, undefined, undefined, research)).toContain("密码");
  expect(await s.start("修改现有画稿，绘制背景")).toContain("不能替换");
  expect(research).not.toHaveBeenCalled();
  expect(m.draw).not.toHaveBeenCalled();
});
it("普通任务补充查证后继续，屏幕中的字及用户未提供的字不能用作查询词", async () => {
  m.next
    .mockResolvedValueOnce({ lookup: "屏幕隐私" })
    .mockResolvedValueOnce({ lookup: "树莓派" })
    .mockResolvedValue({ done: "已对照" });
  const research = vi.fn().mockResolvedValue({ images: [], notes: ["产品手册"] });
  expect(await s.start("对照树莓派的接口信息", undefined, undefined, undefined, undefined, research)).toBe(
    "已对照",
  );
  expect(research).toHaveBeenCalledTimes(1);
  expect(research).toHaveBeenCalledWith("树莓派", false, expect.any(AbortSignal));
});
it("普通任务自己补资料，遇到界面障碍会换办法，复核时仍保留最初的检查项", async () => {
  const task = "对照树莓派的接口信息";
  const goal = { approach: "核对说明", checks: ["接口与说明一致"], publicTopic: "树莓派" };
  m.goal.mockResolvedValue(goal);
  const research = vi.fn().mockResolvedValue({ images: [], notes: ["资料"] });
  m.next.mockResolvedValueOnce({ blocked: "没看到原来那个入口" }).mockResolvedValue({ done: "核对成功" });
  expect(await s.start(task, undefined, undefined, undefined, undefined, research)).toBe("核对成功");
  expect(research).toHaveBeenCalledExactlyOnceWith("树莓派", false, expect.any(AbortSignal));
  expect(m.next).toHaveBeenCalledTimes(3);
  expect(m.next.mock.calls[2][2]).toMatchObject({ goal, review: "核对成功", research: ["资料"] });
  expect(commit()).toHaveLength(0);
});
it("工作区内导航和查找不被之后的发送动作打断，原生的确认要求仍然有效", () => {
  for (const hint of ["工作区", "文件树", "预览", "下一页"]) {
    expect(confirmation(freefallDefaults, "预览后发送给我", target, step, { ...plan, hint })).toBeUndefined();
    expect(
      confirmation(freefallDefaults, "打开", target, step, { ...plan, hint, confirm: true }),
    ).toBeDefined();
  }
  expect(confirmation(freefallDefaults, "工作区", target, step, { ...plan, hint: "删除文件" })).toBeDefined();
});
it.each([
  ["send", "发送"],
  ["delete", "删除"],
  ["pay", "付款"],
])("不相信模型自报的无风险 %s", (kind, hint) => {
  expect(confirmation(freefallDefaults, "继续", target, step, { ...plan, hint })?.kinds).toContain(kind);
});
it("尚未批准不派发，不复用旧令牌，取消立即停止", async () => {
  const result = s.start("继续");
  await vi.waitFor(() => expect(s.state.approval).toBeDefined());
  expect(commit()).toEqual([]);
  expect(() => s.approve("wrong", true)).toThrow();
  const id = s.state.approval!.id;
  s.approve(id, false);
  expect(() => s.approve(id, true)).toThrow();
  expect(await result).toContain("未获允许");
  expect(commit()).toEqual([]);
  expect(m.dispose).toHaveBeenCalledOnce();
  expect(m.close).toHaveBeenCalledOnce();
});
it("审批时的闪烁光标需等到逐帧完全相同，再次规划核对后只执行一次", async () => {
  m.next.mockResolvedValueOnce(step).mockResolvedValue({ done: "已测试" });
  const result = s.start("单击");
  await vi.waitFor(() => expect(s.state.approval).toBeDefined());
  m.request.mockResolvedValueOnce({ ...frame, jpeg: "blink" });
  s.approve(s.state.approval!.id, true);
  expect(await result).toBe("已测试");
  expect(commit()).toEqual([[{ op: "commit", approved: true, frame: 1 }]]);
  expect(m.next).toHaveBeenCalledTimes(3);
  expect(m.show).toHaveBeenCalledOnce();
});
it("长时间等模型后先重新取景，不能在变化后的目标上执行旧步骤", async () => {
  const clock = vi.spyOn(Date, "now");
  m.next
    .mockImplementationOnce(() => {
      clock.mockReturnValue(Date.now() + 20000);
      m.request.mockResolvedValueOnce({ ...frame, jpeg: "changed" });
      return step;
    })
    .mockResolvedValue({ done: "重新查看过最新画面" });
  expect(await s.start("查看")).toContain("最新画面");
  expect(commit()).toHaveLength(0);
  expect(m.state).not.toHaveBeenCalledWith("waiting_approval");
});
it("确认后控件变化，旧许可立即作废，下一项敏感操作必须取得新许可", async () => {
  const result = s.start("查看");
  await vi.waitFor(() => expect(s.state.approval).toBeDefined());
  const first = s.state.approval!.id;
  m.request.mockResolvedValueOnce({ ...frame, elements: [{ n: 2 }] });
  s.approve(first, true);
  await vi.waitFor(() => {
    expect(s.state.approval?.id).toBeTruthy();
    expect(s.state.approval?.id).not.toBe(first);
  });
  expect(() => s.approve(first, true)).toThrow("失效");
  expect(m.next.mock.calls[1][2].execution.obstacles[0]).toContain("未执行");
  s.approve(s.state.approval!.id, false);
  expect(await result).toContain("未获允许");
  expect(commit()).toEqual([]);
});
it("审批中外部取消释放子进程和指针，不写回旧状态", async () => {
  const controller = new AbortController();
  const result = s.start("查看", controller.signal);
  await vi.waitFor(() => expect(s.state.approval).toBeDefined());
  controller.abort();
  s.stop("text", "");
  await result;
  expect(s.state).toMatchObject({ phase: "text", approval: undefined, reply: undefined });
  expect(m.dispose).toHaveBeenCalledOnce();
  expect(m.close).toHaveBeenCalledOnce();
  expect(commit()).toEqual([]);
});
it("再次观察发现漏做时继续，屏幕不变时不重复同一步", async () => {
  const action = { ...plan, hint: "下一页" };
  m.request.mockImplementation(async (req) =>
    req.target ? { ready: true } : req.op === "plan" ? action : req.op === "observe" ? frame : { ok: true },
  );
  m.next.mockResolvedValueOnce({ done: "已翻页" }).mockResolvedValue(step);
  expect(await s.start("测试")).toContain("重复");
  expect(commit()).toHaveLength(1);
  expect(s.succeeded).toBe(false);
});
it("画图后台拖动被忽略时不能报成功", async () => {
  s.set({ target: { ...target, name: "mspaint.exe" } });
  m.next.mockResolvedValue({ line: "drag 1 1 9 9", risk: "none", label: "描一笔" });
  m.request.mockImplementation(async (req) =>
    req.target
      ? { ready: true }
      : req.op === "plan"
        ? { ...plan, verb: "drag", hint: "", drag: [1, 1, 9, 9] }
        : req.op === "observe"
          ? frame
          : { ok: true },
  );
  expect(await s.start("测试")).toContain("可确认的笔迹");
  expect(m.next).toHaveBeenCalledOnce();
  expect(s.state.reply).toMatchObject({ kind: "error", steps: 0 });
});
it("新画稿遇到系统画图吞笔时转用独立画笔，绝不重复派发拖动", async () => {
  s.set({ target: { ...target, name: "mspaint.exe" } });
  m.next.mockResolvedValue({ line: "drag 1 1 9 9", risk: "none", label: "描一笔" });
  m.request.mockImplementation(async (req) =>
    req.target
      ? { ready: true }
      : req.op === "observe"
        ? frame
        : req.op === "plan"
          ? { ...plan, verb: "drag", hint: "", drag: [1, 1, 9, 9] }
          : { ok: true },
  );
  expect(await s.start("打开画图，画一张简单的圆形")).toContain("654 笔");
  expect(commit()).toHaveLength(1);
  expect(m.draw).toHaveBeenCalledOnce();
  expect(m.launch).not.toHaveBeenCalled();
});
it("忽略画布外变化，沿笔画检查图像", () => {
  const before = Buffer.alloc(1024),
    after = Buffer.alloc(1024);
  after.fill(255, 0, 64);
  const image = (bytes: Buffer) => ({ getSize: () => ({ width: 16, height: 16 }), toBitmap: () => bytes });
  const changed = () => {
    m.bitmap.mockReturnValueOnce(image(before)).mockReturnValueOnce(image(after));
    return strokeChanged(frame, { ...frame, jpeg: "different" }, [1, 8, 14, 8]);
  };
  expect(changed()).toBe(false);
  after.fill(255, 512, 576);
  expect(changed()).toBe(true);
});

it("普通导航不生成文字方案，不为无名称的单击再请求视觉模型", async () => {
  s.set({ target: undefined });
  let bound = false;
  const work = {
    open: vi.fn(),
    access: vi.fn(),
    finish: vi.fn().mockResolvedValue(undefined),
    plan: vi.fn(),
  };
  m.request.mockImplementation(async (r) => {
    if (r.op === "bind") bound = true;
    if (r.op === "observe")
      return !bound ? overview : { ...boundFrame, jpeg: commit().length ? "page2" : "page1" };
    if (r.op === "plan") return clickPlan;
    return { ready: true, ok: true };
  });
  m.next
    .mockResolvedValueOnce({ window: 1 })
    .mockResolvedValueOnce(click)
    .mockResolvedValue({ done: "第二页" });
  await s.start("查看下一页", undefined, undefined, undefined, undefined, undefined, "查看下一页", work);
  expect(s.state.reply).toMatchObject({ text: "第二页", kind: "done", steps: 1 });
  expect(m.next).toHaveBeenCalledTimes(3);
  expect(commit()).toHaveLength(1);
  expect(work.plan).not.toHaveBeenCalled();
  expect(m.goal).not.toHaveBeenCalled();
  expect(m.assessClick).not.toHaveBeenCalled();
});
it("前台计划阶段检测到物理鼠标移动立即释放控制，迟到的动作不能执行", async () => {
  s.set({ target: undefined, prefs: { ...freefallDefaults, execution: "foreground" } });
  m.request.mockImplementation(async (r) =>
    r.target ? { ready: true, foreground: r.foreground } : overview,
  );
  m.next.mockImplementation(async () => {
    m.disconnect(Object.assign(Error("已检测到鼠标接管"), { desktopCode: "takeover" }));
    return { window: 1 };
  });
  await s.start("看一眼当前窗口");
  expect(s.state.reply?.kind).toBe("stopped");
  expect(m.request).toHaveBeenCalledWith({ target: "desktop", foreground: true });
  expect(m.dispose).toHaveBeenCalled();
  expect(m.close).toHaveBeenCalled();
  expect(commit()).toHaveLength(0);
});
it.each(["matched", "moved", "lost-before-keys"])(
  "点击后只向匹配的输入框连带输入中文 %s",
  async (condition) => {
    const same = condition !== "moved";
    s.set({ target: undefined, prefs: { ...freefallDefaults, execution: "foreground" } });
    let bound = false;
    m.request.mockImplementation(async (r) => {
      if (r.target) return { ready: true, foreground: true };
      if (r.op === "bind") bound = true;
      if (r.op === "observe") return bound ? { ...boundFrame, jpeg: "step" + commit().length } : overview;
      if (r.op === "plan")
        return r.line.startsWith("type")
          ? {
              verb: "type",
              points: [],
              check: true,
              confirm: false,
              hint: "",
              focusBox: same ? [2, 2, 15, 14] : [1, 1, 5, 5],
            }
          : clickPlan;
      if (r.op === "commit" && condition === "lost-before-keys" && commit().length === 2)
        return { notDispatched: true };
      return { ready: true, ok: true };
    });
    const thenType = {
      line: 'type "你好"',
      label: "输入文字",
      risk: "none",
      sky: { action: "type", text: "你好", effect: "none" },
    };
    m.next
      .mockResolvedValueOnce({ window: 1 })
      .mockResolvedValueOnce({ ...click, thenType })
      .mockResolvedValue({ done: "已核对" });
    await s.start("在窗口输入你好");
    expect(commit()).toHaveLength(same ? 2 : 1);
    expect(m.next).toHaveBeenCalledTimes(3);
    expect(s.state.reply?.steps).toBe(condition === "matched" ? 2 : 1);
    if (!same)
      expect(m.request.mock.calls.some(([r]) => r.op === "plan" && r.line === thenType.line)).toBe(true);
  },
);

it("后台无响应可在本轮前台重试，先看画面，不改设置，不重放上一步", async () => {
  s.set({ target: undefined });
  const work = {
    open: vi.fn(),
    access: vi.fn().mockResolvedValue({ browser: false, api: false }),
    finish: vi.fn().mockResolvedValue(undefined),
    plan: vi.fn(),
  };
  let bound = false;
  m.request.mockImplementation(async (r) => {
    if (r.target) {
      bound = false;
      return { ready: true, foreground: !!r.foreground };
    }
    if (r.op === "bind") bound = true;
    if (r.op === "observe") return bound ? boundFrame : overview;
    if (r.op === "plan") return clickPlan;
    return { ready: true, ok: true };
  });
  m.next.mockResolvedValueOnce({ window: 1 }).mockResolvedValue(click);
  const task = "查看详情";
  await s.start(task, undefined, undefined, undefined, undefined, undefined, task, work);
  expect(s.state.reply).toMatchObject({ kind: "error", retryForeground: true });
  expect(commit()).toHaveLength(1);
  m.next.mockResolvedValue({ done: "已看到详情" });
  await s.start(task, undefined, undefined, undefined, undefined, undefined, task, work, true);
  expect(m.request).toHaveBeenCalledWith({ target: "desktop", foreground: true });
  expect(s.state.prefs.execution).toBe("background");
  expect(s.state.reply).toMatchObject({ kind: "done", steps: 0 });
  expect(commit()).toHaveLength(1);
});
