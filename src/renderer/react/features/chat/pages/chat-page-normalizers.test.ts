import { describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../../../../../shared/chat-types";
import { isShellCompletionSettlementPending, getInitialMode, LAST_MODE_STORAGE_KEY, parseSessionRunActiveError, stageForStep, toUiMessages } from "./chat-page-normalizers";

it("restores final work checks and ignores malformed progress on reload", () => {
  const workProgress = {
    calls: 4, rounds: 2, changed: 1, readBack: 0, corrections: 0, failures: 1, skipped: 0, uncertain: 1,
    overflow: false, checks: [{ kind: "test", state: "stale" }],
  };
  const data = { id: "session", messages: [workProgress, { ...workProgress, rounds: 9 }].map((progress, i) => ({
    id: String(i), role: "model", content: "结束", at: 1, workProgress: progress,
  })) } as unknown as ChatSession;
  const [valid, invalid] = toUiMessages(data);
  expect(valid.workProgress).toEqual(workProgress);
  expect(invalid.workProgress).toBeUndefined();
});

describe("parseSessionRunActiveError", () => {
  it("解析干净守卫错误串", () => {
    expect(parseSessionRunActiveError("SESSION_RUN_ACTIVE:run-old")).toBe("run-old");
  });

  it("解析 Electron 包装后的 invoke 拒绝消息", () => {
    expect(parseSessionRunActiveError(
      "Error invoking remote method 'agui:run': Error: SESSION_RUN_ACTIVE:run-1790073753338-53omeg",
    )).toBe("run-1790073753338-53omeg");
  });

  it("普通错误消息不误触发", () => {
    expect(parseSessionRunActiveError("Error: MODEL_FAILED")).toBeUndefined();
    expect(parseSessionRunActiveError("")).toBeUndefined();
  });
});

describe("chat page normalizers", () => {
  it("重进正在执行的会话时只恢复一个助手占位，插话前的回复保持已结算", () => {
    const task = { mode: "work" as const, sessionId: "work", assistantId: "a2", runId: "r" };
    const session: ChatSession = { id: "work", mode: "work", schemaVersion: 1, identityId: null, createdAt: 1, updatedAt: 3,
      title: "测试", messages: [
        { id: "a1", role: "model", content: "前一段", at: 1, runSnapshot: { runId: "r", status: "terminal", updatedAt: 2 } },
        { id: "u", role: "user", content: "继续", at: 3 },
      ] };
    const restored = toUiMessages(session, task);
    expect(restored.map(message => message.id)).toEqual(["a1", "u", "a2"]);
    expect(restored[0]?.runStage).toBeUndefined();
    expect(restored.at(-1)).toMatchObject({ runId: "r", loading: true, runStage: { kind: "executing" } });
    session.messages.push({ id: "a2", role: "model", content: "", at: 4,
      runSnapshot: { runId: "r", status: "waiting_user", updatedAt: 5 } });
    const waiting = toUiMessages(session, task);
    expect(waiting).toHaveLength(3);
    expect(waiting.at(-1)?.runStage?.kind).toBe("waiting_user");
    expect(toUiMessages(session, { ...task, sessionId: "elsewhere" }).at(-1)?.runStage?.kind).toBe("failed");
  });

  it("preserves channel source metadata while hydrating a bound conversation", () => {
    const session: ChatSession = {
      id: "conversation-1",
      title: "微信会话",
      identityId: null,
      mode: "chat",
      schemaVersion: 1,
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        id: "message-1",
        role: "user",
        content: "你好",
        at: 2,
        channelSource: { channel: "wechat", chatType: "private", senderName: "伙伴" },
      }],
    };
    const [message] = toUiMessages(session);

    expect(message.channelSource).toEqual({ channel: "wechat", chatType: "private", senderName: "伙伴" });
    expect(message.modelContext).toBeUndefined();
  });

  it("preserves hidden model context for desktop continuation", () => {
    const session: ChatSession = {
      id: "conversation-1",
      title: "群聊会话",
      identityId: null,
      mode: "chat",
      schemaVersion: 1,
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        id: "message-1",
        role: "user",
        content: "大家好",
        modelContext: "[QQ群发送者：伙伴]\n大家好",
        channelSource: { channel: "qq", chatType: "group", senderName: "伙伴" },
        at: 2,
      }],
    };

    expect(toUiMessages(session)[0].modelContext).toBe("[QQ群发送者：伙伴]\n大家好");
  });

  it("hydrates reload messages with the same run snapshot as the live reducer", () => {
    const runSnapshot = { runId: "scheduler-run-1", status: "terminal" as const, terminalStatus: "success" as const, updatedAt: 42 };
    const toolExecutions = [{ id: "tool-1", name: "disk_usage", status: "success" as const, result: "C: 80%" }];
    const session: ChatSession = {
      id: "conversation-1",
      title: "调度会话",
      identityId: null,
      mode: "work",
      schemaVersion: 1,
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        id: "scheduler-reply-scheduler-run-1",
        role: "model",
        content: "disk_usage：完成",
        at: 2,
        toolExecutions,
        runSnapshot,
      }],
    };
    const [reloaded] = toUiMessages(session);
    const live = {
      id: "scheduler-reply-scheduler-run-1",
      content: "disk_usage：完成",
      toolExecutions,
      runSnapshot,
    };

    expect({ id: reloaded.id, content: reloaded.content, toolExecutions: reloaded.toolExecutions, runSnapshot: reloaded.runSnapshot })
      .toEqual(live);
  });

  it("drops invalid persisted channel metadata during hydration", () => {
    const session: ChatSession = {
      id: "conversation-1",
      title: "旧会话",
      identityId: null,
      mode: "chat",
      schemaVersion: 1,
      createdAt: 1,
      updatedAt: 2,
      messages: [{
        id: "message-1",
        role: "user",
        content: "旧消息",
        at: 2,
        channelSource: { channel: "broken" },
      }],
    } as unknown as ChatSession;

    expect(toUiMessages(session)[0].channelSource).toBeUndefined();
  });

  it("maps tool steps to an executing stage", () => {
    expect(stageForStep("agent-graph-tool-read_file")).toEqual({
      kind: "executing",
      detail: "read_file",
    });
  });
});
describe("getInitialMode", () => {
  it("restores the last mode written under the shared storage key", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
    });
    try {
      // ChatPage 的写入方与 getInitialMode 的读取方必须共用同一个键
      localStorage.setItem(LAST_MODE_STORAGE_KEY, "learn");
      expect(getInitialMode()).toBe("learn");
      // 无记录或非法值时回退默认 chat 模式
      storage.clear();
      expect(getInitialMode()).toBe("chat");
      localStorage.setItem(LAST_MODE_STORAGE_KEY, "not-a-mode");
      expect(getInitialMode()).toBe("chat");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("后台结算失败提示", () => {
  it.each([
    "SHELL_COMPLETION_SETTLEMENT_PENDING: RETIRE_FAILED",
    new Error("Error invoking remote method 'chats:delete': Error: SHELL_COMPLETION_SETTLEMENT_PENDING: SHELL_COMPLETION_SETTLEMENT_TIMEOUT"),
  ])("识别 IPC 返回值和拒绝包装: %s", error => {
    expect(isShellCompletionSettlementPending(error)).toBe(true);
  });
  it("其他错误保留原有提示", () => {
    expect(isShellCompletionSettlementPending(new Error("permission denied"))).toBe(false);
    expect(isShellCompletionSettlementPending(undefined)).toBe(false);
  });
});
