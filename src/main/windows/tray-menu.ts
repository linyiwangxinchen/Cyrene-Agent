import { app, BrowserWindow, screen, type Rectangle, type Tray } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { trayCommands, type TrayCommand, type TraySnapshot } from "../../shared/tray-menu";
import { isDev } from "../env";

export function trayMenuBounds(icon: Rectangle, area: Rectangle): Rectangle {
  const width = Math.min(268, area.width);
  const height = Math.min(338, area.height);
  const cx = icon.x + icon.width / 2,
    cy = icon.y + icon.height / 2;
  const right = area.x + area.width,
    bottom = area.y + area.height;
  const side = cx < area.x || cx >= right;
  const x = side ? (cx < area.x ? icon.x + icon.width : icon.x - width) : cx - width / 2;
  const y = side ? cy - height / 2 : cy < area.y + area.height / 2 ? icon.y + icon.height : icon.y - height;
  return {
    x: Math.round(Math.min(Math.max(x, area.x), right - width)),
    y: Math.round(Math.min(Math.max(y, area.y), bottom - height)),
    width,
    height,
  };
}

export class TrayMenuWindow {
  private win?: BrowserWindow;
  private requested = false;
  private ready = false;
  private blurredAt = -Infinity;
  private closingFocus = false;

  constructor(
    private readonly tray: Tray,
    private readonly snapshot: () => TraySnapshot,
    private readonly action: (value: TrayCommand) => void,
  ) {}

  hide() {
    this.requested = false;
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      // A native blur for hide() may arrive after the next right-click.
      this.closingFocus = this.win.isFocused();
      this.win.hide();
    }
  }

  toggle() {
    // Windows can blur the popup on mouse-down before it reports the tray click.
    if (this.requested || Date.now() - this.blurredAt < 350) {
      this.blurredAt = -Infinity;
      this.hide();
      return;
    }
    this.requested = true;
    if (!this.win || this.win.isDestroyed()) this.create();
    if (this.ready) this.present();
  }

  refresh() {
    if (this.requested && this.ready && this.win && !this.win.isDestroyed())
      this.win.webContents.send("tray-menu:state", this.snapshot());
  }

  private present() {
    const w = this.win;
    if (!w || w.isDestroyed() || this.tray.isDestroyed() || !this.requested) return;
    const raw = this.tray.getBounds();
    const icon = raw.width && raw.height ? raw : { ...screen.getCursorScreenPoint(), width: 1, height: 1 };
    const { workArea, scaleFactor } = screen.getDisplayMatching(icon);
    // Windows rounds both the origin and size when converting back to DIPs.
    const inset = scaleFactor && !Number.isInteger(scaleFactor) ? 3 : 0;
    w.setBounds(
      trayMenuBounds(icon, {
        x: workArea.x + inset,
        y: workArea.y + inset,
        width: workArea.width - 2 * inset,
        height: workArea.height - 2 * inset,
      }),
    );
    this.refresh();
    w.show();
    w.focus();
  }

  private create() {
    const url = isDev
      ? "http://localhost:5173/tray-menu/"
      : pathToFileURL(join(app.getAppPath(), "dist/renderer/tray-menu/index.html")).href;
    const w = new BrowserWindow({
      width: 268,
      height: 338,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      autoHideMenuBar: true,
      webPreferences: {
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true,
        preload: join(app.getAppPath(), "dist/preload/preload/tray-menu.js"),
      },
    });
    this.win = w;
    this.ready = false;
    this.closingFocus = false;
    const view = w.webContents;
    view.setWindowOpenHandler(() => ({ action: "deny" }));
    view.on("will-navigate", (event) => event.preventDefault());
    view.on("will-attach-webview", (event) => event.preventDefault());
    const trusted = (event: Electron.IpcMainEvent) =>
      this.win === w &&
      !w.isDestroyed() &&
      event.sender === view &&
      event.senderFrame === view.mainFrame &&
      view.getURL() === url;
    view.ipc.on("tray-menu:ready", (event) => {
      if (!trusted(event) || this.ready) return;
      this.ready = true;
      this.present();
    });
    view.ipc.on("tray-menu:command", (event, command: TrayCommand) => {
      if (!trusted(event) || !this.requested || !w.isVisible() || !trayCommands.includes(command)) return;
      this.hide();
      if (command !== "dismiss") this.action(command);
    });
    view.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        event.preventDefault();
        this.hide();
      }
    });
    w.on("focus", () => {
      if (this.win === w) this.closingFocus = false;
    });
    w.on("blur", () => {
      if (this.win === w && this.closingFocus) {
        this.closingFocus = false;
        return;
      }
      if (!this.requested || this.win !== w) return;
      const p = screen.getCursorScreenPoint(),
        b = this.tray.getBounds();
      if (p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height)
        this.blurredAt = Date.now();
      this.hide();
    });
    w.on("closed", () => {
      if (this.win === w) {
        this.win = undefined;
        this.ready = this.requested = false;
      }
    });
    const failed = () => {
      if (this.win !== w) return;
      this.dispose();
      console.error("[Tray] 托盘菜单加载失败");
    };
    view.once("render-process-gone", failed);
    void w.loadURL(url).catch(failed);
  }

  dispose() {
    const w = this.win;
    this.win = undefined;
    this.requested = this.ready = false;
    if (w && !w.isDestroyed()) w.destroy();
  }
}
