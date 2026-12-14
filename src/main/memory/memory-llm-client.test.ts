import { inspect } from "node:util";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import {
  MemoryLlmTimeoutError,
  MemoryLlmHttpError,
  MemoryLlmProtocolError,
  MemoryLlmConfigurationError,
  formatMemoryLlmError,
} from "./memory-llm-errors";

// ── Hoisted mock state ──
const mockConfig = vi.hoisted(() => ({
  value: { provider: "test", baseUrl: "https://test.api/v1", model: "test-model", apiKey: "sk-test" },
  requests: [] as Array<Record<string, unknown>>,
  timeoutMs: 30_000,
}));

// ── Mocks ──
vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/test-user-data" },
}));

vi.mock("../runtime-policy", () => ({
  resolveTimeoutPolicy: () => ({ totalMs: mockConfig.timeoutMs }),
  resolveMaxOutputTokens: ({ stage }: { stage: string }) => {
    const map: Record<string, number> = {
      "memory-judge": 800,
      "memory-compressor": 500,
      "memory-reflect": 500,
      "memory-resolver": 700,
    };
    return map[stage] ?? 500;
  },
}));

vi.mock("./memory-llm-shared", () => ({
  loadMemoryModelConfig: () => mockConfig.value,
  stripThinkBlocks: (t: string) => t,
}));

vi.mock("../token-usage-store", () => ({
  recordUsage: vi.fn(),
  recordRequest: vi.fn(),
}));

// ── Import after mocks ──
import {
  getDefaultMaxOutputTokens,
  invokeMemoryLlm,
  invokeMemoryStructuredOutput,
} from "./memory-llm-client";
import {
  parseMemoryJudgeResult,
  validateMemoryJudgeBusiness,
  parseMemoryReflectionResult,
  validateMemoryReflectionBusiness,
} from "./memory-schemas";

import { jsonResponse, responseBody } from "../orchestrator/vendors/sdk-stream/model-fixtures";

// ── Tests ──

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

beforeEach(() => {
  vi.restoreAllMocks();
  mockConfig.value = { provider: "test", baseUrl: "https://test.api/v1", model: "test-model", apiKey: "sk-test" };
  mockConfig.requests = [];
  mockConfig.timeoutMs = 30_000;
});

describe("invokeMemoryStructuredOutput — repair context", () => {
  it("checks the selected memory model window for both legacy and structured calls before network access", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const config = { ...mockConfig.value, source: "inherited-main" as const, contextWindowTokens: 4096 };
    const userPrompt = "🚀".repeat(2000);
    await expect(invokeMemoryLlm({ config, operation: "judge", messages: [{ role: "user", content: userPrompt }], maxOutputTokens: 800 }))
      .rejects.toMatchObject({ reason: "post_compaction_over_budget" });
    const failure = await invokeMemoryStructuredOutput({ config, operation: "judge", systemPrompt: "整理", userPrompt, maxOutputTokens: 800,
      parseSchema: parseMemoryJudgeResult, validateBusiness: validateMemoryJudgeBusiness }).catch((error: unknown) => error);
    expect(formatMemoryLlmError(failure)).toContain("后台记忆请求超过当前模型的输入容量");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("adds validation feedback to a judge repair request", async () => {
    const responses = [
      { text: "not json", finishReason: "stop" },
      { text: '{"candidates":[]}', finishReason: "stop" },
    ];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      mockConfig.requests.push(JSON.parse(init.body as string));
      return jsonResponse(responseBody("openai", responses.shift()));
    }));

    await expect(invokeMemoryStructuredOutput({
      operation: "judge",
      systemPrompt: "system",
      userPrompt: "conversation",
      maxOutputTokens: 800,
      parseSchema: parseMemoryJudgeResult,
      validateBusiness: validateMemoryJudgeBusiness,
    })).resolves.toEqual({ candidates: [], entities: [] });

    const repairMessages = mockConfig.requests[1]?.messages as Array<{ role: string; content: string }>;
    expect(repairMessages.at(-1)?.content).toContain("NO_JSON_OBJECT");
    expect(repairMessages.at(-1)?.content).toContain('{"candidates":[],"entities":[]}');
  });

  it("reflect repair instructs updates format, not groups", async () => {
    const responses = [
      { text: "bad", finishReason: "stop" },
      { text: '{"updates":[]}', finishReason: "stop" },
    ];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      mockConfig.requests.push(JSON.parse(init.body as string));
      return jsonResponse(responseBody("openai", responses.shift()));
    }));

    await expect(invokeMemoryStructuredOutput({
      operation: "reflect",
      systemPrompt: "system",
      userPrompt: "conversation",
      maxOutputTokens: 500,
      parseSchema: parseMemoryReflectionResult,
      validateBusiness: validateMemoryReflectionBusiness,
    })).resolves.toEqual([]);

    const repairMessages = mockConfig.requests[1]?.messages as Array<{ role: string; content: string }>;
    expect(repairMessages.at(-1)?.content).toContain('{"updates":[...]}');
    expect(repairMessages.at(-1)?.content).not.toContain('{"groups":[...]}');
  });
});

describe("getDefaultMaxOutputTokens", () => {
  it("returns correct defaults for each operation", () => {
    expect(getDefaultMaxOutputTokens("judge")).toBe(800);
    expect(getDefaultMaxOutputTokens("compress")).toBe(500);
    expect(getDefaultMaxOutputTokens("reflect")).toBe(500);
    expect(getDefaultMaxOutputTokens("resolve")).toBe(700);
  });
});

describe("MemoryLlmError types", () => {
  it("MemoryLlmTimeoutError has correct message and fields", () => {
    const err = new MemoryLlmTimeoutError(30000, "judge");
    expect(err.name).toBe("MemoryLlmTimeoutError");
    expect(err.timeoutMs).toBe(30000);
    expect(err.operation).toBe("judge");
    expect(err.message).toContain("judge");
    expect(err.message).toContain("30000");
  });

  it("MemoryLlmHttpError preserves status code and operation", () => {
    const err = new MemoryLlmHttpError(401, "compress", "Unauthorized");
    expect(err.name).toBe("MemoryLlmHttpError");
    expect(err.statusCode).toBe(401);
    expect(err.operation).toBe("compress");
    expect(err.responseBody).toBe("Unauthorized");
    expect(err.message).toContain("401");
    expect(err.message).toContain("compress");
  });

  it("MemoryLlmHttpError works without responseBody", () => {
    const err = new MemoryLlmHttpError(500, "resolve");
    expect(err.responseBody).toBeUndefined();
  });

  it("MemoryLlmProtocolError preserves detail", () => {
    const err = new MemoryLlmProtocolError("resolve", "null text");
    expect(err.name).toBe("MemoryLlmProtocolError");
    expect(err.operation).toBe("resolve");
    expect(err.detail).toBe("null text");
  });

  it("MemoryLlmConfigurationError has detail message", () => {
    const err = new MemoryLlmConfigurationError("missing API key");
    expect(err.name).toBe("MemoryLlmConfigurationError");
    expect(err.message).toContain("missing API key");
  });

  it("all error types extend Error", () => {
    expect(new MemoryLlmTimeoutError(1000, "j")).toBeInstanceOf(Error);
    expect(new MemoryLlmHttpError(500, "c")).toBeInstanceOf(Error);
    expect(new MemoryLlmProtocolError("r", "d")).toBeInstanceOf(Error);
    expect(new MemoryLlmConfigurationError("d")).toBeInstanceOf(Error);
  });

  it("formats only safe memory error diagnostics, never arbitrary details or response bodies", () => {
    const error = new MemoryLlmProtocolError("wiki", "sk-secret private prompt", {
      failureCode: "MODEL_HTTP_ERROR", diagnostics: { category: "AUTH", httpStatus: 401, runtimeCode: "E_MODEL_REQUEST_FAILED" },
    });
    expect(formatMemoryLlmError(error)).toBe("后台记忆任务 [wiki] 失败：MODEL_HTTP_ERROR；AUTH；HTTP 401；E_MODEL_REQUEST_FAILED");
    expect(formatMemoryLlmError(new MemoryLlmHttpError(500, "wiki", "secret-provider-body"))).not.toContain("secret");
    expect(formatMemoryLlmError(new MemoryLlmConfigurationError("secret-provider-key"))).not.toContain("secret");
    expect(formatMemoryLlmError(new Error("secret-provider-body"))).toBe("后台记忆任务失败（详见结构化请求诊断）");
    expect(formatMemoryLlmError(new MemoryLlmProtocolError("secret", "secret", {
      failureCode: "secret", diagnostics: { category: "secret" as never, httpStatus: NaN, runtimeCode: "secret" },
    }))).not.toContain("secret");
  });
});

describe("invokeMemoryLlm — configuration validation", () => {
  it("throws MemoryLlmConfigurationError when API key is missing", async () => {
    mockConfig.value = { provider: "test", baseUrl: "https://test.api/v1", model: "test-model", apiKey: "" };

    await expect(
      invokeMemoryLlm({
        operation: "judge",
        messages: [{ role: "user", content: "test" }],
        maxOutputTokens: 800,
      }),
    ).rejects.toThrow(MemoryLlmConfigurationError);
  });
});

describe("invokeMemoryLlm — error distinction", () => {
  it.each([false, true])("response body timeout stays classified after HTTP headers arrive (structured=%s)", async structured => {
    mockConfig.timeoutMs = 20;
    vi.stubGlobal("fetch", vi.fn(async (_url, init: RequestInit) => new Response(new ReadableStream({
      start(controller) {
        init.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
      },
    }), { headers: { "content-type": "application/json" } })));
    const request = structured
      ? invokeMemoryStructuredOutput({ operation: "judge", systemPrompt: "system", userPrompt: "test", maxOutputTokens: 800,
          parseSchema: parseMemoryJudgeResult, validateBusiness: validateMemoryJudgeBusiness })
      : invokeMemoryLlm({ operation: "compress", messages: [{ role: "user", content: "test" }], maxOutputTokens: 500 });
    await expect(request).rejects.toMatchObject(structured
      ? { failureCode: "MODEL_REQUEST_TIMEOUT", diagnostics: { category: "TIMEOUT" } }
      : { name: "MemoryLlmTimeoutError", timeoutMs: 20, operation: "compress" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("external signal abort is NOT wrapped as MemoryLlmTimeoutError", async () => {
    // fetch hangs until signal aborts
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const err = new Error("The operation was aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    }));

    const controller = new AbortController();
    const promise = invokeMemoryLlm({
      operation: "judge",
      messages: [{ role: "user", content: "test" }],
      maxOutputTokens: 800,
      signal: controller.signal,
    });

    // Abort externally after a short delay
    setTimeout(() => controller.abort(), 10);

    await expect(promise).rejects.toThrow(/cancelled by external signal/);
    await expect(promise).rejects.not.toThrow(MemoryLlmTimeoutError);
  });

  it("filters long tokens and reflected credentials before storing memory error details", async () => {
    const message = ["请联系服务商。", "x".repeat(5000), "key=" + mockConfig.value.apiKey, "请勿重发。"].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message } }), {
      status: 403, headers: { "content-type": "application/json" },
    })));
    const error = await invokeMemoryLlm({
      operation: "judge", messages: [{ role: "user", content: "test" }], maxOutputTokens: 500,
    }).catch(e => e);
    expect(error).toBeInstanceOf(MemoryLlmHttpError);
    expect(error.responseBody).toBe("请联系服务商。\n[REDACTED]\n[REDACTED]\n请勿重发。");
    expect(inspect(error, { depth: null }) + JSON.stringify(error)).not.toMatch(/请联系服务商|sk-test|xxxx/);
  });

  it("HTTP error body is truncated to 1500 chars", async () => {
    // Use diagnostic text here. A long unbroken token is intentionally removed before truncation.
    const longMessage = "模型服务繁忙。Please try again later. ".repeat(200);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: longMessage } }), {
      status: 500, headers: { "content-type": "application/json" },
    })));

    try {
      await invokeMemoryLlm({
        operation: "compress",
        messages: [{ role: "user", content: "test" }],
        maxOutputTokens: 500,
      });
      expect.fail("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(MemoryLlmHttpError);
      const httpErr = err as MemoryLlmHttpError;
      expect(httpErr.responseBody).toBe(longMessage.slice(0, 1500) + "…(truncated)");
      expect(inspect(httpErr)).not.toContain("模型服务繁忙");
      expect(JSON.stringify(httpErr)).not.toContain("模型服务繁忙");
      // 1500 chars of content + "…(truncated)" suffix
      expect(httpErr.responseBody!.length).toBeLessThanOrEqual(1520);
    }
  });
});
