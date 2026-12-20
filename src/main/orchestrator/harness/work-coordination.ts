import type { HarnessRun } from "./cyrene-harness";
import type { HarnessInput, SideEffectKind } from "./types";
import type { ToolDispatchResult } from "./tool-dispatcher";
import type { WorkEffectScope } from "./work-contract";
import { canTransition, type WorkPhase } from "./work-state-machine";
import { appendInternalTranscriptMessage, createInternalTranscriptMessage } from "./internal-transcript";
import { WorkSupervisor, requestsMonitoring } from "./work-supervisor";
import type { ChatMessage } from "../vendors/types";

export function advanceWorkPhase(run: HarnessRun, target: WorkPhase, reason: string): void {
  const machine = run.workStateMachine;
  if (!machine) return;
  const state = machine.getState();
  if (!canTransition(state.phase, target)) return;
  const next = machine.transition({ target, reason, source: "runtime", expectedRevision: state.revision });
  run.input.onWorkPhaseChange?.(next);
}

function effectForWork(name: string, args: Record<string, unknown>, sideEffect: SideEffectKind): WorkEffectScope {
  if (name === "run_shell" || name === "run_verification") return "shell";
  // 委派始终不可自动重试，但只读委派不会因此成为外部写入。
  if (name === "task" && args.access_mode === "read_only" && !args.isolation) return "read";
  if (sideEffect === "read_only") return "read";
  return sideEffect === "non_idempotent_side_effect" ? "external_side_effect" : "workspace_write";
}

/** 只在实际派发该调用时切换阶段。批内后续验证不能提前阻断当前写入。 */
export function checkWorkTool(run: HarnessRun, toolName: string, args: Record<string, unknown>, sideEffect: SideEffectKind): ToolDispatchResult | undefined {
  const machine = run.workStateMachine;
  if (!machine) return;
  const effect = effectForWork(toolName, args, sideEffect);
  if (effect !== "read") {
    const phase = machine.getState().phase;
    if (phase === "planning" || phase === "reviewing" || (phase === "verifying" && toolName !== "run_verification")) {
      advanceWorkPhase(run, "executing", "mutation_requested");
    }
    if (toolName === "run_verification") advanceWorkPhase(run, "verifying", "verification_requested");
  }
  // 子任务会继承父权限，但不能借委派扩大显式合同范围。
  const delegation = toolName === "task";
  const hasHostCheck = Boolean(delegation ? run.input.taskExecutor : run.input.checkPermission);
  const required: WorkEffectScope[] = delegation && effect !== "read"
    ? [effect, "read", "workspace_write", "shell"] : [effect];
  const gate = required.map(scope => machine.checkDispatch({ toolName, effect: scope, hasHostCheck })).find(item => !item.allowed);
  if (!gate) return;
  return {
    outcome: "not_executed", category: "runtime_safety", tool: toolName,
    message: gate.requiresUser ? "当前任务合同要求单独授权，普通问答无法代替审批。请说明限制并继续已授权的工作。"
      : "当前任务未授权此操作，请继续已授权的工作。",
  };
}

/** 一轮回复可以正常结束。验收结果独立记录，不能靠回复文本或普通问答推断。 */
export function reviewWork(run: HarnessRun, truncated: boolean): void {
  const machine = run.workStateMachine;
  if (!machine) return;
  if (run.state.uncertainEffects.length || truncated) {
    advanceWorkPhase(run, "blocked", truncated ? "answer_truncated" : "unknown_effect");
    return;
  }
  const ready = machine.canComplete();
  const reason = ready ? "required_criteria_passed" : machine.canConfirmDelivery() ? "delivery_confirmation_pending" : "criteria_unmet";
  advanceWorkPhase(run, "reviewing", reason);
  if (ready) advanceWorkPhase(run, "completed", reason);
}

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
