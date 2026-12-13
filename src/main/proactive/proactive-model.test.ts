import { jsonResponse, responseBody, sseResponse, streamEvents } from "../orchestrator/vendors/sdk-stream/model-fixtures";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  recordUsage: vi.fn(),
  recordRequest: vi.fn(),
}));


vi.mock("../token-usage-store", () => ({ recordUsage: mocks.recordUsage, recordRequest: mocks.recordRequest }));

import { runProactiveModel } from "./proactive-model";

describe("runProactiveModel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("collects one streaming main-model request with no tool capability", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) =>
      sseResponse(streamEvents("openai", { text: '{"decision":"send","text":"休息一下吧♪"}' }), true));

    const result = await runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "model", apiKey: "key" },
      messages: [
        { role: "system", content: "persona + proactive system" },
        { role: "user", content: "return json" },
      ],
      timeoutMs: 1_000,
      fetchFn,
    });

    const request = JSON.parse(String(fetchFn.mock.calls[0][1]?.body));
    expect(request.stream).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveProperty("tools");
    expect(JSON.stringify(request)).not.toContain("tool_calls");
    expect(result).toEqual({ kind: "send", text: "休息一下吧♪" });
    expect(mocks.recordUsage).toHaveBeenCalledWith(3, 2, 1, 0, "model", undefined);
  });

  it("returns silent only after parsing the complete response", async () => {
    const fetchFn = vi.fn(async () => jsonResponse(responseBody("openai", { text: '{"decision":"silent","text":""}' })));
    await expect(runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "model", apiKey: "key" },
      messages: [{ role: "system", content: "system" }],
      timeoutMs: 1_000,
      fetchFn,
    })).resolves.toEqual({ kind: "silent" });
  });

  it.each(["decision", "message"] as const)("%s refuses an oversized turn before HTTP", async parse => {
    const fetchFn = vi.fn();
    const result = await runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "k", contextWindowTokens: 4096 },
      messages: [{ role: "user", content: "🪐".repeat(1500) }], parse, timeoutMs: 1000, fetchFn,
    });
    expect(result).toMatchObject({ kind: "error", reason: "post_compaction_over_budget" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("classifies invalid output and HTTP failures for safe fallback", async () => {
    await expect(runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "model", apiKey: "key" },
      messages: [{ role: "system", content: "system" }],
      timeoutMs: 1_000,
      fetchFn: vi.fn(async () => jsonResponse(responseBody("openai", { text: "not-json" }))),
    })).resolves.toEqual({ kind: "invalid", reason: "invalid_json" });

    await expect(runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "model", apiKey: "key" },
      messages: [{ role: "system", content: "system" }],
      timeoutMs: 1_000,
      fetchFn: vi.fn(async () => new Response("bad", { status: 503 })),
    })).resolves.toEqual({ kind: "error", reason: "http_503" });
  });

  it("rejects tool-role or tool-call messages before network access", async () => {
    const fetchFn = vi.fn();
    const result = await runProactiveModel({
      settings: { provider: "test", baseUrl: "https://example.test", model: "model", apiKey: "key" },
      messages: [{ role: "tool", content: "forbidden", toolCallId: "1" }],
      timeoutMs: 1_000,
      fetchFn,
    });
    expect(result).toEqual({ kind: "error", reason: "tool_content_forbidden" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("reserves room for GPT reasoning and reports output exhaustion instead of hiding it as silence", async () => {
    const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({
      ...responseBody("openai"), choices: [{ index: 0, message: { role: "assistant", content: "" }, finish_reason: "length" }],
    }));
    const result = await runProactiveModel({
      settings: { provider: "OpenAI", baseUrl: "https://example.test", model: "gpt-6.1-sol", apiKey: "key", reasoning: { mode: "on", effort: "high" } },
      messages: [{ role: "system", content: "system" }], timeoutMs: 1000,
      fetchFn,
    });
    const body = JSON.parse(String(fetchFn.mock.calls[0][1]?.body));
    expect(body.max_tokens ?? body.max_completion_tokens ?? Infinity).toBeGreaterThanOrEqual(8192);
    expect(result).toEqual({ kind: "invalid", reason: "output_token_limit" });
  });
});
