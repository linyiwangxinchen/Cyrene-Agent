import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { clientEnv } from "./freefall-runtime";

type Region = [number, number, number, number];
type Screen = { display: number; region: Region; size: [number, number]; jpeg: string };
export type Frame = {
  frame: number;
  jpeg: string;
  size: [number, number];
  elements: unknown[] | null;
  region?: Region;
  display?: number;
  screens?: Screen[];
  authorizationPending?: boolean;
  startVisible?: boolean;
  windows?: {
    id: string;
    name: string;
    title: string;
    display: number;
    at: [number, number];
    covered?: boolean;
  }[];
};
export type Plan = {
  points: number[][];
  confirm: boolean;
  hint: string;
  verb: string;
  check: boolean;
  missingFocus?: boolean;
  focusToken?: string;
  editor?: boolean;
  focusBox?: [number, number, number, number] | null;
  searchBox?: [number, number, number, number] | null;
  unverifiedSearch?: boolean;
  drag?: [number, number, number, number];
};
const problems: Record<string, string> = {
  takeover: "检测到鼠标移动，已停止并交还控制权",
  clipboard_restore: "已发出粘贴，但剪贴板正被占用，还原未完成。请检查输入结果，不要重复提交",
  monitor: "无法启用鼠标接管保护，未开始前台操作",
  focus: "目标窗口未在前台或输入焦点已改变，未继续输入",
  not_delivered: "Windows 未接受本次输入，请检查窗口权限和按键状态",
  target: "目标窗口已关闭、被遮挡或不可用，请保持窗口可见后重试",
  capture: "无法读取屏幕或窗口，请检查屏幕捕获权限和显示器状态",
  moved: "窗口位置已变化，已取消这一步",
  denied: "桌面输入组件禁止这项操作",
  secure_field: "不能操作密码框或受保护的控件",
  secure_desktop: "Windows 正在请求系统授权，或当前桌面已锁定。请本人处理后再继续。",
  off_target_window: "目标位置已被遮挡或属于其他程序，已停止",
  type_not_delivered: "窗口未响应后台输入，请核对输入框内容",
  stale_element: "控件已变化，已停止",
  stop: "桌面操控已停止",
  unsupported: "当前模式不支持这项操作",
  bad_command: "无法识别这一步操作",
  disabled: "目标控件不可用",
};
export interface DesktopClient {
  request<T>(input: object): Promise<T>;
  close(): void;
}
/** Sequential private pipe. No model settings, shell, inherited user keys or network protocol. */
export class FreefallClient implements DesktopClient {
  private child: ChildProcessWithoutNullStreams;
  private pending?: { resolve: (data: unknown) => void; reject: (reason: Error) => void };
  private closed = false;
  private foreground = false;
  constructor(
    exe: string,
    private lost: (reason: Error) => void,
  ) {
    const child = (this.child = spawn(exe, [], {
      windowsHide: true,
      stdio: "pipe",
      shell: false,
      env: clientEnv(),
    }));
    child.stderr.resume();
    const fail = () => this.fail(Error("桌面输入组件已退出，请检查目标程序后重试"));
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("error", fail);
    child.on("close", fail);
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        if (line.length > 26 * 1024 * 1024) return fail();
        const data = JSON.parse(line);
        if (data.error)
          return this.fail(
            Object.assign(Error(problems[data.error] || "程序不支持这一步操作，已停止"), {
              desktopCode: data.error,
            }),
          );
        if (!this.pending) return fail();
        this.pending.resolve(data);
        this.pending = undefined;
      } catch {
        fail();
      }
    });
  }
  private fail(reason: Error) {
    if (this.closed) return;
    this.pending?.reject(reason);
    this.close();
    this.lost(reason);
  }
  async request<T>(input: object): Promise<T> {
    if (this.pending || this.closed) throw Error("桌面连接已失效");
    if ("target" in input) this.foreground = "foreground" in input && input.foreground === true;
    const timer = setTimeout(() => this.fail(Error("目标程序没有响应，已停止")), 15000);
    try {
      return await new Promise<T>((resolve, reject) => {
        this.pending = { resolve: (data) => resolve(data as T), reject };
        this.child.stdin.write(JSON.stringify(input) + "\n");
      });
    } finally {
      clearTimeout(timer);
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.pending?.reject(Error("桌面操控已停止"));
    this.pending = undefined;
    if (this.foreground) {
      // EOF cancels the native driver immediately. Let a pending paste put the
      // original clipboard back before the bounded hard-kill fallback.
      this.child.stdin.end();
      const kill = setTimeout(() => this.child.kill(), 750);
      kill.unref();
      this.child.once("close", () => clearTimeout(kill));
    } else {
      this.child.stdin.destroy();
      this.child.kill();
    }
  }
}
