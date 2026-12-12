import { afterEach, describe, expect, it, vi } from "vitest";
import { runCyreneHarness } from "./cyrene-harness";
import type { HarnessEvent } from "./types";
import type { ChatMessage, Transport } from "../vendors/types";
import type { ToolDefinition } from "../tools/registry/tool-registry";
import { responseBody, sseResponse, streamEvents } from "../vendors/sdk-stream/model-fixtures";

vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

/** Complete provider stream with one syntactically invalid tool argument value. */
function malformedToolStream(transport: Transport) {
  const events: any[] = streamEvents(transport, { tool: true, reasoning: true, text: "准备查询" });
  for (const event of events) {
    if (transport === "openai") {
      for (const call of event.choices?.[0]?.delta?.tool_calls ?? []) call.function.arguments = "{";
    } else if (transport === "anthropic") {
      if (event.delta?.type === "input_json_delta") event.delta.partial_json = "{";
    } else {
      if (event.type === "response.function_call_arguments.delta") event.delta = "{";
      if (event.item?.type === "function_call") event.item.arguments = "{";
      for (const item of event.response?.output ?? []) if (item.type === "function_call") item.arguments = "{";
    }
  }
  return sseResponse(events, transport === "openai");
}

describe("malformed provider tool JSON recovery", () => {
  it("classifies malformed arguments appearing only in a sparse Responses terminal as tool input and recovers", async () => {
    let calls = 0;
    const network = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        const events = streamEvents("responses", { text: "准备查询" });
        const terminal: any = responseBody("responses", { tool: true, text: "准备查询" });
        terminal.output.find((item: any) => item.type === "function_call").arguments = '{"city":';
        events[events.length - 1] = { type: "response.completed", response: terminal };
        return sseResponse(events);
      }
      return sseResponse(streamEvents("responses", { text: "参数错误，未执行查询。" }));
    });
    vi.stubGlobal("fetch", network);
    const execute = vi.fn(async () => "must not execute");
    const events: HarnessEvent[] = [];
    const result = await runCyreneHarness({ systemPrompt: "test", messages: [{ role: "user", content: "北京天气" }],
      tools: [{ id: "weather", name: "天气", description: "查询天气", enabled: true, effectKind: "read",
        inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }, execute }],
      vendorConfig: { provider: "custom", baseUrl: "https://provider.test/v1", model: "model-test", apiKey: "fixture-key", explicitTransport: "responses" },
      config: { modelRequestMaxRetries: 0, modelRequestIdleTimeoutMs: 1000, totalTimeoutMs: 5000 }, onEvent: event => events.push(event),
    });
    expect(result.finalAnswer).toBe("参数错误，未执行查询。");
    expect(network).toHaveBeenCalledTimes(2);
    expect(execute).not.toHaveBeenCalled();
    expect(events.filter(event => event.type === "runtime_feedback")).toHaveLength(1);
  });

  it.each(["openai", "responses", "anthropic"] as const)("%s SDK failure is corrected once without persisting or dispatching the partial call", async transport => {
    const requests: any[] = [];
    const execute = vi.fn(async () => "北京晴");
    const weather: ToolDefinition = {
      id: "weather", name: "天气", description: "查询天气", enabled: true, effectKind: "read",
      inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }, execute,
    };
    const network = vi.fn(async (_url: unknown, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length === 1) return malformedToolStream(transport);
      if (requests.length === 2) return sseResponse(streamEvents(transport, { tool: true, text: "" }), transport === "openai");
      return sseResponse(streamEvents(transport, { text: "北京晴，查询完成。" }), transport === "openai");
    });
    vi.stubGlobal("fetch", network);
    const assistantMessages: ChatMessage[] = [];
    const events: HarnessEvent[] = [];
    const result = await runCyreneHarness({
      systemPrompt: "查询天气", messages: [{ role: "user", content: "北京天气" }], tools: [weather],
      vendorConfig: { provider: "custom", baseUrl: "https://provider.test/v1", model: "model-test", apiKey: "fixture-key", explicitTransport: transport },
      config: { modelRequestMaxRetries: 0, modelRequestIdleTimeoutMs: 1000, totalTimeoutMs: 5000 },
      transcriptSink: {
        appendAssistant: async ({ message }) => { assistantMessages.push(message); return `a-${assistantMessages.length}`; },
        appendToolResult: async () => {}, closeInterruption: async () => {},
      },
      onEvent: event => events.push(event),
    });
    expect(result.finalAnswer).toBe("北京晴，查询完成。");
    expect(result.terminated).toBe(false);
    expect(network).toHaveBeenCalledTimes(3);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toEqual({ city: "北京" });
    expect(assistantMessages.flatMap(message => message.toolCalls ?? [])).toHaveLength(1);
    expect(events.filter(event => event.type === "runtime_feedback")).toHaveLength(1);
    expect(events.filter(event => event.type === "reasoning_start")).toHaveLength(1);
    expect(events.filter(event => event.type === "reasoning_end")).toHaveLength(1);
    expect(events).toContainEqual({ type: "candidate_text_discard", roundId: "round-0" });
    expect(JSON.stringify(requests[1])).toContain("整个工具批次均未执行");
    expect(events.at(-1)).toMatchObject({ type: "context_usage", snapshot: { phase: "terminal" } });
  });
});
