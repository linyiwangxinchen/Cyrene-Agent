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
  searchBox?: [number, number, number, number] | null;
  unverifiedSearch?: boolean;
  drag?: [number, number, number, number];
};
const problems: Record<string, string> = {
  target: "目标窗口已关闭、被遮挡或不可用，请保持窗口可见后重试",
  capture: "无法读取屏幕或窗口，请检查屏幕捕获权限和显示器状态",
  moved: "窗口位置已变化，已取消这一步",
  denied: "后台输入组件禁止这项操作",
  secure_field: "不能操作密码框或受保护的控件",
  secure_desktop: "Windows 正在请求系统授权，或当前桌面已锁定。请本人处理后再继续。",
  off_target_window: "目标位置已被遮挡或属于其他程序，已停止",
  type_not_delivered: "程序没有接受后台输入，已停止",
  stale_element: "控件已变化，已停止",
  stop: "桌面操控已停止",
  unsupported: "后台模式不支持这项操作",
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
    const fail = () => this.fail(Error("后台输入组件已退出，请检查目标程序后重试"));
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
            Object.assign(Error(problems[data.error] || "程序不支持这一步后台操作，已停止"), {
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
    this.child.stdin.destroy();
    this.child.kill();
  }
}
