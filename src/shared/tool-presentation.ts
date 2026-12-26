import type { ToolExecutionRecord } from "./chat-types";

/** Presentation only. Never use the timeline as an execution receipt or retry grant. */
export type ToolDisplayState = "success" | "running" | "failure" | "unknown" | "not_executed";

export function toolDisplayState(tool: ToolExecutionRecord, interrupted = false): ToolDisplayState {
  if (tool.status === "running") return interrupted ? "unknown" : "running";
  if (tool.status === "success") return "success";
  return tool.outcome ?? "failure";
}

export function isToolTime(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Read only the whitelisted presentation fields of the optional AG-UI rawEvent.
 * A tool's own output is untrusted and must never decide its outcome badge. */
export function toolResultPresentation(status: unknown, rawEvent: unknown): Pick<ToolExecutionRecord, "status" | "outcome" | "durationMs"> & { name?: string } {
  const raw = rawEvent as Record<string, unknown> | null;
  const end = raw?.type === "tool_end" ? raw : undefined;
  const outcome = end?.outcome;
  const failed = status === "failed" || status === "error";
  return {
    // A rejected call can finish before dispatch and have no TOOL_CALL_START.
    ...(typeof end?.toolName === "string" && end.toolName ? { name: end.toolName } : {}),
    status: failed ? "error" : "success",
    ...(failed && (outcome === "unknown" || outcome === "not_executed") ? { outcome } : {}),
    ...(outcome !== "not_executed" && isToolTime(end?.durationMs) ? { durationMs: end.durationMs } : {}),
  };
}
