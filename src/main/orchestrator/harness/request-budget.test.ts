import { createHash } from "node:crypto";
import { CUSTOM_ENDPOINT_PROVIDERS } from "../../../shared/custom-endpoint-state";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage, VendorConfig } from "../vendors/types";
import { getAdapterForConfig } from "../vendors";
import { setVendorRuntimeSettingsGetter } from "../vendors/runtime-settings";
import { callSummarizeModel, estimateMessageTokens } from "../context-manager";
import { DEFAULT_HARNESS_CONFIG } from "./types";
import { computeHarnessRequestBudget, fitModelRequestToWindow } from "./request-budget";
import { callLLM, summarizeHistory } from "./harness-llm";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "../vendors/sdk-stream/model-fixtures";

vi.mock("../../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("../../timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 1000 }) }));
afterEach(() => { vi.unstubAllGlobals(); setVendorRuntimeSettingsGetter(null); });

const layers = { stablePrefix: "策略", sessionPrefix: "任务阶段", runtimeContext: "本轮说明与执行工具" };
const tools = [{ name: "fixture", description: "读取数据", parameters: { type: "object", properties: { id: { type: "string" } } } }];
const messages: ChatMessage[] = [{ role: "user", content: "本轮记录".repeat(120) }];
const config = { ...DEFAULT_HARNESS_CONFIG, contextWindowTokens: 4096, reservedOutputTokens: 384, safetyMarginTokens: 128,
  modelRequestMaxRetries: 0 };
const fixture: VendorConfig = { provider: "custom", model: "fixture", baseUrl: "https://fixture.invalid/v1", apiKey: "test" };

describe("Work 模型请求容量", () => {
  it.each([
    ["anthropic", "fixture", "https://fixture.invalid", "max_tokens"],
    ["openai", "fixture", "https://fixture.invalid/v1", "max_tokens"],
    ["openai", "o3", "https://api.openai.com/v1", "max_completion_tokens"],
    ["responses", "fixture", "https://fixture.invalid/v1", "max_output_tokens"],
  ] as const)("%s / %s 的实际 HTTP 输出上限与已组合消息、工具、余量合计不超过窗口", async (transport, model, baseUrl, field) => {
    const vendor = { ...fixture, explicitTransport: transport, model, baseUrl };
    const budget = computeHarnessRequestBudget(vendor, layers, messages, tools, config);
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response("capacity", { status: 413 }));
    vi.stubGlobal("fetch", fetch);
    await expect(callLLM(vendor, layers, messages, tools, config)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body));
    expect(Object.keys(body).filter(key => ["max_tokens", "max_completion_tokens", "max_output_tokens"].includes(key))).toEqual([field]);
    expect(body[field] + budget.estimatedInput + config.safetyMarginTokens).toBeLessThan(config.contextWindowTokens);
    expect(body[field] + Buffer.byteLength(messages[0]!.content as string) + config.safetyMarginTokens).toBeLessThan(config.contextWindowTokens);
    expect(body[field]).toBeGreaterThanOrEqual(config.reservedOutputTokens);
    expect(JSON.stringify(body)).toContain("runtime_context");
    expect(budget.estimatedInput).toBeGreaterThan(estimateMessageTokens(messages));
  });

  it("尊重自定义端点省略上限，临近窗口无法约束输出时停止在本地", async () => {
    setVendorRuntimeSettingsGetter(() => ({ provider: "Claude（Anthropic）", disableMaxToken: true }));
    const active = { ...fixture, provider: CUSTOM_ENDPOINT_PROVIDERS.local };
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response("test", { status: 413 }));
    vi.stubGlobal("fetch", fetch);
    await expect(callLLM(active, layers, messages, tools, { ...config, compactionThreshold: 0.01 }))
      .rejects.toMatchObject({ reason: "output_limit_disabled" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(callLLM(active, layers, messages, tools, config)).rejects.toThrow();
    const body = JSON.parse(String(fetch.mock.calls[0]![1].body));
    expect(body.max_tokens).toBeUndefined();
  });

  it("长 emoji 用户消息在 4096 窗口发出任何模型请求前被拦截", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const content = "🚀".repeat(2200);
    const oversized: ChatMessage[] = [{ role: "user", content }];
    expect(computeHarnessRequestBudget(fixture, { stablePrefix: "" }, oversized, [], config).estimatedInput)
      .toBeGreaterThanOrEqual(Buffer.byteLength(content));
    await expect(callLLM(fixture, { stablePrefix: "" }, oversized, [], config))
      .rejects.toMatchObject({ reason: "post_compaction_over_budget" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("最后一次组装得到超限输入时不发 HTTP", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(callLLM(fixture, { ...layers, runtimeContext: "长上下文".repeat(2500) }, messages, tools, config))
      .rejects.toMatchObject({ reason: "post_compaction_over_budget" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("无持久化的超长工具循环历史分片摘要，每次请求均在窗口内", async () => {
    const vendor = { ...fixture, explicitTransport: "openai" as const };
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "归档完成" }, finish_reason: "stop" }],
    }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    const history: ChatMessage[] = [{ role: "user", content: "虚构测试记录".repeat(4600) }];
    await expect(summarizeHistory(vendor, "test", history, tools, undefined, { budgetConfig: config })).resolves.toBe("归档完成");
    expect(fetch.mock.calls.length).toBeGreaterThan(2);
    for (const [, init] of fetch.mock.calls) {
      const body = JSON.parse(String(init.body));
      expect(estimateMessageTokens(body.messages) + body.max_tokens).toBeLessThanOrEqual(config.contextWindowTokens - config.safetyMarginTokens);
      expect(body.tools).toBeUndefined();
    }
  });
  it.each([{ window: 4096, hashes: 150 }, { window: 256000, hashes: 1650 }])("高熵 ASCII 和多字节文本在 $window 窗口均按有效上限分片、合并", async ({ window, hashes }) => {
    const vendor = { ...fixture, explicitTransport: "openai" as const, contextWindowTokens: window };
    const hex = Array.from({ length: hashes }, (_, index) => createHash("sha256").update(String(index)).digest("hex")).join("");
    const content = "🧪开始" + hex + "👨‍👩‍👧‍👦".repeat(120) + "e\u0301".repeat(100) + "🧪结束";
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "整理完成" }, finish_reason: "stop" }],
    }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await expect(callSummarizeModel([{ role: "user", content }], getAdapterForConfig(vendor), vendor))
      .resolves.toBe("整理完成");
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)));
    expect(bodies.length).toBeGreaterThan(2);
    const histories: string[] = [];
    for (const body of bodies) {
      const [system, user] = body.messages;
      const actualByteUpperBound = Buffer.byteLength(system.content) + Buffer.byteLength(user.content);
      expect(actualByteUpperBound + body.max_tokens + Math.min(1024, Math.floor(window * 0.05)) + 16)
        .toBeLessThanOrEqual(vendor.contextWindowTokens);
      histories.push(user.content.split("历史资料：\n").at(-1));
    }
    expect(histories.pop()).toContain("段摘要】");
    expect(histories.join("")).toContain(content);
    for (const chunk of histories) expect(estimateMessageTokens([{ role: "user", content: chunk }]) - 4).toBeLessThanOrEqual(48_000);
  });

  it("小窗口连摘要提示及输出都装不下时不发请求", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const vendor = { ...fixture, contextWindowTokens: 1200 };
    await expect(callSummarizeModel(messages, getAdapterForConfig(vendor), vendor))
      .rejects.toMatchObject({ reason: "no_safe_boundary" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("仅支持 JSON 的 Responses 服务在首个摘要分片明确拒绝流式后，后续分片和最终合并复用 JSON", async () => {
    const vendor = { ...fixture, explicitTransport: "responses" as const, contextWindowTokens: 4096 };
    const bodies: Array<{ stream?: boolean; max_output_tokens?: number }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      if (body.stream) return new Response(JSON.stringify({ error: { message: "streaming is not supported" } }), {
        status: 400, headers: { "content-type": "application/json" },
      });
      return jsonResponse(responseBody("responses", { text: "已整理" }));
    }));
    await expect(callSummarizeModel([{ role: "user", content: "较早的工作记录。".repeat(700) }],
      getAdapterForConfig(vendor), vendor, undefined, { timeoutMs: 3000 })).resolves.toBe("已整理");
    expect(bodies.length).toBeGreaterThan(3);
    expect(bodies.filter(body => body.stream)).toHaveLength(1);
    expect(bodies.every(body => Number(body.max_output_tokens) > 0 && Number(body.max_output_tokens) < 4096)).toBe(true);
  });

  it("接近小窗口的摘要分片要求可执行的输出上限", async () => {
    setVendorRuntimeSettingsGetter(() => ({ provider: "Claude（Anthropic）", disableMaxToken: true }));
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const vendor = { ...fixture, provider: CUSTOM_ENDPOINT_PROVIDERS.cloud, contextWindowTokens: 4096 };
    await expect(callSummarizeModel([{ role: "user", content: "待归档工作记录".repeat(600) }], getAdapterForConfig(vendor), vendor))
      .rejects.toMatchObject({ reason: "output_limit_disabled" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("同一 Grok 的摘要在严格的自定窗口本地停止，在官方总窗口内可用并保留额外安全余量", async () => {
    const vendor = { ...fixture, baseUrl: "https://api.x.ai/v1", explicitTransport: "responses" as const,
      model: "grok-4.7", contextWindowTokens: 60_000 };
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => sseResponse(streamEvents("responses", { text: "已归档" })));
    vi.stubGlobal("fetch", fetch);
    const runtime = { timeoutMs: 1000, additionalSafetyMarginTokens: 1024 };
    await expect(callSummarizeModel(messages, getAdapterForConfig(vendor), vendor, undefined, runtime))
      .rejects.toMatchObject({ reason: "provider_reasoning_limit" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(callSummarizeModel(messages, getAdapterForConfig(vendor), { ...vendor, contextWindowTokens: 500_000 }, undefined, runtime))
      .resolves.toBe("已归档");
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).max_output_tokens).toBe(16_384);
  });

  it("旧 qwen-max 在 256k 档案下把历史切成能装入物理 32k 的摘要请求", async () => {
    const vendor = { ...fixture, baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", explicitTransport: "openai" as const,
      model: "qwen-max", contextWindowTokens: 256_000 };
    const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => jsonResponse(responseBody("openai", { text: "已归档" })));
    vi.stubGlobal("fetch", fetch);
    const history: ChatMessage[] = [{ role: "user", content: "旧的资料".repeat(10_000) }];
    await expect(callSummarizeModel(history, getAdapterForConfig(vendor), vendor, undefined, { timeoutMs: 1000 }))
      .resolves.toBe("已归档");
    expect(fetch.mock.calls.length).toBeGreaterThan(2);
    for (const [, init] of fetch.mock.calls) {
      const body = JSON.parse(String(init.body));
      const input = body.messages.reduce((sum: number, msg: { content: string }) => sum + Buffer.byteLength(msg.content), 0);
      expect(body.max_tokens).toBe(Math.floor(32_768 * 0.2));
      expect(input + body.max_tokens + 1024 + 16).toBeLessThanOrEqual(32_768);
    }
  });

  it("旧 qwen-max 即使只申请 256 输出，也不能占用超过 30720 的单独输入额度", () => {
    const vendor = { ...fixture, baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-max",
      explicitTransport: "openai" as const, contextWindowTokens: 256_000 };
    const adapter = getAdapterForConfig(vendor);
    const request = (size: number) => ({ model: vendor.model, maxTokens: 256,
      messages: [{ role: "user" as const, content: "🚀".repeat(size) }] });
    expect(fitModelRequestToWindow(adapter, vendor, request(7000)).maxTokens).toBe(256);
    expect(() => fitModelRequestToWindow(adapter, vendor, request(7750))).toThrow(expect.objectContaining({
      reason: "post_compaction_over_budget",
    }));
  });

  it("同名单条巨量输入在官方 32k 端点本地停止，中转仍按自己的 256k 档案", async () => {
    const vendor = { ...fixture, baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-max" };
    const history: ChatMessage[] = [{ role: "user", content: "🧪".repeat(9000) }];
    const wide = { ...config, contextWindowTokens: 256_000 };
    const fetch = vi.fn(async () => sseResponse(streamEvents("openai"), true));
    vi.stubGlobal("fetch", fetch);
    expect(computeHarnessRequestBudget(vendor, layers, history, tools, wide).needsCompaction).toBe(true);
    await expect(callLLM(vendor, layers, history, tools, wide)).rejects.toMatchObject({ reason: "post_compaction_over_budget" });
    expect(fetch).not.toHaveBeenCalled();
    const relay = { ...vendor, baseUrl: "https://dashscope.aliyuncs.com.fixture.invalid/v1" };
    expect(computeHarnessRequestBudget(relay, layers, history, tools, wide).needsCompaction).toBe(false);
    await expect(callLLM(relay, layers, history, tools, wide)).resolves.toMatchObject({ text: "answer" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

});
