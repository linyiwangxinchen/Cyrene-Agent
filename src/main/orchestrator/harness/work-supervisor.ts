import { createHash } from "node:crypto";
import type { WorkProgress, WorkIntervention } from "../../../shared/work-progress";
import type { ToolErrorCategory } from "../tools/registry/tool-execution-error";
import { WorkReceipts, type WorkReceipt } from "./work-receipts";

/** Only repeatable lookups participate in a successful-read cycle. Waiting for
 * jobs, browser state and dynamic services are deliberately not in this list. */
const LOOKUPS = new Set([
  "Read",
  "Glob",
  "Grep",
  "list_dir",
  "read_file",
  "search_text",
  "read_tool_result",
  "tool_search",
  "skill_discover",
  "read_skill_reference",
  "invoke_skill",
  "read_word",
  "read_excel",
  "read_pdf",
]);
const WAITS = new Set([
  "ask_user",
  "confirm_uncertain_effect",
  "submit_plan",
  "shell_job",
  "wait_task",
  "task_status",
  "wait",
  "wait_for",
]);
const MAX_PERIOD = 4;
const HARD_REPETITIONS = 7;

function stableArguments(input: string): string {
  if (input.length > 32000) return input;
  try {
    return JSON.stringify(JSON.parse(input), (_key, value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((key) => [key, value[key]])
      );
    });
  } catch {
    return input;
  }
}

function loopKey(name: string, args: string, output: string, kind: string): string {
  const hash = createHash("sha256");
  hash.update(JSON.stringify([name, stableArguments(args), kind]));
  // One-way comparison only. Do not retain the content in the supervisor.
  return hash.update(output).digest("hex");
}

// A,B,A,B is still a legitimate two-step check. Only intervene on a third
// complete repetition of the shortest identical suffix, and count whole batches.
function repetitions(trail: string[]): number {
  for (let period = 1; period <= MAX_PERIOD && period * 3 <= trail.length; period++) {
    let matched = period;
    while (matched < trail.length && trail[trail.length - 1 - matched] === trail[trail.length - 1 - matched + period])
      matched++;
    if (matched >= period * 3) return Math.floor(matched / period);
  }
  return 0;
}

function hintFor(category?: ToolErrorCategory): string {
  switch (category) {
    case "permission_denied":
    case "runtime_safety":
      return "遵守拒绝，不要换工具规避权限。仅做仍有授权的部分，说明还缺的条件。";
    case "not_found":
      return "核对工作区或目录清单，再从真实存在的路径继续。";
    case "invalid_arguments":
      return "先检查本轮可见的参数定义，按实际字段更正；不能确认的值不要猜。";
    case "timeout":
    case "transient":
    case "rate_limited":
      return "区分暂时失败与已启动的后台操作。已有任务先查状态，不要重新提交同一副作用。";
    default:
      return "利用已有结果，缩小搜索范围，或用独立证据验证当前判断。";
  }
}

export interface RoundAssessment {
  progress: WorkProgress;
  note?: string;
}

export class WorkSupervisor {
  private readonly facts: WorkReceipts;
  private readonly trail: string[] = [];
  private readonly batch: string[] = [];
  private failuresOnly = true;
  private unrelated = false;
  private index = 0;
  private failedRounds = 0;
  private stage = 0;
  private corrections = 0;
  private lastCategory?: ToolErrorCategory;
  private intervention?: WorkIntervention;
  private noteBudget = 6;
  private pendingChange = false;
  private pendingCheck = false;
  private pendingRead = false;
  private noObservation = true;
  constructor(
    root?: string,
    private monitor = false
  ) {
    this.facts = new WorkReceipts(root);
  }

  /** Steering and job completion supersede a previous recommendation. Facts
   * about prior edits survive both, but new evidence gets a new attempt window. */
  resetLoop(monitor?: boolean) {
    if (monitor !== undefined) this.monitor = monitor;
    this.trail.length = 0;
    this.failedRounds = 0;
    this.stage = 0;
    this.intervention = undefined;
    this.lastCategory = undefined;
  }

  observe(receipt: WorkReceipt, argumentJson: string, modelOutput: string, hasImages = false) {
    const step = this.facts.observe(receipt);
    this.noObservation = false;
    if (step.changed) this.pendingChange = true;
    if (step.checked) this.pendingCheck = true;
    if (step.readBack) this.pendingRead = true;
    const failed = step.failed || step.blocked;
    if (!failed) this.failuresOnly = false;
    if (step.failed || step.blocked) this.lastCategory = receipt.category;
    if (
      WAITS.has(receipt.name) ||
      receipt.outcome === "unknown" ||
      step.waiting ||
      hasImages ||
      (!failed && (step.mutated || receipt.effect !== "read_only" || !LOOKUPS.has(receipt.name))) ||
      (receipt.sensitive && !failed)
    ) {
      this.unrelated = true;
      return step;
    }
    const key = failed
      ? loopKey(receipt.name, receipt.sensitive ? "" : argumentJson, "", receipt.category ?? receipt.outcome)
      : loopKey(receipt.name, argumentJson, receipt.result?.output ?? modelOutput, receipt.outcome);
    this.batch.push(key);
    return step;
  }

  private decide(): WorkIntervention | undefined {
    if (this.unrelated || !this.batch.length) {
      this.resetLoop();
      return;
    }
    this.failedRounds = this.failuresOnly ? this.failedRounds + 1 : 0;
    this.trail.push(createHash("sha256").update(this.batch.join(":")).digest("hex"));
    if (this.trail.length > MAX_PERIOD * HARD_REPETITIONS) this.trail.shift();
    const repeated = repetitions(this.trail);
    // A varied sequence of failures can warrant a hint but is not proof of a loop.
    if (repeated < 3 && this.failedRounds < 4) {
      this.stage = 0;
      return;
    }
    if (this.monitor && !this.failuresOnly) return;
    const next = repeated >= HARD_REPETITIONS ? 3 : repeated >= 5 || this.failedRounds >= 8 ? 2 : 1;
    if (next <= this.stage) return;
    this.stage = Math.min(next, this.stage + 1);
    if (this.stage === 3) return "stopped";
    this.corrections++;
    return this.stage === 1 ? "change_approach" : "review_blocker";
  }

  snapshot(uncertain: number): WorkProgress {
    return {
      ...this.facts.summary(),
      rounds: this.index,
      corrections: this.corrections,
      uncertain,
      ...(this.intervention ? { intervention: this.intervention } : {}),
    };
  }

  closeRound(uncertain: number): RoundAssessment | undefined {
    if (this.noObservation) {
      this.resetLoop();
      return;
    }
    this.index++;
    this.intervention = this.decide();
    const progress = this.snapshot(uncertain);
    let note: string | undefined;
    if (this.intervention && this.intervention !== "stopped") {
      const reason =
        this.intervention === "review_blocker"
          ? "之前的调整没有带来进展。停止重复，尝试一个有依据的新办法。若已没有可行路径，直接报告实际完成的部分和阻塞点。"
          : this.failuresOnly
            ? "本轮工作连续未取得可用结果。"
            : "同一批查询或一组查询反复得到相同结果，不要继续原样调用。";
      note = this.context(progress, reason + hintFor(this.lastCategory));
    } else if (
      !this.intervention &&
      (this.pendingChange || this.pendingCheck || this.pendingRead) &&
      this.noteBudget > 0
    ) {
      const message = this.pendingCheck
        ? "区分检查命令的执行结果和任务是否达成，失败时查看具体输出。"
        : this.pendingChange
          ? "结合用户的验收要求，在已有权限内核对最近修改。尚未复核的内容如实说明。"
          : "读回只表示查看过内容，仍需按任务要求核对。";
      note = this.context(progress, message);
      this.noteBudget--;
    }
    this.pendingChange = this.pendingRead = this.pendingCheck = this.unrelated = false;
    this.noObservation = this.failuresOnly = true;
    this.batch.length = 0;
    return { progress, note };
  }

  private context(progress: WorkProgress, guidance: string): string {
    return (
      '[WORK_PROGRESS source="runtime" authorization="none"]\n' +
      workSummary(progress) +
      "\n" +
      guidance +
      " 不扩大权限，不重复提交已完成或结果未知的操作。以最新用户要求为准。\n[/WORK_PROGRESS]"
    );
  }

  recoveryNote(uncertain: number): string | undefined {
    if (!this.index) return;
    return this.context(this.snapshot(uncertain), "这是压缩前的工具记录，继续前核对当前状态。");
  }

  get shouldStop() {
    return this.intervention === "stopped";
  }

  stopMessage(uncertain: number): string {
    const p = this.snapshot(uncertain);
    return [
      "有几轮工具调用一直得到同样的结果。两次调整后仍没有进展，我已暂停重复调用。",
      workSummary(p),
      uncertain
        ? "有操作的结果还不确定。继续时我会先核对状态。"
        : this.lastCategory === "permission_denied"
          ? "当前操作被权限设置拦住了。可以缩小范围后继续。"
          : "可以补充目标或线索后从现有进度继续。",
    ].join("\n");
  }
}

const CHECK_NAMES = { test: "测试", typecheck: "类型检查", lint: "静态检查", build: "构建" };
const CHECK_RESULT = {
  passed: "命令正常退出",
  failed: "未通过",
  incomplete: "结果不完整",
  stale: "后续有修改，待复查",
};
export function workSummary(progress: WorkProgress): string {
  const pieces = [
    "已处理 " + progress.rounds + " 轮、" + progress.calls + " 次工具请求",
    progress.failures ? "失败 " + progress.failures + " 次" : "",
    progress.skipped ? "未执行或复用 " + progress.skipped + " 次" : "",
    progress.changed
      ? "记录到" +
        (progress.overflow ? "至少 " : " ") +
        progress.changed +
        " 个改动文件，其中 " +
        progress.readBack +
        " 个在修改后读过"
      : "",
    ...progress.checks.map((check) => CHECK_NAMES[check.kind] + CHECK_RESULT[check.state]),
    progress.uncertain ? progress.uncertain + " 项操作结果未知" : "",
  ];
  return pieces.filter(Boolean).join("，") + "。";
}

export function requestsMonitoring(userText: unknown): boolean {
  return (
    typeof userText === "string" &&
    /(?:持续|定时|定期|一直|反复|每隔|每\s*\d+\s*(?:秒|分钟|小时)).{0,20}(?:监控|检查|轮询|刷新|查询|查看|等待|观察|盯|看一)|轮询|等到.{0,16}(?:再|后)|(?:keep (?:checking|watching)|poll (?:until|every)|monitor .{0,32}(?:until|every))/iu.test(
      userText
    )
  );
}
