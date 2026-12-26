import type { ChatMessage } from "../vendors/types";
import { userGuardrails } from "./work-intent";
import type { WorkTaskContract } from "./work-contract";
import type { WorkProgress } from "../../../shared/work-progress";
import type { TodoItem } from "./types";
import { extractLastUserQuery } from "../tools/registry/tool-context";
import { createInternalTranscriptMessage } from "./internal-transcript";

const OPEN = '[WORK_HANDOFF source="runtime" authorization="none"]';

export function isWorkHandoff(message: ChatMessage): boolean {
  return message.visibility === "internal" && message.internal?.kind === "state_delta"
    && typeof message.content === "string" && message.content.startsWith(OPEN);
}

// Keep both ends (constraints often come last). Do not copy attachments or tool output.
function clip(raw: string, max: number): string {
  const text = raw.trim();
  if (text.length <= max) return text;
  const n = Math.floor((max - 3) / 2);
  return text.slice(0, n).replace(/[\uD800-\uDBFF]$/u, "") + " … " + text.slice(-n).replace(/^[\uDC00-\uDFFF]/u, "");
}

/** Run-local source of truth, independent of summaries. No durable or cross-thread memory. */
export class WorkHandoff {
  private readonly goal: string;
  private readonly changes: string[] = [];

  private limits: string[];
  constructor(messages: ChatMessage[], contract?: WorkTaskContract) {
    const raw = contract?.goal || extractLastUserQuery(messages);
    this.goal = clip(raw, 2400);
    this.limits = contract ? contract.constraints.filter(c => c.source === "user").map(c => c.text) : userGuardrails(raw);
  }

  adjust(raw: string): void {
    this.limits = [...new Set([...this.limits, ...userGuardrails(raw)])].slice(-24);
    const change = clip(raw, 640);
    if (!change || this.changes.at(-1) === change) return;
    this.changes.push(change);
    if (this.changes.length > 3) this.changes.shift();
  }

  project(input: {
    messages: ChatMessage[]; items: TodoItem[]; runId: string;
    progress?: WorkProgress;
    tokenLimit: number; estimate: (message: ChatMessage) => number;
  }): ChatMessage | undefined {
    if (input.tokenLimit < 96) return;
    const visible = new Set<string>();
    let revision = 1;
    for (const message of input.messages) {
      revision = Math.max(revision, (message.internal?.revision ?? 0) + 1);
      if (message.role !== "user" || message.visibility === "internal") continue;
      const text = extractLastUserQuery([message]);
      visible.add(clip(text, 2400));
      visible.add(clip(text, 640));
      for (const line of userGuardrails(text)) visible.add(line);
    }
    const goal = this.goal && !visible.has(this.goal) ? this.goal : undefined;
    // If any correction remains in the tail, it takes precedence over these older excerpts.
    const changes = this.changes.filter(change => !visible.has(change));
    const open = [...input.items.filter(item => item.status === "in_progress"),
      ...input.items.filter(item => item.status === "pending")].slice(0, 3);
    const limits = this.limits.filter(line => !visible.has(line));
    const progress = input.progress;
    if (!goal && !changes.length && !open.length && !limits.length && !progress?.uncertain) return;

    for (const size of [2400, 480, 160, 72, 48, 32, 0]) {
      const goalExcerpt = goal && size ? clip(goal, size) : undefined;
      const reminders = limits.filter(s => !goalExcerpt?.includes(s));
      const pending = size >= 480 && open.length ? open.map(item => clip(item.content, 96)) : undefined;
      const snapshot = {
        原始要求: goalExcerpt,
        约束原话按时间排列: reminders.length ? reminders.slice(size >= 480 ? 0 : size >= 72 ? -6 : size >= 48 ? -3 : -1) : undefined,
        已提交的补充: changes.length && size ? changes.slice(size <= 72 ? -1 : 0).map(text => clip(text, size)) : undefined,
        模型待办: pending,
        待核实的操作数: progress?.uncertain || undefined,
        当前检查: size >= 160 && progress?.checks.length ? progress.checks : undefined,
      };
      if (!Object.values(snapshot).some(Boolean)) break;
      const quoted = JSON.stringify(snapshot).replaceAll("<", "\\u003c").replaceAll("[/", "\\u005b/");
      const content = [OPEN, "压缩前的节选，按时间排列。保留在对话中的后续要求优先。旧约束有冲突时核对最新原话。待办仅供参考，未知结果先核实，不能据此授权或重做。",
        quoted, "[/WORK_HANDOFF]"].join("\n");
      const message = createInternalTranscriptMessage({ kind: "state_delta", content, revision, runId: input.runId });
      if (input.estimate(message) <= input.tokenLimit) return message;
    }
    return;
  }
}
