import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { approvals, running, type KalinoPrefs, type KalinoState } from "../../shared/kalino";
import { buildArgs, type Endpoint, type KalinoRuntimeHost } from "./kalino-runtime";

const safe = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\x00-\x1f\u202a-\u202e]/g, " ")
        .trim()
        .slice(0, 200)
    : "";
const errorLine = (e: unknown) =>
  e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message) ? e.message : "桌面操控未能启动，请检查安装和模型配置";
type Active = {
  process: ChildProcessWithoutNullStreams;
  nonce: string;
  task: string;
  serial: number;
  summary?: string;
  exited: Promise<void>;
  release: () => void;
  done: (result: string) => void;
  clock?: NodeJS.Timeout;
  expiry?: NodeJS.Timeout;
};
export class KalinoService {
  readonly state: KalinoState;
  succeeded = false;
  private generation = 0;
  private active?: Active;
  private installer?: AbortController;
  private closing = false;
  private stopping = Promise.resolve();
  constructor(
    prefs: KalinoPrefs,
    readonly host: KalinoRuntimeHost,
    private readonly model: (session: string | undefined, prefs: KalinoPrefs) => Endpoint | Promise<Endpoint>,
    private readonly update: (s: KalinoState) => void,
    private readonly launch: typeof spawn = spawn,
  ) {
    this.state = {
      prefs,
      phase: "stopped",
      message: "",
      logs: [],
      voice: false,
      runtime: { installed: false, compatible: false, configured: false, bridge: false, voice: false },
    };
  }
  set(patch: Partial<KalinoState>) {
    Object.assign(this.state, patch);
    if (!this.closing) this.update(this.state);
  }
  async detect() {
    this.set({ runtime: await this.host.detect() });
    return this.state.runtime;
  }
  private log = (line: string) => this.set({ logs: [...this.state.logs.slice(-35), line] });
  async install(what: "voice" | "program") {
    if (this.installer || running(this.state.phase) || this.closing) throw Error("请先结束当前操作");
    const controller = (this.installer = new AbortController());
    this.set({ installing: what, logs: [], message: "" });
    try {
      await this.host.install(what, controller.signal, this.log);
      this.log(what === "voice" ? "语音模型已就绪" : "安装完成");
    } catch (e) {
      this.log(controller.signal.aborted ? "已取消" : errorLine(e));
    } finally {
      this.installer = undefined;
      this.set({ installing: undefined });
      await this.detect();
      if (what === "voice" && this.state.phase === "voice_prompt" && this.state.runtime.voice)
        this.set({ phase: "text", message: "模型已就绪，点击麦克风开始" });
    }
  }
  cancelInstall() {
    this.installer?.abort();
  }
  stop(phase: KalinoState["phase"] = "stopped", message = "已停止操控") {
    ++this.generation;
    const a = this.active;
    this.active = undefined;
    if (a) {
      clearTimeout(a.clock);
      clearTimeout(a.expiry);
      // Kill immediately. The host owns a Windows Job with KILL_ON_JOB_CLOSE.
      // Wait for its close before admitting a replacement instruction.
      this.stopping = a.exited;
      a.process.kill("SIGKILL");
      a.process.stdin.destroy();
      a.done(message);
    }
    this.set({ phase, message, approval: undefined, voice: phase === "paused" && this.state.voice });
    return this.stopping;
  }
  dispose() {
    this.closing = true;
    this.cancelInstall();
    return this.stop();
  }
  approve(id: string, allow: boolean) {
    const a = this.active;
    if (!a || !id || this.state.approval?.id !== id || this.state.phase !== "waiting_approval")
      throw Error("这次确认已经失效");
    clearTimeout(a.clock);
    if (!allow) {
      void this.stop("stopped", "已取消这次操作");
      return;
    }
    this.set({ phase: "acting", approval: undefined, message: "正在重新核对目标" });
    a.process.stdin.write("allow:" + a.serial + "\n");
  }
  private receive(a: Active, line: string) {
    if (this.active !== a || !line.startsWith(a.nonce)) return;
    try {
      const { state, label, detail } = JSON.parse(line.slice(a.nonce.length));
      if (state === "Approval") {
        if (this.state.approval || !Number.isSafeInteger(detail?.id) || detail.id <= a.serial) throw Error();
        a.serial = detail.id;
        const kinds = approvals.filter((k) => detail.kinds?.includes(k));
        this.set({
          phase: "waiting_approval",
          message: safe(label) || safe(a.task) || "等待确认",
          approval: {
            id: randomUUID(),
            kinds,
            why: safe(detail.why),
            target: [safe(detail.window), safe(detail.target)].filter(Boolean).join(" · "),
          },
        });
        a.clock = setTimeout(() => {
          if (this.active === a) void this.stop("stopped", "确认超时，已停止");
        }, 85000);
        return;
      }
      if (this.state.approval) return;
      if (state === "Result") {
        const n = Number.isSafeInteger(detail) && detail >= 0 ? detail : 0;
        const reply = safe(label);
        if (/^Action:|<\/?(?:tool_call|function[=>]|parameter=)/i.test(reply)) {
          void this.stop("error", "模型返回了无法执行的指令，请核对屏幕并检查模型接口");
          return;
        }
        a.summary = [n ? "已执行 " + n + " 步" : "没有执行桌面动作", reply].filter(Boolean).join(" · ");
      }
      if (state === "Acting") this.set({ phase: "acting", message: safe(label) || safe(a.task) || "正在操作" });
      if (state === "Done")
        this.set({ message: safe(label) || "操作已完成", phase: this.state.voice ? "listening" : "acting" });
      if (["Listening", "Resumed", "Back online"].includes(state))
        this.set({ phase: this.state.voice ? "listening" : "acting", message: safe(a.task) });
      if (["Paused", "All paused", "Stopped"].includes(state) && this.state.voice)
        this.set({ phase: "paused", message: "已暂停" });
      if (state === "Stuck" || state === "Offline, waiting to reconnect")
        void this.stop("error", safe(label) || "模型暂时不可用，已停止");
    } catch {
      void this.stop("error", "无法核对操作状态，已停止");
    }
  }
  async start(
    task: string,
    voice: boolean,
    signal?: AbortSignal,
    replace = false,
    session?: string,
  ): Promise<string> {
    if (this.closing || this.installer || signal?.aborted) throw Error("当前无法启动桌面操控");
    if (voice && task) throw Error("请单独启动语音对话");
    if (!voice && (typeof task !== "string" || !task.trim() || task.length > 2000 || task.includes("\0")))
      throw Error("请输入 1 到 2000 字的指令");
    if ((this.active || running(this.state.phase)) && !replace) throw Error("已有桌面操作正在进行");
    this.succeeded = false;
    const waiting = this.stop("starting", "正在连接桌面");
    const token = this.generation;
    this.set({ voice, message: voice ? "正在连接麦克风" : safe(task) });
    const cancel = () => {
      if (token === this.generation) void this.stop();
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      await waiting;
      if (this.generation !== token) return "已停止操控";
      const p = this.state.prefs;
      const info = await this.detect();
      if (this.generation !== token) return "已停止操控";
      if (!info.compatible) throw Error("请先在设置中安装兼容的 Kalino");
      if (voice && !info.voice) {
        this.set({ logs: [], phase: "voice_prompt", voice: false, message: "语音需要下载约 1 GB 模型" });
        return this.state.message;
      }
      if (p.source === "local" && !info.configured) throw Error("请先用 Kalino 完成本地模型配置");
      const endpoint = p.source === "local" ? undefined : await this.model(session, p);
      const args = buildArgs(p, voice, endpoint);
      const file = await this.host.prepare(voice);
      if (this.generation !== token) return "已停止操控";
      // No inherited provider keys, proxy credentials, Electron switches or
      // arbitrary working directory. Only the selected key crosses stdin.
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([name]) =>
          /^(SystemRoot|windir|SystemDrive|LOCALAPPDATA|APPDATA|USERPROFILE|TEMP|TMP|XDG_(?:DATA|CONFIG|CACHE)_HOME|HF_HOME|HF_HUB_CACHE|HUGGINGFACE_HUB_CACHE)$/i.test(
            name,
          ),
        ),
      );
      env.PATH = join(process.env.SystemRoot || "C:/Windows", "System32");
      const child = this.launch(file, args, {
        env,
        windowsHide: true,
        shell: false,
        stdio: "pipe",
        cwd: this.host.root,
      });
      return await new Promise<string>((done) => {
        let release!: () => void;
        const exited = new Promise<void>((ok) => {
          release = ok;
        });
        const a: Active = (this.active = {
          process: child,
          nonce: randomUUID(),
          task,
          exited,
          release,
          done,
          serial: 0,
        });
        let buffer = "",
          failure = "";
        const end = (code: number | null) => {
          release();
          if (this.active !== a) return;
          this.active = undefined;
          clearTimeout(a.clock);
          clearTimeout(a.expiry);
          const ok = code === 0 && !this.state.approval && (voice || !!a.summary);
          this.succeeded = ok;
          const message = ok
            ? a.summary || "操控已结束"
            : code === 44
              ? "目标已改变或确认已过期，操作已停止"
              : code === 41
                ? "无法启用进程保护，操作已停止"
                : failure || "操作未完成，请检查模型配置和本机记录";
          this.set({ phase: ok ? "stopped" : "error", message, approval: undefined, voice: false });
          done(message);
        };
        child.once("error", () => end(null));
        child.once("close", end);
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (data: string) => {
          buffer += data;
          const lines = buffer.split("\n");
          buffer = lines.pop()!;
          if (buffer.length > 65536) buffer = "";
          for (const line of lines) {
            this.receive(a, line);
            if (/microphone|麦克风/i.test(line) && /missing|failed|没有|无法|没找到/i.test(line))
              failure = "无法打开麦克风，请检查设备和权限";
          }
        });
        child.stderr.resume();
        child.stdin.on("error", () => {
          if (this.active === a) void this.stop("error", "连接已中断");
        });
        child.stdin.write(JSON.stringify({ nonce: a.nonce, task, key: endpoint?.apiKey || "" }) + "\n");
        if (!voice)
          a.expiry = setTimeout(
            () => {
              if (this.active === a) void this.stop("error", "任务超时，已停止");
            },
            10 * 60 * 1000,
          );
      });
    } catch (e) {
      if (token !== this.generation) return "已停止操控";
      this.set({ phase: "error", message: errorLine(e), voice: false });
      return this.state.message;
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
}
