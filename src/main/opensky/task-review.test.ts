import { beforeEach, expect, it, vi } from "vitest";
import { reviewableClick, reviewClick, reviewLaunch } from "./task-review";
import type { Frame, Plan } from "../freefall/freefall-client";
import type { Input } from "./agent";

const m = vi.hoisted(() => ({ send: vi.fn(), crop: vi.fn(), image: vi.fn(), detail: vi.fn() }));
vi.mock("./model", () => ({ visionText: m.send, visibleCrop: m.crop }));
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: m.image } }));
const endpoint = { model: "test", baseUrl: "https://example.test", apiKey: "test" };
const signal = new AbortController().signal;
const identity = { name: "Studio Portal", product: "Studio Suite", publisher: "North Studio" };
const goal = "打开 Studio 查看草稿";
const verdict = { action: "open", clear: true, lowRisk: true, goal: "Studio", target: "Studio Portal" };
const app = { id: "abc", name: "demo.exe", title: "" };
const frame: Frame = {
  frame: 3,
  jpeg: "private",
  display: 2,
  size: [100, 60],
  region: [10, 10, 100, 60],
  elements: [],
  windows: [{ ...app, display: 2, at: [20, 20] }],
};
const step: Input = {
  line: "click 20 20",
  label: "切换到草稿",
  risk: "none",
  sky: { action: "click", effect: "none", x: 200, y: 333 },
};
const plan: Plan = { points: [[30, 30]], hint: "", check: true, confirm: false, verb: "click" };
beforeEach(() => {
  vi.resetAllMocks();
  m.crop.mockReturnValue("visible");
  m.send.mockResolvedValue(JSON.stringify(verdict));
});
it("只向单独的应用复核请求提供用户原话、名称、产品和签名发布者", async () => {
  const result = await reviewLaunch(
    endpoint,
    goal,
    { ...identity, extra: "secret-path" } as typeof identity,
    signal,
  );
  expect(result).toBe("proceed");
  expect(JSON.parse(m.send.mock.calls[0][2])).toEqual({ task: goal, installedApp: identity });
  expect(m.send.mock.calls[0][3]).toEqual([]);
});
it("复核点击时只发当前窗口可见画面和位置，无执行者建议或私有画面", async () => {
  const point = reviewableClick(frame, app, step, plan);
  expect(point).toEqual([20, 20]);
  m.send.mockResolvedValue(JSON.stringify({ ...verdict, action: "select", target: "草稿页" }));
  expect(await reviewClick(endpoint, goal, signal, frame, app.name, point!)).toBe("proceed");
  expect(JSON.parse(m.send.mock.calls[0][2])).toEqual({
    task: goal,
    window: app.name,
    size: frame.size,
    point,
  });
  expect(m.send.mock.calls[0][3]).toEqual(["data:image/jpeg;base64,visible"]);
});
it("落点居中的局部图仅取自可见画面，附上命中按钮，不包含字段值与控件标识", async () => {
  const full: Frame = {
    ...frame,
    size: [1400, 800],
    elements: [
      { n: 7, title: "切换视图", role: "button", x: 70, y: 20, w: 80, h: 40, value: "private" },
      { n: 9, title: "other", role: "button", x: 170, y: 20, w: 80, h: 40 },
    ],
  };
  m.crop.mockReturnValue(Buffer.from("masked").toString("base64"));
  m.image.mockReturnValue({ crop: m.detail });
  m.detail.mockReturnValue({ isEmpty: () => false, resize: () => ({ toJPEG: () => Buffer.from("zoom") }) });
  await reviewClick(endpoint, goal, signal, full, app.name, [110, 40]);
  expect(m.image).toHaveBeenCalledWith(Buffer.from("masked"));
  expect(m.detail).toHaveBeenCalledWith({ x: 0, y: 0, width: 221, height: 81 });
  expect(JSON.parse(m.send.mock.calls[0][2]).button).toEqual({ name: "切换视图", rect: [70, 20, 80, 40] });
  expect(m.send.mock.calls[0][3]).toEqual(
    ["masked", "zoom"].map((s) => "data:image/jpeg;base64," + Buffer.from(s).toString("base64")),
  );
  expect(m.send.mock.calls[0][2]).not.toMatch(/private|other/);
});
it.each([
  { action: "navigate" },
  { lowRisk: false },
  { clear: "true" },
  { goal: "重新安装" },
  { goal: "" },
  { target: "授权登录" },
  { target: "Pay now" },
  { approved: true },
  { target: "发送邮件" },
  { target: "删除账户" },
])("不相关、越权、模糊、敏感和异常复核回复不能批准启动 %o", async (patch) => {
  m.send.mockResolvedValue(JSON.stringify({ ...verdict, ...patch }));
  expect(await reviewLaunch(endpoint, goal, identity, signal)).toBe("ask");
});
it("失效画面只触发重新观察，模型故障保留审批，接管立即停止", async () => {
  m.crop.mockImplementationOnce(() => {
    throw Error();
  });
  expect(await reviewClick(endpoint, goal, signal, frame, app.name, [20, 20])).toBe("observe");
  expect(m.send).not.toHaveBeenCalled();
  m.send.mockRejectedValueOnce(new Error("endpoint"));
  expect(await reviewLaunch(endpoint, goal, identity, signal)).toBe("ask");
  const controller = new AbortController();
  m.send.mockImplementationOnce(() => {
    controller.abort();
    return JSON.stringify(verdict);
  });
  await expect(reviewLaunch(endpoint, goal, identity, controller.signal)).rejects.toThrow();
});
it.each(["是否同意", "保存更改", "删除文件", "购买", "允许安装", "登录", "送信", "转账", "上传", "Share"])(
  "坐标落在受保护控件上，不能靠无风险标签放行 %s",
  (title) => {
    const hit = { n: 1, x: 10, y: 10, w: 25, h: 25, role: "button", title };
    expect(reviewableClick({ ...frame, elements: [hit] }, app, step, plan)).toBeUndefined();
    expect(reviewableClick(frame, app, step, { ...plan, hint: title })).toBeUndefined();
  },
);
it("原生要求确认、终端、未绑定窗口、键盘和有副作用动作均不进入自动放行分支", () => {
  expect(reviewableClick(frame, app, step, { ...plan, confirm: true })).toBeUndefined();
  expect(reviewableClick(frame, { ...app, name: "powershell.exe" }, step, plan)).toBeUndefined();
  expect(reviewableClick({ ...frame, windows: [] }, app, step, plan)).toBeUndefined();
  expect(reviewableClick(frame, app, step, { ...plan, verb: "type" })).toBeUndefined();
  expect(reviewableClick(frame, app, { ...step, risk: "other" }, plan)).toBeUndefined();
  expect(
    reviewableClick(frame, app, { ...step, sky: { ...step.sky!, effect: "pay" } }, plan),
  ).toBeUndefined();
  expect(m.send).not.toHaveBeenCalled();
});
