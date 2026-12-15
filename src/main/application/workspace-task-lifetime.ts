import type { App, BrowserWindow, PowerSaveBlocker } from "electron";

/** Work、Code、Learn 共用一份桌面保活。真正退出应用始终优先。 */
export function createWorkspaceTaskLifetime(
  app: Pick<App, "on" | "removeListener">,
  power: Pick<PowerSaveBlocker, "start" | "stop">,
  getWindow: () => BrowserWindow | null,
): () => () => void {
  let tasks = 0;
  let blocker: number | undefined;
  let watched: BrowserWindow | null = null;
  let quitting = false;

  const hideUntilFinished = (event: { preventDefault(): void }) => {
    if (quitting || !tasks || !watched || watched.isDestroyed()) return;
    event.preventDefault();
    watched.hide();
  };

  const release = () => {
    app.removeListener("before-quit", quit);
    if (watched && !watched.isDestroyed()) watched.removeListener("close", hideUntilFinished);
    watched = null;
    if (blocker === undefined) return;
    const id = blocker;
    blocker = undefined;
    try { power.stop(id); } catch { console.warn("[Workspace] 无法释放防挂起请求"); }
  };
  const quit = () => { quitting = true; release(); };

  return () => {
    if (quitting) return () => {};
    if (++tasks === 1) {
      app.on("before-quit", quit);
      // 屏幕仍可关闭，不修改系统电源设置。
      try { blocker = power.start("prevent-app-suspension"); }
      catch { console.warn("[Workspace] 系统不支持防挂起请求，任务将继续运行"); }
    }
    const win = getWindow();
    if (win && !win.isDestroyed() && watched !== win) {
      if (watched && !watched.isDestroyed()) watched.removeListener("close", hideUntilFinished);
      watched = win;
      win.on("close", hideUntilFinished);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (--tasks === 0) release();
    };
  };
}
