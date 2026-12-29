import { FreefallClient, type DesktopClient } from "../freefall/freefall-client";

const recoverable = new Set(["target", "disabled", "stale_element", "moved"]);
export class ViewExpired extends Error {
  constructor(readonly captureLost = false) {
    super(captureLost ? "窗口暂时无法取景" : "窗口或控件已变化，未执行原操作");
  }
}

// The native client terminates on *all* errors, including a normal process
// transition. A new pipe starts read-only, with no handle or approval carried
// over. Never retry a transaction that might already have been delivered.
export class DesktopWorkspace implements DesktopClient {
  private client?: DesktopClient;
  private expired?: Error & { desktopCode?: string };
  private closed = false;
  private committing = false;
  private observing = false;

  constructor(
    private exe: string,
    private readonly allScreens: boolean,
    private signal: AbortSignal,
    private lost: (reason: Error) => void,
    readonly foreground = false,
  ) {
    this.connect();
  }

  private connect() {
    this.signal.throwIfAborted();
    this.expired = undefined;
    const child: DesktopClient = new FreefallClient(this.exe, (reason: Error & { desktopCode?: string }) => {
      if (this.closed || this.client !== child) return;
      const readLost = this.observing && reason.desktopCode === "capture";
      if (this.allScreens && !this.committing && (readLost || recoverable.has(reason.desktopCode ?? ""))) {
        this.expired = reason;
      } else this.lost(reason);
    });
    this.client = child;
  }

  async request<T>(input: object): Promise<T> {
    this.signal.throwIfAborted();
    if (this.closed || !this.client) throw Error("桌面连接已关闭");
    this.committing = "op" in input && ["commit", "start_open", "reveal_new"].includes(String(input.op));
    this.observing = "op" in input && input.op === "observe";
    try {
      if (this.expired) throw this.expired;
      if (this.foreground && "target" in input) {
        const ready = await this.client.request<T & { foreground?: boolean }>({ ...input, foreground: true });
        if (!ready.foreground) throw Error("桌面组件版本过旧，未进入前台模式");
        return ready;
      }
      return await this.client.request<T>(input);
    } catch (error) {
      this.signal.throwIfAborted();
      if (
        this.expired &&
        "op" in input &&
        typeof input.op === "string" &&
        ["observe", "plan", "bind", "overview"].includes(input.op)
      )
        throw new ViewExpired(this.expired.desktopCode === "capture");
      throw error;
    } finally {
      this.committing = false;
      this.observing = false;
    }
  }

  async reset() {
    if (!this.allScreens || this.closed || !this.expired) throw Error("无法重新定位窗口");
    this.client?.close();
    this.connect();
    const { ready } = await this.request<{ ready: boolean }>({ target: "desktop" });
    if (!ready) throw Error("无法重新查看桌面");
  }

  close() {
    this.closed = true;
    this.client?.close();
  }
}
