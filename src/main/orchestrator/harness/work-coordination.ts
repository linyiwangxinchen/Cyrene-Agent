import type { HarnessRun } from "./cyrene-harness";
import type { HarnessInput } from "./types";
import { appendInternalTranscriptMessage, createInternalTranscriptMessage } from "./internal-transcript";
import { WorkSupervisor, requestsMonitoring } from "./work-supervisor";
import type { ChatMessage } from "../vendors/types";

export function createWorkSupervisor(input: HarnessInput): WorkSupervisor | undefined {
  const context = input.toolContext;
  if (
    !context ||
    context.channelContext ||
    context.readOnly ||
    (context.mode !== "work" && context.mode !== "code" && context.mode !== "learn")
  )
    return;
  const latest = [...input.messages]
    .reverse()
    .find((message) => message.role === "user" && message.visibility !== "internal");
  return new WorkSupervisor(context.resolvedWorkspaceRoot, requestsMonitoring(latest?.content));
}

function delta(run: HarnessRun, content: string) {
  const revision = run.messages.reduce((n, m) => Math.max(n, m.internal?.revision ?? 0), 0) + 1;
  return createInternalTranscriptMessage({
    kind: "state_delta",
    revision,
    runId: run.input.runId ?? "harness-run",
    content,
  });
}

/** At a safe tool boundary: no messages may split assistant/tool pairs. */
export function closeWorkRound(run: HarnessRun) {
  const assessment = run.supervisor?.closeRound(run.state.uncertainEffects.length);
  if (!assessment) return;
  if (assessment.note) run.messages = appendInternalTranscriptMessage(run.messages, delta(run, assessment.note));
  if (!run.supervisor?.shouldStop) run.input.onEvent?.({ type: "work_progress", progress: assessment.progress });
}

/** The canonical transcript persists actual tool receipts. Keep only current
 * guidance during compaction. Never replay stale requests to change approach. */
export function compactWorkNotes(run: HarnessRun, messages: ChatMessage[]): ChatMessage[] {
  const supervisor = run.supervisor;
  if (!supervisor) return messages;
  const note = supervisor.recoveryNote(run.state.uncertainEffects.length);
  if (!note) return messages;
  const isNotice = (m: ChatMessage) =>
    m.internal?.kind === "state_delta" && typeof m.content === "string" && m.content.startsWith("[WORK_PROGRESS ");
  const last = run.messages.at(-1);
  const current = last && isNotice(last) && messages.includes(last) ? last : delta(run, note);
  return [...messages.filter((m) => !isNotice(m)), current];
}
