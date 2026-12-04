import { afterEach, describe, expect, it, vi } from "vitest";
import type { LlmClient } from "./services/llm/llm-client";
import type { ModelSettings } from "./settings/model-settings";
import { createPluginLlmService, pluginGenerateText, type EnqueuePluginLlmTask } from "./plugin-llm";
import { AgentRuntimeError } from "./orchestrator/agent-runtime-error";

vi.mock("./timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 765_432, modelRequestTimeoutSec: 10 }) }));
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function settings(patch: Partial<ModelSettings> = {}): ModelSettings {
  return {
    mode: "auto",
    provider: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-5-mini",
    apiKey: "secret",
    explicitTransport: "openai",
    perProvider: {},
    runtimeSync: "off",
    stickerEnabled: true,
    stickerSize: "standard",
    stickerSimilarityThreshold: 0.55,
    chatRequestTimeoutSec: 300,
    modelRequestMaxRetries: 0,
    citaRepairBudgetSec: 8,
    rerankerMode: "none",
    embeddingModel: "bgem3",
    multimodal: false,
    contextWindowTokens: 128000,
    ...patch,
  };
}

function harness() {
  const chatNonStream = vi.fn<LlmClient["chatNonStream"]>(async () => ({
    text: "generated text",
    finishReason: "stop",
  }));
  const llmClient = { chatNonStream } as unknown as LlmClient;
  const labels: string[] = [];
  const queueOptions: unknown[] = [];
  const enqueueTask: EnqueuePluginLlmTask = async (label, task, options) => {
    labels.push(label);
    queueOptions.push(options);
    return task();
  };
  return { chatNonStream, llmClient, enqueueTask, labels, queueOptions };
}

describe("pluginGenerateText", () => {
  it.each([
    ["", "stop", undefined, "PLUGIN_LLM_EMPTY"],
    ['{"summary":"未完成', "length", undefined, "PLUGIN_LLM_TRUNCATED"],
    ["", "max_tokens", undefined, "PLUGIN_LLM_TRUNCATED"],
    ["", "stop", "拒答内容", "PLUGIN_LLM_REFUSAL"],
    ["partial", "content_filter", undefined, "PLUGIN_LLM_REFUSAL"],
  ])("将不完整结果分类，避免把半截正文当作成功：%s / %s", async (text, finishReason, refusal, code) => {
    const h = harness();
    h.chatNonStream.mockResolvedValue({ text: text!, finishReason: finishReason!, refusal });
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask))
      .rejects.toMatchObject({ code });
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
  });

  it.each([
    { category: "OUTPUT_LIMIT" as const, responseIssue: undefined, code: "PLUGIN_LLM_TRUNCATED" },
    { category: "RESPONSE_FORMAT" as const, responseIssue: "reasoning_only" as const, code: "PLUGIN_LLM_EMPTY" },
  ])("保留 SDK 的输出失败类别：$code", async ({ category, responseIssue, code }) => {
    const h = harness();
    h.chatNonStream.mockRejectedValue(new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "upstream", {
      modelFailure: { provider: "chatgpt", model: "m", category, ...(responseIssue ? { responseIssue } : {}) },
    }));
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask))
      .rejects.toMatchObject({ code, diagnostics: { category } });
  });

  it("主模型设置为不重试时保留网络限流错误，且禁止队列额外重试", async () => {
    const h = harness();
    const error = new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "HTTP 429", {
      modelFailure: { provider: "chatgpt", model: "m", category: "RATE_LIMIT", status: 429 }, retryAfterMs: 70_000,
    });
    h.chatNonStream.mockRejectedValue(error);
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask)).rejects.toBe(error);
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
    expect(h.queueOptions).toEqual([{ retryRateLimit: false }]);
  });

  it("JSON 任务只改变格式约束，保留主模型高推理与默认输出预算", async () => {
    const h = harness(), config = settings({ provider: "ChatGPT（OpenAI）", model: "gpt-6-sol", reasoning: { mode: "on", effort: "high" } }), original = structuredClone(config);
    await pluginGenerateText([{ role: "user", content: "写手记" }], config, h.llmClient, h.enqueueTask, { responseFormat: "json" });
    expect(h.chatNonStream.mock.calls[0]?.[5]).toBeUndefined();
    expect(h.chatNonStream.mock.calls[0]?.[0].reasoning).toEqual({ mode: "on", effort: "high" });
    expect(h.chatNonStream.mock.calls[0]?.[6]?.maxTokens).toBeUndefined();
    expect(h.chatNonStream.mock.calls[0]?.[3]).toBe(765_432);
    expect(h.chatNonStream.mock.calls[0]?.[6]).toMatchObject({ structuredOutput: { mode: "json_object" } });
    expect(config).toEqual(original);
  });

  it("同名未知中转不猜测结构化协议支持", async () => {
    const h = harness();
    await pluginGenerateText([{ role: "user", content: "写手记" }], settings({ baseUrl: "https://relay.invalid/v1" }), h.llmClient, h.enqueueTask, { responseFormat: "json" });
    expect(h.chatNonStream.mock.calls[0]?.[6]).toMatchObject({ structuredOutput: { mode: "prompt_json", sendJsonObjectHint: false } });
    expect(h.chatNonStream.mock.calls[0]?.[1].at(-1)?.content).toContain("JSON");
  });

  it.each([{ summary: "已读完", expressions: [] }, []])("完整结构化结果可在无文本时序列化：%o", async value => {
    const h = harness();
    h.chatNonStream.mockResolvedValue({ text: "", finishReason: "stop", structuredValue: value, thinking: "不可用作正文" });
    expect(await pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask, { responseFormat: "json" })).toBe(JSON.stringify(value));
  });

  it("拒绝任意 responseFormat，排队前不触发模型", async () => {
    const h = harness();
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask,
      { responseFormat: "schema" as never })).rejects.toThrow(/responseFormat/);
    expect(h.labels).toEqual([]);
  });

  it("在队列等待和限流退避中停止后不再发请求", async () => {
    const h = harness(), controller = new AbortController();
    const enqueue: EnqueuePluginLlmTask = async (_label, task) => { controller.abort(); return task(); };
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, enqueue,
      { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(h.chatNonStream).not.toHaveBeenCalled();
  });

  it("排队时取消会立即结束等待，后来出队也不会调用模型", async () => {
    const h = harness(), controller = new AbortController();
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const enqueue: EnqueuePluginLlmTask = async (_label, task) => { await ready; return task(); };
    const pending = pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, enqueue,
      { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    release();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(h.chatNonStream).not.toHaveBeenCalled();
  });

  it("供应商忽略取消并迟到返回，也不把结果交给插件保存", async () => {
    const h = harness(), controller = new AbortController();
    h.chatNonStream.mockImplementation(async () => { controller.abort(); return { text: "迟到正文", finishReason: "stop" }; });
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], settings(), h.llmClient, h.enqueueTask,
      { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
  it("通过统一 LlmClient 和后台队列发送非流式请求", async () => {
    const h = harness();
    const result = await pluginGenerateText(
      [{ role: "user", content: "Write a short greeting" }],
      settings(),
      h.llmClient,
      h.enqueueTask,
      { maxTokens: 2048, timeoutMs: 5000, purpose: "demo:summary" },
    );

    expect(result).toBe("generated text");
    expect(h.labels).toEqual(["plugin:demo:summary"]);
    expect(h.chatNonStream).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-5-mini" }),
      [{ role: "user", content: "Write a short greeting" }],
      undefined,
      expect.any(Number),
      "plugin:demo:summary",
      undefined,
      { maxTokens: 2048, onStreamActivity: expect.any(Function) },
      expect.any(AbortSignal),
    );
    expect(h.chatNonStream.mock.calls[0]![3]).toBeGreaterThan(4900);
    expect(h.chatNonStream.mock.calls[0]![3]).toBeLessThanOrEqual(5000);
  });

  it("没有 API Key 时拒绝请求", async () => {
    const h = harness();
    await expect(
      pluginGenerateText(
        [{ role: "user", content: "你好" }],
        settings({ apiKey: "" }),
        h.llmClient,
        h.enqueueTask,
      ),
    ).rejects.toThrow(/API Key/);
  });

  it("拒绝无效预算数值，不用任意小额度限制有效覆盖", async () => {
    const h = harness();
    await expect(
      pluginGenerateText(
        [{ role: "user", content: "你好" }],
        settings(),
        h.llmClient,
        h.enqueueTask,
        { maxTokens: 0 },
      ),
    ).rejects.toThrow(/maxTokens/);
    await pluginGenerateText([{ role: "user", content: "你好" }], settings(), h.llmClient, h.enqueueTask, { maxTokens: 32_768, timeoutMs: 600_000 });
    expect(h.chatNonStream.mock.calls[0]?.[6]?.maxTokens).toBe(32_768);
    expect(h.chatNonStream.mock.calls[0]![3]).toBeGreaterThan(599_000);
    expect(h.chatNonStream.mock.calls[0]![3]).toBeLessThanOrEqual(600_000);
    await pluginGenerateText([{ role: "user", content: "你好" }], settings(), h.llmClient, h.enqueueTask, { timeoutMs: 0 });
    expect(h.chatNonStream.mock.calls[1]?.[3]).toBe(0);
  });
});

describe("插件继承主模型请求重试", () => {
  const messages = [{ role: "user" as const, content: "写手记" }];
  function rateLimit(retryAfterMs = 0) {
    return new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "HTTP 429", {
      modelFailure: { provider: "chatgpt", model: "m", category: "RATE_LIMIT", status: 429, retryable: true }, retryAfterMs,
    });
  }
  it("首次加用户设置的次数，单次预算沿用主chat且队列不叠加重试", async () => {
    const h = harness(), failure = rateLimit();
    h.chatNonStream.mockRejectedValue(failure);
    await expect(pluginGenerateText(messages, settings({ modelRequestMaxRetries: 2 }), h.llmClient, h.enqueueTask)).rejects.toBe(failure);
    expect(h.chatNonStream).toHaveBeenCalledTimes(3);
    expect(h.chatNonStream.mock.calls.map(call => call[3])).toEqual([765_432, 765_432, 765_432]);
    expect(h.queueOptions).toEqual([{ retryRateLimit: false }]);
  });
  it("显式总预算会跨重试扣减，而不是每次重新获得完整时长", async () => {
    const h = harness();
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    h.chatNonStream.mockImplementationOnce(async () => { now += 400; throw rateLimit(); });
    await expect(pluginGenerateText(messages, settings({ modelRequestMaxRetries: 2 }), h.llmClient, h.enqueueTask, { timeoutMs: 1000 })).resolves.toBe("generated text");
    expect(h.chatNonStream.mock.calls.map(call => call[3])).toEqual([1000, 600]);
  });
  it("Retry-After 超出剩余预算会直接结束且不提前再次发送", async () => {
    const h = harness();
    h.chatNonStream.mockRejectedValue(rateLimit(70_000));
    await expect(pluginGenerateText(messages, settings({ modelRequestMaxRetries: 2 }), h.llmClient, h.enqueueTask, { timeoutMs: 5000 }))
      .rejects.toMatchObject({ code: "E_MODEL_REQUEST_TIMEOUT", modelFailure: { category: "TIMEOUT" } });
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
  });
  it("取消真实 Retry-After 退避后立即结束，不产生第二个请求", async () => {
    const h = harness(), controller = new AbortController();
    h.chatNonStream.mockRejectedValue(rateLimit(70_000));
    const pending = pluginGenerateText(messages, settings({ modelRequestMaxRetries: 2 }), h.llmClient, h.enqueueTask, { signal: controller.signal });
    await new Promise<void>(resolve => setImmediate(resolve));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
  });
  it("收到响应字节会续期全局空闲超时，硬期限独立传给SDK", async () => {
    vi.useFakeTimers();
    const h = harness();
    h.chatNonStream.mockImplementation((_settings, _messages, _temp, _timeout, _label, _reasoning, _options, signal) =>
      new Promise((_resolve, reject) => { signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }); }));
    const pending = pluginGenerateText(messages, settings(), h.llmClient, h.enqueueTask);
    const rejected = expect(pending).rejects.toMatchObject({ code: "E_MODEL_REQUEST_TIMEOUT" });
    await vi.advanceTimersByTimeAsync(9000);
    h.chatNonStream.mock.calls[0]![6]!.onStreamActivity!();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.chatNonStream.mock.calls[0]![7]!.aborted).toBe(false);
    expect(h.chatNonStream.mock.calls[0]![3]).toBe(765_432);
    await vi.advanceTimersByTimeAsync(8000);
    await rejected;
  });
  it("模型完成但输出不足不被传输层再次请求", async () => {
    const h = harness();
    h.chatNonStream.mockRejectedValue(new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "budget", {
      modelFailure: { provider: "chatgpt", model: "m", category: "OUTPUT_LIMIT" },
    }));
    await expect(pluginGenerateText(messages, settings({ modelRequestMaxRetries: 5 }), h.llmClient, h.enqueueTask))
      .rejects.toMatchObject({ code: "PLUGIN_LLM_TRUNCATED" });
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
  });
});

describe("插件复用现有模型档案", () => {
  function profiles() {
    return settings({ defaultModelProfileId: "a", modelProfiles: [
      { id: "a", provider: "ChatGPT（OpenAI）", model: "gpt-6-sol", baseUrl: "https://a.invalid/v1", apiKey: "a-secret", explicitTransport: "responses", responsesNative: true, reasoning: { mode: "on", effort: "high" }, contextWindowTokens: 65_536 },
      { id: "b", provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", baseUrl: "https://b.invalid/v1", apiKey: "b-secret", explicitTransport: "openai", reasoning: { mode: "on", effort: "medium" }, contextWindowTokens: 32_768,
        modelOptions: { "gpt-6.1-sol": { contextWindowTokens: 98_304 } } },
    ] });
  }
  it("默认实时跟随主模型，手选档案覆盖全部配置且不改变默认", async () => {
    const h = harness();
    let current = profiles();
    const service = createPluginLlmService({ loadModelSettings: () => current, llmClient: h.llmClient, enqueueTask: h.enqueueTask });
    expect(service.supportsModelProfileSelection).toBe(true);
    const messages = [{ role: "user" as const, content: "写手记" }];
    await service.generateText(messages, { responseFormat: "json" });
    expect(h.chatNonStream.mock.calls[0]?.[0]).toMatchObject({ model: "gpt-6-sol", baseUrl: "https://a.invalid/v1", apiKey: "a-secret", explicitTransport: "responses", responsesNative: true, reasoning: { mode: "on", effort: "high" }, contextWindowTokens: 65_536 });
    await service.generateText(messages, { modelProfileId: "b", responseFormat: "json" });
    expect(h.chatNonStream.mock.calls[1]?.[0]).toMatchObject({ model: "gpt-6.1-sol", apiKey: "b-secret", explicitTransport: "openai", reasoning: { mode: "on", effort: "medium" }, contextWindowTokens: 98_304 });
    expect(current.defaultModelProfileId).toBe("a");
    current = { ...current, defaultModelProfileId: "b" };
    await service.generateText(messages);
    expect(h.chatNonStream.mock.calls[2]?.[0].model).toBe("gpt-6.1-sol");
    const publicProfiles = await service.listProfiles!();
    expect(publicProfiles.find(profile => profile.id === "b")?.isDefault).toBe(true);
    expect(JSON.stringify(publicProfiles)).not.toMatch(/secret|baseUrl|apiKey/);
    current = { ...current, defaultModelProfileId: "deleted" };
    expect((await service.listProfiles!()).find(profile => profile.id === "a")?.isDefault).toBe(true);
  });

  it("已选档案删除后明确失败，不能回退到另一付费模型", async () => {
    const h = harness();
    let current = profiles();
    const service = createPluginLlmService({ loadModelSettings: () => current, llmClient: h.llmClient, enqueueTask: h.enqueueTask });
    const messages = [{ role: "user" as const, content: "写手记" }];
    await service.generateText(messages, { modelProfileId: "b" });
    current = { ...current, modelProfiles: current.modelProfiles?.filter(profile => profile.id !== "b") };
    await expect(service.generateText(messages, { modelProfileId: "b" })).rejects.toMatchObject({ code: "PLUGIN_LLM_PROFILE_NOT_FOUND" });
    expect(h.chatNonStream).toHaveBeenCalledTimes(1);
    await service.generateText(messages);
    expect(h.chatNonStream.mock.calls[1]?.[0].model).toBe("gpt-6-sol");
  });
});
