import { BrowserWindow, screen } from "electron";
import { setTimeout as wait } from "node:timers/promises";

import { pointerDocument } from "./pointer-art";

const hotspot = 48;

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
        width: hotspot * 2,
        height: hotspot * 2,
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
      await win.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(pointerDocument));
    }
    const win = this.win;
    if (win.isDestroyed()) return;
    // A discarded plan has no click phase. Restart its trail on the next move.
    await win.webContents.executeJavaScript(
      "document.body.className='';void document.body.offsetWidth;document.body.className='moving'",
    );
    for (const [x, y] of points) {
      const to = screen.screenToDipPoint({ x, y });
      const from = this.last ?? { x: to.x - 24, y: to.y - 16 };
      const ticks = Math.min(21, Math.max(10, Math.ceil(Math.hypot(from.x - to.x, from.y - to.y) / 72)));
      for (let i = 1; i <= ticks; i++) {
        signal.throwIfAborted();
        const t = 1 - (1 - i / ticks) ** 3;
        win.setPosition(
          Math.round(from.x + (to.x - from.x) * t) - hotspot,
          Math.round(from.y + (to.y - from.y) * t) - hotspot,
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
  // Only after a native acknowledgment. A failed animation cannot cause
  // the caller to replay a click or report that it wasn't sent.
  async pulse(signal: AbortSignal) {
    const win = this.win;
    if (!win || win.isDestroyed() || !this.last || signal.aborted) return;
    try {
      await win.webContents.executeJavaScript("document.body.className='clicked'");
      if (signal.aborted || win.isDestroyed()) return;
      win.showInactive();
      await wait(310, undefined, { signal });
    } catch {
      // The overlay may have closed between the click and the animation.
    } finally {
      if (!win.isDestroyed()) win.hide();
    }
  }
  dispose() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = undefined;
    this.last = undefined;
  }
}
