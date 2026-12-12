import { afterEach, describe, expect, it, vi } from "vitest";
import { createLlmClient } from "./services/llm/llm-client";
import { pluginGenerateText, type EnqueuePluginLlmTask } from "./plugin-llm";
import type { ModelSettings } from "./settings/model-settings";
import type { PluginLlmGenerateOptions, PluginLlmMessage } from "../plugins/api";
import { responseBody, sseResponse, streamEvents } from "./orchestrator/vendors/sdk-stream/model-fixtures";
import { AnthropicAdapter } from "./orchestrator/vendors/anthropic-adapter";
import { getCapabilityOrOpenAI } from "./orchestrator/vendors/capabilities";
import { createForum } from "../../extensions/tieba-garden/lib/forum.mjs";

vi.mock("./token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("./chat-api-utils", () => ({ appendApiLog: vi.fn() }));
vi.mock("./timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 600_000 }) }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const note = JSON.stringify({ summary: "大家在聊读书的节奏。", evidence: ["慢慢来，先读完这本。"], expressions: [] });
const quote = "慢慢来，先读完这本。";

/** The live DeepSeek Messages endpoint returns unsigned thinking, unlike Claude. */
function deepSeekStream(text: string, incomplete = false) {
  const events = streamEvents("anthropic", { reasoning: true, text })
    .filter(event => (event.delta as { type?: string } | undefined)?.type !== "signature_delta");
  for (const event of events) {
    const block = event.content_block as Record<string, unknown> | undefined;
    if (block?.type === "thinking") delete block.signature;
  }
  if (incomplete) events.pop();
  return sseResponse(events);
}

function setup(selectedProfile = false, incomplete = false) {
  const requests: Record<string, any>[] = [];
  const saved = new Map<string, unknown>([["config", {
    bars: ["读书"], auto: true, learn: false, postsPerVisit: 1, modelProfileId: selectedProfile ? "deepseek" : "",
  }]]);
  const primary = { id: "primary", provider: "DeepSeek（深度求索）", baseUrl: "https://deepseek-relay.test",
    model: "deepseek-v4.1-flash", apiKey: "fixture-deepseek-key", explicitTransport: "anthropic",
    reasoning: { mode: "on", effort: "high" }, contextWindowTokens: 128_000 };
  const selected = { ...primary, id: "deepseek", baseUrl: "https://selected-deepseek.test" };
  const settings = { ...primary, defaultModelProfileId: "primary", modelRequestMaxRetries: 0,
    modelProfiles: [primary, selected] } as unknown as ModelSettings;
  if (selectedProfile) settings.modelProfiles![0] = { ...settings.modelProfiles![0],
    model: "gpt-6.1-sol", provider: "ChatGPT（OpenAI）", explicitTransport: "responses" };
  const original = structuredClone(settings);
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    expect(String(url)).toBe((selectedProfile ? selected : primary).baseUrl + "/v1/messages");
    const headers = new Headers(init?.headers);
    expect(headers.get("x-api-key")).toBe(primary.apiKey);
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const text = requests.length === 1 ? '{"bars":[],"reasons":{}}' : note;
    if (body.stream !== true) {
      // This HTTP 200 body caused SDK schema rejection, not invalid note JSON.
      const response = responseBody("anthropic", { reasoning: true, text });
      for (const block of response.content as Record<string, unknown>[]) if (block.type === "thinking") delete block.signature;
      return new Response(JSON.stringify(response), { headers: { "content-type": "application/json" } });
    }
    return deepSeekStream(text, incomplete && requests.length > 1);
  }));
  const client = createLlmClient();
  const calls = vi.spyOn(client, "chatNonStream");
  const enqueue: EnqueuePluginLlmTask = async (_label, task) => task();
  const context = { signal: new AbortController().signal,
    storage: { get: (key: string) => structuredClone(saved.get(key)),
      set: (key: string, value: unknown) => saved.set(key, structuredClone(value)) },
    deps: { llm: {
      supportsModelProfileSelection: true,
      listProfiles: async () => settings.modelProfiles!.map(profile => ({ id: profile.id, name: profile.model,
        model: profile.model, isDefault: profile.id === settings.defaultModelProfileId })),
      generateText: (messages: PluginLlmMessage[], options: PluginLlmGenerateOptions) => pluginGenerateText(messages, settings, client, enqueue, options),
    } },
  };
  const page = async (path: string) => path.startsWith("/f?")
    ? '<a class="j_th_tit" href="/p/123">读书</a>'
    : `<h1 class="core_title_txt">读书</h1><div id="post_content_34">${quote}</div>`;
  const restart = () => createForum(context, { page, now: () => 1000 });
  return { forum: restart(), restart, requests, calls, settings, original };
}

describe("DeepSeek Messages 贴吧巡游使用真实流式宿主链路", () => {
  it.each([false, true])("手选档案=%s 时接受无签名推理流并保存有依据的手记", async selected => {
    const f = setup(selected);
    f.forum.backgroundTick();
    await vi.waitFor(async () => {
      const state = await f.forum.invoke("state");
      expect(state.visits[0]?.status).toBe("complete");
      expect(state.busy).toBe(false);
    });
    const state = await f.restart().invoke("state");
    expect(state.reading).toMatchObject({ analysisStatus: "complete", summary: "大家在聊读书的节奏。" });
    expect(state.reading.evidence[0].quote).toBe(quote);
    expect(state.samples).toEqual([]);
    expect(f.requests).toHaveLength(2);
    for (const request of f.requests) {
      expect(request).toMatchObject({ model: "deepseek-v4.1-flash", stream: true });
      expect(JSON.stringify(request)).not.toContain("response_format");
      expect(JSON.stringify(request.system)).toContain("完整有效的 JSON");
      expect(request.messages.every((message: { role: string }) => ["user", "assistant"].includes(message.role))).toBe(true);
    }
    for (const call of f.calls.mock.calls) {
      expect(call[5]).toBeUndefined();
      expect(call[6]?.maxTokens).toBeUndefined();
      expect(call[6]?.structuredOutput).toMatchObject({ mode: "prompt_json", sendJsonObjectHint: false });
      expect(call[0].reasoning).toEqual({ mode: "on", effort: "high" });
    }
    expect(f.settings).toEqual(f.original);
  });

  it("HTTP 200 缺 message_stop 时退出忙碌态并保留原文，不能保存未结束的 JSON", async () => {
    const f = setup(false, true);
    f.forum.backgroundTick();
    await vi.waitFor(async () => {
      const state = await f.forum.invoke("state");
      expect(state.visits[0]?.status).toBe("partial");
      expect(state.busy).toBe(false);
    });
    const state = await f.restart().invoke("state");
    expect(state.reading.analysisStatus).toBe("failed");
    expect(state.reading.floors[0].body).toBe(quote);
    expect(state.reading.summary).toBeFalsy();
    expect(f.requests).toHaveLength(2);
  });

  it("DeepSeek Messages 的设置页连接测试沿用流式协议，不再误报成功或泄露响应内容", async () => {
    const calls: boolean[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)).stream);
      return deepSeekStream("ok");
    }));
    const adapter = new AnthropicAdapter("deepseek", getCapabilityOrOpenAI("DeepSeek（深度求索）"));
    expect(await adapter.testConnection({ provider: "DeepSeek（深度求索）", model: "deepseek-v4.1-flash",
      baseUrl: "https://deepseek-relay.test", apiKey: "fixture-deepseek-key", testTimeoutMs: 1000 }))
      .toMatchObject({ ok: true, sample: "ok" });
    expect(calls).toEqual([true]);
  });
});
