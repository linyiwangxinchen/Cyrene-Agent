import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTaskMethodRun, allowsTaskObservation } from "../task-method-learning";
import { toolRegistry } from "../tools/registry/tool-registry";
import "../tools/fs-tools";

vi.mock("../../permission", async (original) => ({
  ...(await original<typeof import("../../permission")>()),
  getCurrentLevel: () => "scoped",
}));
vi.mock("../vision-captioner", () => ({ captionImage: vi.fn() }));
const { requests, responses } = vi.hoisted(() => ({
  requests: [] as Array<{ tools?: Array<{ name: string }>; messages: unknown[] }>,
  responses: [] as unknown[],
}));

vi.mock("../vendors", () => ({
  getAdapterForConfig: vi.fn(() => ({ id: "fake", transport: "openai" })),
  streamChatWithSdk: vi.fn(async (input: { request: { tools?: Array<{ name: string }>; messages: unknown[] } }) => {
    requests.push(JSON.parse(JSON.stringify(input.request)));
    const next = responses.shift();
    if (!next) throw new Error("test: response sequence exhausted");
    return next;
  }),
  generateChatWithAiSdk: vi.fn(async () => {
    throw new Error("test: non-streaming not expected");
  }),
  resolveTransport: vi.fn(() => "openai"),
}));
vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));

import { runCyreneHarness } from "./cyrene-harness";
import type { HarnessInput } from "./types";
import type { ChatMessage, ChatResponse, ToolCall } from "../vendors/types";
import type { ToolDefinition } from "../tools/registry/tool-registry";
import type { TranscriptSink } from "../transcript-sink";
const vendorConfig = {
  provider: "fake",
  baseUrl: "https://fake.local",
  model: "fake-model",
  apiKey: "fake-key",
} as unknown as HarnessInput["vendorConfig"];

function reply(toolCalls: ToolCall[] = [], text = ""): ChatResponse {
  return {
    assistantMessage: { role: "assistant", content: text, ...(toolCalls.length ? { toolCalls } : {}) },
    text,
    toolCalls,
    finishReason: toolCalls.length ? "tool_calls" : "stop",
    raw: {},
  };
}

function call(id: string, name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id, name, arguments: JSON.stringify(args) };
}

function tool(id: string, description: string, execute = vi.fn(async () => `${id}-ok`)): ToolDefinition {
  return {
    id,
    name: id,
    description,
    enabled: true,
    effectKind: "read",
    inputSchema: { type: "object", properties: { q: { type: "string", description: `${id} 参数` } } },
    execute,
  };
}

let root: string;
let read: ToolDefinition;
let write: ToolDefinition;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-work-cycle-"));
  requests.length = 0;
  responses.length = 0;
  read = toolRegistry.getById("read_file")!;
  write = toolRegistry.getById("write_file")!;
});
afterEach(() => {
  fs.rmSync(root, { force: true, recursive: true });
});

function input(options: Partial<HarnessInput> = {}): HarnessInput {
  return {
    systemPrompt: "test",
    messages: [{ role: "user", content: "请完成当前任务" }],
    vendorConfig,
    toolContext: { userQuery: "任务", mode: "work", resolvedWorkspaceRoot: root },
    tools: [write, read],
    checkPermission: async () => true,
    ...options,
  };
}

function learning(run: NonNullable<ReturnType<typeof createTaskMethodRun>>) {
  return { taskMethodKind: run.task, observeTaskTool: run.observe, discardTaskMethod: run.discard };
}

describe("工作区方法学习的实际调度边界", () => {
  it.each([
    ['{"a":1}', "worked"],
    ["{broken", "missed"],
  ])("写出并独立读回 JSON 后才学习 %s", async (content, expected) => {
    const target = path.join(root, "demo.json");
    const run = createTaskMethodRun(
      "artifact-verified",
      "生成 demo.json",
      root,
      new Set(["write_file", "read_file"]),
      () => []
    )!;
    responses.push(
      reply([call("one", "write_file", { path: target, content })]),
      reply([call("two", "read_file", { path: target })]),
      reply([], "完成")
    );
    const result = await runCyreneHarness(input(learning(run)));
    expect(result.finalAnswer).toBe("完成");
    expect(fs.readFileSync(target, "utf8")).toBe(content);
    expect(run.observations()).toMatchObject([
      { method: "write-validate", outcome: expected, conditions: { validator: "json-parse" } },
    ]);
    expect(JSON.stringify(run.observations())).not.toContain(target);
  });

  it("不采信权限拒绝、敏感工具、非目标任务的写入和未复查的结果", async () => {
    for (const template of [write, read]) {
      for (const flag of ["sensitiveArgs", "sensitiveOutput"]) {
        expect(
          allowsTaskObservation(
            "repair-verified",
            { ...template, [flag]: true },
            template === read ? "read_only" : "idempotent_mutation"
          )
        ).toBe(false);
      }
    }
    expect(allowsTaskObservation("read-document", write, "idempotent_mutation")).toBe(false);
    expect(allowsTaskObservation("repair-verified", { ...write, id: "third_party" }, "idempotent_mutation")).toBe(
      false
    );
    const target = path.join(root, "demo.json");
    for (const allow of [false, true]) {
      const run = createTaskMethodRun(
        "artifact-verified",
        "生成 demo.json",
        root,
        new Set(["read_file", "write_file"]),
        () => []
      )!;
      responses.push(reply([call("a", "write_file", { path: target, content: "{}" })]), reply([], "我检查过了"));
      await runCyreneHarness(input({ ...learning(run), checkPermission: async () => allow }));
      expect(fs.existsSync(target)).toBe(allow);
      expect(run.observations()).toEqual([]);
    }
  });

  it("同一测试先失败，修改源码后再通过，收下可复用的方法", async () => {
    const target = path.join(root, "sum.ts");
    const testPath = path.join(root, "sum.test.ts");
    fs.writeFileSync(testPath, "expect(sum(1,2)).toBe(3)");
    fs.writeFileSync(target, "export const sum=(a,b)=>a-b;");
    const command = "node node_modules/vitest/vitest.mjs run sum.test.ts";
    const run = createTaskMethodRun(
      "repair-verified",
      "修复求和错误",
      root,
      new Set(["run_shell", "write_file"]),
      () => []
    )!;
    const checker: ToolDefinition = {
      id: "run_shell",
      name: "run_shell",
      description: "测试收据",
      risk: "shell",
      effectKind: "unknown",
      enabled: true,
      inputSchema: { type: "object", properties: { command: { type: "string" } } },
      execute: async () => {
        const passed = fs.readFileSync(target, "utf8").includes("a+b");
        return JSON.stringify({
          command,
          cwd: root,
          // run_shell reports the process exit separately from tool execution.
          exitCode: passed ? 0 : 1,
          stdout: passed ? " Tests 1 passed (1)" : " Tests 1 failed (1)",
        });
      },
    };
    responses.push(
      reply([call("test-before", "run_shell", { command })]),
      reply([call("write", "write_file", { path: target, content: "export const sum=(a,b)=>a+b;" })]),
      reply([call("test-after", "run_shell", { command })]),
      reply([], "完成")
    );
    await runCyreneHarness(input({ tools: [checker, write, read], ...learning(run) }));
    expect(run.observations()).toMatchObject([
      { method: "reproduce-edit-test", outcome: "worked", evidence: { passed: 1, failed: 0 } },
    ]);
  });
});

describe("工具循环纠偏与真实收尾", () => {
  function queue(count: number) {
    const execute = vi.fn(async () => "unchanged");
    for (let n = 0; n < count; n++) responses.push(reply([call("lookup-" + n, "Grep", { q: "alpha" })]));
    responses.push(reply([], "最终回答"));
    return { execute, tools: [{ ...tool("Grep", "查找文字", execute), risk: "fs-read" as const }] };
  }

  it("两轮纠偏都不生效时闭合全部工具结果，报告卡点而不声称已完成", async () => {
    const { execute, tools } = queue(8);
    const events: string[] = [];
    const persisted: ChatMessage[] = [];
    const sink = {
      appendAssistant: vi.fn(async (input: { message: ChatMessage }) => {
        persisted.push(input.message);
        return "entry-" + persisted.length;
      }),
      appendToolResult: vi.fn(async (input: { message: ChatMessage }) => {
        persisted.push(input.message);
      }),
      closeInterruption: vi.fn(async () => undefined),
    } as unknown as TranscriptSink;
    const result = await runCyreneHarness(
      input({
        tools,
        transcriptSink: sink,
        onEvent(event) {
          if (event.type === "work_progress" && event.progress.intervention) events.push(event.progress.intervention);
        },
      })
    );
    expect(result.terminal).toMatchObject({ status: "runtime_error", reason: "E_NO_TOOL_PROGRESS" });
    expect(result.finalAnswer).toContain("暂停重复调用");
    expect(events).toEqual(["change_approach", "review_blocker", "stopped"]);
    expect(execute).toHaveBeenCalledTimes(7);
    expect(persisted.map((m) => m.role)).toEqual(Array(7).fill(["assistant", "tool"]).flat());
    expect(JSON.stringify(requests[3])).toContain("WORK_PROGRESS");
    expect(JSON.stringify(persisted)).not.toContain("WORK_PROGRESS");
  });

  it.each(["adjust", "job"])("停下前先接收 %s，已到边界也不丢最后的进展", async (source) => {
    const { execute, tools } = queue(7);
    let queued = true;
    function pending() {
      if (!queued || execute.mock.calls.length !== 7) return false;
      queued = false;
      return true;
    }
    const result = await runCyreneHarness(
      input({
        tools,
        pollRunAdjustments: () =>
          source === "adjust" && pending() ? Promise.resolve([{ id: "a", rawContent: "改用刚给的线索" }]) : undefined,
        pollShellCompletions: async () =>
          source === "job" && pending() ? [{ role: "user", content: "后台任务刚刚完成" }] : [],
      })
    );
    expect(result.finalAnswer).toBe("最终回答");
    expect(JSON.stringify(requests.at(-1))).toContain(source === "adjust" ? "改用刚给的线索" : "后台任务刚刚完成");
  });

  it.each(["chat", "work", "code", "learn"] as const)("只有任务模式向下一轮返回动态进度 %s", async (mode) => {
    const { tools } = queue(3);
    const result = await runCyreneHarness(input({ tools, toolContext: { userQuery: "任务", mode } }));
    expect(result.finalAnswer).toBe("最终回答");
    expect(JSON.stringify(requests.at(-1)).includes("WORK_PROGRESS")).toBe(mode !== "chat");
  });

  it("连续静态读取也遵守用户明确的轮询要求", async () => {
    const { execute, tools } = queue(9);
    const result = await runCyreneHarness(
      input({ tools, messages: [{ role: "user", content: "请持续检查状态直到完成" }] })
    );
    expect(result.finalAnswer).toBe("最终回答");
    expect(execute).toHaveBeenCalledTimes(9);
  });
});
