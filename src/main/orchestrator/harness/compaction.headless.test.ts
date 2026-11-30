import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, ChatResponse, ChatVendorAdapter, ModelMessageOrigin } from "../vendors/types";
import type { HarnessInput } from "./types";
import type { TranscriptSink } from "../transcript-sink";

const mocks = vi.hoisted(() => ({
  adapter: { id: "fixture", transport: "openai" },
  stream: vi.fn(),
}));
vi.mock("../vendors", () => ({
  getAdapterForConfig: () => mocks.adapter,
  streamChatWithSdk: mocks.stream,
  generateChatWithAiSdk: vi.fn(),
  resolveTransport: () => "openai",
}));
vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));

import { runCyreneHarness } from "./cyrene-harness";
import { findSafeCutPointForRetainedTokens, resolveCompactionRetainTokens } from "./compaction";
import { modelMessageOrigin } from "../vendors/model-history";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { FileToolOutputStore } from "./tool-output/file-tool-output-store";

const vendorConfig: HarnessInput["vendorConfig"] = {
  provider: "fixture", baseUrl: "https://fixture.test/v1", model: "source-model", apiKey: "fixture-key",
};
const origin = modelMessageOrigin(mocks.adapter as ChatVendorAdapter, vendorConfig);
const otherOrigin: ModelMessageOrigin = { ...origin, model: "other-model" };

function userMessage(tokens: number): ChatMessage {
  return { role: "user", content: "u".repeat((tokens - 4) * 4) };
}

function reasoningMessage(tokens: number, text = "done"): ChatMessage {
  return {
    role: "assistant", content: text,
    providerReplay: { version: 1, origin, content: [
      { type: "reasoning", text: "r".repeat(tokens * 4) },
      { type: "text", text },
    ] },
  };
}

function sink(): TranscriptSink {
  return {
    appendAssistant: vi.fn(async () => "assistant-entry"),
    appendToolResult: vi.fn(async () => undefined),
    closeInterruption: vi.fn(async () => undefined),
    checkpoint: vi.fn(async () => undefined),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.stream.mockResolvedValue({
    assistantMessage: { role: "assistant", content: "继续完成" },
    text: "继续完成", toolCalls: [], finishReason: "stop", raw: {},
  } satisfies ChatResponse);
});

describe("持久化压缩按实际请求来源保留尾窗", () => {
  it("同源 reasoning 挤占尾窗时缩短完整尾部，异源只计便携内容", () => {
    const messages = [userMessage(1_000), userMessage(1_000), reasoningMessage(2_000), userMessage(100)];
    const before = structuredClone(messages);
    const base = { messages, defaultRetainTokens: 1_500, usableInputBudget: 4_000,
      fixedInputTokens: 1_000, transientTokens: 0 };

    const same = resolveCompactionRetainTokens({ ...base, messageOrigin: origin });
    const other = resolveCompactionRetainTokens({ ...base, messageOrigin: otherOrigin });

    expect(same).toBe(100);
    expect(findSafeCutPointForRetainedTokens(messages, same, origin)).toBe(3);
    expect(other).toBe(1_105);
    expect(findSafeCutPointForRetainedTokens(messages, other, otherOrigin)).toBe(1);
    expect(messages).toEqual(before);
  });

  it("最新完整消息的同源重放已超过容量时拒绝切分，异源仍可保留", () => {
    const messages = [userMessage(1_000), reasoningMessage(2_000)];
    const before = structuredClone(messages);
    const base = { messages, defaultRetainTokens: 500, usableInputBudget: 2_500,
      fixedInputTokens: 1_000, transientTokens: 0 };

    expect(() => resolveCompactionRetainTokens({ ...base, messageOrigin: origin }))
      .toThrow(expect.objectContaining({ reason: "latest_group_over_budget" }));
    expect(resolveCompactionRetainTokens({ ...base, messageOrigin: otherOrigin })).toBe(5);
    expect(messages).toEqual(before);
  });
});

describe("Harness 持久化压缩保持计量来源一致", () => {
  it.each(["source-model", "other-model"])(
    "%s 的历史重放开销不会被差额误判成不可压缩的固定提示词", async (model) => {
      const latest = userMessage(100);
      // 跨模型时只剩可移植正文；两组的旧前缀都足以用检查点缩短。
      const messages = [reasoningMessage(6_000, "已核对的工作记录。".repeat(40)), latest];
      const before = structuredClone(messages);
      const compactTranscript = vi.fn(async () => [{ role: "system" as const, content: "old summary" }, latest]);

      const result = await runCyreneHarness({
        systemPrompt: "s".repeat(16_000), messages, tools: [], vendorConfig: { ...vendorConfig, model },
        allowedBuiltinToolIds: new Set(), includeInteractiveTools: false,
        transcriptSink: sink(), compactTranscript,
        config: { contextWindowTokens: 10_000, reservedOutputTokens: 500, safetyMarginTokens: 0,
          compactionThreshold: 0.4 },
      });

      expect(result.finalAnswer).toBe("继续完成");
      expect(compactTranscript).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ retainTokens: 100 }));
      expect(mocks.stream).toHaveBeenCalledOnce();
      const request = mocks.stream.mock.calls[0][0].request;
      expect(request.messages.some((message: ChatMessage) => message === latest || message.content === latest.content)).toBe(true);
      expect(request.messages.some((message: ChatMessage) => message.providerReplay)).toBe(false);
      expect(messages).toEqual(before);
    },
  );

  it.each([
    { model: "source-model", allowed: false },
    { model: "other-model", allowed: true },
  ])("压缩后 $model 的私有重放决定是否满足硬输入预算：$allowed", async ({ model, allowed }) => {
    const replay = reasoningMessage(2_000);
    const latest = userMessage(100);
    const messages = [userMessage(5_000), replay, latest];
    const before = structuredClone(messages);
    // 摘要比原来的 5000-token 旧前缀更短，但同源 retained reasoning 仍会挤占输入容量。
    const compactTranscript = vi.fn(async () => [
      { role: "system" as const, content: "s".repeat((4_000 - 4) * 4) }, replay, latest,
    ]);

    const result = await runCyreneHarness({
      systemPrompt: "s".repeat(16_000), messages, tools: [], vendorConfig: { ...vendorConfig, model },
      allowedBuiltinToolIds: new Set(), includeInteractiveTools: false,
      transcriptSink: sink(), compactTranscript,
      config: { contextWindowTokens: 10_000, reservedOutputTokens: 500, safetyMarginTokens: 0 },
    });

    expect(compactTranscript).toHaveBeenCalledOnce();
    expect(mocks.stream).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(result.finalAnswer).toContain(allowed ? "继续完成" : "最新消息仍超过模型输入容量");
    expect(messages).toEqual(before);
  });
});

describe("Work 工具结果的硬容量门控", () => {
  it.each([1, 2])("4096 窗口下 %i 个真实并行回读按本轮预算分页，下一轮仍可回答", async count => {
    const root = await mkdtemp(path.join(tmpdir(), "cyrene-work-read-page-"));
    try {
      const store = new FileToolOutputStore(root);
      const source = Array.from({ length: 4_000 }, (_, n) => `第${n}行𠮷🌲\n`).join("");
      const points = Array.from(source);
      const ref = await store.put({ conversationId: "c1", runId: "previous", toolCallId: "logscan", toolName: "read_file",
        outcome: "success", output: source, truncatedForModel: true });
      const calls = Array.from({ length: count }, (_, i) => ({ name: "read_tool_result", id: `page-${i}`,
        arguments: JSON.stringify({ result_ref: ref.resultRef, offset: i * 1000, length: 8192 }) }));
      mocks.stream.mockResolvedValueOnce({ assistantMessage: { role: "assistant", toolCalls: calls, content: "" },
        text: "", toolCalls: calls, finishReason: "tool_calls", raw: {} } satisfies ChatResponse);
      const result = await runCyreneHarness({
        systemPrompt: "读取保存的日志。", messages: [{ role: "user", content: "核对日志" }],
        tools: [], allowedBuiltinToolIds: new Set(["read_tool_result"]), vendorConfig, runId: "read-work",
        config: { contextWindowTokens: 4096 }, toolContext: { conversationId: "c1", runId: "read-work", userQuery: "核对日志" },
        toolOutputStore: store,
      });
      expect(result.finalAnswer).toBe("继续完成");
      expect(mocks.stream).toHaveBeenCalledTimes(2);
      const second = mocks.stream.mock.calls[1]![0].request.messages as ChatMessage[];
      const pages = second.filter(m => m.role === "tool");
      expect(pages.map(m => m.toolCallId)).toEqual(calls.map(call => call.id));
      for (const [i, message] of pages.entries()) {
        const observation = JSON.parse(message.content as string);
        expect(observation.outcome).toBe("success");
        const page = JSON.parse(observation.output);
        expect(page.nextOffset).toBeGreaterThan(page.offset);
        expect(page.nextOffset - page.offset).toBeLessThan(8192);
        expect(page.offset).toBe(i * 1000);
        expect(page.content).toBe(points.slice(page.offset, page.nextOffset).join(""));
        expect(page.totalCodePoints).toBe(points.length);
        expect(Buffer.byteLength(message.content as string)).toBeLessThanOrEqual(4096 / (2 * count));
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("检查点重建带回原始大结果时再次缩短预览，保留同会话可查询的完整正文", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "cyrene-work-budget-"));
    try {
      const store = new FileToolOutputStore(root);
      const output = "历史输出。".repeat(2400) + "中部代号 W-147" + "末段记录。".repeat(2400);
      const ref = await store.put({ conversationId: "c1", runId: "previous", toolCallId: "read-1", toolName: "read_file",
        outcome: "success", output, truncatedForModel: false });
      const call = { role: "assistant" as const, toolCalls: [{ id: "read-1", name: "read_file", arguments: "{}" }] };
      const full = { role: "tool" as const, name: "read_file", toolCallId: "read-1", content: JSON.stringify({
        outcome: "success", tool: "read_file", truncated: false, fullOutputRef: ref.resultRef, output,
      }) };
      const original = full.content;
      const compactTranscript = vi.fn(async () => [{ role: "system" as const, content: "之前已读取文件。" }, call, full]);
      const result = await runCyreneHarness({
        systemPrompt: "检查保存的结果。", messages: [userMessage(3900), { role: "user", content: "查找核对代号。" }],
        tools: [], allowedBuiltinToolIds: new Set(["read_tool_result"]), vendorConfig,
        config: { contextWindowTokens: 4096 }, toolContext: { conversationId: "c1", runId: "resumed", userQuery: "查找代号" },
        toolOutputStore: store, transcriptSink: sink(), compactTranscript,
      });
      expect(result.finalAnswer).toBe("继续完成");
      expect(compactTranscript).toHaveBeenCalledOnce();
      expect(mocks.stream).toHaveBeenCalledOnce();
      const request = mocks.stream.mock.calls[0]![0].request;
      const retained = request.messages.find((message: ChatMessage) => message.role === "tool");
      const preview = JSON.parse(retained.content);
      expect(retained.toolCallId).toBe("read-1");
      expect(preview).toMatchObject({ truncated: true, fullOutputRef: ref.resultRef });
      expect(preview.output.length).toBeLessThan(output.length);
      expect(preview.output).not.toContain("W-147");
      const lookup = await store.find({ conversationId: "c1", resultRef: ref.resultRef, query: "W-147" });
      expect(lookup?.matches).toHaveLength(1);
      expect(full.content).toBe(original);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("临时 Work 运行只有一条放不下的用户消息时不发出模型请求", async () => {
    const history = [userMessage(9000)];
    const result = await runCyreneHarness({
      systemPrompt: "", messages: history, tools: [], vendorConfig, allowedBuiltinToolIds: new Set(),
      config: { contextWindowTokens: 4096 },
    });
    expect(result.terminateReason).toBe("error");
    expect(mocks.stream).not.toHaveBeenCalled();
    expect(history[0]!.content).toHaveLength((9000 - 4) * 4);
  });

  it("长十六进制日志不能按普通英文估算后作为当前指令发出", async () => {
    const log = "17b6c40e9a3d85f2".repeat(400);
    const result = await runCyreneHarness({
      systemPrompt: "核对以下日志", messages: [{ role: "user", content: log }], tools: [], vendorConfig,
      allowedBuiltinToolIds: new Set(), config: { contextWindowTokens: 4096 },
    });
    expect(result.terminal?.status).toBe("runtime_error");
    expect(mocks.stream).not.toHaveBeenCalled();
  });
});
