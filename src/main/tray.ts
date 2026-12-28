import { app, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from "electron";
import { TrayMenuWindow } from "./windows/tray-menu";
import type { TrayCommand } from "../shared/tray-menu";
import { type WindowActivationRequest } from "./application/window-activation";
import { getCurrentAppIconPath } from "./windows/window-state";

export type DesktopControlMenu = { shortcut: string; active?: boolean; open(): void };
const menus = new WeakMap<Tray, { update(desktop?: DesktopControlMenu): void; dispose(): void }>();

export interface CreateTrayDependencies {
  /** 托盘窗口类菜单统一走激活请求；是否立即打开由 activation broker 决定。 */
  requestActivation(request: WindowActivationRequest): void;
  /** 桌宠开关保持立即执行：桌宠不接收通用主窗口激活请求。 */
  togglePetWindow(): void;
  watchPet?(update: (visible: boolean) => void): void;
  quit(): void;
}

export function buildTrayMenuTemplate(
  deps: CreateTrayDependencies,
  desktop?: DesktopControlMenu,
): MenuItemConstructorOptions[] {
  return [
    {
      label: "打开聊天窗口",
      click: () => {
        deps.requestActivation({ kind: "chat" });
      },
    },
    ...(desktop
      ? [
          {
            label: desktop.shortcut ? "桌面操控（" + desktop.shortcut + "）" : "桌面操控",
            click: desktop.open,
          },
        ]
      : []),
    {
      label: "打开音乐播放器",
      click: () => {
        deps.requestActivation({ kind: "music" });
      },
    },
    {
      label: "设置",
      click: () => {
        deps.requestActivation({ kind: "settings" });
      },
    },
    {
      label: "显示/隐藏桌宠",
      click: () => {
        deps.togglePetWindow();
      },
    },
    { type: "separator" },
    {
      label: "退出",
      click: () => {
        deps.quit();
      },
    },
  ];
}

// Installed by the Windows controller after the core is ready. The shortcut is
// already registered globally, so the menu must not register another accelerator.
export function setDesktopControlMenu(tray: Tray, desktop?: DesktopControlMenu) {
  if (!tray.isDestroyed()) menus.get(tray)?.update(desktop);
}

export function disposeTrayMenu(tray: Tray) {
  menus.get(tray)?.dispose();
  menus.delete(tray);
}

export function createTray(deps: CreateTrayDependencies, platform = process.platform): Tray {
  const icon = nativeImage.createFromPath(getCurrentAppIconPath());
  const tray = new Tray(icon);
  tray.setToolTip("Cyrene");
  if (platform !== "win32") {
    const update = (desktop?: DesktopControlMenu) =>
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(deps, desktop)));
    menus.set(tray, { update, dispose() {} });
    update();
    return tray;
  }

  let desktop: DesktopControlMenu | undefined;
  let petVisible = false;
  function dispatch(command: TrayCommand) {
    switch (command) {
      case "desktop":
        if (desktop) desktop.open();
        else deps.requestActivation({ kind: "settings", section: "desktopControl" });
        break;
      case "pet":
        deps.togglePetWindow();
        break;
      case "quit":
        deps.quit();
        break;
      case "chat":
      case "music":
      case "settings":
        deps.requestActivation({ kind: command });
        break;
    }
  }
  const menu = new TrayMenuWindow(
    tray,
    () => ({
      version: app.getVersion(),
      shortcut: desktop?.shortcut ?? "",
      active: !!desktop?.active,
      petVisible,
    }),
    dispatch,
  );
  const click = () => {
    menu.hide();
    dispatch("chat");
  };
  const rightClick = () => menu.toggle();
  tray.on("click", click);
  tray.on("right-click", rightClick);
  deps.watchPet?.((visible) => {
    petVisible = visible;
    menu.refresh();
  });
  menus.set(tray, {
    update(entry) {
      desktop = entry;
      menu.refresh();
    },
    dispose() {
      tray.off("click", click);
      tray.off("right-click", rightClick);
      menu.dispose();
    },
  });
  return tray;
}
