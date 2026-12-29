// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let node: HTMLElement;
async function render(view: ReactNode) {
  node = document.createElement("div");
  root = createRoot(node);
  await act(async () => root.render(view));
}
const button = (name: string) =>
  Array.from(node.querySelectorAll("button")).find((b) => b.textContent?.trim() === name)!;
import { afterEach, expect, it, vi } from "vitest";
import { DesktopControlSettingsPanel, DesktopControlEntry } from "./DesktopControlSettingsPanel";
import { freefallDefaults, type FreefallApi, type FreefallState } from "../../../../shared/freefall";
afterEach(() => {
  act(() => root.unmount());
  delete window.freefall;
  delete window.settings;
  delete window.__cyreneWeb;
});
const fixture = (patch: Partial<FreefallState> = {}) => {
  const state: FreefallState = {
    phase: "stopped",
    message: "",
    prefs: freefallDefaults,
    runtime: { installed: false, compatible: false },
    ...patch,
  };
  const run = vi.fn<FreefallApi["run"]>(async (action) => {
    if (action.op === "configure") {
      state.prefs = { ...state.prefs, [action.key]: action.value };
      if (action.key === "profileId")
        state.prefs.modelId = action.value === "b" ? "b2" : action.value === "d" ? "d1" : "a1";
    }
    return { state: { ...state }, records: [] };
  });
  window.freefall = { run, subscribe: () => () => {} };
  return run;
};
const profiles = [
  { id: "a", displayName: "通用档案", provider: "服务甲", model: "a1", textOnlyModels: [] },
  {
    id: "b",
    displayName: "视觉档案",
    provider: "服务乙",
    model: "b2",
    models: ["b1", "b2", "b3"],
    textOnlyModels: ["b3"],
  },
  { id: "c", provider: "服务丙", model: "c1", explicitTransport: "anthropic", textOnlyModels: [] },
  { id: "d", provider: "服务丁", model: "d1", explicitTransport: "responses", textOnlyModels: [] },
];
function catalog(items = profiles) {
  const api = { listModelProfiles: vi.fn(async () => ({ profiles: items })), openSection: vi.fn() };
  window.settings = api as never;
  return api;
}
const select = (name: string) => node.querySelector<HTMLSelectElement>('select[aria-label="' + name + '"]')!;
async function pick(name: string, value: string) {
  await act(async () => {
    select(name).value = value;
    select(name).dispatchEvent(new Event("change", { bubbles: true }));
  });
}
it("所有屏幕默认可见，无需选程序，后台操作不使用系统指针", async () => {
  const run = fixture({ runtime: { installed: true, compatible: true } });
  await render(<DesktopControlSettingsPanel />);
  expect(node.textContent).toContain("OpenSky");
  expect(node.textContent).toContain("不移动系统鼠标");
  expect(button("本地配置")).toBeUndefined();
  expect(button("选择程序")).toBeUndefined();
  expect(node.textContent).toContain("所有屏幕的可见画面");
  expect(run).not.toHaveBeenCalledWith({ op: "drawingOptions" });
});
it("设置页可重新唤起，也可在透明窗不可见时直接打开兼容文字窗", async () => {
  const run = fixture({ runtime: { installed: true, compatible: true } });
  await render(<DesktopControlSettingsPanel />);
  await act(async () => button("唤起").click());
  expect(run).toHaveBeenCalledWith({ op: "show" });
  await act(async () => button("打开兼容小窗").click());
  expect(run).toHaveBeenCalledWith({ op: "compatText" });
});
it("只在指定模型时读取精简档案，换档时联动默认模型并提示不兼容选项", async () => {
  const run = fixture();
  const api = catalog();
  await render(<DesktopControlSettingsPanel />);
  expect(api.listModelProfiles).not.toHaveBeenCalled();
  await act(async () => button("指定模型").click());
  expect(api.listModelProfiles).toHaveBeenCalledWith("selection");
  expect(select("模型档案").textContent).toContain("视觉档案 · 服务乙");
  expect(select("具体模型").disabled).toBe(true);
  const incompatible = select("模型档案").querySelector<HTMLOptionElement>('option[value="c"]')!;
  expect(incompatible.disabled).toBe(true);
  expect(incompatible.textContent).toContain("Responses");
  expect(select("模型档案").querySelector<HTMLOptionElement>('option[value="d"]')!.disabled).toBe(false);
  await pick("模型档案", "d");
  expect(select("具体模型").value).toBe("d1");
  await pick("模型档案", "a");
  expect(select("具体模型").value).toBe("a1");
  await pick("模型档案", "b");
  expect(select("具体模型").value).toBe("b2");
  expect(select("具体模型").textContent).not.toContain("a1");
  expect(select("具体模型").querySelector<HTMLOptionElement>('option[value="b3"]')!.disabled).toBe(true);
  await pick("具体模型", "b1");
  expect(run).toHaveBeenLastCalledWith({ op: "configure", key: "modelId", value: "b1" });
  await act(async () => button("跟随当前模型").click());
  expect(select("模型档案")).toBeNull();
});
it.each([{ phase: "acting" }, { phase: "paused" }, { phase: "choosing" }] as const)(
  "忙碌时锁定来源和两个选择器 %o",
  async (patch) => {
    fixture({ ...patch, prefs: { ...freefallDefaults, source: "profile", profileId: "a" } });
    catalog();
    await render(<DesktopControlSettingsPanel />);
    expect(button("跟随当前模型").disabled).toBe(true);
    expect(select("模型档案").disabled).toBe(true);
    expect(select("具体模型").disabled).toBe(true);
  },
);
it.each([
  ["gone", "a1", "档案已不存在"],
  ["a", "gone", "不在档案"],
])("失效选择保留提醒 %s %s", async (profileId, modelId, hint) => {
  fixture({ prefs: { ...freefallDefaults, source: "profile", profileId, modelId } });
  catalog();
  await render(<DesktopControlSettingsPanel />);
  expect(node.textContent).toContain(hint);
  expect(select("具体模型").value).toBe("");
});
it("没有档案时跳转到模型设置", async () => {
  fixture({ prefs: { ...freefallDefaults, source: "profile" } });
  const api = catalog([]);
  await render(<DesktopControlSettingsPanel />);
  await act(async () => button("模型设置").click());
  expect(api.openSection).toHaveBeenCalledWith("models");
});
it("Linux 和 Web 不渲染入口，也不检测本机", async () => {
  await render(<DesktopControlSettingsPanel />);
  expect(node.childElementCount).toBe(0);
  const run = fixture();
  Object.defineProperty(window, "__cyreneWeb", { value: true, configurable: true });
  act(() => root.render(<DesktopControlEntry settings={() => {}} />));
  expect(node.childElementCount).toBe(0);
  expect(run).not.toHaveBeenCalled();
});
it("默认文字和三项询问，组件随安装包提供", async () => {
  const run = fixture();
  await render(<DesktopControlSettingsPanel />);
  expect(button("文字输入").getAttribute("aria-pressed")).toBe("true");
  expect(
    Array.from(node.querySelectorAll('[role="switch"]')).map((el) => el.getAttribute("aria-checked")),
  ).toEqual(["true", "true", "true", "false", "true", "false", "false"]);
  expect(node.textContent).toContain("桌面任务会在 Work 中单独记录");
  expect(
    node.querySelector('[aria-label="遇到困难时可用默认浏览器查公开资料"]')?.getAttribute("aria-checked"),
  ).toBe("true");
  await act(async () =>
    node.querySelector<HTMLButtonElement>('[aria-label="后台画纸无法启动时允许切到系统画图"]')!.click(),
  );
  expect(run).toHaveBeenCalledWith({ op: "configure", key: "allowPaintFocus", value: true });
  expect(button("安装")).toBeUndefined();
  expect(run).toHaveBeenCalledWith({ op: "detect" });
});
it("未安装时侧栏只跳转到设置", async () => {
  const run = fixture(),
    settings = vi.fn();
  await render(<DesktopControlEntry settings={settings} />);
  await act(async () => button("桌面操控").click());
  expect(settings).toHaveBeenCalled();
  expect(run).not.toHaveBeenCalledWith({ op: "show" });
});

it("旧配置不接管鼠标，明确选择前台后才发出配置请求", async () => {
  const run = fixture();
  await render(<DesktopControlSettingsPanel />);
  expect(button("后台独立指针").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("前台真实操控（推荐）").click());
  expect(run).toHaveBeenCalledWith({ op: "configure", key: "execution", value: "foreground" });
});
