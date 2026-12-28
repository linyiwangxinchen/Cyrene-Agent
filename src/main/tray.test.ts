import { describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";
import type { Tray } from "electron";
import {
  buildTrayMenuTemplate,
  createTray,
  setDesktopControlMenu,
  disposeTrayMenu,
  type CreateTrayDependencies,
} from "./tray";
import { trayMenuBounds } from "./windows/tray-menu";

let popup: TestPopup;
class TestPopup extends EventEmitter {
  visible = false;
  webContents = Object.assign(new EventEmitter(), {
    ipc: new EventEmitter(),
    mainFrame: {},
    getURL: () => "http://localhost:5173/tray-menu/",
    setWindowOpenHandler: vi.fn(),
    send: vi.fn(),
  });
  constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
    super();
    popup = this;
  }
  event() {
    return { sender: this.webContents, senderFrame: this.webContents.mainFrame };
  }
  async loadURL() {}
  isVisible = () => this.visible;
  isFocused = () => false;
  isDestroyed = () => false;
  focus = vi.fn();
  show = () => {
    this.visible = true;
  };
  hide = () => {
    this.visible = false;
  };
  destroy = vi.fn();
  setBounds = vi.fn();
  command(command: string) {
    this.webContents.ipc.emit("tray-menu:command", this.event(), command);
  }
}
vi.mock("./env", () => ({ isDev: true }));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    Menu: { buildFromTemplate: vi.fn((template: unknown) => template) },
    nativeImage: { createFromPath: vi.fn(() => ({})) },
    Tray: class extends EventEmitter {
      isDestroyed = () => false;
      setContextMenu = vi.fn();
      setToolTip = vi.fn();
      getBounds = () => ({ x: -60, y: 770, width: 20, height: 20 });
    },
    get BrowserWindow() {
      return TestPopup;
    },
    screen: {
      getDisplayMatching: () => ({ workArea: { x: -1200, y: 0, width: 1200, height: 760 } }),
      getCursorScreenPoint: () => ({ x: 20, y: 20 }),
    },
    app: { quit: vi.fn(), getAppPath: () => "/fixture", getVersion: () => "2.0.12" },
  };
});
import type { WindowActivationRequest } from "./application/window-activation";

function makeDeps(): { deps: CreateTrayDependencies; requests: WindowActivationRequest[] } {
  const requests: WindowActivationRequest[] = [];
  return {
    requests,
    deps: {
      requestActivation: (request) => {
        requests.push(request);
      },
      togglePetWindow: vi.fn(),
      quit: vi.fn(),
    },
  };
}

function clickByLabel(template: ReturnType<typeof buildTrayMenuTemplate>): Map<string, () => void> {
  return new Map(template.map((item) => [item.label, item.click as () => void]));
}

describe("buildTrayMenuTemplate", () => {
  it("仅在桌面操控已注册时显示当前快捷键，点击不发出聊天激活请求", () => {
    const { deps, requests } = makeDeps();
    const open = vi.fn();
    const title = "桌面操控（Ctrl+Shift+K）";
    expect(clickByLabel(buildTrayMenuTemplate(deps)).has(title)).toBe(false);
    clickByLabel(buildTrayMenuTemplate(deps, { open, shortcut: "Ctrl+Shift+K" })).get(title)!();
    expect(open).toHaveBeenCalledOnce();
    expect(requests).toEqual([]);
  });
  it("maps window menu items to activation requests", () => {
    const { deps, requests } = makeDeps();
    const clicks = clickByLabel(buildTrayMenuTemplate(deps));

    clicks.get("打开聊天窗口")!();
    clicks.get("打开音乐播放器")!();
    clicks.get("设置")!();

    expect(requests).toEqual([{ kind: "chat" }, { kind: "music" }, { kind: "settings" }]);
  });

  it("keeps pet toggle and quit immediate instead of activation requests", () => {
    const { deps, requests } = makeDeps();
    const clicks = clickByLabel(buildTrayMenuTemplate(deps));

    clicks.get("显示/隐藏桌宠")!();
    clicks.get("退出")!();

    expect(deps.togglePetWindow).toHaveBeenCalledOnce();
    expect(deps.quit).toHaveBeenCalledOnce();
    expect(requests).toEqual([]);
  });
});

describe("createTray", () => {
  it("builds the tray with the request-driven menu", async () => {
    const { deps } = makeDeps();
    const electron = await import("electron");
    const tray = createTray(deps, "linux");

    expect(electron.Menu.buildFromTemplate).toHaveBeenCalledTimes(1);
    expect(tray.setContextMenu).toHaveBeenCalledOnce();
    expect(tray.setToolTip).toHaveBeenCalledWith("Cyrene");
  });
});

function openMenu(tray: Tray) {
  tray.emit("right-click");
  popup.webContents.ipc.emit("tray-menu:ready", popup.event());
  expect(popup.visible).toBe(true);
}
describe("Windows 自定义托盘", () => {
  it("左键始终打开聊天窗口，桌面操控运行中也不触发停手", () => {
    const { deps, requests } = makeDeps();
    const tray = createTray(deps, "win32");
    tray.emit("click");
    expect(requests).toEqual([{ kind: "chat" }]);
    const open = vi.fn();
    setDesktopControlMenu(tray, { shortcut: "Ctrl+Shift+K", active: true, open });
    openMenu(tray);
    expect(tray.setContextMenu).not.toHaveBeenCalled();
    expect(popup.options).toMatchObject({
      frame: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      resizable: false,
      transparent: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: expect.stringContaining("tray-menu.js"),
      },
    });
    expect(popup.setBounds).toHaveBeenCalledWith({ x: -268, y: 422, width: 268, height: 338 });
    tray.emit("click");
    expect(popup.visible).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(requests).toEqual([{ kind: "chat" }, { kind: "chat" }]);
    disposeTrayMenu(tray);
    expect(popup.destroy).toHaveBeenCalledOnce();
    tray.emit("click");
    expect(requests).toHaveLength(2);
  });
  it("未注册组件时右键菜单的桌面操控打开安装引导", () => {
    const { deps, requests } = makeDeps();
    const tray = createTray(deps, "win32");
    openMenu(tray);
    popup.command("desktop");
    expect(requests).toEqual([{ kind: "settings", section: "desktopControl" }]);
    disposeTrayMenu(tray);
  });
  it("二次右键、失焦、Esc 和加载中取消都可收起", () => {
    const { deps } = makeDeps();
    const tray = createTray(deps, "win32");
    tray.emit("right-click");
    tray.emit("right-click");
    popup.webContents.ipc.emit("tray-menu:ready", popup.event());
    expect(popup.visible).toBe(false);
    openMenu(tray);
    tray.emit("right-click");
    expect(popup.visible).toBe(false);
    openMenu(tray);
    popup.emit("blur");
    expect(popup.visible).toBe(false);
    openMenu(tray);
    popup.webContents.emit(
      "before-input-event",
      { preventDefault: vi.fn() },
      { type: "keyDown", key: "Escape" },
    );
    expect(popup.visible).toBe(false);
    disposeTrayMenu(tray);
  });
  it("快速重新打开时，前一次隐藏产生的延迟失焦不能关掉新菜单", () => {
    const { deps } = makeDeps();
    const tray = createTray(deps, "win32");
    openMenu(tray);
    popup.isFocused = () => true;
    tray.emit("right-click");
    openMenu(tray);
    popup.emit("blur");
    popup.emit("focus");
    expect(popup.visible).toBe(true);
    popup.isFocused = () => false;
    popup.emit("blur");
    expect(popup.visible).toBe(false);
    disposeTrayMenu(tray);
  });
  it("桌宠、操控和快捷键实时同步，动作先收起再执行，隐藏和子帧不能下发命令", () => {
    const { deps, requests } = makeDeps();
    let update!: (visible: boolean) => void;
    const tray = createTray(
      {
        ...deps,
        watchPet(fn) {
          update = fn;
        },
      },
      "win32",
    );
    openMenu(tray);
    const open = vi.fn(() => expect(popup.visible).toBe(false));
    update(true);
    setDesktopControlMenu(tray, { shortcut: "Ctrl+Shift+U", active: true, open });
    expect(popup.webContents.send).toHaveBeenLastCalledWith("tray-menu:state", {
      version: "2.0.12",
      petVisible: true,
      active: true,
      shortcut: "Ctrl+Shift+U",
    });
    update(false);
    expect(popup.webContents.send).toHaveBeenLastCalledWith(
      "tray-menu:state",
      expect.objectContaining({ petVisible: false }),
    );
    popup.webContents.ipc.emit("tray-menu:command", { ...popup.event(), senderFrame: {} }, "quit");
    popup.command("unknown");
    expect(popup.visible).toBe(true);
    popup.command("desktop");
    expect(open).toHaveBeenCalledOnce();
    popup.command("quit");
    expect(deps.quit).not.toHaveBeenCalled();
    for (const item of ["chat", "music", "settings", "pet", "dismiss", "quit"]) {
      openMenu(tray);
      popup.command(item);
      expect(popup.visible).toBe(false);
    }
    expect(requests).toEqual([{ kind: "chat" }, { kind: "music" }, { kind: "settings" }]);
    expect(deps.togglePetWindow).toHaveBeenCalledOnce();
    expect(deps.quit).toHaveBeenCalledOnce();
    disposeTrayMenu(tray);
  });
  it.each([
    [-900, -10, -1024, 10],
    [-900, 780, -1024, 432],
    [-1240, 390, -1200, 231],
    [10, 390, -268, 231],
  ])("任务栏在不同屏幕边缘时贴合工作区 %d %d", (x, y, left, top) => {
    expect(
      trayMenuBounds({ x, y, width: 20, height: 20 }, { x: -1200, y: 10, width: 1200, height: 760 }),
    ).toMatchObject({ x: left, y: top });
  });
});
