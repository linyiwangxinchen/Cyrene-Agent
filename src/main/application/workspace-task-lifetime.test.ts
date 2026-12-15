import { EventEmitter } from "node:events";
import type { App, BrowserWindow } from "electron";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceTaskLifetime } from "./workspace-task-lifetime";

function fixture() {
  const app = new EventEmitter();
  const power = { start: vi.fn(() => 0), stop: vi.fn(() => true) };
  const makeWindow = () => Object.assign(new EventEmitter(), { hide: vi.fn(), isDestroyed: vi.fn(() => false) });
  let win = makeWindow();
  const begin = createWorkspaceTaskLifetime(app as App, power, () => win as unknown as BrowserWindow);
  const close = () => {
    const event = { preventDefault: vi.fn() };
    win.emit("close", event);
    return event.preventDefault.mock.calls.length;
  };
  return { app, power, begin, close, win, replace: () => { win.isDestroyed.mockReturnValue(true); win = makeWindow(); } };
}

describe("工作区任务的桌面生命周期", () => {
  it("关闭工作区时隐藏窗口，最后一项任务结束才解除保活，重复结算安全", () => {
    const f = fixture();
    expect(f.close()).toBe(0);
    const first = f.begin(), second = f.begin();
    expect(f.power.start).toHaveBeenCalledExactlyOnceWith("prevent-app-suspension");
    expect(f.close()).toBe(1);
    expect(f.win.hide).toHaveBeenCalledOnce();
    first(); first();
    expect(f.close()).toBe(1);
    expect(f.power.stop).not.toHaveBeenCalled();
    second();
    expect(f.power.stop).toHaveBeenCalledExactlyOnceWith(0);
    expect(f.close()).toBe(0);
    expect(f.app.listenerCount("before-quit")).toBe(0);
  });

  it("新的窗口也可隐藏，但显式退出应用不会受阻", () => {
    const f = fixture();
    const a = f.begin();
    f.replace();
    const b = f.begin();
    expect(f.close()).toBe(1);
    f.app.emit("before-quit");
    expect(f.close()).toBe(0);
    a(); b();
    expect(f.power.stop).toHaveBeenCalledOnce();
  });
});
