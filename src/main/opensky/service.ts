import { randomUUID, createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { shell } from "electron";
import {
  approvals,
  type FreefallState,
  type FreefallPrefs,
  type FreefallDesktopReply,
  type TargetApp,
} from "../../shared/freefall";
import { FreefallPointer } from "../windows/freefall-pointer";
import { strokeChanged } from "../freefall/paint";
import { colorSession, paintSession, type Sketch } from "../freefall/pencil-session";
import type { PaperTarget } from "../freefall/pencil-surface";
import { validateEndpoint, type Endpoint, type FreefallRuntimeHost } from "../freefall/freefall-runtime";
import type { Frame, Plan } from "../freefall/freefall-client";
import { DesktopWorkspace, ViewExpired } from "./workspace";
import { TaskProgress } from "./progress";
import { sameTarget } from "./action-view";
import { browserQuery, searchTerm, searchStillVisible, type QueryEvidence } from "./search-input";
import { reviewLaunch, reviewClick, reviewableClick } from "./task-review";
import { nextStep, planTask, type Decision, type Context } from "./model";
import { resolveDesktopApp } from "../freefall/freefall-apps";
import { ExpiredReference, InvalidAction, inputEffect, nearRepeat } from "./agent";
import {
  drawingTopic,
  generationPlan,
  groundedTopic,
  needsReference,
  newDrawing,
  wantsPaint,
  type Research,
  type ResearchResult,
} from "./desktop-research";

type Step = Extract<Decision, { line: string }>;
const overview: TargetApp = { id: "desktop", name: "所有屏幕", title: "" };
type Approval = NonNullable<FreefallState["approval"]>;
type Run = {
  abort: AbortController;
  pointer: FreefallPointer;
  client?: DesktopWorkspace;
  answer?: (ok: boolean) => void;
  steps: string[];
  target: TargetApp;
  failure?: Error;
  paper?: "background" | "fallback" | "native";
  nativeOpened?: boolean;
  color?: boolean;
  generation?: ReturnType<typeof generationPlan>;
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
  const paint = /^(mspaint|paint)\.exe$/i.test(target.name);
  const passive = plan.verb === "move" || plan.verb === "scroll";
  const hint = plan.hint.trim();
  const navigation =
    plan.verb === "el_press" &&
    /^(?:下一页|上一页|放大|缩小|预览|查找|搜索|展开|折叠|工作区|目录|文件树|文件资源管理器|大纲|切换视图|画笔|铅笔|刷子|pencil|brush|zoom in|zoom out|next page|previous page|preview|find|search|expand|collapse|workspace|outline|explorer)$/i.test(
      hint,
    );
  const arrows = plan.verb === "press" && /^press (?:tab|left|right|up|down)$/i.test(step.line);
  const drawing = paint && plan.verb === "drag" && !!plan.drag;
  // "查找文件后发送" does not turn every navigation step into a send.
  // For an unclassified target keep the entire request as risk evidence.
  const evidence = [
    navigation || arrows || drawing || passive ? "" : task,
    step.label,
    step.line,
    plan.hint,
  ].join(" ");
  const effect = inputEffect(step, plan, target.name);
  const kinds = approvals.filter(
    (k) => prefs[k] && (step.risk === k || effect === k || risks[k].test(evidence)),
  );
  const namedException =
    plan.verb === "el_press" &&
    approvals.some((k) => !prefs[k] && step.risk === k && risks[k].test(plan.hint));
  // Unlabelled coordinates and arbitrary controls cannot be classified by the model alone.
  const known =
    passive ||
    arrows ||
    drawing ||
    navigation ||
    (plan.verb === "el_press" && /^(?:\d|[+−×÷%=]|加|减|乘|除|等于)$/i.test(hint)) ||
    (plan.verb === "el_type" && /^(?:name|名称|搜索|查找|search|find)$/i.test(hint));
  if (
    !plan.confirm &&
    step.risk !== "other" &&
    !["move", "agree", "run", "record", "unknown"].includes(effect ?? "") &&
    !kinds.length &&
    (known ||
      namedException ||
      (plan.check === false && !["click", "double", "el_press"].includes(plan.verb)))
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
// Only route self-contained, new drawings through a private document.
// A generated Work/Code subtask cannot grant itself foreground access.
function paperMode(task: string, original: string, allowFallback: boolean): Run["paper"] {
  if (
    !newDrawing(task) ||
    !wantsPaint(task) ||
    /当前画|已有|现有|剪贴板|发送|上传|保存到|另存为|发给|打开文件|照片|截图|桌面上|再打开|然后打开|then open/i.test(
      task,
    )
  )
    return;
  const privateOnly =
    /仅后台|只(?:能|在|用)?后台|后台(?:完成|执行|运行|绘制)|独立画图|(?:不|别|勿|禁止|无需|避免|不要|不用).{0,10}(?:抢|打断|干扰|影响|鼠标|键盘|前台|切换|保存|落盘|系统画图|原生画图)|background only|without (?:focus|taking|stealing|saving)|do not (?:focus|save|switch)/i;
  if (privateOnly.test(original) || privateOnly.test(task) || !newDrawing(original)) return "background";
  if (
    /(?:原生|系统|微软|windows|win(?:10|11)?|自带)(?:系统|自带|原生|的|\s)*画图|\b(?:mspaint|ms paint|microsoft paint)\b/i.test(
      original,
    )
  )
    return "native";
  return allowFallback || /(?:可以|允许|必要时|需要时).{0,12}(?:抢占|前台|占用鼠标|切换窗口)/.test(original)
    ? "fallback"
    : "background";
}
export class OpenSkyService {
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
  async start(
    task: string,
    signal?: AbortSignal,
    session?: string,
    previous?: string,
    sketch?: Sketch,
    research?: Research,
    original = task,
  ) {
    if (this.active) throw Error("已有桌面操作正在进行");
    const { prefs } = this.state;
    const target = this.state.target ?? overview;
    const color =
      /彩铅|彩色铅笔|colou?red pencils?/i.test(original) &&
      !/(?:不要|不用|别用|拒绝|禁止).{0,4}彩铅/.test(original);
    const mode =
      !sketch && target.id === "desktop" ? paperMode(task, original, prefs.allowPaintFocus) : undefined;
    const paper = color && mode === "fallback" ? "native" : mode;
    const run: Run = {
      abort: new AbortController(),
      target,
      pointer: new FreefallPointer(),
      steps: [],
      paper,
      color: !!paper && color,
      generation: paper ? generationPlan(original, prefs.generateReference) : undefined,
    };
    const stop = () => {
      if (this.active === run) this.stop();
    };
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    this.succeeded = false;
    this.active = run;
    // A single remote generation can take eight minutes. Reserve time for the four
    // verified passes only on this fixed path, without extending general desktop tasks.
    const longDrawing = run.paper === "native" && run.color && !!run.generation;
    const timer = setTimeout(
      () => {
        run.failure = Error(longDrawing ? "彩铅绘制已到十五分钟上限，已停止" : "已到十分钟上限，已停止");
        run.abort.abort();
      },
      longDrawing ? 900000 : 600000,
    );
    this.set({
      phase: "starting",
      message: paper ? "准备新画稿" : "连接 " + target.name,
      reply: undefined,
      approval: undefined,
    });
    let reply: FreefallDesktopReply;
    let owned = false;
    try {
      const endpoint = validateEndpoint(await this.model(session, prefs));
      run.abort.signal.throwIfAborted();
      endpoint.onVisionWait = (message) => {
        if (this.active === run && !run.abort.signal.aborted) this.set({ message });
      };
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
        reply = await this.draw(
          run,
          endpoint,
          task,
          { images: sketch.reference ? [sketch.reference] : [], notes: [] },
          sketch.reference ? 1 : 0,
        );
      } else if (paper) {
        // Both drawing paths read only the owned document, never the desktop.
        if (run.color && paper !== "native")
          throw Error("彩铅需要前台画图，请在指令中明确使用 Windows 原生画图。");
        reply = await this.loop(
          run,
          undefined,
          endpoint,
          {
            task,
            app: paper === "native" ? "系统画图" : "独立画图",
            language: prefs.language,
            previous,
            history: [],
          },
          research,
        );
      } else {
        const exe = await this.host.prepare();
        run.abort.signal.throwIfAborted();
        run.client = new DesktopWorkspace(exe, target.id === "desktop", run.abort.signal, (error) => {
          run.failure = error;
          run.abort.abort();
        });
        const ready = await run.client.request<{ ready: boolean }>({ target: target.id });
        if (!ready.ready) throw Error("无法连接目标程序");
        reply = await this.loop(
          run,
          run.client,
          endpoint,
          {
            task,
            app: target.name,
            language: prefs.language,
            previous,
            history: [],
          },
          research,
          original,
        );
        run.abort.signal.throwIfAborted();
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
    void this.host
      .record(
        run.nativeOpened ? "系统画图" : paper ? "独立画图" : target.name,
        this.succeeded ? "已完成" : "未完成",
        run.steps,
      )
      .catch(() => {});
    return reply.text;
  }
  private async beforeNative(run: Run) {
    const signal = run.abort.signal;
    signal.throwIfAborted();
    this.set({ phase: "acting", message: "即将切到系统画图 · 按 Ctrl+Shift+F12 停止" });
    await wait(1800, undefined, { signal });
    signal.throwIfAborted();
    run.nativeOpened = true;
    run.steps.push("切到系统画图");
    this.set({ phase: "acting", message: "请保持系统画图在前台 · 切换窗口会停止" });
  }
  private async draw(
    run: Run,
    endpoint: Endpoint,
    task: string,
    material: ResearchResult,
    index: number,
    automatic = false,
  ): Promise<FreefallDesktopReply> {
    const { signal } = run.abort;
    signal.throwIfAborted();
    const reference = index > 0 ? material.images[index - 1] : undefined;
    if (index && !reference) throw Error("所选参考图不在本次检索结果中");
    const progress = (message: string, step?: string) => {
      signal.throwIfAborted();
      if (step) run.steps.push(step);
      this.set({ phase: "acting", message });
    };
    if (run.color) {
      if (!reference) throw Error("没有可核对的彩铅参考图，请检查资料来源或启用通用图像生成。");
      if (!this.host.nativePaper || run.paper !== "native") throw Error("请指定 Windows 原生画图来绘制彩铅");
      const helper = await this.host.prepareColor();
      signal.throwIfAborted();
      const result = await colorSession(
        { ...this.host.nativePaper(), helper, beforeOpen: () => this.beforeNative(run) },
        task,
        endpoint,
        signal,
        reference,
        progress,
        material.origin === "generated",
      );
      signal.throwIfAborted();
      return {
        kind: "done",
        text:
          result + (material.origin === "generated" ? " 本次使用生成的构图参考，细节可能与原作不同。" : ""),
      };
    }
    let painter: PaperTarget;
    if (run.paper === "native" || run.paper === "fallback") {
      const background =
        run.paper === "native" ? undefined : await this.host.preparePencil().catch(() => undefined);
      painter = {
        background,
        foreground: async () => {
          signal.throwIfAborted();
          if (!this.host.nativePaper) throw Error("系统画图只在 Windows 桌面端可用");
          const helper = await this.host.prepareColor();
          signal.throwIfAborted();
          const target = this.host.nativePaper();
          await this.beforeNative(run);
          return { ...target, helper };
        },
      };
    } else painter = await this.host.preparePencil();
    signal.throwIfAborted();
    const job = await paintSession(
      painter,
      task,
      endpoint,
      signal,
      reference,
      progress,
      automatic ? material : undefined,
    );
    signal.throwIfAborted();
    const tail = run.nativeOpened
      ? "新画稿已保存到图片文件夹。"
      : "画稿保留在独立画图窗口，可继续编辑或另存。";
    const address = material.sources?.[index - 1];
    const source =
      material.origin === "generated"
        ? "按通用图像生成的参考图绘制，细节可能与原作不同。"
        : address
          ? "参考来自" +
            (new URL(address).hostname === "fastcdn.mihoyo.com"
              ? "《原神》官网"
              : new URL(address).hostname) +
            "。"
          : automatic && !reference && (needsReference(task) || material.notes.length)
            ? "按已有线索自主构图，未验证官方相似度。"
            : "";
    const reply: FreefallDesktopReply = {
      kind: "done",
      drawing: !run.nativeOpened,
      text:
        (run.nativeOpened ? "系统画图" : "独立画图") +
        "已画 " +
        job.count +
        " 笔。" +
        source +
        job.text +
        "\n" +
        tail,
    };
    this.drawings.set(reply, job.pixels);
    return reply;
  }
  private async loop(
    run: Run,
    client: DesktopWorkspace | undefined,
    endpoint: Endpoint,
    ctx: Context,
    research?: Research,
    original = ctx.task,
  ): Promise<FreefallDesktopReply> {
    const { signal } = run.abort;
    const observe = async () => {
      signal.throwIfAborted();
      if (!client) throw Error("独立绘制不读取桌面");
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
    let prior: Step | undefined;
    let priorClick: Frame | undefined;
    let entered: QueryEvidence | undefined;
    let invalidSteps = 0;
    let startUsed = false,
      menuDismissed = false,
      reconnects = 0;
    let priorWasApproved = false;
    const launched = new Set<string>();
    const offeredReveal = new Set<string>();
    const allowReveal =
      !/后台|不(?:要|用|许|必)?.{0,8}(?:打扰|打断|干扰|遮挡|切换|切屏|前台|置顶|调出)|background|do not disturb/i.test(
        original,
      );
    const openRequested = /打开|启动|调出|切换?到|切换至|呼出|\b(?:open|launch|switch to|bring up)\b|開いて|起動/i.test(
      original,
    );
    let pendingWindow: { label: string; processes: string[] } | undefined;
    const requestedNames = new Set<string>();
    const progress = new TaskProgress(ctx);
    const search = client && run.target.id === "desktop" ? browserQuery(original) : undefined;
    if (search && ctx.task.normalize("NFKC").includes(search)) ctx.browserQuery = search;
    let browserRequest: string | undefined;
    let checkInput = false;
    const resetView = () => {
      last = lastLine = "";
      prior = undefined;
      priorClick = undefined;
      entered = undefined;
      priorWasApproved = checkInput = false;
      unchanged = stale = waits = 0;
      run.target = overview;
      ctx.app = overview.name;
    };
    // Only pre-dispatch observations may fall back to a fresh overview.
    // Never replay a commit or reuse an approval when replanning.
    const beforeInput = async <T>(work: () => Promise<T>) => {
      try {
        return await work();
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ExpiredReference) {
          progress.recover("reference", "本轮控件编号已失效，尚未执行。只使用下一张画面新提供的编号。", 2);
          this.set({ message: "正在重新核对控件" });
          return;
        }
        if (!(error instanceof ViewExpired) || !client) throw error;
        if (priorWasApproved && checkInput) throw Error("目标已变化，无法核对已确认的操作结果，未继续输入");
        // A window disappearing immediately after a click is a normal
        // handoff. Only repeated failed reads consume the recovery budget.
        if (++reconnects > 4) throw Error("连续无法取得可用画面，请检查屏幕捕获权限或显示器状态");
        const note = checkInput
          ? "上一步已派发，原窗口随后不可见。查看新窗口和加载状态，核对结果，不要重复点击或启动。"
          : "先前窗口或控件已失效。当前指令未派发，重新查看所有屏幕。";
        if (checkInput) progress.note(note);
        else progress.recover("view", note, 8);
        ctx.review = undefined;
        this.set({
          phase: "acting",
          approval: undefined,
          message: error.captureLost ? "画面暂时不可用，正在重新查看所有屏幕" : "窗口已变化，正在重新定位",
        });
        if (error.captureLost) await wait(200 * reconnects, undefined, { signal });
        await client.reset();
        resetView();
      }
    };
    const drawing = newDrawing(ctx.task);
    const topic = drawingTopic(ctx.task);
    const queries = new Set<string>();
    let material: ResearchResult = { images: [], notes: [] };
    let references: string[] = [];
    let reconsidered = false,
      painted = false,
      stale = 0;
    const changed = () => {
      this.set({ phase: "acting", approval: undefined, message: "操作位置已变化，正在重新观察" });
      if (++stale > 5) throw Error("操作位置持续变化，已停止，未执行过期步骤");
      progress.recover(
        "changed",
        "画面或操作目标已变化，旧步骤未执行，原确认失效。按新画面重新定位，必要时等待界面稳定。",
        8,
      );
    };
    const lookup = async (input: string) => {
      ctx.review = undefined;
      const subject = groundedTopic(input, ctx.task);
      if (!subject || !research || queries.has(subject.toLowerCase()) || queries.size >= 2) {
        if (reconsidered) throw Error("没有更多可核对的资料，已停止重复查找");
        reconsidered = true;
        ctx.history.push("不能重复查询或查询指令以外的内容。请利用已有资料继续，必要时改用自主构图。");
        return;
      }
      queries.add(subject.toLowerCase());
      this.set({ phase: "acting", message: drawing ? "正在查找绘画参考" : "正在查找相关资料" });
      try {
        material = await research(subject, drawing, signal);
      } catch {
        signal.throwIfAborted();
        material = { notes: ["本次查找没有取得可用资料，改用已有线索，不得虚构来源。"], images: [] };
      }
      signal.throwIfAborted();
      ctx.research = material.notes;
      references = material.images.map((img) => {
        const { width, height } = img.getSize();
        const thumb =
          Math.max(width, height) > 560 ? img.resize(width > height ? { width: 560 } : { height: 560 }) : img;
        return thumb.toJPEG(80).toString("base64");
      });
      run.steps.push("查找资料");
      ctx.history.push("查找已结束。利用可核验信息完成原任务，不要把查找本身当作完成。");
      last = lastLine = "";
      unchanged = 0;
    };
    const sketch = async (index: number) => {
      if (!drawing || painted) throw Error("当前任务不适合另起画纸，已保留原稿");
      return this.draw(run, endpoint, ctx.task, material, index, true);
    };
    // A text-only plan proposes a way to verify the goal. The original task
    // and local options above decide what is actually permitted.
    const generation = run.generation;
    if (client || (generation && !generation.explicit)) {
      this.set({ phase: "acting", message: "正在确定做法和核对要点" });
      ctx.goal = await planTask(
        endpoint,
        ctx.task,
        {
          paper: !client,
          canCompose: !client && !!generation && !!endpoint.renderReference,
          canResearch: !!research,
        },
        signal,
      );
      signal.throwIfAborted();
      if (ctx.goal?.publicTopic) {
        ctx.goal.publicTopic = groundedTopic(ctx.goal.publicTopic, ctx.task);
        if (client && !ctx.browserQuery && ctx.goal.publicTopic && research)
          await lookup(ctx.goal.publicTopic);
      }
    }
    // One preflight outside the model's action/retry loop. A generated tool
    // argument cannot request a paid generation, change the topic, or attach
    // local material. Previously selected workspace images take precedence.
    if (!client && generation) {
      const render = endpoint.renderReference;
      if (!render && generation.explicit) throw Error("请先为桌面操控所选的模型档案配置通用图像生成");
      if (render) {
        if (research) await lookup(generation.subject);
        const official = material.origin === "publisher" ? material.images[0] : undefined;
        if (generation.needSource && !official && !material.images.length)
          throw Error("没找到可核对的参考资料，未生成图片。请检查联网搜索和网页、图片读取权限。");
        if (ctx.goal?.reference === "existing" && material.images.length) {
          ctx.history.push("优先使用查到的参考资料，核对其是否满足原任务。");
        } else if (official || !material.images.length || (generation.explicit && material.sources?.length)) {
          if (official) run.steps.push("核对官网立绘");
          this.set({ phase: "acting", message: "正在生成绘画参考图" });
          const image = await render(generation.subject, generation.whole, official, signal).catch(() => {
            signal.throwIfAborted();
            throw Error("未能生成参考图，已停止。请检查所选档案的通用图像生成设置。");
          });
          signal.throwIfAborted();
          run.steps.push("生成参考图");
          material = {
            images: [image],
            origin: "generated",
            notes: ["本次生成的构图参考，不能当作官方立绘。"],
          };
          return sketch(1);
        }
      }
    }
    for (let round = 0; round < 96; round++) {
      signal.throwIfAborted();
      this.set({
        phase: "acting",
        message: ctx.review
          ? "正在核对完成情况"
          : "正在查看 " + ctx.app + " · 已执行 " + run.steps.length + " 步",
      });
      if (!client) {
        if (round >= 4) throw Error("未能核对绘画参考，未打开其他程序");
        const step = await nextStep(endpoint, undefined, ctx, signal, references);
        signal.throwIfAborted();
        if (
          "blocked" in step &&
          (!needsReference(step.blocked) || /安全|授权|拒绝|禁止|隐私|policy|denied/i.test(step.blocked))
        )
          return { kind: "error", text: step.blocked };
        // A missing reference is a research step, never a premature completion.
        if (!queries.size && research) {
          const requested = "lookup" in step ? groundedTopic(step.lookup, ctx.task) : undefined;
          const subject = requested || (needsReference(ctx.task) || "blocked" in step ? topic : undefined);
          if (subject) {
            await lookup(subject);
            continue;
          }
        }
        if ("sketch" in step) return sketch(step.sketch);
        if (reconsidered || !material.images.length) return sketch(0);
        reconsidered = true;
        ctx.history.push("请根据已经取得的参考选择 sketch，勿重复查找或索要参考。");
        continue;
      }
      const initial = await beforeInput(observe);
      if (!initial) continue;
      reconnects = 0;
      let frame = initial;
      if (
        pendingWindow &&
        frame.windows?.some((w) => pendingWindow?.processes.includes(w.name.toLowerCase()))
      ) {
        progress.windowFound();
        progress.note("已看到先前请求的窗口「" + pendingWindow.label + "」，请核对当前画面。");
        pendingWindow = undefined;
      }
      const view = signature(frame);
      if (checkInput) {
        progress.observeInput(view !== last);
        checkInput = false;
      }
      if (view === last && !ctx.review && !waits) {
        if (++unchanged >= 3) throw Error("窗口连续没有变化，程序可能不支持后台操作");
        ctx.history.push("窗口没有变化，请核对上一步是否生效，不要重复输入");
      } else if (view !== last) unchanged = 0;
      const plannedAt = Date.now();
      const selected = frame.windows?.findIndex((w) => w.id === run.target.id && w.display === frame.display);
      ctx.activeWindow = selected !== undefined && selected >= 0 ? selected + 1 : undefined;
      let step: Decision | undefined;
      try {
        step = await beforeInput(() => nextStep(endpoint, frame, ctx, signal, references));
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof InvalidAction)) throw error;
        // Nothing has been dispatched. Discard the frame as well as the
        // response. Fresh observations mint fresh control references.
        const reason =
          !frame.frame && (error.reason === "format" || error.reason === "steps")
            ? "总览只接受单字段 JSON。不能直接操作未定位的窗口，也不能附加其他指令。"
            : error.message;
        if (++invalidSteps > 2) throw Error("连续三次无法核对下一步，未执行该动作。" + reason);
        progress.recover("invalid-decision", "上一步未执行。" + reason + " 按最新画面重新判断。", 4);
        this.set({ message: "正在重新观察 · " + reason });
        continue;
      }
      if (!step) continue;
      invalidSteps = 0;
      signal.throwIfAborted();
      if ("lookup" in step) {
        await lookup(step.lookup);
        continue;
      }
      const startDrawing = drawing && !painted;
      const missing =
        "blocked" in step &&
        needsReference(step.blocked) &&
        !/密码|授权|隐私|付款|安全|拒绝|禁止|删除|发送|policy|permission|denied/i.test(step.blocked);
      if (startDrawing && ("sketch" in step || missing || "done" in step)) {
        if (!queries.size && topic && research && (missing || needsReference(ctx.task))) {
          await lookup(topic);
          continue;
        }
        if ("sketch" in step) return sketch(step.sketch);
        if (!reconsidered) {
          reconsidered = true;
          ctx.review = undefined;
          ctx.history.push(
            "任务还没有画出成图。不要停在应用或索取资料，核对参考后用 sketch 绘制新画稿，无法确认细节时用自主构图并说明局限。",
          );
          continue;
        }
        return sketch(0);
      }
      if ("sketch" in step) throw Error("这项任务不能替换现有画稿");
      if ("blocked" in step) {
        if (
          !priorWasApproved &&
          !/密码|权限|安全|隐私|支付|付款|账号|删除|发送|提交|覆盖|身份|验证|禁止|拒绝|授权|凭据|登录|credential|payment|permission|denied|password|security|login|consent|delete|send|private|policy|account|sign.in|verification|submit|overwrite/i.test(
            step.blocked,
          )
        ) {
          progress.recover(
            "blocked-" + run.steps.length,
            "刚才遇到障碍：" +
              step.blocked.slice(0, 150) +
              "。根据原目标改用另一种安全办法，核对已有窗口、控件或公开资料。不能重复提交、扩大权限或绕过限制。没有可行途径再报告障碍。",
            1,
            step.blocked,
          );
          continue;
        }
        throw Error("未完成 · " + step.blocked);
      }
      if ("done" in step) {
        if (browserRequest && (!frame.windows?.length || view === browserRequest)) {
          progress.recover("search-result", "尚未看到可核对的新窗口内容。请等待结果出现并核对页面。");
          continue;
        }
        if (!progress.canFinish()) {
          progress.recover(
            "unverified",
            "缺少打开目标后的观察证据，尚不能确认完成。请检查实际窗口或说明障碍。",
          );
          continue;
        }
        if (ctx.review) return { kind: "done", text: step.done };
        ctx.review = step.done;
        await wait(350, undefined, { signal });
        continue;
      }
      ctx.review = undefined;
      if ("wait" in step) {
        if (++waits > 6) {
          progress.recover(
            "waiting-" + run.steps.length,
            "等待后仍未确认进展。请检查窗口是否切换，或说明障碍。",
          );
          continue;
        }
        const delay = Math.min(6000, 800 * 2 ** (waits - 1));
        this.set({ message: "正在等待界面响应 · " + waits + "/6" });
        await wait(delay, undefined, { signal });
        progress.note("已等待 " + delay / 1000 + " 秒，请核对当前画面。");
        continue;
      }
      if (view === last && priorWasApproved) throw Error("已确认的操作结果不明，未重复执行，请核对目标程序");
      waits = 0;
      // When switching back to a partly visible app, a stray Start menu
      // can cover even a raised window. Only touch the verified Start
      // toggle, then discard the selection and require a fresh overview.
      const leavingStart =
        "window" in step &&
        frame.startVisible &&
        frame.windows?.[step.window - 1]?.covered &&
        openRequested &&
        allowReveal &&
        !menuDismissed;
      const dismiss = !!leavingStart || ("startMenu" in step && !step.startMenu);
      if ("browserSearch" in step || "startMenu" in step || leavingStart) {
        if (!frame.screens?.length || frame.authorizationPending)
          throw Error("桌面当前不可用，未操作系统界面");
        if (run.steps.length >= 80) throw Error("已到 80 步上限，未确认完成");
        if ("browserSearch" in step && (!ctx.browserQuery || launched.size >= 4)) {
          progress.recover("browser-query", "没有可用的公开搜索指令，或本次查询已经发出。请核对当前窗口。");
          continue;
        }
        if (run.target.id !== "desktop") {
          const reset = await beforeInput(() => client.request<{ ready: boolean }>({ op: "overview" }));
          if (!reset) continue;
          if (!reset.ready) throw Error("无法切回桌面总览");
          resetView();
        }
      }
      if ("browserSearch" in step) {
        const url = new URL("https://www.bing.com/search");
        url.searchParams.set("q", ctx.browserQuery!);
        ctx.browserQuery = undefined;
        this.set({ message: "正在用默认浏览器搜索" });
        signal.throwIfAborted();
        await shell.openExternal(url.href).catch(() => {
          throw Error("系统未能打开默认浏览器");
        });
        signal.throwIfAborted();
        browserRequest = view;
        launched.add("https:");
        pendingWindow = undefined;
        run.steps.push("在浏览器搜索");
        progress.dispatched();
        progress.note("已通过系统默认浏览器请求一次公开搜索。按最新屏幕核实结果，不重复打开或提交。");
        await wait(900, undefined, { signal });
        continue;
      }
      if ("startMenu" in step || leavingStart) {
        if (dismiss ? menuDismissed || !frame.startVisible || !allowReveal : startUsed) {
          progress.recover(
            "start-menu",
            "当前不能再次切换开始菜单。按最新画面检查目标，不重复点击。",
          );
          continue;
        }
        this.set({ message: "正在定位开始按钮" });
        const menu = await client.request<{ visible?: boolean; point?: [number, number] }>({
          op: "start_plan",
          ...(dismiss ? { dismiss: true } : {}),
        });
        signal.throwIfAborted();
        if (dismiss) menuDismissed = true;
        else startUsed = true;
        if ((!dismiss && menu.visible) || !menu.point) {
          progress.note(
            dismiss
              ? "已无法核对展开的菜单。未点击，请查看最新画面。"
              : menu.visible
                ? "开始菜单已经打开，请按最新画面核对。"
                : "没有找到可见的开始按钮。未点击，请使用其他已核实的入口。",
          );
          continue;
        }
        await run.pointer.show([menu.point], signal);
        signal.throwIfAborted();
        const result = await client.request<{ ok?: boolean; changed?: boolean; visible?: boolean }>({
          op: "start_open",
        });
        signal.throwIfAborted();
        if (result.changed) {
          if (dismiss) menuDismissed = false;
          else startUsed = false;
          changed();
          continue;
        }
        if (result.ok) {
          if (dismiss) startUsed = false;
          run.steps.push(dismiss ? "收起开始菜单" : "查看开始菜单");
          progress.note(
            dismiss
              ? "已请求收起开始菜单，请按新画面核对并重新定位目标窗口。"
              : "已点击开始按钮。按新画面核对应用显示名称，使用 launch 打开，不要输入命令。",
          );
          await run.pointer.pulse(signal);
          await wait(350, undefined, { signal });
        } else progress.note(result.visible ? "已显示开始菜单。" : "开始按钮不可用，未点击。");
        continue;
      }
      if ("launch" in step) {
        if (run.steps.length >= 80 || launched.size >= 4) throw Error("已到本次打开应用的上限");
        const name = step.launch.normalize("NFKC").trim().toLowerCase();
        if (requestedNames.has(name)) {
          progress.recover(
            "duplicate-" + name,
            "已查过「" + step.launch + "」，不重复启动。核对现有窗口或改用其他入口。",
          );
          continue;
        }
        if (requestedNames.size >= 8) throw Error("本次已核对过多个应用，未能定位目标");
        this.set({ message: "正在核对应用 · " + step.launch });
        let app;
        try {
          app = await resolveDesktopApp(step.launch, signal, original);
        } catch (error) {
          signal.throwIfAborted();
          const code = (error as { code?: string })?.code;
          if (code !== "MISSING_APP" && code !== "AMBIGUOUS_APP") throw error;
          const message =
            code === "MISSING_APP" ? "没有找到可直接启动的应用" : "有多个同名应用，无法唯一定位";
          requestedNames.add(name);
          progress.missing(
            "launch-" + name,
            "「" +
              step.launch +
              "」" +
              message +
              "，未发出启动请求。检查在用窗口或原目标的其他正式入口，不猜路径。",
          );
          this.set({ message: message + "，正在核对其他入口" });
          continue;
        }
        signal.throwIfAborted();
        requestedNames.add(name);
        const key = app.target.toLowerCase();
        if (launched.has(key)) {
          progress.recover("alias-" + key, "已请求打开同一应用，不重复启动。请检查当前窗口。");
          continue;
        }
        const matches = (f: Frame) => f.windows?.some((w) => app.processes.includes(w.name.toLowerCase()));
        if (matches(frame)) {
          progress.windowFound();
          progress.note(app.label + " 已有可见窗口，请在 windows 中定位，不要重复打开");
          continue;
        }
        let allowOpen = app.automatic;
        if (!allowOpen && app.identityForReview && original.trim()) {
          this.set({ message: "正在核对应用与当前任务的关系" });
          const decision = await reviewLaunch(endpoint, original, app.identityForReview, signal);
          signal.throwIfAborted();
          if (decision === "observe") {
            progress.missing(
              "unrelated-" + name,
              "无法确认该入口与任务相关，未打开。请重新核对其他可用窗口。",
            );
            continue;
          }
          allowOpen = decision === "proceed";
        }
        if (!allowOpen)
          await this.ask(run, {
            id: randomUUID(),
            kinds: [],
            target: "打开 " + app.label + " · " + app.target,
            why: "无法自动核实此入口与任务的关系。打开后可能切到前台。",
          });
        // Discard the previous window's input capability before the new app can take focus.
        const reset = await beforeInput(() =>
          client.request<{ ready: boolean; canReveal?: boolean }>({ op: "overview" }),
        );
        if (!reset) {
          requestedNames.delete(name);
          continue;
        }
        signal.throwIfAborted();
        if (!reset.ready) throw Error("无法切回桌面，已取消启动");
        resetView();
        this.set({ phase: "acting", message: "正在打开 " + app.label });
        await app.open();
        signal.throwIfAborted();
        launched.add(key);
        progress.requested(app.label);
        run.steps.push("请求打开应用");
        const existing = new Set(frame.windows?.map((w) => w.id));
        const alreadyPending = frame.authorizationPending;
        const openedAt = Date.now();
        const until = openedAt + 12000;
        let reveal = reset.canReveal && !alreadyPending && allowReveal;
        let relocated = false;
        do {
          await wait(600, undefined, { signal });
          const next = await beforeInput(observe);
          if (!next) {
            relocated = true;
            break;
          }
          frame = next;
          if (!alreadyPending && frame.authorizationPending)
            throw Error("Windows 弹出了系统授权请求。请本人核对程序和发布者，未代为授权或重复启动。");
          if (matches(frame) || frame.windows?.some((w) => !existing.has(w.id))) break;
          // One chance to expose a *new* fully covered application without
          // activating it. No identifier or file path comes from the model.
          // A Z-order change doesn't grant input or prove a successful launch.
          if (reveal && Date.now() - openedAt >= 1600) {
            reveal = false;
            const { raised } = await client.request<{ raised: boolean }>({
              op: "reveal_new",
              executable: app.target,
              processes: app.processes,
              store: app.store,
            });
            signal.throwIfAborted();
            if (raised) this.set({ message: "新窗口被遮挡，正在重新核对画面" });
          }
        } while (Date.now() < until);
        if (relocated) {
          pendingWindow = { label: app.label, processes: app.processes };
          progress.note("已发出启动请求，切换后重新查看。不要重复启动。");
          continue;
        }
        if (matches(frame)) {
          pendingWindow = undefined;
          progress.windowFound();
          progress.note("已看到 " + app.label + " 的窗口，继续核对任务。");
        } else {
          pendingWindow = { label: app.label, processes: app.processes };
          const changed = frame.windows?.some((w) => !existing.has(w.id));
          progress.missing(
            "handoff-" + name,
            changed
              ? "发出启动请求后出现其他进程的窗口。核对新画面和任务是否相关，不自动绑定或重复打开。"
              : "已发出启动请求，暂未见同名窗口。检查现有窗口或等待加载，不重复启动。",
          );
          this.set({ message: "已发出启动请求，正在核对窗口变化" });
        }
        continue;
      }
      if ("window" in step) {
        const target = frame.windows?.[step.window - 1];
        if (!target || !frame.screens?.some((s) => s.display === target.display))
          throw Error("目标窗口不在当前屏幕画面中，已停止");
        if (++switches > 16) throw Error("重复切换窗口，已停止");
        if (run.target.id === target.id && frame.display === target.display) {
          progress.recover("bound-" + target.id, "已经定位到该窗口，直接查看本轮控件和局部图。");
          continue;
        }
        // An already open application may have only a sliver visible. Ask
        // once at bind, before any input. The native side owns the hit test.
        const reveal =
          target.covered &&
          openRequested &&
          allowReveal &&
          !frame.authorizationPending &&
          !offeredReveal.has(target.id);
        if (reveal) offeredReveal.add(target.id);
        const binding = await beforeInput(() =>
          client.request<{ ready: boolean; raised?: boolean }>({
            op: "bind",
            id: target.id,
            display: target.display,
            ...(reveal ? { reveal: true } : {}),
          }),
        );
        if (!binding) continue;
        signal.throwIfAborted();
        if (!binding.ready) throw Error("无法连接目标窗口");
        resetView();
        run.target = target;
        ctx.app = target.name;
        progress.windowFound();
        progress.note("定位到屏幕 " + target.display + " 上的 " + target.name);
        this.set({ message: "正在核对窗口 · " + target.name });
        if (binding.raised) await wait(350, undefined, { signal });
        continue;
      }
      if (run.target.id === "desktop") throw Error("未定位到可操作的窗口，已停止");
      if (run.steps.length >= 80) throw Error("已到 80 步上限，未确认完成");
      // A slow request must not apply coordinates to a different target.
      if (Date.now() - plannedAt >= 15000) {
        const latest = await beforeInput(observe);
        if (!latest) continue;
        if (!sameTarget(initial, latest, step, run.target.id, true)) {
          changed();
          continue;
        }
        frame = latest;
      }
      const key = run.target.id + " " + view + " " + step.line;
      const repeated = step.line === lastLine || (prior && nearRepeat(prior, step));
      // An animated background isn't evidence that the last click worked.
      // Keep this local guard for reviewed clicks, not repeatable keys.
      const sameButton =
        repeated && priorClick && prior && sameTarget(priorClick, initial, prior, run.target.id, true);
      if (seen.has(key) || (view === last && repeated) || sameButton) {
        if (!priorWasApproved && prior?.risk === "none" && step.risk === "none") {
          progress.recover(
            "repeat-" + (sameButton ? run.target.id + " " + lastLine : key),
            "未重复执行上一动作。检查实际结果，改用不同的控件或观察途径。不得换一种方式重复提交。",
          );
          continue;
        }
        throw Error("同一操作没有产生可见变化，已停止重复执行");
      }
      const submit = step.line === "press enter";
      const query = submit
        ? entered?.id === run.target.id && step.sky?.effect === "none" && step.risk === "none"
          ? entered.text
          : undefined
        : searchTerm(original, step, run.target.name);
      if (browserRequest && query === search) {
        progress.recover("duplicate-search", "这次查询已通过浏览器发出，未重复输入。请查看实际结果。");
        continue;
      }
      if (submit && !query) {
        progress.recover(
          "unbound-enter",
          "未核实本轮搜索内容，没有按回车。请按画面选择明确的控件，不提交表单。",
        );
        continue;
      }
      const plan = (f: Frame) =>
        client.request<Plan>({ op: "plan", frame: f.frame, line: step.line, ...(query ? { query } : {}) });
      const planned = await beforeInput(() => plan(frame));
      if (!planned) continue;
      signal.throwIfAborted();
      const box = planned.searchBox;
      if (
        query &&
        (!box || planned.unverifiedSearch || (submit && JSON.stringify(box) !== JSON.stringify(entered?.box)))
      ) {
        entered = undefined;
        progress.recover(
          "search-focus",
          "未能核实焦点和搜索框的内容，没有输入或按回车。请检查搜索框、等待界面稳定或改用明确的可见控件。",
          2,
        );
        continue;
      }
      let approval = confirmation(this.state.prefs, ctx.task, run.target, step, planned);
      if (
        query &&
        box &&
        !planned.confirm &&
        !approval?.kinds.length &&
        planned.verb === (submit ? "press" : "type") &&
        !inputEffect(step, planned, run.target.name)
      )
        approval = undefined;
      const point =
        approval && !approval.kinds.length && original.trim()
          ? reviewableClick(initial, run.target, step, planned)
          : undefined;
      if (point) {
        this.set({ message: "正在核对操作目标" });
        const decision = await reviewClick(endpoint, original, signal, initial, run.target.name, point);
        signal.throwIfAborted();
        if (decision === "observe") {
          progress.recover(
            "review-" + run.target.id,
            "未能定位到与任务有关的明确目标。没有点击，请按新画面重新检查。点击空白处无法激活窗口，优先核对可见控件编号。",
            3,
          );
          continue;
        }
        if (decision === "proceed") approval = undefined;
      }
      // Observe invalidates the native pending command. Rebuild it on the
      // new frame and compare the host's resolved action, not the AI label.
      const validate = async (local: boolean, blink = false) => {
        let fresh = await observe();
        if (blink) {
          for (
            let attempt = 0;
            attempt < 4 &&
            signature(fresh) !== view &&
            JSON.stringify(fresh.elements) === JSON.stringify(initial.elements);
            attempt++
          ) {
            await wait(185, undefined, { signal });
            fresh = await observe();
          }
        }
        if (query && box && !approval) {
          if (!searchStillVisible(initial, fresh, box, run.target.id)) return false;
        } else if (!sameTarget(initial, fresh, step, run.target.id, local)) return false;
        const current = await plan(fresh);
        signal.throwIfAborted();
        if (JSON.stringify(current) !== JSON.stringify(planned)) return false;
        frame = fresh;
        return true;
      };
      if (approval) {
        // Never ask about an already stale button, even when the independent
        // assessment took a while. Sensitive actions require the exact view.
        const ready = await beforeInput(() => validate(false));
        if (!ready) {
          if (ready === false) changed();
          continue;
        }
        await this.ask(run, approval);
      }
      signal.throwIfAborted();
      this.set({ phase: "acting", message: "第 " + (run.steps.length + 1) + " 步 · " + step.label });
      await run.pointer.show(planned.points, signal);
      signal.throwIfAborted();
      // This is the last possible moment before native commit. A previous
      // frame's approval cannot be transplanted to a changed action.
      const valid = await beforeInput(() =>
        validate(
          !approval && step.risk === "none" && (planned.verb === "click" || planned.verb === "el_press"),
          !!approval,
        ),
      );
      if (!valid) {
        if (valid === false) changed();
        continue;
      }
      signal.throwIfAborted();
      const result = await client.request<{ ok: boolean; notDispatched?: boolean }>({
        op: "commit",
        frame: frame.frame,
        approved: !!approval,
      });
      if (query && result.notDispatched && !result.ok) {
        entered = undefined;
        changed();
        continue;
      }
      if (!result.ok) throw Error("程序没有接受这一步操作");
      entered = !submit && query && box ? { id: run.target.id, text: query, box } : undefined;
      if (query) ctx.browserQuery = undefined;
      seen.add(key);
      if (["click", "el_press", "double"].includes(planned.verb)) await run.pointer.pulse(signal);
      stale = 0;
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
        if (!drawn && drawing && !painted) {
          ctx.history.push("系统画图未出现笔迹，请用 sketch 交给独立画笔，不要重复拖动。");
          if (topic && research && !queries.size) await lookup(topic);
          else return sketch(0);
          continue;
        }
        if (drawn) painted = true;
        if (!drawn)
          throw Error("系统画图没有出现可确认的笔迹。可在「绘图」中改用「独立画图」，不会操作系统鼠标。");
      }
      run.steps.push(verbs[planned.verb] ?? "操作");
      progress.dispatched();
      checkInput = true;
      ctx.history.push(
        step.label + " · " + (planned.verb.endsWith("type") ? "已输入" : step.line.slice(0, 200)),
      );
      if (entered) ctx.history.push("已向搜索框输入用户原词。先核对画面，确认无误后可按 enter 搜索。");
      last = view;
      prior = step;
      priorClick =
        (approval || point) && (planned.verb === "click" || planned.verb === "el_press") ? frame : undefined;
      priorWasApproved = !!approval;
      lastLine = step.line;
      await wait(330, undefined, { signal });
    }
    throw Error("已到本次任务上限，未确认完成");
  }
}
