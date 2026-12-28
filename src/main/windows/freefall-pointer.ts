import { BrowserWindow, screen } from "electron";
import { setTimeout as wait } from "node:timers/promises";

// Untrusted coordinates are never interpolated into the document.
const pointer = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0;overflow:hidden}svg{filter:drop-shadow(0 2px 2px #0006)}</style>
<svg width="40" height="46" viewBox="0 0 40 46">
<path d="M5 4 Q4 2 6 3 L30 21 Q32 23 29 23 L19 23 L25 35 Q26 37 24 38 L21 39 Q19 40 18 38 L12 26 L6 33 Q4 35 4 32 Z"
fill="#151518" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>`;

/** One click-through indicator per run. Never calls a system input API. */
export class FreefallPointer {
  private win?: BrowserWindow;
  private last?: Electron.Point;
  async show(points: number[][], signal: AbortSignal) {
    if (!points.length) return;
    signal.throwIfAborted();
    if (!this.win || this.win.isDestroyed()) {
      const win = (this.win = new BrowserWindow({
        title: "昔涟指针",
        width: 40,
        height: 46,
        show: false,
        transparent: true,
        frame: false,
        resizable: false,
        movable: false,
        hasShadow: false,
        skipTaskbar: true,
        focusable: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      }));
      win.setIgnoreMouseEvents(true);
      win.setAlwaysOnTop(true, "screen-saver");
      win.setContentProtection(true);
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (e) => e.preventDefault());
      await win.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(pointer));
    }
    const win = this.win;
    for (const [x, y] of points) {
      const to = screen.screenToDipPoint({ x, y });
      const from = this.last ?? { x: to.x - 24, y: to.y - 16 };
      for (let i = 1; i <= 10; i++) {
        signal.throwIfAborted();
        const t = 1 - (1 - i / 10) ** 3;
        win.setPosition(
          Math.round(from.x + (to.x - from.x) * t) - 5,
          Math.round(from.y + (to.y - from.y) * t) - 3,
        );
        if (i === 1 && !win.isVisible()) win.showInactive();
        await wait(16, undefined, { signal });
      }
      this.last = to;
    }
    await wait(160, undefined, { signal });
    // Even click-through overlays can interfere with WindowFromPoint.
    win.hide();
  }
  dispose() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = undefined;
  }
}
