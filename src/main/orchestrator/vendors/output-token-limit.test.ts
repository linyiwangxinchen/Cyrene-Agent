import { afterEach, expect, it, vi } from "vitest";
import { CUSTOM_ENDPOINT_PROVIDERS } from "../../../shared/custom-endpoint-state";
import { getAdapterForConfig, PROVIDER_CAPABILITIES } from "./index";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "./model-runtime";
import { classifyModelFailure } from "./model-error-classifier";
import { setVendorRuntimeSettingsGetter } from "./runtime-settings";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "./sdk-stream/model-fixtures";
import { runCyreneHarness } from "../harness/cyrene-harness";
import { fitModelRequestToWindow } from "../harness/request-budget";
import type { ChatRequest, Transport, VendorConfig } from "./types";

afterEach(() => { vi.unstubAllGlobals(); setVendorRuntimeSettingsGetter(() => ({})); });

function config(transport: Transport, model: string, baseUrl = "https://fixture.invalid/v1"): VendorConfig {
  return { provider: "fixture", explicitTransport: transport, model, baseUrl, apiKey: "fixture" };
}
function capture(transport: Transport) {
  const posted: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    posted.push(body);
    return body.stream ? sseResponse(streamEvents(transport), transport === "openai") : jsonResponse(responseBody(transport));
  }));
  return posted;
}
function run(cfg: VendorConfig, values: Partial<ChatRequest>, stream = false) {
  return (stream ? streamChatWithAiSdk : generateChatWithAiSdk)({ adapter: getAdapterForConfig(cfg), config: cfg, timeoutMs: 3000,
    request: { model: cfg.model, messages: [{ role: "user", content: "核对额度。" }], ...values } });
}

it.each(PROVIDER_CAPABILITIES)("内置 $id 的流式、非流式和原始适配器均执行更小的输出上限", async capability => {
  const cfg = { ...config(capability.transport, capability.defaultModel || "gpt-5", capability.baseUrl), provider: capability.displayName };
  const key = capability.transport === "responses" ? "max_output_tokens" : capability.id === "doubao" ? "max_completion_tokens" : "max_tokens";
  const sent = capture(capability.transport);
  for (const [maxTokens, extra, expected] of [[500, 9000, 500], [500, 128, 128]]) {
    const values = { maxTokens, extraBody: { [key]: extra }, requireTotalOutputLimit: true };
    const adapter = getAdapterForConfig(cfg);
    const raw = JSON.parse(adapter.buildRequest({ model: cfg.model, messages: [], ...values }, cfg).body);
    expect(raw[key]).toBe(expected);
    for (const stream of [false, true]) {
      await expect(run(cfg, values, stream)).resolves.toMatchObject({ text: "answer" });
      expect(sent.at(-1)?.[key]).toBe(expected);
      expect(sent.at(-1)).not.toHaveProperty("requireTotalOutputLimit");
    }
  }
});

it("默认自定义端点关闭输出上限时，实际选用的 Claude 档案仍能发送受限非流式和流式请求", async () => {
  setVendorRuntimeSettingsGetter(() => ({ provider: CUSTOM_ENDPOINT_PROVIDERS.local, disableMaxToken: true, thinkingOverride: -1 }));
  const cfg = { ...config("anthropic", "claude-3-haiku-20240307"), provider: "Claude（Anthropic）" };
  const posted = capture("anthropic");
  const request = { model: cfg.model, messages: [{ role: "user" as const, content: "核对摘要。" }], maxTokens: 768 };
  const bounded = fitModelRequestToWindow(getAdapterForConfig(cfg), cfg, request, 4096);
  await run(cfg, bounded, false);
  await run(cfg, bounded, true);
  expect(posted.map(body => body.max_tokens)).toEqual([768, 768]);
});

it.each(["openai", "anthropic", "responses"] as const)("%s 不会同时发送多个协议别名，省略上限开关也作用于扩展参数", async transport => {
  const cfg = { ...config(transport, "example"), provider: CUSTOM_ENDPOINT_PROVIDERS.cloud };
  const posted = capture(transport);
  const extraBody = { max_tokens: 64_000, max_completion_tokens: 1000, max_output_tokens: 9000 };
  await run(cfg, { maxTokens: 2000, extraBody });
  expect(Object.entries(posted[0]!).filter(([key]) => key.startsWith("max_"))).toEqual([[
    transport === "anthropic" ? "max_tokens" : transport === "responses" ? "max_output_tokens" : "max_completion_tokens", 1000,
  ]]);
  setVendorRuntimeSettingsGetter(() => ({ disableMaxToken: true }));
  await run(cfg, { maxTokens: 2000, extraBody });
  expect(Object.keys(posted[1]!).filter(key => key.startsWith("max_"))).toEqual([]);
  await expect(run(cfg, { maxTokens: 2000, extraBody, requireTotalOutputLimit: true })).rejects.toMatchObject({
    reason: "output_limit_disabled", displayMessage: expect.stringContaining("启用输出上限"),
  });
  expect(posted).toHaveLength(2);
});

it("Claude 旧型号保留 SDK 已知的 4096 上限，手动思考也受最终型号及请求总额约束", async () => {
  const cfg = config("anthropic", "claude-3-haiku-20240307");
  const posted = capture("anthropic");
  const raw = getAdapterForConfig(cfg).buildRequest({ model: cfg.model, messages: [], maxTokens: 5000 }, cfg);
  expect(JSON.parse(raw.body).max_tokens).toBe(4096);
  await run(cfg, { maxTokens: 32000 });
  expect(posted[0]?.max_tokens).toBe(4096);
  const cfg45 = config("anthropic", "claude-sonnet-4-5");
  const extraBody = { thinking: { type: "enabled", budget_tokens: 8000 } };
  await run(cfg45, { maxTokens: 2048, extraBody });
  expect(posted[1]).toMatchObject({ max_tokens: 2048, thinking: { type: "enabled", budget_tokens: 2047 } });
  await expect(run(cfg45, { maxTokens: 900, extraBody })).rejects.toMatchObject({
    reason: "thinking_output_too_small", displayMessage: expect.stringContaining("手动思考预算"),
  });
  expect(posted).toHaveLength(2);
  const opus = config("anthropic", "claude-opus-4-1-20250805");
  await run(opus, { maxTokens: 32768 });
  expect(posted[2]?.max_tokens).toBe(32000);
});

it.each(["openai", "responses", "anthropic"] as const)("%s 在大窗口将三个扩展上限一并核算", async transport => {
  const cfg = config(transport, "relay-model");
  const posted = capture(transport);
  const adapter = getAdapterForConfig(cfg);
  const field = transport === "responses" ? "max_output_tokens" : transport === "openai" ? "max_completion_tokens" : "max_tokens";
  for (const value of [120_000, 700]) {
    const req = { model: cfg.model, messages: [{ role: "user" as const, content: "hello" }],
      extraBody: { max_tokens: value, max_completion_tokens: 150_000, max_output_tokens: 160_000 } };
    await run(cfg, fitModelRequestToWindow(adapter, cfg, req, 60_000));
    const limit = Number(posted.at(-1)?.[field]);
    expect(limit).toBeLessThan(60_000);
    if (value === 700) expect(limit).toBe(700);
    else expect(limit).toBeGreaterThan(32_768);
  }
});

it.each(["openai", "responses"] as const)("%s 使用实际端点和请求型号决定能否安全省略输出上限", async transport => {
  const cfg = config(transport, "qwen-max", "https://dashscope.aliyuncs.com/compatible-mode/v1");
  const posted = capture(transport);
  const adapter = getAdapterForConfig(cfg);
  async function fitted(model: string, window: number, maxTokens?: number) {
    const request = { model, messages: [{ role: "user" as const, content: "test" }], maxTokens };
    return run(cfg, fitModelRequestToWindow(adapter, cfg, request, window));
  }
  await fitted("qwen4-max", 60_000);
  const field = transport === "responses" ? "max_output_tokens" : "max_completion_tokens";
  expect(Number(posted[0]?.[field])).toBeGreaterThan(32_768);
  expect(Number(posted[0]?.[field])).toBeLessThan(60_000);
  await fitted("qwen4-max", 800_000);
  expect(posted[1]).not.toHaveProperty(field);
  await fitted("qwen-max", 60_000, 32_768);
  expect(posted[2]?.[transport === "responses" ? field : "max_tokens"]).toBe(8192);
  await fitted("qwen-max", 60_000);
  expect(posted[3]).not.toHaveProperty(transport === "responses" ? field : "max_tokens");
});

it("不承认同名中转的厂商默认，4096 上限的老服务也能接受请求；显式关闭按压力处理", async () => {
  const cfg = { ...config("openai", "gpt-5", "https://api.openai.com.fixture.invalid"), provider: CUSTOM_ENDPOINT_PROVIDERS.cloud };
  const adapter = getAdapterForConfig(cfg);
  const fetch = vi.fn(async (_url, init) => {
    const body = JSON.parse(init.body);
    if (body.max_tokens > 4096) return new Response("maximum 4096", { status: 400 });
    return jsonResponse(responseBody("openai"));
  });
  vi.stubGlobal("fetch", fetch);
  const request: ChatRequest = { model: cfg.model, messages: [{ role: "user", content: "hi" }] };
  await expect(run(cfg, fitModelRequestToWindow(adapter, cfg, request, 70_000))).resolves.toMatchObject({ text: "answer" });
  expect(JSON.parse(fetch.mock.calls[0]![1].body).max_tokens).toBe(4096);
  setVendorRuntimeSettingsGetter(() => ({ disableMaxToken: true }));
  await run(cfg, fitModelRequestToWindow(adapter, cfg, request, 70_000));
  expect(JSON.parse(fetch.mock.calls[1]![1].body)).not.toHaveProperty("max_tokens");
  expect(() => fitModelRequestToWindow(adapter, cfg, { ...request, extraBody: { max_tokens: 130_000 } }, 70_000))
    .toThrow(expect.objectContaining({ reason: "output_limit_disabled" }));
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("Grok 4.7 的 Responses 正文额度不含思考，只有总输出必须受限才在本地提示", async () => {
  const cfg = config("responses", "grok-4.7", "https://api.x.ai/v1");
  const adapter = getAdapterForConfig(cfg);
  const posted = capture("responses");
  const req: ChatRequest = { model: cfg.model, messages: [{ role: "user", content: "hi" }] };
  await expect(run(cfg, fitModelRequestToWindow(adapter, cfg, req, 60_000))).rejects.toMatchObject({ reason: "provider_reasoning_limit" });
  expect(posted).toHaveLength(0);
  await run(cfg, fitModelRequestToWindow(adapter, cfg, req, 500_000));
  expect(posted).toHaveLength(1);
  expect(posted[0]).not.toHaveProperty("max_output_tokens");
  await run(cfg, fitModelRequestToWindow(adapter, cfg, { ...req, maxTokens: 300 }, 500_000));
  expect(posted[1]?.max_output_tokens).toBe(300);
});

it("百炼 Responses 的独立思考额度与已配置的物理上下文分别判断", async () => {
  const cfg = config("responses", "qwen3.7-plus", "https://dashscope.aliyuncs.com");
  const adapter = getAdapterForConfig(cfg);
  const posted = capture("responses");
  const req = { model: cfg.model, messages: [{ role: "user" as const, content: "a".repeat(650_000) }], maxTokens: 2048 };
  await run(cfg, fitModelRequestToWindow(adapter, cfg, req, 1_000_000));
  expect(posted[0]?.max_output_tokens).toBe(2048);
  await expect(run(cfg, fitModelRequestToWindow(adapter, cfg, { ...req, messages: [{ role: "user", content: "小窗" }] }, 60_000)))
    .rejects.toMatchObject({ reason: "provider_reasoning_limit" });
  expect(posted).toHaveLength(1);
});

it.each([
  ["https://api.moonshot.cn/v1", "kimi-k2.7-code", 32_768],
  ["https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.8-flash", null],
  ["https://api.deepseek.com", "deepseek-flash", 65_536],
] as const)("官方 %s 的默认请求保留型号可用的额度", async (url, model, limit) => {
  const cfg = config("openai", model, url);
  const adapter = getAdapterForConfig(cfg);
  const posted = capture("openai");
  const req = { model, messages: [{ role: "user" as const, content: "hi" }] };
  await run(cfg, fitModelRequestToWindow(adapter, cfg, req, 90_000));
  if (limit === null) expect(posted[0]).not.toHaveProperty("max_tokens");
  else expect(posted[0]?.max_tokens).toBe(limit);
});

it("原始记忆调用和 SDK 对官方 OpenAI 推理模型都只发送 max_completion_tokens", async () => {
  const cfg = config("openai", "o3", "https://api.openai.com/v1");
  const raw = getAdapterForConfig(cfg).buildRequest({ model: cfg.model, messages: [], maxTokens: 768 }, cfg);
  expect(JSON.parse(raw.body)).toMatchObject({ max_completion_tokens: 768 });
  const posted = capture("openai");
  await run(cfg, { maxTokens: 768 });
  expect(posted[0]).toMatchObject({ max_completion_tokens: 768 });
  expect(posted[0]).not.toHaveProperty("max_tokens");
});

it("官方百炼与自定义中转按实际协议计入思考，旧 Responses 在开关与模型允许时继续运行", async () => {
  const base = "https://test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
  const strict = { maxTokens: 512, requireTotalOutputLimit: true };
  const cfg = config("responses", "qwen3.7-plus", base);
  let posted = capture("responses");
  await expect(run({ ...cfg, reasoning: { mode: "on" } }, strict)).rejects.toMatchObject({
    reason: "provider_reasoning_limit", displayMessage: expect.stringContaining("Chat Completions"),
  });
  expect(posted).toHaveLength(0);
  await run({ ...cfg, reasoning: { mode: "off" } }, strict);
  expect(posted[0]).toMatchObject({ max_output_tokens: 512, enable_thinking: false });
  await run(cfg, { maxTokens: 512 });
  await run({ ...cfg, model: "qwen3.8-max" }, strict);
  await run({ ...cfg, baseUrl: "https://dashscope.aliyuncs.com.fixture.invalid" }, strict);
  expect(posted).toHaveLength(4);
  posted = capture("openai");
  await run(config("openai", "qwen3.7-plus", base), strict);
  expect(posted[0]).toMatchObject({ max_completion_tokens: 512 });
  expect(posted[0]).not.toHaveProperty("max_tokens");
  await run({ ...config("openai", "qwen-plus", base), reasoning: { mode: "on" } }, strict);
  expect(posted[1]).toMatchObject({ enable_thinking: true, thinking_budget: 256, max_tokens: 256 });
  await run({ ...config("openai", "qwen-plus", base), reasoning: { mode: "off" } }, strict);
  expect(posted[2]).toMatchObject({ enable_thinking: false, max_tokens: 512 });
  expect(posted[2]).not.toHaveProperty("thinking_budget");
});

it("Work 将本地厂商限制及可行的处理方法送到终态，无重试或远端调用", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const result = await runCyreneHarness({
    systemPrompt: "继续任务", messages: [{ role: "user", content: "核对" }], tools: [],
    allowedBuiltinToolIds: new Set(), vendorConfig: config("responses", "qwen3.7-plus", "https://dashscope.aliyuncs.com"),
    config: { contextWindowTokens: 4096, modelRequestMaxRetries: 4 },
  });
  expect(result.terminal).toMatchObject({ status: "runtime_error", compactionFailure: { reason: "provider_reasoning_limit" } });
  expect(result.finalAnswer).toContain("Chat Completions");
  expect(result.finalAnswer).not.toContain("压缩失败");
  expect(fetch).not.toHaveBeenCalled();
});

it("启用生图后重新校验清理后的控制字段，保留普通 OpenAI Responses 生图能力", async () => {
  const cfg = config("responses", "qwen3.7-plus", "https://dashscope.aliyuncs.com");
  const request = { maxTokens: 512, requireTotalOutputLimit: true, imageGeneration: { enabled: true, model: "gpt-image-2.5-flare" } };
  const posted = capture("responses");
  await expect(run({ ...cfg, reasoning: { mode: "off" } }, request)).rejects.toMatchObject({ reason: "provider_reasoning_limit" });
  expect(posted).toHaveLength(0);
  const openai = config("responses", "gpt-5", "https://api.openai.com/v1");
  await run({ ...openai, reasoning: { mode: "on", effort: "medium" } }, request);
  expect(posted).toHaveLength(1);
  expect(posted[0]).toMatchObject({ max_output_tokens: 512, tools: [expect.objectContaining({ type: "image_generation" })] });
  expect(posted[0]).not.toHaveProperty("reasoning");
});

it.each(["deepseek", "kimi", "openai", "unknown"])("%s 的标准超限错误码保留容量分类，供重试层停止重发", provider => {
  const failure = classifyModelFailure({ provider, model: "test", status: 400, error: {
    responseBody: JSON.stringify({ error: { code: "context_length_exceeded", type: "invalid_request_error" } }),
  } });
  expect(failure).toMatchObject({ category: "CONTEXT_LIMIT", retryable: false });
});
