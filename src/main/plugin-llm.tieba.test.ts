import { afterEach, describe, expect, it, vi } from "vitest";
import { createLlmClient } from "./services/llm/llm-client";
import { pluginGenerateText, type EnqueuePluginLlmTask } from "./plugin-llm";
import { resolveModelSettingsProfile, type ModelSettings } from "./settings/model-settings";
import type { PluginLlmGenerateOptions, PluginLlmMessage } from "../plugins/api";
import { responseBody, sseResponse, streamEvents } from "./orchestrator/vendors/sdk-stream/model-fixtures";
import { createForum } from "../../extensions/tieba-garden/lib/forum.mjs";

vi.mock("./token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("./chat-api-utils", () => ({ appendApiLog: vi.fn() }));
vi.mock("./timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 600_000 }) }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup(repairWorks: boolean, selectedProfile = false) {
  const requests: Record<string, any>[] = [];
  const requestUrls: string[] = [];
  const pluginOptions: PluginLlmGenerateOptions[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
    expect(String(url)).toBe(selectedProfile ? "https://selected-model.test/v1/responses" : "https://plugin-model.test/v1/responses");
    requestUrls.push(String(url));
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    expect(body.stream).toBe(true);
    expect(body.store).toBe(false);
    if (requests.length === 1) return sseResponse(streamEvents("responses", { text: '{"bars":[],"reasons":{}}' }));
    if (requests.length === 2 || !repairWorks) {
      const events = streamEvents("responses", { text: '{"summary":"尚未结束', reasoning: true });
      events[events.length - 1] = { type: "response.incomplete", response: {
        ...responseBody("responses", { text: '{"summary":"尚未结束', reasoning: true }),
        status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
      } };
      return sseResponse(events);
    }
    if (requests.length === 4) return sseResponse(streamEvents("responses", { text: "这本我也想慢慢看完。" }));
    return sseResponse(streamEvents("responses", { text: JSON.stringify({
      summary: "读到有人打算慢慢把手里的书读完。", evidence: ["慢慢来，先读完这本。"], expressions: [],
    }) }));
  }));
  const persisted = new Map<string, unknown>([["config", { bars: ["读书"], auto: true, learn: false, postsPerVisit: 1,
    modelProfileId: selectedProfile ? "selected" : "" }]]);
  const signal = new AbortController().signal;
  const settings = { provider: "ChatGPT", baseUrl: "https://plugin-model.test/v1", model: "gpt-6.1-sol", apiKey: "test-key",
    explicitTransport: "responses", reasoning: { mode: "on", effort: "high" }, chatRequestTimeoutSec: 300,
    contextWindowTokens: 128_000, modelRequestMaxRetries: 0 } as unknown as ModelSettings;
  settings.modelProfiles = [
    { ...settings, id: "primary", displayName: "主模型" },
    { ...settings, id: "selected", displayName: "已保存模型", baseUrl: "https://selected-model.test/v1",
      reasoning: { mode: "on", effort: "medium" }, contextWindowTokens: 256_000 },
  ];
  settings.defaultModelProfileId = "primary";
  const originalSettings = structuredClone(settings);
  const client = createLlmClient();
  const chatCalls = vi.spyOn(client, "chatNonStream");
  const enqueue: EnqueuePluginLlmTask = async (_label, task) => task();
  const context = { signal,
    storage: { get: (key: string) => structuredClone(persisted.get(key)),
      set: (key: string, value: unknown) => persisted.set(key, structuredClone(value)) },
    deps: { llm: {
      supportsModelProfileSelection: true,
      listProfiles: async () => settings.modelProfiles!.map(profile => ({ id: profile.id, name: profile.displayName,
        model: profile.model, isDefault: profile.id === settings.defaultModelProfileId })),
      generateText: (messages: PluginLlmMessage[], options: PluginLlmGenerateOptions) => {
        pluginOptions.push(options);
        return pluginGenerateText(messages, settings, client, enqueue, options);
      },
    } },
  };
  const page = vi.fn(async (path: string) => path.startsWith("/f?")
    ? '<a class="j_th_tit" href="/p/123">读书</a>'
    : '<h1 class="core_title_txt">读书</h1><div id="post_content_34">慢慢来，先读完这本。</div>');
  const restart = () => createForum(context, { page, now: () => 1000 });
  return { forum: restart(), restart, requests, requestUrls, pluginOptions, page, settings, originalSettings, client, chatCalls };
}

describe("贴吧自动巡游与真实宿主模型适配链路", () => {
  it("Responses 截断手记只修复一次，保存有证据的完整结果并在重启后保留", async () => {
    const f = setup(true);
    f.forum.backgroundTick();
    await vi.waitFor(async () => {
      const state = await f.forum.invoke("state");
      expect(state.visits[0]?.status).toBe("complete");
      expect(state.busy).toBe(false);
    });
    const state = await f.restart().invoke("state");
    expect(state.reading.analysisStatus).toBe("complete");
    expect(state.reading.evidence[0].quote).toBe("慢慢来，先读完这本。");
    expect(state.samples).toEqual([]);
    expect(f.requests).toHaveLength(3);
    for (const options of f.pluginOptions) {
      expect(options.maxTokens).toBeUndefined();
      expect(options.timeoutMs).toBeUndefined();
    }
    for (const call of f.chatCalls.mock.calls) {
      expect(call[3]).toBe(600_000);
      expect(call[5]).toBeUndefined();
      expect(call[6]?.maxTokens).toBeUndefined();
    }
    for (const request of f.requests) expect(request.reasoning).toMatchObject({ effort: "high" });
    expect(f.settings).toEqual(f.originalSettings);
    f.forum.backgroundTick();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.requests).toHaveLength(3);
  });

  it("已保存档案统一用于选吧、手记修复和重启后的拟回复，预算与常规模型请求一致", async () => {
    const f = setup(true, true);
    f.forum.backgroundTick();
    await vi.waitFor(async () => {
      expect((await f.forum.invoke("state")).visits[0]?.status).toBe("complete");
    });
    const restarted = f.restart();
    expect((await restarted.invoke("state")).config.modelProfileId).toBe("selected");
    await expect(restarted.invoke("draft-reply", { url: "https://tieba.baidu.com/p/123" }))
      .resolves.toEqual({ content: "这本我也想慢慢看完。" });
    expect(f.requests).toHaveLength(4);
    expect(f.pluginOptions.map(options => options.modelProfileId)).toEqual(Array(4).fill("selected"));
    for (const options of f.pluginOptions) {
      expect(options.maxTokens).toBeUndefined();
      expect(options.timeoutMs).toBeUndefined();
    }
    for (const request of f.requests) expect(request.reasoning).toMatchObject({ effort: "medium" });
    expect(f.requestUrls.every(url => url === "https://selected-model.test/v1/responses")).toBe(true);

    // Reuse the exact messages reaching the client, without any plugin output/reasoning overrides.
    const noteCall = f.chatCalls.mock.calls[1];
    await f.client.chatNonStream(resolveModelSettingsProfile(f.settings, "selected"), noteCall[1],
      undefined, noteCall[3], "test:regular-model-request");
    expect(f.requests[4].max_output_tokens).toBe(f.requests[1].max_output_tokens);
    expect(f.requests[4].reasoning).toEqual(f.requests[1].reasoning);
    expect(f.settings).toEqual(f.originalSettings);
  });

  it("连续截断有界失败，保存已读原文，后续 tick 不形成请求风暴", async () => {
    const f = setup(false);
    f.forum.backgroundTick();
    await vi.waitFor(async () => {
      const state = await f.forum.invoke("state");
      expect(state.visits[0]?.status).toBe("partial");
      expect(state.busy).toBe(false);
    });
    const state = await f.restart().invoke("state");
    expect(state.reading.analysisStatus).toBe("failed");
    expect(state.reading.floors[0].body).toBe("慢慢来，先读完这本。");
    expect(state.reading.summary).toBeFalsy();
    expect(state.samples).toEqual([]);
    expect(f.requests).toHaveLength(3);
    for (let index = 0; index < 3; index++) f.forum.backgroundTick();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(f.requests).toHaveLength(3);
  });
});
