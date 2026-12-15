// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActiveWorkspaceRun } from "../../../../../shared/run-terminal";
import type { SessionInteractionState } from "./session-runtime-state";
import type { AgentRunRegistries } from "./run/AgentRunController";
import { useWorkspaceTasks } from "./use-workspace-tasks";

const task: ActiveWorkspaceRun = { sessionId: "work", runId: "run1", assistantId: "answer", mode: "work" };
const listTasks = vi.fn<(focus?: string) => Promise<ActiveWorkspaceRun[]>>();
let root: Root;
let state: SessionInteractionState;
let tasks: ReturnType<typeof useWorkspaceTasks>;
const local: AgentRunRegistries["activeRuns"] = { current: {} };

beforeEach(() => {
  listTasks.mockReset();
  local.current = { chat: { assistantId: "a", mode: "chat" }, live: { assistantId: "local", mode: "code" } };
  state = {};
  vi.stubGlobal("agui", { listTasks });
  root = createRoot(document.createElement("div"));
  function Probe() {
    tasks = useWorkspaceTasks(local, fn => { state = fn(state); });
    return null;
  }
  act(() => root.render(createElement(Probe)));
});
afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals(); });

describe("后台工作区任务", () => {
  it("保留本地控制器和当前运行，临时离线不会提前释放会话", async () => {
    listTasks.mockResolvedValueOnce([task, { ...task, sessionId: "live" }])
      .mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
    await act(() => tasks.refresh("work"));
    expect(tasks.runningSessionIds).toEqual(new Set(["live", "work"]));
    expect(tasks.current("live")?.assistantId).toBe("local");
    expect(tasks.current("work")).toEqual(task);
    await act(() => tasks.refresh("work"));
    expect(tasks.current("work")).toEqual(task);
    await act(() => tasks.refresh("work"));
    expect(tasks.current("work")).toBeUndefined();
    expect(tasks.runningSessionIds).toEqual(new Set(["live"]));
  });

  it("只恢复当前会话的待确认卡，服务端结算后清卡", async () => {
    const clarification = { runId: task.runId, revision: 1, interactionId: "q",
      questions: [{ id: "q1", prompt: "文件名", options: [], customInput: { enabled: true } }] };
    listTasks.mockResolvedValueOnce([{ ...task, clarification }]).mockResolvedValueOnce([task]).mockResolvedValueOnce([task]);
    await act(() => tasks.refresh("work"));
    expect(state.work?.interaction).toMatchObject({ kind: "ask", id: "q" });
    await act(() => tasks.refresh("other"));
    expect(state.work?.interaction.id).toBe("q");
    await act(() => tasks.refresh("work"));
    expect(state).toEqual({});
  });

  it("较晚返回的旧查询不会复活已完成的任务", async () => {
    let resolve!: (tasks: ActiveWorkspaceRun[]) => void;
    listTasks.mockReturnValueOnce(new Promise(done => { resolve = done; })).mockResolvedValueOnce([]);
    const first = tasks.refresh("work");
    await act(() => tasks.refresh("work"));
    await act(async () => { resolve([task]); await first; });
    expect(tasks.current("work")).toBeUndefined();
  });
});
