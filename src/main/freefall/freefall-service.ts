import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  approvals,
  type FreefallState,
  type FreefallPrefs,
  type FreefallDesktopReply,
  type TargetApp,
} from "../../shared/freefall";
import { FreefallPointer } from "../windows/freefall-pointer";
import { strokeChanged } from "./paint";
import { colorSession, paintSession, type Sketch } from "./pencil-session";
import { validateEndpoint, type Endpoint, type FreefallRuntimeHost } from "./freefall-runtime";
import { FreefallClient, type DesktopClient, type Frame, type Plan } from "./freefall-client";
import { nextStep, type Decision, type Context } from "./freefall-model";
import { resolveDesktopApp } from "./freefall-apps";

type Step = Extract<Decision, { line: string }>;
const overview: TargetApp = { id: "desktop", name: "所有屏幕", title: "" };
type Approval = NonNullable<FreefallState["approval"]>;
type Run = {
  abort: AbortController;
  pointer: FreefallPointer;
  client?: DesktopClient;
  answer?: (ok: boolean) => void;
  steps: string[];
  target: TargetApp;
  failure?: Error;
};
const verbs: Record<string, string> = {
  el_type: "填写控件",
  el_press: "操作控件",
  type: "输入文字",
  press: "按键",
  move: "移动指针",
  scroll: "滚动",
  click: "单击",
  double: "双击",
  drag: "拖动",
};
const risks = {
  send: /发送|提交|发布|转发|分享|上传|发出|发给|send|submit|publish|share|post\b|upload/i,
  delete: /删除|丢弃|清空|移除|移入回收站|抹掉|覆盖|delete|backspace|remove|erase|discard|overwrite/i,
  pay: /付款|支付|购买|转账|下单|订购|结账|充值|pay|purchase|buy|transfer|checkout/i,
};
export function confirmation(
  prefs: FreefallPrefs,
  task: string,
  target: TargetApp,
  step: Step,
  plan: Plan,
): Approval | undefined {
  const evidence = [task, step.label, step.line, plan.hint].join(" ");
  const kinds = approvals.filter((k) => prefs[k] && (step.risk === k || risks[k].test(evidence)));
  const paint = /^(mspaint|paint)\.exe$/i.test(target.name);
  const passive = plan.verb === "move" || plan.verb === "scroll";
  const namedException =
    plan.verb === "el_press" &&
    approvals.some((k) => !prefs[k] && step.risk === k && risks[k].test(plan.hint));
  // Unlabelled coordinates and arbitrary controls cannot be classified by the model alone.
  const known =
    passive ||
    (paint && plan.verb === "drag" && !!plan.drag) ||
    (plan.verb === "el_press" &&
      /^(?:\d|[+−×÷%=]|加|减|乘|除|等于|下一页|上一页|放大|缩小|铅笔|画笔|刷子|pencil|brush|zoom in|zoom out|next page|previous page)$/i.test(
        plan.hint.trim(),
      )) ||
    (plan.verb === "el_type" && /^(?:name|名称|搜索|search)$/i.test(plan.hint.trim())) ||
    (plan.verb === "press" && /^press (?:tab|left|right|up|down)$/i.test(step.line));
  if (
    !plan.confirm &&
    step.risk !== "other" &&
    (passive || !kinds.length) &&
    (known || namedException || plan.check === false)
  )
    return;
  return {
    id: randomUUID(),
    kinds,
    why: step.label + " · " + step.line,
    target: [target.name, plan.hint].filter(Boolean).join(" · "),
  };
}
function signature(f: Frame) {
  return createHash("sha256")
    .update(f.frame ? f.jpeg : JSON.stringify(f.screens))
    .update(JSON.stringify([f.size, f.elements, f.display, f.region]))
    .digest("hex");
}
function describe(err: unknown) {
  return err instanceof Error && /[\u4e00-\u9fa5]/.test(err.message)
    ? err.message.slice(0, 1200)
    : "桌面操作被中断，请核对目标程序";
}
export class FreefallService {
  readonly state: FreefallState;
  private readonly drawings = new WeakMap<FreefallDesktopReply, Buffer>();
  currentDrawing() {
    return this.state.reply && this.drawings.get(this.state.reply);
  }
  private active?: Run;
  succeeded = false;
  constructor(
    prefs: FreefallPrefs,
    private host: FreefallRuntimeHost,
    private model: (session: string | undefined, prefs: FreefallPrefs) => Promise<Endpoint>,
    private notify: (state: FreefallState) => void,
  ) {
    this.state = { prefs, runtime: { installed: false, compatible: false }, phase: "stopped", message: "" };
  }
  set(patch: Partial<FreefallState>) {
    Object.assign(this.state, patch);
    this.notify(this.state);
  }
  async detect() {
    this.set({ runtime: await this.host.detect() });
  }
  approve(id: string, allow: boolean) {
    if (!this.active?.answer || this.state.approval?.id !== id) throw Error("此项确认已失效");
    this.active.answer(allow);
  }
  private async ask(run: Run, approval: Approval) {
    const { signal } = run.abort;
    signal.throwIfAborted();
    const ok = await new Promise<boolean>((resolve) => {
      const cancel = () => answer(false);
      const timer = setTimeout(cancel, 60000);
      const answer = (run.answer = (yes: boolean) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        run.answer = undefined;
        resolve(yes);
      });
      signal.addEventListener("abort", cancel, { once: true });
      this.set({ phase: "waiting_approval", approval, message: "请核对目标和本次操作" });
    });
    signal.throwIfAborted();
    if (!ok) throw Error("操作未获允许或确认已超时，已停止");
    this.set({ phase: "acting", approval: undefined, message: "正在核对操作位置" });
  }
  private release(run: Run) {
    if (this.active === run) this.active = undefined;
    run.abort.abort();
    run.client?.close();
    run.pointer.dispose();
  }
  stop(phase: "stopped" | "paused" | "text" = "stopped", message = "已停止") {
    const run = this.active;
    if (run) {
      this.release(run);
      void this.host.record(run.target.name, "已停止", run.steps).catch(() => {});
    }
    this.set({
      phase,
      message,
      ...(run?.target.id === "pencil" ? { target: undefined } : {}),
      approval: undefined,
      reply:
        run && phase === "stopped" ? { kind: "stopped", text: message, steps: run.steps.length } : undefined,
    });
  }
  dispose() {
    if (this.active) this.release(this.active);
  }
  async start(task: string, signal?: AbortSignal, session?: string, previous?: string, sketch?: Sketch) {
    if (this.active) throw Error("已有桌面操作正在进行");
    const { prefs } = this.state;
    const target = this.state.target ?? overview;
    const run: Run = { abort: new AbortController(), target, pointer: new FreefallPointer(), steps: [] };
    const stop = () => {
      if (this.active === run) this.stop();
    };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    this.succeeded = false;
    this.active = run;
    const timer = setTimeout(() => {
      run.failure = Error("已到十分钟上限，已停止");
      run.abort.abort();
    }, 600000);
    this.set({ phase: "starting", message: "连接 " + target.name, reply: undefined, approval: undefined });
    let reply: FreefallDesktopReply;
    let owned = false;
    try {
      const endpoint = validateEndpoint(await this.model(session, prefs));
      if (sketch?.color) {
        if (!sketch.reference) throw Error("彩铅绘制需要参考图");
        const helper = await this.host.prepareColor();
        run.abort.signal.throwIfAborted();
        const result = await colorSession(
          { ...sketch.color, helper },
          task,
          endpoint,
          run.abort.signal,
          sketch.reference,
          (message, step) => {
            run.abort.signal.throwIfAborted();
            if (step) run.steps.push(step);
            this.set({ phase: "acting", message });
          },
        );
        reply = { kind: "done", text: result };
      } else if (sketch) {
        const painter = await this.host.preparePencil();
        run.abort.signal.throwIfAborted();
        const job = await paintSession(
          painter,
          task,
          endpoint,
          run.abort.signal,
          sketch.reference,
          (message, step) => {
            run.abort.signal.throwIfAborted();
            if (step) run.steps.push(step);
            this.set({ phase: "acting", message });
          },
        );
        run.abort.signal.throwIfAborted();
        reply = {
          kind: "done",
          drawing: true,
          text: "独立画图已画 " + job.count + " 笔。" + job.text + "\n可在画图窗口继续编辑或另存为。",
        };
        this.drawings.set(reply, job.pixels);
      } else {
        const exe = await this.host.prepare();
        run.abort.signal.throwIfAborted();
        run.client = new FreefallClient(exe, (error) => {
          run.failure = error;
          run.abort.abort();
        });
        const ready = await run.client.request<{ ready: boolean }>({ target: target.id });
        if (!ready.ready) throw Error("无法连接目标程序");
        const result = await this.loop(run, run.client, endpoint, {
          task,
          app: target.name,
          language: prefs.language,
          previous,
          history: [],
        });
        run.abort.signal.throwIfAborted();
        reply = { kind: "done", text: result };
      }
    } catch (e) {
      reply = { kind: "error", text: describe(run.failure ?? e) };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      owned = this.active === run;
      if (owned) this.release(run);
    }
    // A cancelled/modified task must never overwrite a new editor or new run.
    if (!owned) return "已停止";
    this.succeeded = reply.kind === "done";
    reply.steps = run.steps.length;
    reply.summary = run.steps.slice(-3).join("、");
    const phase = this.succeeded ? "stopped" : "error";
    this.set({
      reply,
      phase,
      message: reply.text,
      approval: undefined,
      ...(sketch ? { target: undefined } : {}),
      ...(run.failure ? { target: undefined } : {}),
    });
    void this.host.record(target.name, this.succeeded ? "已完成" : "未完成", run.steps).catch(() => {});
    return reply.text;
  }
  private async loop(run: Run, client: DesktopClient, endpoint: Endpoint, ctx: Context) {
    const { signal } = run.abort;
    const observe = async () => {
      signal.throwIfAborted();
      const frame = await client.request<Frame>({ op: "observe" });
      signal.throwIfAborted();
      if (run.target.id === "desktop") {
        const first = frame.screens?.[0];
        if (frame.frame !== 0 || !first?.jpeg) throw Error("未能读取屏幕");
        frame.jpeg = first.jpeg;
        frame.size = first.size;
      } else if (!frame.jpeg || !frame.frame) throw Error("未能读取目标窗口");
      return frame;
    };
    let last = "",
      lastLine = "",
      unchanged = 0,
      waits = 0,
      switches = 0;
    const seen = new Set<string>();
    const launched = new Set<string>();
    for (let round = 0; round < 96; round++) {
      signal.throwIfAborted();
      this.set({
        phase: "acting",
        message: ctx.review
          ? "正在核对完成情况"
          : "正在查看 " + ctx.app + " · 已执行 " + run.steps.length + " 步",
      });
      let frame = await observe();
      const view = signature(frame);
      if (view === last && !ctx.review) {
        if (++unchanged >= 3) throw Error("窗口连续没有变化，程序可能不支持后台操作");
        ctx.history.push("窗口没有变化，请核对上一步是否生效");
      } else if (view !== last) unchanged = 0;
      const step = await nextStep(endpoint, frame, ctx, signal);
      signal.throwIfAborted();
      if ("blocked" in step) throw Error("未完成 · " + step.blocked);
      if ("done" in step) {
        if (ctx.review) return step.done;
        ctx.review = step.done;
        await wait(350, undefined, { signal });
        continue;
      }
      ctx.review = undefined;
      if ("wait" in step) {
        if (++waits > 4) throw Error("程序长时间没有响应，已停止");
        await wait(850, undefined, { signal });
        continue;
      }
      waits = 0;
      if ("launch" in step) {
        if (run.steps.length >= 80 || launched.size >= 4) throw Error("已到本次打开应用的上限");
        const app = await resolveDesktopApp(step.launch, signal);
        signal.throwIfAborted();
        const key = app.target.toLowerCase();
        if (launched.has(key)) throw Error("已请求打开这个应用，不重复启动");
        launched.add(key);
        const matches = (f: Frame) => f.windows?.some((w) => app.processes.includes(w.name.toLowerCase()));
        if (matches(frame)) {
          ctx.history.push(app.label + " 已有可见窗口，请在 windows 中定位，不要重复打开");
          continue;
        }
        await this.ask(run, {
          id: randomUUID(),
          kinds: [],
          target: "打开 " + app.label + " · " + app.target,
          why: "应用可能切到前台。打开后会继续查看所有屏幕并执行当前任务。",
        });
        // Discard the previous window's input capability before the new app can take focus.
        const reset = await client.request<{ ready: boolean }>({ op: "overview" });
        signal.throwIfAborted();
        if (!reset.ready) throw Error("无法切回桌面，已取消启动");
        run.target = overview;
        ctx.app = overview.name;
        this.set({ phase: "acting", message: "正在打开 " + app.label });
        await app.open();
        signal.throwIfAborted();
        run.steps.push("打开应用");
        const until = Date.now() + 12000;
        do {
          await wait(450, undefined, { signal });
          frame = await observe();
          if (matches(frame)) break;
        } while (Date.now() < until);
        if (!matches(frame)) throw Error("已请求启动，但没有找到可操作的窗口，请检查应用是否打开");
        ctx.history.push("已看到 " + app.label + " 的窗口，请继续原任务");
        last = lastLine = "";
        unchanged = 0;
        continue;
      }
      if ("window" in step) {
        const target = frame.windows?.[step.window - 1];
        if (!target || !frame.screens?.some((s) => s.display === target.display))
          throw Error("目标窗口不在当前屏幕画面中，已停止");
        if (++switches > 16 || (run.target.id === target.id && frame.display === target.display))
          throw Error("重复切换窗口，已停止");
        const { ready } = await client.request<{ ready: boolean }>({
          op: "bind",
          id: target.id,
          display: target.display,
        });
        signal.throwIfAborted();
        if (!ready) throw Error("无法连接目标窗口");
        run.target = target;
        ctx.app = target.name;
        ctx.history.push("定位到屏幕 " + target.display + " 上的 " + target.name);
        last = lastLine = "";
        unchanged = 0;
        continue;
      }
      if (run.target.id === "desktop") throw Error("未定位到可操作的窗口，已停止");
      if (run.steps.length >= 80) throw Error("已到 80 步上限，未确认完成");
      const key = view + " " + step.line;
      if (seen.has(key) || (step.line === lastLine && view === last))
        throw Error("同一操作没有产生可见变化，已停止重复执行");
      seen.add(key);
      const plan = (f: Frame) => client.request<Plan>({ op: "plan", frame: f.frame, line: step.line });
      const planned = await plan(frame);
      signal.throwIfAborted();
      const approval = confirmation(this.state.prefs, ctx.task, run.target, step, planned);
      if (approval) {
        await this.ask(run, approval);
        const elements = JSON.stringify(frame.elements);
        frame = await observe();
        // A blinking caret can change the JPEG while all controls are identical.
        // Only wait for an exact match, never weaken the approved target check.
        for (
          let retry = 0;
          retry < 4 && signature(frame) !== view && JSON.stringify(frame.elements) === elements;
          retry++
        ) {
          await wait(185, undefined, { signal });
          frame = await observe();
        }
        if (signature(frame) !== view || JSON.stringify(await plan(frame)) !== JSON.stringify(planned))
          throw Error("确认期间目标内容已变化，未执行这一步");
      }
      signal.throwIfAborted();
      this.set({ phase: "acting", message: "第 " + (run.steps.length + 1) + " 步 · " + step.label });
      await run.pointer.show(planned.points, signal);
      signal.throwIfAborted();
      const result = await client.request<{ ok: boolean }>({
        op: "commit",
        frame: frame.frame,
        approved: !!approval,
      });
      if (!result.ok) throw Error("程序没有接受这一步操作");
      if (planned.drag && /^(mspaint|paint)\.exe$/i.test(run.target.name)) {
        // A successful PostMessage only means Windows accepted a message.
        // WinUI canvases may ignore it entirely, even after a tool was selected.
        let drawn = false;
        for (const ms of [300, 550]) {
          await wait(ms, undefined, { signal });
          if (strokeChanged(frame, await observe(), planned.drag)) {
            drawn = true;
            break;
          }
        }
        if (!drawn)
          throw Error("系统画图没有出现可确认的笔迹。可在「绘图」中改用「独立画图」，不会操作系统鼠标。");
      }
      run.steps.push(verbs[planned.verb] ?? "操作");
      ctx.history.push(step.label + " · " + step.line.slice(0, 200));
      last = view;
      lastLine = step.line;
      await wait(330, undefined, { signal });
    }
    throw Error("已到本次任务上限，未确认完成");
  }
}
