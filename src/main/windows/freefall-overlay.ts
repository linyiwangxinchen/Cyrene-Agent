import { app, BrowserWindow, screen, type IpcMainInvokeEvent } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { IPC } from "../../shared/ipc-channels";
import type { FreefallState } from "../../shared/freefall";
import { isDev } from "../env";
import { reactChatWindow } from "./window-state";

function page(folder: string) {
  return isDev
    ? "http://localhost:5173/" + folder + "/"
    : pathToFileURL(join(app.getAppPath(), "dist/renderer", folder, "index.html")).href;
}
export function isControlWindow(sender: Electron.WebContents, win: BrowserWindow | null, folder: string) {
  if (!win || win.isDestroyed() || win.webContents !== sender || sender.isDestroyed()) return false;
  const address = sender.getURL();
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  if (url.searchParams.has("onboarding")) return false;
  url.search = "";
  url.hash = "";
  return url.href === page(folder);
}
export class FreefallOverlay {
  private window: BrowserWindow | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  private snap?: ReturnType<typeof setTimeout>;
  private loaded = false;
  private painted = false;
  private startup?: ReturnType<typeof setTimeout>;
  private opaque = false;
  private editing = false;
  private disposed = false;
  private reply?: FreefallState["reply"];
  private above = false;
  private remaining = 0;
  private deadline = 0;
  private hovering = false;
  constructor(private onLost: (problem?: string, retry?: boolean) => void) {}
  ready() {
    this.painted = true;
    clearTimeout(this.startup);
  }
  // A blank transparent window can remain "visible" to Windows forever. Require
  // the capsule to mount, not just the HTML navigation to finish.
  private watch(win: BrowserWindow) {
    if (this.painted) return;
    clearTimeout(this.startup);
    this.startup = setTimeout(() => this.failed(win, "悬浮窗未能显示"), 8000);
  }
  private discard(win: BrowserWindow) {
    clearTimeout(this.timer);
    clearTimeout(this.snap);
    clearTimeout(this.startup);
    this.reply = undefined;
    this.above = this.editing = this.painted = this.loaded = this.hovering = false;
    this.window = null;
    if (!win.isDestroyed()) win.destroy();
  }
  private failed(win: BrowserWindow, reason: string) {
    if (this.disposed || this.window !== win) return;
    const retry = !this.opaque && !win.isDestroyed() && win.isVisible();
    this.discard(win);
    this.onLost(reason, retry);
  }
  useCompatibleWindow() {
    if (this.window) this.discard(this.window);
    this.opaque = true;
  }
  identify(e: IpcMainInvokeEvent) {
    if (!e.senderFrame || e.senderFrame !== e.sender.mainFrame) throw Error("无权使用桌面操控");
    if (isControlWindow(e.sender, this.window, "freefall-overlay")) return "overlay";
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
    const edge = (v: number, min: number, max: number) =>
      v < min + 22 ? min + 8 : v > max - 22 ? max - 8 : v;
    const x = edge(b.x, d.x, d.x + d.width - b.width),
      y = edge(b.y, d.y, d.y + d.height - b.height);
    // DIP round-trips can differ by a pixel at 125% / 150%. Do not enter a
    // moved → snap → moved loop or grow the transparent margin each time.
    if (Math.abs(x - b.x) > 1 || Math.abs(y - b.y) > 1) win.setPosition(x, y);
  }
  show() {
    if (this.disposed) return;
    clearTimeout(this.timer);
    if (this.window && !this.window.isDestroyed()) {
      this.position(this.window);
      this.window.showInactive();
      this.watch(this.window);
      if (this.reply) this.restartCountdown();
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
      transparent: !this.opaque,
      backgroundColor: this.opaque ? "#211d26" : "#00000000",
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
        preload: join(app.getAppPath(), "dist/preload/preload/freefall-overlay.js"),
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
      if (this.reply) this.restartCountdown();
    });
    w.webContents.on("render-process-gone", (_, details) => {
      this.failed(w, details?.reason === "oom" ? "悬浮窗内存不足" : "悬浮窗进程已退出");
    });
    w.on("blur", () => {
      if (this.window === w) this.release();
    });
    w.on("closed", () => {
      if (this.window !== w) return;
      this.discard(w);
      if (!this.disposed) this.onLost();
    });
    w.on("moved", () => {
      clearTimeout(this.snap);
      this.snap = setTimeout(() => this.position(w), 160);
    });
    w.showInactive();
    this.watch(w);
    const url = page("freefall-overlay") + (this.opaque ? "?compat=1" : "");
    void w.loadURL(url).catch(() => this.failed(w, "悬浮页加载失败"));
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
    clearTimeout(this.startup);
    clearTimeout(this.timer);
    this.hovering = false;
    this.release(true);
  }
  private restartCountdown() {
    clearTimeout(this.timer);
    this.remaining = 8000;
    this.hovering = false;
    this.countDown();
  }
  private countDown() {
    if (!this.visible || !this.loaded || !this.reply || this.hovering) return;
    this.deadline = Date.now() + this.remaining;
    this.timer = setTimeout(() => this.hide(), this.remaining);
  }
  hover(inside: boolean) {
    if (!this.visible || !this.reply || this.hovering === inside) return;
    this.hovering = inside;
    if (inside) {
      clearTimeout(this.timer);
      this.remaining = Math.max(0, this.deadline - Date.now());
    } else this.countDown();
  }
  measure(height: number) {
    // The renderer can finish laying out a background reply while hidden.
    // Keep its size ready for a later click on the notification.
    if (!this.reply || !Number.isFinite(height)) return;
    this.resize(Math.min(300, Math.max(160, Math.ceil(height))), this.above);
  }
  private resize(height: number, above: boolean) {
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    const d = screen.getDisplayMatching(b).workArea;
    const h = Math.min(height, d.height - 16);
    const anchor = b.y + (this.above ? b.height - 82 : 0);
    const y = Math.max(d.y + 8, Math.min(d.y + d.height - h - 8, anchor - (above ? h - 82 : 0)));
    this.above = above;
    if (Math.abs(b.height - h) <= 1 && Math.abs(b.y - y) <= 1) return;
    // Change size and origin atomically so the pill stays at its original edge.
    win.setResizable(true);
    try {
      win.setMinimumSize(0, 0);
      win.setBounds({ ...b, y, height: h });
      const excess = win.getBounds().height - h;
      if (excess > 0 && excess <= 2) win.setBounds({ ...b, y, height: h - excess });
    } finally {
      win.setResizable(false);
    }
    this.position(win);
  }
  snapshot(state: FreefallState) {
    return this.above ? { ...state, replyAbove: true } : state;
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
  update(state: FreefallState) {
    if (state.phase !== "text" || state.approval) this.release();
    if (
      reactChatWindow &&
      !reactChatWindow.isDestroyed() &&
      isControlWindow(reactChatWindow.webContents, reactChatWindow, "react")
    )
      reactChatWindow.webContents.send(IPC.FREEFALL_STATE, state);
    const win = this.window;
    if (!win || win.isDestroyed()) return;
    if (state.approval && !this.visible) win.showInactive();
    if (state.reply) {
      if (this.reply !== state.reply) {
        this.reply = state.reply;
        const bounds = win.getBounds();
        const area = screen.getDisplayMatching(bounds).workArea;
        const roomBelow = area.y + area.height - bounds.y - 8;
        this.resize(160, roomBelow < 300 && bounds.y - area.y + 82 > roomBelow);
        this.restartCountdown();
      }
    } else {
      this.reply = undefined;
      clearTimeout(this.timer);
      this.resize(state.approval ? 246 : state.phase === "choosing" ? 174 : 82, false);
      if (state.phase === "stopped") this.timer = setTimeout(() => this.hide(), 3000);
    }
    win.webContents.send(IPC.FREEFALL_STATE, this.snapshot(state));
  }
  dispose() {
    this.disposed = true;
    clearTimeout(this.startup);
    clearTimeout(this.snap);
    clearTimeout(this.timer);
    this.window?.destroy();
  }
}
