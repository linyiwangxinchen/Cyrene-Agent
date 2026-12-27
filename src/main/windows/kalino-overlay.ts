import { app, BrowserWindow, screen, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "../../shared/ipc-channels";
import type { KalinoState } from "../../shared/kalino";
import { isDev } from "../env";
import { reactChatWindow } from "./window-state";

function page(folder: string) {
  return isDev
    ? "http://localhost:5173/" + folder + "/"
    : pathToFileURL(join(app.getAppPath(), "dist/renderer", folder, "index.html")).href;
}
export function isControlWindow(sender: Electron.WebContents, win: BrowserWindow | null, folder: string) {
  if (!win || win.isDestroyed() || win.webContents !== sender || sender.isDestroyed()) return false;
  const url = new URL(sender.getURL());
  if (url.searchParams.has("onboarding")) return false;
  url.search = "";
  url.hash = "";
  return url.href === page(folder);
}
export class KalinoOverlay {
  private window: BrowserWindow | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private snap?: ReturnType<typeof setTimeout>;
  private loaded = false;
  private editing = false;
  private disposed = false;
  constructor(private onLost: () => void) {}
  identify(e: IpcMainInvokeEvent) {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame) throw Error("无权使用桌面操控");
    if (isControlWindow(e.sender, this.window, "kalino-overlay")) return "overlay";
    if (isControlWindow(e.sender, reactChatWindow, "react")) return "main";
    throw Error("无权使用桌面操控");
  }
  get visible() {
    return this.window?.isVisible() === true;
  }
  private position(win: BrowserWindow) {
    if (win.isDestroyed()) return;
    const b = win.getBounds(),
      d = screen.getDisplayMatching(b).workArea;
    const edge = (v: number, min: number, max: number) => (v < min + 22 ? min + 8 : v > max - 22 ? max - 8 : v);
    const x = edge(b.x, d.x, d.x + d.width - b.width),
      y = edge(b.y, d.y, d.y + d.height - b.height);
    if (x !== b.x || y !== b.y) win.setPosition(x, y);
  }
  show() {
    if (this.disposed) return;
    clearTimeout(this.timer);
    if (this.window && !this.window.isDestroyed()) {
      this.window.showInactive();
      return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(520, area.width - 16);
    const w = (this.window = new BrowserWindow({
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + 48,
      width,
      height: 82,
      title: "桌面操控",
      transparent: true,
      backgroundColor: "#00000000",
      show: false,
      frame: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hasShadow: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: join(app.getAppPath(), "dist/preload/preload/kalino-overlay.js"),
      },
    }));
    w.setAlwaysOnTop(true, "screen-saver");
    w.setContentProtection(true);
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.once("did-finish-load", () => {
      if (this.window !== w || w.isDestroyed()) return;
      this.loaded = true;
      if (this.editing) this.edit();
    });
    w.webContents.on("render-process-gone", () => {
      if (!w.isDestroyed()) w.destroy();
    });
    w.on("blur", () => this.release());
    w.on("closed", () => {
      this.loaded = false;
      this.editing = false;
      this.window = null;
      if (!this.disposed) this.onLost();
    });
    w.on("moved", () => {
      clearTimeout(this.snap);
      this.snap = setTimeout(() => this.position(w), 160);
    });
    w.showInactive();
    void w.loadURL(page("kalino-overlay")).catch(() => {
      if (!w.isDestroyed()) w.destroy();
    });
  }
  edit() {
    const w = this.window;
    if (!w || w.isDestroyed() || !w.isVisible()) return;
    // A hide, blur or phase change can cancel the request before the first load.
    this.editing = true;
    if (!this.loaded) return;
    w.setFocusable(true);
    w.focus();
  }
  hide() {
    this.release(true);
  }
  private release(hide = false) {
    const w = this.window;
    const editing = this.editing && this.loaded;
    this.editing = false;
    if (!w || w.isDestroyed()) return;
    // Windows 按窗口层级交还键盘焦点。先退出置顶，再以非激活方式恢复，
    // 避免焦点落到其他置顶窗口，或透明页面仍然接收按键。
    const active = editing && w.isFocused();
    if (active) w.setAlwaysOnTop(false);
    if (editing) w.setFocusable(false);
    if (hide || active) w.hide();
    if (active) {
      w.setAlwaysOnTop(true, "screen-saver");
      if (!hide) w.showInactive();
    }
  }
  update(state: KalinoState) {
    if (state.phase !== "text" || state.approval) this.release();
    if (reactChatWindow && isControlWindow(reactChatWindow.webContents, reactChatWindow, "react"))
      reactChatWindow.webContents.send(IPC.KALINO_STATE, state);
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const h = state.approval ? 246 : state.phase === "voice_prompt" ? 148 : 82;
    if (Math.abs(win.getContentBounds().height - h) > 2) {
      // Non-resizable Windows windows otherwise retain the previous minimum.
      win.setResizable(true);
      win.setMinimumSize(0, 0);
      win.setContentSize(win.getContentBounds().width, h);
      win.setResizable(false);
      this.position(win);
    }
    win.webContents.send(IPC.KALINO_STATE, state);
    clearTimeout(this.timer);
    if (state.phase === "stopped") this.timer = setTimeout(() => this.hide(), 3000);
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.snap);
    clearTimeout(this.timer);
    this.window?.destroy();
  }
}
