import { randomBytes } from "node:crypto";
import type { Frame, Plan } from "../freefall/freefall-client";
import { isAppName } from "../freefall/freefall-apps";
import { modelSteps, nextLook, repeats, toScreen } from "./vendor/commands";
import { controlMap, hints, cleanName } from "./vendor/map";
import { cost } from "./vendor/cost";

export const openSkyVersion = "0.9.19";
type Effect = "none" | "send" | "delete" | "pay" | "move" | "run" | "agree";
export type SkyAction = {
  action: string;
  effect: Effect;
  x?: number;
  y?: number;
  x2?: number;
  y2?: number;
  dy?: number;
  text?: string;
  ref?: string;
  field?: string;
  index?: number;
};
export type Input = {
  thenType?: Input;
  line: string;
  label: string;
  risk: "none" | "send" | "delete" | "pay" | "other";
  sky?: SkyAction;
};
export type Decision =
  | Input
  | { window: number }
  | { launch: string }
  | { startMenu: boolean }
  | { browserSearch: true }
  | { finding: string }
  | { lookup: string }
  | { sketch: number }
  | { wait: true }
  | { done: string }
  | { blocked: string };

// A closed set of host diagnostics. Never echo a rejected payload, path,
// field value or upstream error into the next prompt or the status log.
const corrections = {
  format:
    "只返回一个 JSON 对象。steps 中放一个动作，label 与 verified 可省略。done 或 blocked 只能单独返回。",
  steps: "检查动作名称、必要参数和 effect。每次只给一个本轮支持的动作，不能夹带其他字段。",
  verified: "进度序号无效。可省略 verified，稍后从新画面核对进度。",
  app: "打开应用只接受已安装应用的显示名称，不能用可执行文件名、路径、参数、网址或命令。",
  overview: "尚未定位窗口。总览上不能直接点击或输入，先用本轮 windows 中的 index 定位可用窗口。",
  effect: "该动作不能携带额外影响。涉及运行命令、授权或其他不支持的影响时用 blocked，不能降低风险标记。",
  window: "所选窗口序号不在本轮列表中。重新查看 windows，不能沿用旧编号。",
} as const;
export class InvalidAction extends Error {
  constructor(readonly reason: keyof typeof corrections = "format") {
    super(corrections[reason]);
  }
}
export class ExpiredReference extends Error {}
function invalid(reason?: keyof typeof corrections): never {
  throw new InvalidAction(reason);
}
type Button = { target: { control: { id: string } }; name: string };
const bounds = ([width, height]: [number, number]) => ({ x: 0, y: 0, width, height });
const allowedFields: Record<string, string[]> = {
  open: ["text"],
  wait: [],
  lookup: ["text"],
  window: ["index"],
  sketch: ["index"],
  click_control: ["ref"],
  type: ["text", "field"],
  press: ["text"],
  click: ["x", "y"],
  double_click: ["x", "y"],
  move: ["x", "y"],
  scroll: ["x", "y", "dy"],
  drag: ["x", "y", "x2", "y2"],
};

// Scope every reference to precisely one image. Native handles and values never
// cross the model boundary. The pipe checks the native table again on commit.
export class Observation {
  readonly controlRefs = true;
  verified?: number[];
  private buttons = new Map<string, Button>();
  private fields = new Map<string, number>();
  constructor(
    private frame?: Frame,
    private foreground = false,
  ) {}
  observe() {
    this.buttons.clear();
    this.fields.clear();
    const f = this.frame;
    if (!f?.frame) return;
    const prefix = randomBytes(6).toString("hex");
    const controls = [],
      fields: { field: string; name: string }[] = [];
    for (const row of f.elements ?? []) {
      if (!row || typeof row !== "object") continue;
      const e = row as Record<string, unknown>;
      const n = e.n;
      if (
        typeof n !== "number" ||
        !Number.isSafeInteger(n) ||
        n <= 0 ||
        e.enabled === false ||
        e.role === "password"
      )
        continue;
      const name = cleanName(e.title) || cleanName(e.label);
      if (!name) continue;
      if (["edit", "textbox", "text_field", "input", "field"].includes(String(e.role))) {
        const field = prefix + "-" + fields.length;
        this.fields.set(field, n);
        fields.push({ field, name });
      } else {
        controls.push({ id: String(n), name, role: e.role, x: e.x, y: e.y, width: e.w, height: e.h });
      }
    }
    const items = controlMap({ window: String(f.frame), controls }, bounds(f.size));
    return { buttons: hints(items, this.buttons, { buttonsOnly: true }), fields };
  }
  bind(ref: string) {
    const button = this.buttons.get(ref);
    if (!button) throw new ExpiredReference("控件已变化，未执行这一步");
    this.buttons.delete(ref);
    return button;
  }
  decide(text: string): Decision {
    this.verified = undefined;
    let obj;
    try {
      obj = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
    } catch {
      return invalid();
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return invalid();
    if (Object.keys(obj).length === 1) {
      if (
        this.frame?.screens?.length &&
        typeof obj.finding === "string" &&
        obj.finding.trim() &&
        obj.finding.length <= 240 &&
        !/[\x00-\x1f\x7f]/.test(obj.finding)
      )
        return { finding: obj.finding.trim() };
      if (obj.startMenu === false && this.frame?.screens?.length && this.frame.startVisible)
        return { startMenu: false };
      if (obj.startMenu === true || obj.browserSearch === true) {
        if (!this.frame?.screens?.length) return invalid("steps");
        return obj.startMenu === true ? { startMenu: true } : { browserSearch: true };
      }
      for (const kind of ["done", "blocked"] as const) {
        if (typeof obj[kind] === "string" && obj[kind].trim()) {
          const result = obj[kind].trim().slice(0, 1200);
          return kind === "done" ? { done: result } : { blocked: result };
        }
      }
      // Existing saved prompts may still use a single high-level host action.
      for (const name of ["window", "lookup", "launch", "sketch", "wait"] as const) {
        if (!Object.hasOwn(obj, name)) continue;
        if (name === "wait" && obj.wait !== true) return invalid();
        obj = {
          steps: [
            {
              action: name === "launch" ? "open" : name,
              effect: "none",
              ...(name === "window" || name === "sketch"
                ? { index: obj[name] }
                : name === "wait"
                  ? {}
                  : { text: obj[name] }),
            },
          ],
        };
        break;
      }
    }
    if (Object.keys(obj).some((k) => k !== "steps" && k !== "label" && k !== "verified")) return invalid();
    if (obj.verified !== undefined) {
      if (
        !Array.isArray(obj.verified) ||
        obj.verified.length > 6 ||
        !obj.verified.every((n: number) => Number.isInteger(n) && n >= 1 && n <= 6)
      )
        return invalid("verified");
      this.verified = [...new Set<number>(obj.verified)];
    }
    let actions: SkyAction[];
    try {
      actions = modelSteps(obj.steps, this, this.bind);
    } catch {
      if (
        Array.isArray(obj.steps) &&
        obj.steps.some((s: SkyAction) => s?.action === "click_control" || s?.ref !== undefined)
      )
        throw Error("无法核对本轮控件，未执行这一步");
      return invalid("steps");
    }
    // Inspect after every mutation. Even actions that would be deferred must
    // be valid. No speculative input can reach a changed or unbound window.
    const label = typeof obj.label === "string" ? obj.label.trim().slice(0, 90) : "";
    const decisions = actions.map((a) => this.translate(a, label));
    const safe = decisions.slice(0, nextLook(actions));
    // The pointer animation already moves to the click. Collapse an explicit
    // approach to the same spot, but never queue another mutation.
    const [first, second] = actions;
    const [click, type] = decisions;
    // A proposal only. The host checks the actual focused field after clicking.
    if (
      this.foreground &&
      actions.length === 2 &&
      first.action === "click" &&
      second.action === "type" &&
      !second.field &&
      first.effect === "none" &&
      second.effect === "none" &&
      "line" in click &&
      "line" in type
    )
      return { ...click, thenType: type };
    if (
      safe.length > 1 &&
      first.action === "move" &&
      first.effect === "none" &&
      second.action.includes("click") &&
      second.x === first.x &&
      second.y === first.y
    )
      return safe[1];
    return safe[0] ?? invalid();
  }
  private translate(a: SkyAction, label: string): Decision {
    const { action, effect, text, index } = a;
    const fields = allowedFields[action];
    if (!fields || Object.keys(a).some((k) => k !== "action" && k !== "effect" && !fields.includes(k)))
      return invalid("steps");
    if (
      text !== undefined &&
      (typeof text !== "string" || text.length > 1500 || /[\x00-\x1f\x7f]/.test(text))
    )
      return invalid();
    if (["open", "window", "lookup", "sketch", "wait"].includes(action)) {
      if (effect !== "none") return invalid("effect");
      if (action === "wait") return { wait: true };
      if (action === "open") return isAppName(text) ? { launch: text.trim() } : invalid("app");
      if (action === "lookup" && text?.trim() && text.length <= 48) return { lookup: text.trim() };
      if (action === "window" && typeof index === "number" && Number.isSafeInteger(index) && index > 0)
        return { window: index };
      if (
        action === "sketch" &&
        typeof index === "number" &&
        Number.isInteger(index) &&
        index >= 0 &&
        index <= 3
      )
        return { sketch: index };
      return invalid("steps");
    }
    if (!this.frame?.frame || !this.frame.size.every((n) => Number.isSafeInteger(n) && n > 0))
      return invalid("overview");
    const input = (line: string, fallback: string): Input => ({
      line,
      label: label || fallback,
      sky: a,
      risk:
        effect === "none" || effect === "pay" || effect === "delete" || effect === "send" ? effect : "other",
    });
    const point = (x?: number, y?: number) => {
      const p = toScreen(bounds(this.frame!.size), { x, y });
      return p.x + " " + p.y;
    };
    if (action === "click_control") {
      const b = this.bind(a.ref!);
      return input("press #" + b.target.control.id, "点击 " + b.name);
    }
    if (action === "type") {
      const n = a.field === undefined ? undefined : this.fields.get(a.field);
      if (a.field !== undefined) {
        if (!n) throw new ExpiredReference("输入框已变化，未执行这一步");
        this.fields.delete(a.field);
      }
      return input("type " + (n ? "#" + n + " " : "") + JSON.stringify(text), "填写文字");
    }
    if (
      this.foreground &&
      action === "press" &&
      text &&
      /^(?:ctrl\+[aflc]|shift\+tab|home|end|pageup|pagedown|escape|enter)$/.test(text)
    )
      return input("press " + text, "按键 " + text);
    if (action === "press" && text === "enter" && effect === "none") return input("press enter", "搜索");
    if (action === "press" && typeof text === "string" && /^(?:tab|left|right|up|down)$/.test(text))
      return input("press " + text, "移动选择");
    const xy = point(a.x, a.y);
    switch (action) {
      case "move":
        return input("move " + xy, "移动指针");
      case "click":
        return input("click " + xy, "点击");
      case "double_click":
        return input("double " + xy, "双击");
      case "scroll":
        return input("scroll " + xy + " 0 " + a.dy, "滚动");
      case "drag":
        return input("drag " + xy + " " + point(a.x2, a.y2), "拖动");
      default:
        return invalid();
    }
  }
}

export function inputEffect(input: Input, plan: Plan, app: string) {
  if (!input.sky) return null;
  const { action } = input.sky;
  const item = plan.hint ? { name: plan.hint, role: "button" } : undefined;
  const context = { item, app: { id: app }, platform: "win32" as const };
  return cost({ ...input.sky, action: action === "click_control" ? "click" : action }, context);
}

export function nearRepeat(before: Input, now: Input) {
  if (!before.sky || !now.sky || before.sky.field || now.sky.field) return before.line === now.line;
  return repeats([before.sky], [now.sky]);
}
