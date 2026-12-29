import { BrowserWindow, screen } from "electron";
import { setTimeout as wait } from "node:timers/promises";

import { pointerDocument } from "./pointer-art";

const hotspot = 48;

// A short curved reach with zero velocity at both ends. A drag keeps its
// original polyline. These positions are visual only, never input coordinates.
export function reach(from: Electron.Point, to: Electron.Point, dragging = false) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy);
  if (d < 2) return [to];
  const bend = dragging ? 0 : Math.min(42, d * 0.075) * (dx < 0 ? -1 : 1);
  const duration = dragging ? Math.min(200, 40 + d * 0.35) : Math.min(330, 74 + 7 * Math.sqrt(d));
  const ticks = Math.ceil(duration / 16);
  return Array.from({ length: ticks }, (_, i) => {
    if (i + 1 === ticks) return to;
    const t = (i + 1) / ticks;
    const u = t ** 3 * (10 + t * (6 * t - 15));
    const arc = (4 * u * (1 - u) * (1.3 - 0.6 * u) * bend) / d;
    return { x: Math.round(from.x + dx * u + dy * arc), y: Math.round(from.y + dy * u - dx * arc) };
  });
}

/** One click-through indicator per run. Never calls a system input API. */
export class FreefallPointer {
  private win?: BrowserWindow;
  private last?: Electron.Point;
  private flip = "";
  private position(win: BrowserWindow, point: Electron.Point) {
    const { bounds } = screen.getDisplayNearestPoint(point);
    // Offset displays can leave gaps in the virtual desktop. Keep even the
    // middle of a long curve on the nearest visible edge.
    const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width - 1, Math.round(point.x)));
    const y = Math.max(bounds.y, Math.min(bounds.y + bounds.height - 1, Math.round(point.y)));
    const flip =
      (x > bounds.x + bounds.width - 40 ? "x" : "") + (y > bounds.y + bounds.height - 40 ? "y" : "");
    if (flip !== this.flip) {
      this.flip = flip;
      void win.webContents
        .executeJavaScript("document.body.dataset.edge=" + JSON.stringify(flip))
        .catch(() => {});
    }
    win.setPosition(x - hotspot, y - hotspot);
    this.last = { x, y };
  }
  async begin(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.win || this.win.isDestroyed()) {
      this.flip = "";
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
      signal.throwIfAborted();
      if (win.isDestroyed() || win !== this.win) return;
      const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      this.position(win, {
        x: workArea.x + Math.round(workArea.width * 0.63),
        y: workArea.y + Math.round(workArea.height * 0.61),
      });
      win.showInactive();
    }
  }
  async show(points: number[][], signal: AbortSignal) {
    if (!points.length) return;
    await this.begin(signal);
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    // A discarded plan has no click phase. Restart its trail on the next move.
    await win.webContents.executeJavaScript(
      "document.body.className='';void document.body.offsetWidth;document.body.className='moving'",
    );
    for (const [index, [x, y]] of points.entries()) {
      const to = screen.screenToDipPoint({ x, y });
      const path = reach(this.last ?? to, to, index > 0);
      const started = performance.now();
      // Windows timers and a busy compositor can cost more than one frame.
      // Skip expired samples rather than adding their delay to every step.
      for (let i = 0; i < path.length; i++) {
        const point = path[i];
        signal.throwIfAborted();
        if (win.isDestroyed()) return;
        this.position(win, point);
        if (i + 1 === path.length) break;
        const due = started + (i + 1) * 16 - performance.now();
        if (due > 0) await wait(Math.ceil(due), undefined, { signal });
        i = Math.min(path.length - 2, Math.max(i, Math.floor((performance.now() - started) / 16) - 1));
      }
    }
    await wait(30, undefined, { signal });
    if (!win.isDestroyed()) await win.webContents.executeJavaScript("document.body.className=''");
  }
  // Only after a native acknowledgment. A failed animation cannot cause
  // the caller to replay a click or report that it wasn't sent.
  async pulse(signal: AbortSignal) {
    const win = this.win;
    if (!win || win.isDestroyed() || !this.last || signal.aborted) return;
    try {
      await win.webContents.executeJavaScript("document.body.className='clicked'");
    } catch {
      // The overlay may have closed between the click and the animation.
    }
  }
  dispose() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = undefined;
    this.last = undefined;
  }
}
