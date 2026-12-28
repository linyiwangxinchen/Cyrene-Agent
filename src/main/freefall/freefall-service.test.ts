import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freefallDefaults } from "../../shared/freefall";
import { confirmation, FreefallService } from "./freefall-service";
import { FreefallRuntimeHost } from "./freefall-runtime";
import { strokeChanged } from "./paint";
const m = vi.hoisted(() => ({
  next: vi.fn(),
  request: vi.fn(),
  show: vi.fn(),
  dispose: vi.fn(),
  close: vi.fn(),
  bitmap: vi.fn(),
  resolveApp: vi.fn(),
  launch: vi.fn(),
}));
vi.mock("./freefall-apps", () => ({ resolveDesktopApp: m.resolveApp }));
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: m.bitmap } }));
vi.mock("./freefall-model", () => ({ nextStep: m.next }));
vi.mock("./freefall-client", () => ({
  FreefallClient: class {
    request = m.request;
    close = m.close;
  },
}));
vi.mock("../windows/freefall-pointer", () => ({
  FreefallPointer: class {
    show = m.show;
    dispose = m.dispose;
  },
}));
const target = { name: "demo.exe", id: "1-20", title: "test" };
const frame = { frame: 1, size: [16, 16] as [number, number], jpeg: "test", elements: [] };
const plan = { verb: "el_press", hint: "发送", confirm: false, points: [[500, 255]], check: true };
const step = { line: "press #1", label: "单击", risk: "none" as const };
const commit = () => m.request.mock.calls.filter(([req]) => req.op === "commit");
let s: FreefallService;
beforeEach(() => {
  vi.resetAllMocks();
  const host = new FreefallRuntimeHost("", "test.exe");
  vi.spyOn(host, "prepare").mockResolvedValue("test.exe");
  vi.spyOn(host, "record").mockResolvedValue();
  s = new FreefallService(
    { ...freefallDefaults },
    host,
    async () => ({ model: "test", apiKey: "test", baseUrl: "https://model.example" }),
    () => {},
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
it("确认后控件发生变化时中止", async () => {
  const result = s.start("查看");
  await vi.waitFor(() => expect(s.state.approval).toBeDefined());
  m.request.mockResolvedValueOnce({ ...frame, elements: [{ n: 2 }] });
  s.approve(s.state.approval!.id, true);
  expect(await result).toContain("已变化");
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
