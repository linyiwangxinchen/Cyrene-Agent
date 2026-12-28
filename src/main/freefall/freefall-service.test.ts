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
}));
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
