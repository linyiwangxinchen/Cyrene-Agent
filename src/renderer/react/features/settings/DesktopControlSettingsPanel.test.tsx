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
import { kalinoDefaults, type KalinoApi, type KalinoState } from "../../../../shared/kalino";
afterEach(() => {
  act(() => root.unmount());
  delete window.kalino;
  delete window.__cyreneWeb;
});
const fixture = () => {
  const state: KalinoState = {
    phase: "stopped",
    message: "",
    prefs: kalinoDefaults,
    logs: [],
    voice: false,
    runtime: { installed: false, compatible: false, voice: false, configured: false, bridge: true },
  };
  const run = vi.fn<KalinoApi["run"]>(async () => ({ state, records: [] }));
  window.kalino = { run, subscribe: () => () => {} };
  return run;
};
it("Linux 和 Web 不渲染入口，也不检测本机", async () => {
  await render(<DesktopControlSettingsPanel />);
  expect(node.childElementCount).toBe(0);
  const run = fixture();
  Object.defineProperty(window, "__cyreneWeb", { value: true, configurable: true });
  act(() => root.render(<DesktopControlEntry settings={() => {}} />));
  expect(node.childElementCount).toBe(0);
  expect(run).not.toHaveBeenCalled();
});
it("默认文字和三项询问，按需安装", async () => {
  const run = fixture();
  await render(<DesktopControlSettingsPanel />);
  expect(button("文字输入").getAttribute("aria-pressed")).toBe("true");
  expect(
    Array.from(node.querySelectorAll('[role="switch"]')).map((el) => el.getAttribute("aria-checked")),
  ).toEqual(["true", "true", "true", "false"]);
  await act(async () => button("安装").click());
  expect(run).toHaveBeenCalledWith({ op: "install", what: "program" });
  expect(run).not.toHaveBeenCalledWith({ op: "install", what: "voice" });
});
it("未安装时侧栏只跳转到设置", async () => {
  const run = fixture(),
    settings = vi.fn();
  await render(<DesktopControlEntry settings={settings} />);
  await act(async () => button("桌面操控").click());
  expect(settings).toHaveBeenCalled();
  expect(run).not.toHaveBeenCalledWith({ op: "show" });
});
