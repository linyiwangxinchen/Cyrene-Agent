import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModelRetryStatus } from "../../../shared/model-retry";
import type { ChatMessage, ChatResponse, ChatVendorAdapter, VendorConfig } from "../vendors/types";
import type { PromptLayers } from "../prompt-layers";
import { AgentRuntimeError } from "../agent-runtime-error";

const { fakeStreamChat, fakeRecordUsage, fakeRecordRequest, fakeGetAdapter } = vi.hoisted(() => ({
  fakeStreamChat: vi.fn(),
  fakeRecordUsage: vi.fn(),
  fakeRecordRequest: vi.fn(),
  fakeGetAdapter: vi.fn(),
}));

vi.mock("../vendors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../vendors")>();
  return { ...actual, getAdapterForConfig: fakeGetAdapter, streamChatWithSdk: fakeStreamChat };
});
vi.mock("../../token-usage-store", () => ({ recordUsage: fakeRecordUsage, recordRequest: fakeRecordRequest }));

import { callLLM, summarizeHistory } from "./harness-llm";
import { DEFAULT_HARNESS_CONFIG } from "./types";
import { materializeHarnessStartTranscript } from "./adapter/prompt-builder";

const vendorConfig: VendorConfig = {
  provider: "chatgpt", baseUrl: "https://example.test/v1", model: "m", apiKey: "key", explicitTransport: "openai",
};

function makeResponse(text = "done"): ChatResponse {
  return {
    assistantMessage: { role: "assistant", content: text }, text, toolCalls: [], finishReason: "stop", raw: {},
    usage: { input: 3, output: 2 },
  };
}

const adapter: ChatVendorAdapter = {
  id: "chatgpt",
  transport: "openai",
  capability: { id: "chatgpt", displayName: "OpenAI", transport: "openai", baseUrl: "https://example.test/v1", authStyle: "bearer", defaultModel: "m", supportsTools: true, supportsThinking: true, thinkingField: null, cacheStrategy: "none", testStrategy: "text" },
  buildRequest: (request) => ({ url: "https://example.test/v1/chat/completions", method: "POST", headers: {}, body: JSON.stringify(request) }),
  buildStreamRequest: (request) => ({ url: "https://example.test/v1/chat/completions", method: "POST", headers: {}, body: JSON.stringify(request) }),
  parseResponse: (raw) => makeResponse(typeof (raw as { text?: unknown })?.text === "string" ? String((raw as { text: string }).text) : "summary"),
  parseStreamEvent: () => null,
  appendToolResults: (messages) => messages,
  testConnection: async () => ({ ok: true, latency: 0 }),
} as unknown as ChatVendorAdapter;

const promptLayers = { stablePrefix: "system", runtimeContext: "", mode: "work" } as never;
const messages: ChatMessage[] = [{ role: "user", content: "hello" }];
const harnessConfig = {
  ...DEFAULT_HARNESS_CONFIG,
  modelRequestMaxRetries: 1,
  modelRequestIdleTimeoutMs: 60_000,
};

function transientError() {
  return new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "服务暂时不可用", {
    modelFailure: { provider: "chatgpt", model: "m", category: "SERVER_ERROR", retryable: true },
    retryAfterMs: 0,
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  fakeGetAdapter.mockReturnValue(adapter);
  globalThis.fetch = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe("callLLM retries", () => {
  it("没有可见增量时，接收数据活动仍能保持 Harness 模型请求运行", async () => {
    vi.useFakeTimers();
    try {
      fakeStreamChat.mockImplementationOnce((input) => new Promise((resolve, reject) => {
        const onAbort = () => reject(new DOMException("aborted", "AbortError"));
        input.signal.addEventListener("abort", onAbort, { once: true });
        setTimeout(() => input.onStreamActivity?.(), 40);
        setTimeout(() => input.onStreamActivity?.(), 80);
        setTimeout(() => {
          input.signal.removeEventListener("abort", onAbort);
          resolve(makeResponse("done"));
        }, 120);
      }));
      const outcome = callLLM(vendorConfig, promptLayers, messages, [], {
        ...harnessConfig, modelRequestIdleTimeoutMs: 100, modelRequestMaxRetries: 0,
      }).then((response) => ({ response }), (error) => ({ error }));

      await vi.advanceTimersByTimeAsync(130);
      expect(await outcome).toMatchObject({ response: { text: "done" } });
      expect(fakeRecordRequest).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries a MiniMax-style 529 even when its vendor code is classified as unknown", async () => {
    const minimax529 = new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "HTTP 529 server_error", {
      modelFailure: { provider: "minimax", model: "MiniMax-M3", category: "UNKNOWN", status: 529, vendorCode: "server_error" },
    });
    fakeStreamChat.mockRejectedValueOnce(Object.assign(minimax529, { retryAfterMs: 0 })).mockResolvedValueOnce(makeResponse("recovered"));

    await expect(callLLM({ ...vendorConfig, provider: "minimax", model: "MiniMax-M3" }, promptLayers, messages, [], harnessConfig))
      .resolves.toMatchObject({ text: "recovered" });
    expect(fakeStreamChat).toHaveBeenCalledTimes(2);
  });

  it("retries a zero-output server error and records usage only for the successful response", async () => {
    fakeStreamChat.mockRejectedValueOnce(transientError()).mockResolvedValueOnce(makeResponse("recovered"));
    const statuses: ModelRetryStatus[] = [];

    const result = await callLLM(vendorConfig, promptLayers, messages, [], harnessConfig, undefined, undefined, undefined, (status) => statuses.push(status));

    expect(result.text).toBe("recovered");
    expect(fakeStreamChat).toHaveBeenCalledTimes(2);
    expect(fakeRecordRequest).toHaveBeenCalledTimes(1);
    expect(fakeRecordUsage).toHaveBeenCalledTimes(1);
    expect(statuses.map((status) => status.phase)).toEqual(["waiting", "attempting", "cleared"]);
  });

  it("does not retry after a reasoning delta was delivered", async () => {
    fakeStreamChat.mockImplementationOnce(async (input) => {
      input.onDelta({ type: "reasoning_delta", delta: "thinking" });
      throw transientError();
    });

    await expect(callLLM(vendorConfig, promptLayers, messages, [], harnessConfig, undefined, undefined, undefined))
      .rejects.toThrow("服务暂时不可用");
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(fakeRecordRequest).not.toHaveBeenCalled();
  });

  it("repairs an empty draft at most once and never replays a refusal", async () => {
    fakeStreamChat.mockResolvedValue(makeResponse("   "));
    const events: ModelRetryStatus[] = [];
    await expect(callLLM(vendorConfig, promptLayers, messages, [], { ...harnessConfig, modelRequestMaxRetries: 5 },
      undefined, undefined, undefined, status => events.push(status))).rejects.toMatchObject({
      modelFailure: { category: "RESPONSE_FORMAT" },
    });
    expect(fakeStreamChat).toHaveBeenCalledTimes(2);
    expect(events[0]).toMatchObject({ phase: "waiting", category: "RESPONSE_FORMAT" });
    fakeStreamChat.mockClear().mockResolvedValueOnce({ ...makeResponse(""), refusal: "refused" });
    await expect(callLLM(vendorConfig, promptLayers, messages, [], harnessConfig, undefined, undefined, undefined,
      status => events.push(status))).rejects.toMatchObject({ modelFailure: { category: "CONTENT_POLICY" } });
    expect(fakeStreamChat).toHaveBeenCalledOnce();
  });

  it("falls back from unsupported streaming once, then retries directly as non-streaming", async () => {
    fakeStreamChat.mockRejectedValueOnce(Object.assign(new Error("streaming is not supported"), { status: 400 }));
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "recovered" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

    const result = await callLLM(vendorConfig, promptLayers, messages, [], harnessConfig);

    expect(result.text).toBe("recovered");
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});

describe("summarizeHistory retries", () => {
  it("retries a zero-output 503 response", async () => {
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "summary" }, finish_reason: "stop" }] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const statuses: ModelRetryStatus[] = [];

    await expect(summarizeHistory(vendorConfig, "system", messages, [], undefined, {
      maxRetries: harnessConfig.modelRequestMaxRetries,
      idleTimeoutMs: harnessConfig.modelRequestIdleTimeoutMs,
      onStatus: (status) => statuses.push(status),
    }))
      .resolves.toBe("summary");
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(statuses.map((status) => status.phase)).toEqual(["waiting", "attempting", "cleared"]);
  });

  it("stops immediately when a quota business code accompanies HTTP 429", async () => {
    globalThis.fetch = vi.fn(async () => new Response('{"error":{"code":"organization_usage_limit_exceeded"}}', {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "0" },
    })) as unknown as typeof fetch;

    await expect(summarizeHistory(vendorConfig, "system", messages, [], undefined, {
      maxRetries: harnessConfig.modelRequestMaxRetries,
      idleTimeoutMs: harnessConfig.modelRequestIdleTimeoutMs,
    })).rejects.toThrow("HTTP 429");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});

describe("callLLM independent tone review", () => {
  const chatLayers: PromptLayers = {
    stablePrefix: "IDENTITY: 昔涟，与使用者是恋人。昵称与音符属于原有表达。",
    runtimeContext: "DESIRE_STATE: 性欲极强，黏人只是其中一种体现。",
    mode: "chat",
  };
  const reviewedConfig = { ...harnessConfig, chatToneReviewEnabled: true };
  it("私聊语气检查保留推理等待时间，收到正文后恢复普通空闲期限", async () => {
    vi.useFakeTimers();
    try {
      const reasoning = vi.fn(), text = vi.fn();
      fakeStreamChat.mockImplementationOnce(async input => {
        input.onDelta({ type: "reasoning_delta", delta: "隐藏推理" });
        await new Promise(resolve => setTimeout(resolve, 80_000));
        input.onDelta({ type: "text_delta", delta: "未完成的草稿" });
        return new Promise(() => {});
      });
      const finished = vi.fn();
      const pending = callLLM(vendorConfig, { ...chatLayers, mode: "work" }, messages, [],
        { ...reviewedConfig, privateChannelChat: true, modelRequestMaxRetries: 0 },
        undefined, reasoning, text).catch(finished);
      await vi.advanceTimersByTimeAsync(139_999);
      expect(finished).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(finished).toHaveBeenCalledWith(expect.objectContaining({ code: "E_MODEL_REQUEST_TIMEOUT" }));
      await pending;
      expect(reasoning).not.toHaveBeenCalled();
      expect(text).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  const needsRewrite = () => makeResponse('{"needsRewrite":true,"reason":"初稿补出了未提供的心理状态，并多出陪伴说明。"}');

  it("reviews a verified mobile private chat on the Work execution path before revealing its answer", async () => {
    const visible: string[] = [];
    fakeStreamChat.mockImplementationOnce(async input => {
      input.onDelta({ type: "text_delta", delta: "你被吓到了吧，抱抱。" });
      expect(visible).toEqual([]);
      return makeResponse("你被吓到了吧，抱抱。");
    }).mockResolvedValueOnce(needsRewrite()).mockResolvedValueOnce(makeResponse("刚才那句说错了，我能主动给你发消息。"));
    const result = await callLLM(vendorConfig, { ...chatLayers, mode: "work" }, messages, [],
      { ...reviewedConfig, privateChannelChat: true }, undefined, undefined, text => visible.push(text));
    expect(fakeStreamChat).toHaveBeenCalledTimes(3);
    expect(result.text).toBe("刚才那句说错了，我能主动给你发消息。");
    expect(visible).toEqual([result.text]);
    expect(fakeStreamChat.mock.calls[1][0].request.tools).toBeUndefined();
  });

  it("buffers the draft and review, emits only the rewritten answer, and charges all three requests", async () => {
    const visible: string[] = [], reasoning: string[] = [];
    const draft = makeResponse("文件记录是 42。我会耐心陪着你把每个细节看完。");
    draft.usage = { input: 3, output: 2, cachedInput: 1, cacheCreation: 1 };
    draft.thinking = "DRAFT_REASONING";
    draft.assistantMessage.thinking = "DRAFT_REASONING";
    draft.assistantMessage.rawAssistant = { content: "OLD_DRAFT" };
    draft.assistantMessage.providerReplay = {
      version: 1,
      origin: { transport: "openai", provider: "chatgpt", model: "m", endpoint: "fixture-endpoint", credentialScope: "fixture-scope" },
      content: [{ type: "text", text: "OLD_DRAFT" }],
    };
    const check = needsRewrite();
    check.usage = { input: 7, output: 4, cachedInput: 2, cacheCreation: 3 };
    const rewritten = makeResponse("文件里记的是 42，小橘♪");
    rewritten.usage = { input: 11, output: 6, cachedInput: 4, cacheCreation: 5 };
    for (const response of [draft, check, rewritten]) {
      fakeStreamChat.mockImplementationOnce(async input => {
        input.onDelta?.({ type: "reasoning_delta", delta: "INTERNAL_STAGE_REASONING" });
        input.onDelta?.({ type: "text_delta", delta: response.text });
        expect(visible).toEqual([]);
        expect(reasoning).toEqual([]);
        return response;
      });
    }
    const toolCall = { id: "fact-call", name: "read_file", arguments: '{"path":"facts.txt"}' };
    const actualMessages: ChatMessage[] = [
      { role: "user", content: "帮我看看文件记了什么" },
      { role: "assistant", toolCalls: [toolCall] },
      { role: "tool", toolCallId: toolCall.id, name: "read_file", content: "VERIFIED_FILE_FACT: 42" },
    ];
    const result = await callLLM(vendorConfig, chatLayers, actualMessages,
      [{ name: "read_file", description: "Read a file", parameters: { type: "object" } }],
      reviewedConfig, undefined, delta => reasoning.push(delta), delta => visible.push(delta));

    expect(fakeStreamChat).toHaveBeenCalledTimes(3);
    expect(visible).toEqual([rewritten.text]);
    expect(reasoning).toEqual([]);
    expect(result.text).toBe(rewritten.text);
    expect(result.assistantMessage).toEqual({ role: "assistant", content: rewritten.text });
    expect(result.thinking).toBeUndefined();
    expect(result.raw).toBeUndefined();
    expect(result.usage).toEqual({ input: 21, output: 12, cachedInput: 7, cacheCreation: 9 });
    expect(fakeRecordRequest.mock.calls.map(call => call[0])).toEqual(["m", "m", "m"]);
    expect(fakeRecordUsage.mock.calls).toEqual([
      [3, 2, 1, 1, "m", 1], [7, 4, 1, 2, "m", 3], [11, 6, 1, 4, "m", 5],
    ]);
    for (const [input] of fakeStreamChat.mock.calls.slice(1)) {
      expect(input.request.tools ?? []).toEqual([]);
      expect(input.request.toolChoiceIntent).toBeUndefined();
      expect(input.request.resolveToolImage).toBeUndefined();
      expect(input.request.imageGeneration).toBeUndefined();
      const material = JSON.stringify(input.request.messages);
      expect(material).toContain("VERIFIED_FILE_FACT: 42");
      expect(material).toContain("DESIRE_STATE: 性欲极强");
      expect(material).toContain("IDENTITY: 昔涟");
      expect(material).not.toContain("DRAFT_REASONING");
      expect(material).not.toContain("OLD_DRAFT");
    }
  });

  it.each([
    { mode: "chat", enabled: false }, { mode: "chat", enabled: undefined }, { mode: "work", enabled: true },
  ])("preserves the original stream with mode=$mode and enabled=$enabled", async ({ mode, enabled }) => {
    const visible: string[] = [], reasoning: string[] = [];
    fakeStreamChat.mockImplementationOnce(async input => {
      input.onDelta({ type: "reasoning_delta", delta: "原思考" });
      input.onDelta({ type: "text_delta", delta: "原" });
      expect(visible).toEqual(["原"]);
      input.onDelta({ type: "text_delta", delta: "正文" });
      return makeResponse("原正文");
    });
    const result = await callLLM(vendorConfig, { ...chatLayers, mode }, messages, [],
      { ...harnessConfig, chatToneReviewEnabled: enabled }, undefined,
      delta => reasoning.push(delta), delta => visible.push(delta));
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(visible).toEqual(["原", "正文"]);
    expect(reasoning).toEqual(["原思考"]);
    expect(result.text).toBe("原正文");
    expect(fakeRecordRequest).toHaveBeenCalledTimes(1);
  });

  it("keeps an accepted draft and does not request a needless rewrite", async () => {
    const visible: string[] = [];
    fakeStreamChat.mockResolvedValueOnce(makeResponse("想挨着你坐一会儿♪"))
      .mockResolvedValueOnce(makeResponse('{"needsRewrite":false}'));
    const result = await callLLM(vendorConfig, chatLayers, messages, [], reviewedConfig, undefined,
      undefined, delta => visible.push(delta));
    expect(fakeStreamChat).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("想挨着你坐一会儿♪");
    expect(visible).toEqual([result.text]);
    expect(fakeRecordRequest).toHaveBeenCalledTimes(2);
  });

  it("does not review or alter a tool invocation, and releases its buffered text once", async () => {
    const visible: string[] = [];
    const response = makeResponse("我查一下文件。");
    response.toolCalls = [{ id: "lookup", name: "read_file", arguments: "{}" }];
    response.assistantMessage.toolCalls = response.toolCalls;
    response.finishReason = "tool_calls";
    fakeStreamChat.mockImplementationOnce(async input => {
      input.onDelta({ type: "text_delta", delta: response.text });
      expect(visible).toEqual([]);
      return response;
    });
    const result = await callLLM(vendorConfig, chatLayers, messages,
      [{ name: "read_file", description: "Read a file", parameters: { type: "object" } }],
      reviewedConfig, undefined, undefined, delta => visible.push(delta));
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(result.toolCalls).toEqual(response.toolCalls);
    expect(result.assistantMessage.toolCalls).toEqual(response.toolCalls);
    expect(visible).toEqual([response.text]);
  });

  it("honors an exact-output request even with later runtime context", async () => {
    fakeStreamChat.mockResolvedValueOnce(makeResponse("已完成"));
    const visible: string[] = [];
    await callLLM(vendorConfig, chatLayers, [{ role: "user", content: "原样输出以下原文：已完成" }], [],
      reviewedConfig, undefined, undefined, delta => visible.push(delta));
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
    expect(visible).toEqual(["已完成"]);
  });

  it("preserves exact output when a real materialized internal message follows the user", async () => {
    const transcript = materializeHarnessStartTranscript({
      messages: [{ role: "user", content: "原样输出以下原文：已完成" }],
      runId: "tone-strict", kind: "run_start", runtimeContext: "内部关系与工作状态",
    });
    expect(transcript.at(-1)?.visibility).toBe("internal");
    fakeStreamChat.mockResolvedValueOnce(makeResponse("已完成"));
    const result = await callLLM(vendorConfig, { ...chatLayers, runtimeContext: undefined }, transcript, [], reviewedConfig);
    expect(result.text).toBe("已完成");
    expect(fakeStreamChat).toHaveBeenCalledTimes(1);
  });

  it("falls back to the original draft after review failure without leaking review text", async () => {
    const visible: string[] = [], reasoning: string[] = [];
    fakeStreamChat.mockResolvedValueOnce(makeResponse("原正文"))
      .mockImplementationOnce(async input => {
        input.onDelta?.({ type: "text_delta", delta: "INCOMPLETE_CHECK" });
        throw transientError();
      });
    const result = await callLLM(vendorConfig, chatLayers, messages, [], reviewedConfig, undefined,
      delta => reasoning.push(delta), delta => visible.push(delta));
    expect(fakeStreamChat).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("原正文");
    expect(visible).toEqual(["原正文"]);
    expect(reasoning).toEqual([]);
  });

  it.each(["check", "rewrite"])("cancels during %s without releasing any draft and retains completed usage", async stage => {
    const controller = new AbortController();
    const visible: string[] = [], reasoning: string[] = [];
    fakeStreamChat.mockResolvedValueOnce(makeResponse("不应发送的初稿"));
    if (stage === "rewrite") fakeStreamChat.mockResolvedValueOnce(needsRewrite());
    fakeStreamChat.mockImplementationOnce(async input => {
      input.onDelta?.({ type: "text_delta", delta: "不应发送的复核或重写" });
      controller.abort();
      throw new DOMException("aborted", "AbortError");
    });
    await expect(callLLM(vendorConfig, chatLayers, messages, [], reviewedConfig, controller.signal,
      delta => reasoning.push(delta), delta => visible.push(delta))).rejects.toMatchObject({ name: "AbortError" });
    expect(visible).toEqual([]);
    expect(reasoning).toEqual([]);
    expect(fakeStreamChat).toHaveBeenCalledTimes(stage === "check" ? 2 : 3);
    expect(fakeRecordRequest).toHaveBeenCalledTimes(stage === "check" ? 1 : 2);
    expect(fakeRecordUsage).toHaveBeenCalledTimes(stage === "check" ? 1 : 2);
  });
});
