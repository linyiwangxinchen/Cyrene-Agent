import type { ChatMessage } from "../vendors/types";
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

  constructor(messages: ChatMessage[]) {
    this.goal = clip(extractLastUserQuery(messages), 480);
  }

  adjust(raw: string): void {
    const change = clip(raw, 320);
    if (!change || this.changes.at(-1) === change) return;
    this.changes.push(change);
    if (this.changes.length > 3) this.changes.shift();
  }

  project(input: {
    messages: ChatMessage[]; items: TodoItem[]; runId: string;
    tokenLimit: number; estimate: (message: ChatMessage) => number;
  }): ChatMessage | undefined {
    if (input.tokenLimit < 96) return;
    const visible = new Set<string>();
    let revision = 1;
    for (const message of input.messages) {
      revision = Math.max(revision, (message.internal?.revision ?? 0) + 1);
      if (message.role !== "user" || message.visibility === "internal") continue;
      const text = extractLastUserQuery([message]);
      visible.add(clip(text, 480));
      visible.add(clip(text, 320));
    }
    const goal = this.goal && !visible.has(this.goal) ? this.goal : undefined;
    // If any correction remains in the tail, it takes precedence over these older excerpts.
    const changes = this.changes.filter(change => !visible.has(change));
    const open = [...input.items.filter(item => item.status === "in_progress"),
      ...input.items.filter(item => item.status === "pending")].slice(0, 3);
    if (!goal && !changes.length && !open.length) return;

    for (const size of [480, 160, 72]) {
      const snapshot = {
        原始要求: goal ? clip(goal, size) : undefined,
        已提交的补充: changes.length ? changes.slice(size === 72 ? -1 : 0).map(text => clip(text, size)) : undefined,
        模型待办: size === 480 && open.length ? open.map(item => clip(item.content, 96)) : undefined,
      };
      if (!snapshot.原始要求 && !snapshot.已提交的补充 && !snapshot.模型待办) break;
      const quoted = JSON.stringify(snapshot).replaceAll("<", "\\u003c").replaceAll("[/", "\\u005b/");
      const content = [OPEN, "压缩前的节选，按时间排列。保留在对话中的后续要求优先。待办仅供参考，不代表授权或执行结果。",
        quoted, "[/WORK_HANDOFF]"].join("\n");
      const message = createInternalTranscriptMessage({ kind: "state_delta", content, revision, runId: input.runId });
      if (input.estimate(message) <= input.tokenLimit) return message;
    }
    return;
  }
}
