import { setTimeout as wait } from "node:timers/promises";
import type { FreefallState, FreefallPrefs, FreefallDesktopReply, TargetApp } from "../../shared/freefall";
import type { Endpoint, FreefallRuntimeHost } from "../freefall/freefall-runtime";
import type { Frame, Plan } from "../freefall/freefall-client";
import { strokeChanged } from "../freefall/paint";
import { colorSession, paintSession, type Sketch } from "../freefall/pencil-session";
import type { PaperTarget } from "../freefall/pencil-surface";
import { nextStep, planTask, type Context, type Decision } from "./model";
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

export type DrawingRun = {
  abort: AbortController;
  steps: string[];
  target: TargetApp;
  paper?: "background" | "fallback" | "native";
  nativeOpened?: boolean;
  color?: boolean;
  generation?: ReturnType<typeof generationPlan>;
};
// Only route self-contained, new drawings through a private document.
// A generated Work/Code subtask cannot grant itself foreground access.
function paperMode(task: string, original: string, allowFallback: boolean): DrawingRun["paper"] {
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
export function drawingOptions(
  task: string,
  original: string,
  target: TargetApp,
  prefs: FreefallPrefs,
  sketch?: Sketch,
) {
  const color =
    /彩铅|彩色铅笔|colou?red pencils?/i.test(original) &&
    !/(?:不要|不用|别用|拒绝|禁止).{0,4}彩铅/.test(original);
  const mode =
    !sketch && target.id === "desktop" ? paperMode(task, original, prefs.allowPaintFocus) : undefined;
  const paper = color && mode === "fallback" ? "native" : mode;
  return {
    paper,
    color: !!paper && color,
    generation: paper ? generationPlan(original, prefs.generateReference) : undefined,
  };
}

export class DrawingFlow {
  constructor(
    private host: FreefallRuntimeHost,
    private set: (state: Partial<FreefallState>) => void,
    private drawings: WeakMap<FreefallDesktopReply, Buffer>,
  ) {}
  async start(
    run: DrawingRun,
    endpoint: Endpoint,
    ctx: Context,
    research?: Research,
    sketch?: Sketch,
  ): Promise<FreefallDesktopReply> {
    const { paper } = run;
    const { task } = ctx;
    const { signal } = run.abort;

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
      return { kind: "done", text: result };
    } else if (sketch) {
      return this.draw(
        run,
        endpoint,
        task,
        { images: sketch.reference ? [sketch.reference] : [], notes: [] },
        sketch.reference ? 1 : 0,
      );
    }

    if (run.color && paper !== "native")
      throw Error("彩铅需要前台画图，请在指令中明确使用 Windows 原生画图。");
    let material: ResearchResult = { images: [], notes: [] };
    const topic = drawingTopic(task);
    const queries = new Set<string>();
    let reconsidered = false;
    const lookup = async (input: string) => {
      const subject = groundedTopic(input, task);
      if (!subject || !research || queries.has(subject) || queries.size >= 2) return;
      queries.add(subject);
      this.set({ phase: "acting", message: "正在查找绘画参考" });
      try {
        material = await research(subject, true, signal);
      } catch {
        signal.throwIfAborted();
        material = { images: [], notes: ["本次查找没有取得可用资料，不得虚构来源。"] };
      }
      signal.throwIfAborted();
      ctx.research = material.notes;
      run.steps.push("查找资料");
      ctx.history.push("查找已结束，利用可核验信息完成原任务。");
    };
    const draw = (index: number) => this.draw(run, endpoint, task, material, index, true);
    const generation = run.generation;
    if (generation && !generation.explicit) {
      ctx.goal = await planTask(
        endpoint,
        task,
        { paper: true, canCompose: !!endpoint.renderReference, canResearch: !!research },
        signal,
      );
      signal.throwIfAborted();
    }
    // One preflight outside the model's action/retry loop. A generated tool
    // argument cannot request a paid generation, change the topic, or attach
    // local material. Previously selected workspace images take precedence.
    if (generation) {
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
          return draw(1);
        }
      }
    }
    for (let round = 0; round < 4; round++) {
      signal.throwIfAborted();
      this.set({ phase: "acting", message: "正在核对绘画参考" });
      const references = previews(material);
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
      if ("sketch" in step) return draw(step.sketch);
      if (reconsidered || !material.images.length) return draw(0);
      reconsidered = true;
      ctx.history.push("请根据已经取得的参考选择 sketch，勿重复查找或索要参考。");
    }
    throw Error("未能核对绘画参考，未打开其他程序");
  }
  private async beforeNative(run: DrawingRun) {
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
    run: DrawingRun,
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
  // An existing drawing may need a new sheet only when the user asked for
  // a new work. Never replace a canvas after observing a successful stroke.
  fallback(
    run: DrawingRun,
    endpoint: Endpoint,
    ctx: Context,
    getMaterial: () => ResearchResult,
    lookup?: (s: string) => Promise<void>,
  ) {
    const drawing = newDrawing(ctx.task);
    let painted = false,
      reconsidered = false;
    const { signal } = run.abort;
    const topic = drawingTopic(ctx.task);
    const sketch = (index: number) => this.draw(run, endpoint, ctx.task, getMaterial(), index, true);
    return {
      drawing,
      async decision(step: Decision, queried: boolean) {
        const startDrawing = drawing && !painted;
        const missing =
          "blocked" in step &&
          needsReference(step.blocked) &&
          !/密码|授权|隐私|付款|安全|拒绝|禁止|删除|发送|policy|permission|denied/i.test(step.blocked);
        if (startDrawing && ("sketch" in step || missing || "done" in step)) {
          if (!queried && topic && lookup && (missing || needsReference(ctx.task))) {
            await lookup(topic);
            return "observe" as const;
          }
          if ("sketch" in step) return sketch(step.sketch);
          if (!reconsidered) {
            reconsidered = true;
            ctx.review = undefined;
            ctx.history.push(
              "任务还没有画出成图。不要停在应用或索取资料，核对参考后用 sketch 绘制新画稿，无法确认细节时用自主构图并说明局限。",
            );
            return "observe" as const;
          }
          return sketch(0);
        }
        if ("sketch" in step) throw Error("这项任务不能替换现有画稿");
      },
      async stroke(planned: Plan, frame: Frame, observe: () => Promise<Frame>, queried: boolean) {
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
            if (topic && lookup && !queried) await lookup(topic);
            else return sketch(0);
            return "observe" as const;
          }
          if (drawn) painted = true;
          if (!drawn)
            throw Error("系统画图没有出现可确认的笔迹。可在「绘图」中改用「独立画图」，不会操作系统鼠标。");
        }
      },
    };
  }
}
export function previews(material: ResearchResult) {
  return material.images.map((img) => {
    const { width, height } = img.getSize();
    const thumb =
      Math.max(width, height) > 560 ? img.resize(width > height ? { width: 560 } : { height: 560 }) : img;
    return thumb.toJPEG(80).toString("base64");
  });
}
