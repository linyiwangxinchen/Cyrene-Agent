import type { Context } from "./model";

// Evidence from the host, kept separately from model-proposed goals and
// descriptions. No native handles, paths, image data or exception text.
export interface Execution {
  observation: string;
  obstacles: string[];
  requestedApps: string[];
  recoveries: number;
}

export class TaskProgress {
  private failures = new Map<string, number>();
  private completedInputs = 0;
  private lastMissAt?: number;
  private readonly facts: Execution = {
    observation: "还未操作",
    obstacles: [],
    requestedApps: [],
    recoveries: 0,
  };

  constructor(private ctx: Context) {
    ctx.execution = this.facts;
  }

  note(observation: string) {
    this.facts.observation = observation;
    this.ctx.history.push(observation);
  }

  requested(label: string) {
    this.facts.requestedApps.push(label);
    this.note("已发出打开「" + label + "」的请求，还需核对实际窗口，不重复启动。");
  }

  dispatched() {
    this.completedInputs++;
    this.facts.observation = "一步输入已发出，尚未核对结果";
  }

  observeInput(changed: boolean) {
    this.facts.observation = changed
      ? "操作后画面有变化。请从当前内容核对实际效果，不能仅凭画面变化判定成功。"
      : "操作后画面未变化。输入可能已送达，不能据此重复提交。";
  }

  // Each issue has a local budget. Escaping one dead end should not consume
  // every subsequent opportunity to replan. Bound the whole task as well.
  recover(key: string, message: string, limit = 1, reason = message.split("。")[0]) {
    this.ctx.review = undefined;
    const count = (this.failures.get(key) ?? 0) + 1;
    if (count > limit || this.facts.recoveries >= 10)
      throw Error("未完成 · " + reason.replace(/[。；，\s]+$/, "") + "。已停止重复尝试。");
    this.failures.set(key, count);
    this.facts.recoveries++;
    this.facts.obstacles = [...this.facts.obstacles.slice(-4), message];
    this.note(message);
  }

  missing(key: string, message: string) {
    this.lastMissAt = this.completedInputs;
    this.recover(key, message);
  }

  windowFound() {
    this.lastMissAt = undefined;
  }

  canFinish() {
    // A second "done" is not independent evidence for a failed launch.
    return this.lastMissAt !== this.completedInputs;
  }
}
