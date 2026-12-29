import { describe, expect, it, vi } from "vitest";
import { inputEffect, nearRepeat, Observation, type Input } from "./agent";
import type { Frame, Plan } from "../freefall/freefall-client";
vi.mock("electron", () => ({ shell: {} }));
const button = { n: 7, role: "button", title: "下一页", x: 20, y: 12, w: 30, h: 20 };
it("网页线索只允许单条短文本，不能同时下发操作", () => {
  const obs = new Observation({ screens: [{}] } as Frame);
  expect(obs.decide('{"finding":"查看视图菜单"}')).toEqual({ finding: "查看视图菜单" });
  for (const raw of [
    { finding: "a".repeat(241) },
    { finding: "提示", window: 1 },
    { finding: "列表\n另一行" },
  ])
    expect(() => obs.decide(JSON.stringify(raw))).toThrow();
});
const frame: Frame = {
  frame: 8,
  jpeg: "local",
  size: [400, 201],
  elements: [
    button,
    { ...button, n: 9, title: "导出", enabled: false },
    { ...button, n: 10, title: "密码框", role: "password" },
    { ...button, n: 11, title: "sk-private-token", x: 70 },
    { n: 12, title: "搜索", role: "edit", value: "敏感内容" },
  ],
};
const act = (...steps: unknown[]) => JSON.stringify({ steps });
const click = { action: "click", x: 440, y: 1000, effect: "none" };
const plan: Plan = { points: [], confirm: false, check: false, verb: "el_press", hint: "" };
describe("OpenSky 后台适配", () => {
  it("窗口切换只提供固定动作，不能把网址或检索词带给系统入口", () => {
    const view = new Observation({
      ...frame,
      screens: [{ display: 1, region: [0, 0, 800, 600], size: [800, 600], jpeg: "image" }],
    });
    expect(view.decide('{"startMenu":true}')).toEqual({ startMenu: true });
    expect(() => view.decide('{"startMenu":false}')).toThrow();
    const shown = new Observation({
      ...frame,
      startVisible: true,
      screens: [{ display: 1, region: [0, 0, 800, 600], size: [800, 600], jpeg: "image" }],
    });
    expect(shown.decide('{"startMenu":false}')).toEqual({ startMenu: false });
    expect(() => shown.decide('{"startMenu":false,"key":"esc"}')).toThrow();
    expect(view.decide('{"browserSearch":true}')).toEqual({ browserSearch: true });
    expect(() => view.decide('{"browserSearch":"https://bad.example/"}')).toThrow();
    expect(() => view.decide('{"browserSearch":true,"text":"extra"}')).toThrow();
    expect(() => new Observation(frame).decide('{"browserSearch":true}')).toThrow();
  });
  it("只在当前观察中暴露可用控件，不提供本机编号、禁用项或字段值", () => {
    const view = new Observation(frame);
    const seen = view.observe()!;
    expect(seen.buttons).toContain("下一页");
    expect(JSON.stringify(seen)).not.toMatch(/密码框|导出|敏感内容|sk-private|local/);
    const ref = seen.buttons.match(/c[a-f0-9]{12}-\d+/)?.[0];
    const command = act({ action: "click_control", effect: "none", ref });
    expect(view.decide(command)).toMatchObject({ line: "press #7" });
    expect(() => view.decide(command)).toThrow();
    const other = new Observation(frame);
    other.observe();
    expect(() => other.decide(command)).toThrow();
    const input = act({ action: "type", text: 'a "b"', effect: "none", field: seen.fields[0].field });
    expect(view.decide(input)).toMatchObject({ line: 'type #12 "a \\"b\\""' });
    expect(() => other.decide(input)).toThrow();
  });
  it("位置按最新局部图换算，后续点击必须等下一张图", () => {
    const view = new Observation(frame);
    expect(view.decide(act(click, { ...click, x: 900 }))).toMatchObject({ line: "click 176 200" });
    expect(view.decide(act({ ...click, action: "move" }, click))).toMatchObject({ line: "click 176 200" });
    expect(view.decide(act({ ...click, action: "double_click", x: 1000, y: 0 }))).toMatchObject({
      line: "double 399 0",
    });
    expect(view.decide(act({ ...click, action: "drag", x2: 0, y2: 0 }))).toMatchObject({
      line: "drag 176 200 0 0",
    });
    expect(
      nearRepeat(view.decide(act(click)) as Input, view.decide(act({ ...click, x: 464 })) as Input),
    ).toBe(true);
    expect(
      nearRepeat(view.decide(act(click)) as Input, view.decide(act({ ...click, x: 518 })) as Input),
    ).toBe(false);
  });
  it("控件语义只能增加警示，声明无风险不能略过真实提交", () => {
    const view = new Observation(frame);
    const input = view.decide(act(click)) as Input;
    expect(inputEffect(input, { ...plan, hint: "送信" }, "mail.exe")).toBe("send");
    expect(inputEffect(input, { ...plan, hint: "购买" }, "browser.exe")).toBe("pay");
    expect(inputEffect(input, { ...plan, hint: "下一页" }, "app.exe")).toBeNull();
    const declared = view.decide(act({ ...click, effect: "delete" })) as Input;
    expect(inputEffect(declared, plan, "demo.exe")).toBe("delete");
  });
  it.each([
    { action: "click", effect: "none" },
    { action: "move", x: -10, y: 5, effect: "none" },
    { action: "drag", x: 0, y: 1, x2: 4, y2: 1001, effect: "none" },
    { action: "press", effect: "none", text: "Ctrl+V" },
    { action: "type", effect: "none", text: "first\nsecond" },
    { action: "open", text: "C:\\tmp\\x.exe", effect: "none" },
    { action: "sketch", index: -1, effect: "none" },
    { action: "open", text: "记事本", effect: "run" },
    { action: "open", text: "记事本", effect: "none", args: "untrusted" },
    { action: "lookup", text: "角色", effect: "bad" },
    { action: "window", index: 3 },
    { action: "record", seconds: 5, effect: "none" },
  ])("整批拒绝无效动作 %j", (bad) => {
    expect(() => new Observation(frame).decide(act(click, bad))).toThrow();
  });
  it("画纸任务可查资料和选择画稿，不能调用未绑定的底层输入", () => {
    const view = new Observation();
    expect(view.decide(act({ action: "lookup", text: "甲乙", effect: "none" }))).toEqual({ lookup: "甲乙" });
    expect(view.decide(act({ action: "sketch", index: 1, effect: "none" }))).toEqual({ sketch: 1 });
    expect(() => view.decide(act(click))).toThrow();
    expect(() => view.decide(JSON.stringify({ line: "press #7", label: "下一步", risk: "none" }))).toThrow();
    expect(() => view.decide(act(...Array(9).fill({ action: "wait", effect: "none" })))).toThrow();
  });
});

it("仅前台接受常用快捷键与点击后输入，不接受危险组合", () => {
  const bg = new Observation(frame),
    fg = new Observation(frame, true);
  const press = (text: string) => JSON.stringify({ steps: [{ action: "press", text, effect: "none" }] });
  for (const key of ["ctrl+a", "ctrl+f", "ctrl+l", "shift+tab", "pagedown"]) {
    expect(fg.decide(press(key))).toMatchObject({ line: "press " + key });
    expect(() => bg.decide(press(key))).toThrow();
  }
  for (const key of ["alt+f4", "ctrl+v", "win+r", "ctrl+shift+f12"])
    expect(() => fg.decide(press(key))).toThrow();
  const pair = JSON.stringify({
    steps: [
      { action: "click", x: 420, y: 505, effect: "none" },
      { action: "type", text: "昔涟", effect: "none" },
    ],
  });
  expect(fg.decide(pair)).toMatchObject({ thenType: { line: 'type "昔涟"' } });
  expect(bg.decide(pair)).not.toHaveProperty("thenType");
});
