import { describe, expect, it, vi } from "vitest";
import { ExecutionLedger } from "../execution-ledger";
import { ToolExecutionError } from "../tools/registry/tool-execution-error";
import type { ToolDefinition } from "../tools/registry/tool-registry";
import type { AgentState } from "./types";
import { dispatchToolCall, DEFAULT_TRUNCATION, truncateOutput } from "./tool-dispatcher";
import { resolveUncertainEffect } from "./uncertain-effect-guard";
import type { ToolOutputStore } from "./tool-output/tool-output-store";
import { ToolOutputPersistenceError } from "./tool-output/file-tool-output-store";

function state(): AgentState {
  return { todoItems: [], uncertainEffects: [] };
}

function tool(
  execute: ToolDefinition["execute"],
  effectKind: ToolDefinition["effectKind"] = "read",
): ToolDefinition {
  return {
    id: "send_email",
    name: "Send Email",
    description: "send",
    enabled: true,
    inputSchema: { type: "object", properties: {} },
    effectKind,
    execute,
  };
}

function call(id: string, args: Record<string, unknown> = { to: "a@example.com" }) {
  return { id, name: "send_email", arguments: JSON.stringify(args) };
}

describe("dispatchToolCall truthful execution", () => {
  it.each(['{"to":"private@example.test"', "null", "[]", '"text"', "42", "", "true"])("rejects malformed or non-object JSON before hooks, permissions and dispatch (%s)", async argumentsJson => {
    const execute = vi.fn(async () => "must not execute");
    const permission = vi.fn(async () => true);
    const started = vi.fn();
    const onEvent = vi.fn();
    const result = await dispatchToolCall({ id: "invalid", name: "send_email", arguments: argumentsJson }, {
      state: state(), tools: [tool(execute, "external_side_effect")], checkPermission: permission,
      onToolStarted: started, onEvent,
    });
    expect(result).toMatchObject({ outcome: "failure", category: "invalid_arguments", retryDecision: "no_retry" });
    expect(execute).not.toHaveBeenCalled();
    expect(permission).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("private@example.test");
  });

  it("does not enter a user-input wait for a malformed ask_user call", async () => {
    const clarify = vi.fn(() => new Promise(() => {}));
    const result = await dispatchToolCall({ id: "broken-ask", name: "ask_user", arguments: '{"questions":[' }, {
      state: state(), tools: [], requestUserClarification: clarify,
    });
    expect(result).toMatchObject({ outcome: "failure", category: "invalid_arguments" });
    expect(clarify).not.toHaveBeenCalled();
  });
  it.each([
    ["send_conversation_message", "向会话传话", { state: "queued", message: "private report" }, {}, "向会话传话已返回结果"],
    ["send_conversation_message", "向会话传话", { state: "unknown", message: "private report" }, {}, "向会话传话已返回结果"],
    ["watch_conversation", "订阅会话通知", { success: false, error: "private detail" }, {}, "订阅会话通知未完成"],
    ["search_chat_history", "查找聊天记录", { items: ["private history"] }, {}, "已查阅过往会话"],
    ["read_chat_history", "读取聊天记录", { success: false, error: "private detail" }, {}, "查阅过往会话未完成"],
    ["send_email", "发送邮件", { success: true, body: "private email" }, {}, "邮件操作已完成"],
    ["gmail_read_message", "读取邮件", { success: false, error: "private detail" }, {}, "邮件操作未成功"],
    ["email_create_draft", "create draft", { success: true, body: "private email" }, {}, "邮件草稿已准备"],
    ["gmail_manage_drafts", "管理草稿", { success: true, body: "private email" }, { action: "draft" }, "邮件草稿已准备"],
  ])("sensitive %s emits an accurate redacted activity label", async (id, name, output, args, label) => {
    const events: Array<{ type: string; preview?: string }> = [];
    const definition: ToolDefinition = { ...tool(async () => JSON.stringify(output)), id, name, sensitiveArgs: true, sensitiveOutput: true };
    const result = await dispatchToolCall({ id: "sensitive-call", name: id, arguments: JSON.stringify(args) }, {
      state: state(), tools: [definition], onEvent: event => events.push(event),
    });
    expect(result.activityPreview).toBe(label);
    expect(events.find(event => event.type === "tool_end")?.preview).toBe(label);
    expect(label).not.toContain("private");
    expect(result.output).toBe("error" in output ? output.error : JSON.stringify(output));
  });

  it.each([
    [false, '工具 "send_email" 被权限系统拒绝'],
    [{ allowed: false, reason: "需要用户逐次审批" }, "需要用户逐次审批"],
    [{ allowed: true }, '工具 "send_email" 被权限系统拒绝'],
  ])("布尔或结构化拒绝都不启动工具：%j", async (decision, message) => {
    const execute = vi.fn(async () => "should not execute");
    const started = vi.fn();
    const result = await dispatchToolCall(call("denied"), {
      state: state(), tools: [tool(execute)], onToolStarted: started,
      checkPermission: async () => decision as never,
    });
    expect(result).toMatchObject({ outcome: "failure", category: "permission_denied", message });
    expect(execute).not.toHaveBeenCalled();
    expect(started).not.toHaveBeenCalled();
  });

  it("布尔 true 的既有权限回调仍可执行工具", async () => {
    const execute = vi.fn(async () => "ok");
    const result = await dispatchToolCall(call("allowed"), {
      state: state(), tools: [tool(execute)], checkPermission: async () => true,
    });
    expect(result.outcome).toBe("success");
    expect(execute).toHaveBeenCalledOnce();
  });

  it.each(["ask_user", "confirm_uncertain_effect", "enter_plan_mode", "write_plan", "submit_plan", "pop_quiz",
    "learn_exam_create_plan", "learn_exam_publish", "learn_exam_add_single_choice", "learn_exam_add_multiple_choice",
    "learn_exam_add_true_false", "learn_exam_add_fill_blank", "learn_exam_add_written"])("rejects stale %s calls without invoking interactive handlers", async name => {
    const execute = vi.fn();
    const result = await dispatchToolCall({ id: "hidden", name, arguments: "{}" }, {
      state: state(), tools: [{ ...tool(execute), id: name }], includeInteractiveTools: false,
    });
    expect(result).toMatchObject({ outcome: "failure", category: "not_found" });
    expect(execute).not.toHaveBeenCalled();
  });
  it.each(["entry", "active"] as const)("rejects headless browser %s tools before execution", async browserControlPhase => {
    const execute = vi.fn();
    const result = await dispatchToolCall({ id: "browser", name: "browser_tool", arguments: "{}" }, {
      state: state(), tools: [{ ...tool(execute), id: "browser_tool", browserControlPhase }], includeInteractiveTools: false,
    });
    expect(result).toMatchObject({ outcome: "failure", category: "not_found" });
    expect(execute).not.toHaveBeenCalled();
  });
  it.each([true, undefined])("keeps foreground interactive tools executable (%s)", async includeInteractiveTools => {
    const execute = vi.fn(async () => "published");
    const result = await dispatchToolCall({ id: "exam", name: "learn_exam_publish", arguments: "{}" }, {
      state: state(), tools: [{ ...tool(execute), id: "learn_exam_publish" }], includeInteractiveTools,
    });
    expect(execute).toHaveBeenCalledOnce();
    expect(result.output).toBe("published");
  });
  it.each([true, false])("binds late shell completion to its invocation (events=%s)", async withEvents => {
    const completed = vi.fn();
    let complete!: () => void;
    const events: Array<{ type: string; toolCallId?: string; text?: string }> = [];
    const shellTool = {
      ...tool(async (_args, context) => {
        complete = () => context?.onShellJobComplete?.({ jobId: "late" } as never);
        context?.onShellOutput?.({ action: "append", text: "ready" });
        return "done";
      }),
      id: "run_shell",
      name: "执行命令",
    };
    const result = await dispatchToolCall(
      { id: "shell-7", name: "run_shell", arguments: '{"command":"echo ready"}' },
      {
        state: state(),
        tools: [shellTool],
        toolContext: { userQuery: "", runId: "run-1", onShellJobComplete: completed },
        onEvent: withEvents ? (event) => events.push(event) : undefined,
      },
    );
    complete();
    expect(completed).toHaveBeenCalledWith({ jobId: "late" }, "shell-7");
    if (withEvents) expect(events).toContainEqual(expect.objectContaining({
      type: "tool_output", toolCallId: "shell-7", action: "append", text: "ready",
    }));
    expect(result.output).toBe("done");
  });

  it("preserves both the head and tail when pruning output above 30000 characters", () => {
    const output = [
      "HEAD_MARKER",
      "a".repeat(31_000),
      "TAIL_MARKER",
    ].join("\n");

    const result = truncateOutput(output, DEFAULT_TRUNCATION, "call-1");

    expect(result.truncated).toBe(true);
    expect(result.preview).toContain("HEAD_MARKER");
    expect(result.preview).toContain("[... tool result middle pruned ...]");
    expect(result.preview).toContain("TAIL_MARKER");
    // 预览预算 = 头 12K + 尾 8K + 剪枝标记
    expect(result.preview.length).toBeLessThanOrEqual(12_000 + 8_000 + 100);
  });

  it("returns medium output (between 8K and 30K) untruncated", () => {
    const output = "b".repeat(20_000);
    const result = truncateOutput(output, DEFAULT_TRUNCATION, "call-1");
    expect(result.truncated).toBe(false);
    expect(result.preview).toBe(output);
  });

  it("preserves typed error facts in the failure observation", async () => {
    const result = await dispatchToolCall(call("call-1"), {
      state: state(),
      tools: [tool(vi.fn(async () => {
        throw new ToolExecutionError("E_TIMEOUT", "unknown", "timeout", false, "unknown");
      }))],
      toolContext: { userQuery: "", runId: "run-1" },
    });

    expect(result).toMatchObject({ outcome: "failure", category: "timeout" });
    expect(result.rawResult).toMatchObject({
      status: "failed",
      errorCode: "E_TIMEOUT",
      category: "timeout",
      effectState: "unknown",
    });
  });

  it("rethrows AbortError", async () => {
    const error = new Error("cancelled");
    error.name = "AbortError";
    await expect(dispatchToolCall(call("call-1"), {
      state: state(),
      tools: [tool(vi.fn(async () => { throw error; }))],
    })).rejects.toMatchObject({ name: "AbortError" });
  });

  it("replays only the same logical invocation", async () => {
    const execute = vi.fn(async () => "sent");
    const ledger = new ExecutionLedger();
    const current = state();
    const context = {
      state: current,
      tools: [tool(execute, "external_side_effect")],
      toolContext: { userQuery: "", runId: "run-1" },
      executionLedger: ledger,
    };

    const first = await dispatchToolCall(call("call-123"), context);
    const replay = await dispatchToolCall(call("call-123"), context);
    const newIntent = await dispatchToolCall(call("call-456"), context);

    expect(first.rawResult?.deduplicated).not.toBe(true);
    expect(replay.rawResult?.deduplicated).toBe(true);
    expect(newIntent.rawResult?.deduplicated).not.toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("separately guards an unresolved non-idempotent unknown effect", async () => {
    const execute = vi.fn()
      .mockRejectedValueOnce(new ToolExecutionError("E_TIMEOUT", "unknown", "timeout", false, "unknown"))
      .mockResolvedValueOnce("sent after approval");
    const current = state();
    const context = {
      state: current,
      tools: [tool(execute, "external_side_effect")],
      toolContext: { userQuery: "", runId: "run-1" },
      executionLedger: new ExecutionLedger(),
    };

    const unknown = await dispatchToolCall(call("call-old"), context);
    expect(unknown.outcome).toBe("unknown");
    expect(current.uncertainEffects).toHaveLength(1);

    const blocked = await dispatchToolCall(call("call-new"), context);
    expect(blocked).toMatchObject({ outcome: "not_executed", category: "runtime_safety" });
    expect(blocked.message).toContain(current.uncertainEffects[0].id);
    expect(execute).toHaveBeenCalledTimes(1);

    resolveUncertainEffect(current, current.uncertainEffects[0].toolCallId);
    const allowed = await dispatchToolCall(call("call-approved"), context);
    expect(allowed.outcome).toBe("success");
    expect(current.uncertainEffects).toHaveLength(0);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("keeps sensitive tool arguments out of start and recovery records without losing old replay guards", async () => {
    const execute = vi.fn(async () => { throw new ToolExecutionError("E_TIMEOUT", "unknown", "timeout", false, "unknown"); });
    const current = state();
    const onToolStarted = vi.fn(async () => {});
    const name = "send_conversation_message";
    const context = { state: current, tools: [{ ...tool(execute, "external_side_effect"), id: name, sensitiveArgs: true }], onToolStarted };
    const request = { name, id: "one", arguments: JSON.stringify({ message: "private-message" }) };
    expect((await dispatchToolCall(request, context)).outcome).toBe("unknown");
    expect(JSON.stringify([onToolStarted.mock.calls, current.uncertainEffects])).not.toContain("private-message");
    expect((await dispatchToolCall({ ...request, id: "two" }, context)).outcome).toBe("not_executed");
    current.uncertainEffects[0]!.fingerprint = `${name}(message=private-message)`;
    expect((await dispatchToolCall({ ...request, id: "three" }, context)).outcome).toBe("not_executed");
    expect(execute).toHaveBeenCalledOnce();
  });

  it("does not guard a different request fingerprint", async () => {
    const execute = vi.fn()
      .mockRejectedValueOnce(new ToolExecutionError("E_TIMEOUT", "unknown", "timeout", false, "unknown"))
      .mockResolvedValueOnce("sent elsewhere");
    const current = state();
    const context = {
      state: current,
      tools: [tool(execute, "external_side_effect")],
      toolContext: { userQuery: "", runId: "run-1" },
    };
    await dispatchToolCall(call("call-old"), context);
    const result = await dispatchToolCall(call("call-new", { to: "b@example.com" }), context);
    expect(result.outcome).toBe("success");
  });

  it("persists the complete normal-tool result before exposing its pruned preview", async () => {
    const output = `HEAD\n${"MIDDLE".repeat(6_000)}\nTAIL`;
    const put = vi.fn(async () => ({
      recordId: "a".repeat(64),
      resultRef: `tool-result://v1/${"a".repeat(64)}`,
      runId: "run-1",
      toolCallId: "call-1",
      toolName: "send_email",
      bytes: Buffer.byteLength(output),
      codePoints: Array.from(output).length,
      truncatedForModel: true,
      createdAt: 1,
    }));
    const store: ToolOutputStore = {
      put,
      read: vi.fn(),
      find: vi.fn(),
      deleteConversation: vi.fn(),
    };

    const result = await dispatchToolCall(call("call-1"), {
      state: state(),
      tools: [tool(async () => output)],
      toolContext: { userQuery: "", conversationId: "conversation-1", runId: "run-1" },
      toolOutputStore: store,
    });

    expect(put).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: "conversation-1",
      runId: "run-1",
      toolCallId: "call-1",
      output,
    }));
    expect(result.fullOutputRef).toBe(`tool-result://v1/${"a".repeat(64)}`);
    expect(result.preview).toContain("HEAD");
    expect(result.preview).toContain("TAIL");
    expect(result.preview).not.toBe(output);
    // 预览预算 = 头 12K + 尾 8K + 剪枝标记
    expect(result.preview?.length).toBeLessThanOrEqual(12_000 + 8_000 + 100);
  });

  it("persists short normal-tool results too", async () => {
    const put = vi.fn(async () => ({
      recordId: "b".repeat(64), resultRef: `tool-result://v1/${"b".repeat(64)}`,
      runId: "run-1", toolCallId: "call-1", toolName: "send_email",
      bytes: 2, codePoints: 2, truncatedForModel: false, createdAt: 1,
    }));
    const store: ToolOutputStore = { put, read: vi.fn(), find: vi.fn(), deleteConversation: vi.fn() };

    const result = await dispatchToolCall(call("call-1"), {
      state: state(), tools: [tool(async () => "ok")],
      toolContext: { userQuery: "", conversationId: "conversation-1", runId: "run-1" }, toolOutputStore: store,
    });

    expect(put).toHaveBeenCalledWith(expect.objectContaining({ output: "ok", truncatedForModel: false }));
    expect(result).toMatchObject({ output: "ok", fullOutputRef: `tool-result://v1/${"b".repeat(64)}` });
  });

  it("does not turn a persistence failure into a false tool failure", async () => {
    const persistenceError = new ToolOutputPersistenceError("disk unavailable");
    const store: ToolOutputStore = {
      put: vi.fn(async () => { throw persistenceError; }),
      read: vi.fn(), find: vi.fn(), deleteConversation: vi.fn(),
    };

    await expect(dispatchToolCall(call("call-1"), {
      state: state(), tools: [tool(async () => "email sent")],
      toolContext: { userQuery: "", conversationId: "conversation-1", runId: "run-1" }, toolOutputStore: store,
    })).rejects.toBe(persistenceError);
  });

  it("persists a task final observation but not ordinary Harness control builtins", async () => {
    const output = JSON.stringify({ taskId: "task-1", status: "completed", text: "子代理完整报告" });
    const put = vi.fn(async () => ({
      recordId: "d".repeat(64), resultRef: `tool-result://v1/${"d".repeat(64)}`,
      runId: "run-1", toolCallId: "task-call", toolName: "task",
      bytes: Buffer.byteLength(output), codePoints: Array.from(output).length, truncatedForModel: false, createdAt: 1,
    }));
    const store: ToolOutputStore = { put, read: vi.fn(), find: vi.fn(), deleteConversation: vi.fn() };

    const result = await dispatchToolCall({ id: "task-call", name: "task", arguments: JSON.stringify({
      description: "检查子任务", prompt: "给出完整报告", subagent_type: "general", companion_id: "风堇",
    }) }, {
      state: state(), tools: [], toolOutputStore: store,
      toolContext: { userQuery: "", conversationId: "conversation-1", runId: "run-1" },
      taskExecutor: async () => ({ taskId: "task-1", status: "completed", text: "子代理完整报告" }),
    });

    expect(put).toHaveBeenCalledWith(expect.objectContaining({ toolName: "task", output }));
    expect(result.fullOutputRef).toBe(`tool-result://v1/${"d".repeat(64)}`);
  });
});
