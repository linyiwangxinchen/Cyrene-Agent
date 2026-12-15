import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ActiveWorkspaceRun } from "../../../../../shared/run-terminal";
import { normalizeChoiceInteraction } from "../components/run-presentation";
import { aguiApi } from "./chat-page-bridge";
import { clearSessionInteraction, setSessionInteraction, type SessionInteractionState } from "./session-runtime-state";
import type { AgentRunRegistries } from "./run/AgentRunController";

/** 本页控制器只拥有自己的增量。刷新、另一个标签页或丢失事件游标后只观察服务端运行。 */
export function useWorkspaceTasks(
  local: AgentRunRegistries["activeRuns"],
  updateInteractions: (fn: (previous: SessionInteractionState) => SessionInteractionState) => void,
) {
  const observed = useRef<Record<string, ActiveWorkspaceRun>>({});
  const [tasks, setTasks] = useState(observed.current);
  const request = useRef(0);
  const current = useCallback((id: string) => local.current[id] ?? observed.current[id], [local]);
  const refresh = useCallback(async (focus?: string) => {
    const api = aguiApi();
    if (!api?.listTasks) return;
    const generation = ++request.current;
    let listed: ActiveWorkspaceRun[];
    try { listed = await api.listTasks(focus); }
    catch { return; } // 暂时离线时保留上一份运行状态，禁止假设任务已经结束。
    if (generation !== request.current || !Array.isArray(listed)) return;
    const previous = observed.current;
    const next: Record<string, ActiveWorkspaceRun> = {};
    for (const task of listed) {
      if (!task?.runId || !task.sessionId || !task.assistantId || local.current[task.sessionId]) continue;
      next[task.sessionId] = task;
    }
    observed.current = next;
    if (!Object.keys(next).length && !Object.keys(previous).length) return;
    setTasks(next);
    updateInteractions(state => {
      let result = state;
      for (const [id, task] of Object.entries(previous)) {
        if (local.current[id]) continue;
        if (next[id]?.runId !== task.runId || (focus === id && !next[id]?.clarification && result[id]?.interaction.kind === "ask")) {
          result = clearSessionInteraction(result, id);
        }
      }
      const card = focus && next[focus]?.clarification;
      const interaction = card ? normalizeChoiceInteraction(card) : undefined;
      if (focus && interaction && !local.current[focus] && result[focus]?.interaction.id !== interaction.id) {
        result = setSessionInteraction(result, focus, interaction);
      }
      return result;
    });
  }, [local, updateInteractions]);
  useEffect(() => () => { request.current++; }, []);
  // 控制器在准入、切段及结算时替换整份映射。流式文字更新时侧栏复用同一集合。
  const localRuns = local.current;
  const runningSessionIds = useMemo(() => {
    const ids = new Set(Object.keys(tasks));
    for (const [id, run] of Object.entries(localRuns)) if (run.mode !== "chat") ids.add(id);
    return ids;
  }, [localRuns, tasks]);
  return { observed, runningSessionIds, current, refresh };
}
