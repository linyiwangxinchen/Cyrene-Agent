import { closeConversationDatabases } from "../../storage/conversation-database-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConversationTranscriptStore } from "../conversation-transcript-store";
import { getAdapterForConfig, PROVIDER_CAPABILITIES } from "./index";
import { streamChatWithSdk } from "./sdk-stream/runtime";
import type { ChatMessage, Transport, VendorConfig } from "./types";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "./model-runtime";
import { modelMessageOrigin } from "./model-factory";
import { projectModelHistory } from "./model-history";
import { runModelRequestWithRetry } from "./model-retry-runner";
import { jsonResponse, responseBody, sseResponse, streamEvents, weatherTool } from "./sdk-stream/model-fixtures";

const config: VendorConfig = {
  provider: "Claude", model: "claude-test", baseUrl: "https://example.test/v1", apiKey: "test-key",
  explicitTransport: "anthropic",
};

function anthropicStream(): Response {
  const events = [
    { type: "message_start", message: { id: "msg_test", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "继续" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

const roots: string[] = [];
afterEach(async () => {
  await closeConversationDatabases();
  vi.unstubAllGlobals();
  roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
});

describe("模型接受请求后的输出诊断", () => {
  const cases = (["anthropic", "openai", "responses"] as const).flatMap(transport =>
    [false, true].map(streaming => ({ transport, streaming })));

  function setup(transport: Transport) {
    const source: VendorConfig = { ...config, provider: "自定义端点", model: "deepseek-v4.1-flash", explicitTransport: transport };
    return { config: source, adapter: getAdapterForConfig(source), timeoutMs: 2000,
      request: { model: source.model, maxTokens: 2048, messages: [{ role: "user" as const, content: "合成测试" }], tools: [weatherTool] } };
  }

  function limitedResponse(transport: Transport, streaming: boolean, text = ""): Response {
    const body: any = responseBody(transport, { reasoning: true, text });
    const events: any[] = streamEvents(transport, { reasoning: true, text });
    if (transport === "anthropic") {
      body.stop_reason = "max_tokens";
      body.usage.output_tokens = 2048;
      if (!text) body.content = body.content.filter((block: any) => block.type !== "text");
      const terminal = events.find(event => event.type === "message_delta");
      terminal.delta.stop_reason = "max_tokens";
      terminal.usage.output_tokens = 2048;
    } else if (transport === "openai") {
      body.choices[0].finish_reason = "length";
      body.usage.completion_tokens = 2048;
      events.at(-1).choices[0].finish_reason = "length";
      events.at(-1).usage.completion_tokens = 2048;
    } else {
      body.status = "incomplete";
      body.incomplete_details = { reason: "max_output_tokens" };
      body.usage.output_tokens = 2048;
      if (!text) body.output = body.output.filter((item: any) => item.type !== "message");
      events[events.length - 1] = { type: "response.incomplete", response: body };
    }
    // 与复现的中转响应一致：只有 thinking 块，没有空 text 块，也有合法结束事件。
    const filtered = text ? events : events.filter(event => transport === "anthropic" ? event.index !== 1
      : transport === "responses" ? event.item?.type !== "message" && event.item_id !== "msg_test" : true);
    return streaming ? sseResponse(filtered, transport === "openai") : jsonResponse(body);
  }

  it.each(cases)("$transport streaming=$streaming 推理用尽预算明确失败且不重发", async ({ transport, streaming }) => {
    const network = vi.fn(async () => limitedResponse(transport, streaming));
    vi.stubGlobal("fetch", network);
    const run = streaming ? streamChatWithAiSdk : generateChatWithAiSdk;
    const input = setup(transport);
    const pending = runModelRequestWithRetry(attempt => run({ ...input, signal: attempt.signal }), {
      provider: input.config.provider, model: input.config.model, maxRetries: 2, idleTimeoutMs: 0,
    });
    await expect(pending).rejects.toMatchObject({ code: "E_MODEL_REQUEST_FAILED", modelFailure: {
      provider: "unknown", category: "OUTPUT_LIMIT", status: 200, retryable: false, runtimeCode: "E_MODEL_REQUEST_FAILED",
    } });
    const failure = await pending.catch(error => error.modelFailure);
    expect(failure.vendorCode).toBeUndefined();
    expect(JSON.stringify(failure)).not.toContain("sig_private");
    expect(network).toHaveBeenCalledTimes(1);
  });

  it.each(cases)("$transport streaming=$streaming 有正文的预算截断仍交付已有回复", async ({ transport, streaming }) => {
    vi.stubGlobal("fetch", vi.fn(async () => limitedResponse(transport, streaming, "已经生成的正文")));
    const run = streaming ? streamChatWithAiSdk : generateChatWithAiSdk;
    await expect(run(setup(transport))).resolves.toMatchObject({ text: "已经生成的正文", finishReason: "length" });
  });

  it.each([false, true])("正常结束却只返回思考仍拒绝为空回复（streaming=%s）", async streaming => {
    vi.stubGlobal("fetch", vi.fn(async () => streaming ? sseResponse(streamEvents("anthropic", { reasoning: true, text: "" }))
      : jsonResponse(responseBody("anthropic", { reasoning: true, text: "" }))));
    const run = streaming ? streamChatWithAiSdk : generateChatWithAiSdk;
    await expect(run(setup("anthropic"))).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED", modelFailure: {
      category: "RESPONSE_FORMAT", responseIssue: "reasoning_only", status: 200, retryable: false,
    } });
  });

  it("思考后连接结束但缺失终态仍明确报格式错误", async () => {
    const events = streamEvents("anthropic", { reasoning: true, text: "" });
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(events.filter(event => event.type !== "message_delta" && event.type !== "message_stop"))));
    await expect(streamChatWithAiSdk(setup("anthropic"))).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED", modelFailure: {
      category: "RESPONSE_FORMAT", responseIssue: "missing_terminal", status: 200, retryable: false,
    } });
  });

  it("无效工具参数保留固定诊断并拒绝执行", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(streamEvents("anthropic", { tool: true, toolInput: [] }))));
    await expect(streamChatWithAiSdk(setup("anthropic"))).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED", modelFailure: {
      category: "RESPONSE_FORMAT", responseIssue: "invalid_tool_input", status: 200, retryable: false,
    } });
  });

  it("HTTP 200 的无效事件结构保留固定诊断", async () => {
    const events: any[] = streamEvents("anthropic");
    events.find(event => event.type === "message_delta").usage.output_tokens = "invalid";
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(events)));
    await expect(streamChatWithAiSdk(setup("anthropic"))).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED", modelFailure: {
      category: "RESPONSE_FORMAT", responseIssue: "invalid_response_schema", status: 200, retryable: false,
    } });
  });

  it.each(["missing", "null"])("Responses HTTP 200 缺少输出（%s）不误认 SDK 补出的 500", async kind => {
    const body = responseBody("responses");
    if (kind === "missing") delete body.output;
    else body.output = null;
    const network = vi.fn(async () => jsonResponse(body));
    vi.stubGlobal("fetch", network);
    const input = setup("responses");
    const pending = runModelRequestWithRetry(attempt => generateChatWithAiSdk({ ...input, signal: attempt.signal }), {
      provider: input.config.provider, model: input.config.model, maxRetries: 2, idleTimeoutMs: 0,
    });
    await expect(pending).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED", modelFailure: {
      category: "RESPONSE_FORMAT", responseIssue: "invalid_response_schema", status: 200, retryable: false,
    } });
    expect(network).toHaveBeenCalledTimes(1);
  });

  it("Responses 缺少输出但含明确厂商错误时保留厂商分类", async () => {
    const body = { ...responseBody("responses"), output: null,
      error: { code: "context_length_exceeded", message: "synthetic private context detail" } };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    await expect(generateChatWithAiSdk(setup("responses"))).rejects.toMatchObject({ code: "E_MODEL_REQUEST_FAILED", modelFailure: {
      category: "CONTEXT_LIMIT", vendorCode: "context_length_exceeded", status: 200, retryable: false,
    } });
  });

  it("已接收的损坏响应连续两次失败后，按本轮预算撤销草稿并只返回最终正文", async () => {
    const drafts: string[] = [];
    const status: unknown[] = [];
    const broken = () => {
      const response = sseResponse([...streamEvents("responses", { text: "半截" }).slice(0, 3),
        { type: "response.output_text.delta", delta: 42 }]);
      response.headers.set("retry-after-ms", "0");
      return response;
    };
    const network = vi.fn().mockImplementationOnce(broken).mockImplementationOnce(broken)
      .mockImplementationOnce(() => sseResponse(streamEvents("responses", { text: "完整" })));
    const input = setup("responses");
    const result = await runModelRequestWithRetry(attempt => streamChatWithAiSdk({
      ...input, fetchFn: async () => network(), signal: attempt.signal,
      onDelta(delta) {
        if (delta.type === "text_delta") { attempt.onVisibleDelta(); drafts.push(delta.delta); }
      },
    }), {
      provider: input.adapter.id, model: input.config.model, maxRetries: 2, idleTimeoutMs: 2000,
      recoverDraft: true, onStatus(event) {
        if (event.phase !== "waiting") return;
        status.push(event);
        if (event.discardDraft) drafts.length = 0;
      },
    });
    expect(network).toHaveBeenCalledTimes(3);
    expect(status).toMatchObject([1, 2].map(retryNumber => ({
      retryNumber, category: "RESPONSE_FORMAT", delayMs: 0, discardDraft: true,
    })));
    expect(drafts.join("")).toBe("完整");
    expect(result.text).toBe("完整");
  });

  it.each([
    ["json", "permission_denied", "PERMISSION"],
    ["json", "invalid_api_key", "AUTH"],
    ["before", "insufficient_quota", "QUOTA"],
    ["after", "content_policy_violation", "CONTENT_POLICY"],
    ["after", "context_length_exceeded", "CONTEXT_LIMIT"],
    ["generate", "invalid_request_error", "INVALID_REQUEST"],
  ])("HTTP 200 中的 %s %s 保留真实原因，不按损坏格式重试", async (kind, code, category) => {
    const input = setup("responses");
    const failure = { code, message: "synthetic-provider-message" };
    const network = vi.fn(async () => {
      const frame = { type: "response.failed", sequence_number: 8, response: { status: "failed", error: failure } };
      const response = kind === "json" ? jsonResponse({ error: failure })
        : kind === "generate" ? jsonResponse({ ...responseBody("responses"), status: "failed", output: null, error: failure })
        : sseResponse([...(kind === "after" ? streamEvents("responses").slice(0, 3) : []), frame]);
      response.headers.set("retry-after", "0");
      return response;
    });
    const run = kind === "generate" ? generateChatWithAiSdk : streamChatWithAiSdk;
    const pending = runModelRequestWithRetry(attempt => run({ ...input, signal: attempt.signal, fetchFn: network }), {
      provider: input.adapter.id, model: input.config.model, maxRetries: 1, idleTimeoutMs: 2000, recoverDraft: true,
    });
    const error = await pending.catch(error => error);
    expect(network).toHaveBeenCalledOnce();
    expect(error.displayFailure).toMatchObject({ status: 200, category, vendorCode: code, providerMessage: failure.message });
    expect(JSON.stringify(error)).not.toContain(failure.message);
  });

  it.each(["before", "after", "exhausted", "disabled", "noDraft", "json", "generate"])(
    "ChatGPT HTTP 200 response.failed / upstream_error 按本轮次数重试，耗尽时显示厂商原文 (%s)", async kind => {
      const source: VendorConfig = { ...config, explicitTransport: "responses", model: "gpt-6.3-astra",
        provider: PROVIDER_CAPABILITIES.find(cap => cap.id === "chatgpt")!.displayName };
      const adapter = getAdapterForConfig(source);
      const request = { ...setup("responses").request, model: source.model };
      const failure = { code: "upstream_error", message: "Upstream request failed" };
      const partial = ["after", "exhausted", "disabled"].includes(kind);
      let requests = 0;
      const network = vi.fn(async () => {
        if (++requests > 2 && kind !== "exhausted") return kind === "generate"
          ? jsonResponse(responseBody("responses", { text: "完整回复" })) : sseResponse(streamEvents("responses", { text: "完整回复" }));
        const frame = { type: "response.failed", sequence_number: 8, response: { status: "failed", error: failure } };
        const response = kind === "json" ? jsonResponse(frame)
          : kind === "generate" ? jsonResponse({ ...responseBody("responses"), status: "failed", output: null, error: failure })
          : sseResponse([...(partial ? streamEvents("responses", { text: "未完成" }).slice(0, 3) : []), frame]);
        response.headers.set("retry-after-ms", "0");
        return response;
      });
      const statuses: unknown[] = [];
      const run = kind === "generate" ? generateChatWithAiSdk : streamChatWithAiSdk;
      const pending = runModelRequestWithRetry(attempt => run({
        config: source, request, adapter, timeoutMs: 2000, signal: attempt.signal, fetchFn: network,
        onDelta(delta) { if (delta.type === "text_delta") attempt.onVisibleDelta(); },
      }), {
        provider: adapter.id, model: source.model, maxRetries: kind === "disabled" ? 0 : 2, idleTimeoutMs: 2000,
        recoverDraft: kind !== "noDraft", onStatus(event) { if (event.phase === "waiting") statuses.push(event); },
      });
      if (kind === "exhausted" || kind === "disabled") {
        const error = await pending.catch(error => error);
        expect(error.displayFailure).toMatchObject({ status: 200, provider: "chatgpt", model: source.model,
          category: "SERVER_ERROR", runtimeCode: "E_MODEL_REQUEST_FAILED", vendorCode: failure.code,
          vendorType: "response.failed", providerMessage: failure.message, retryCount: kind === "disabled" ? 0 : 2 });
        expect(JSON.stringify(error)).not.toContain(failure.message);
      } else {
        await expect(pending).resolves.toMatchObject({ text: "完整回复" });
      }
      expect(network).toHaveBeenCalledTimes(kind === "disabled" ? 1 : 3);
      expect(statuses).toMatchObject(kind === "disabled" ? [] : [1, 2].map(retryNumber => ({
        retryNumber, category: "SERVER_ERROR", ...(partial ? { discardDraft: true } : {}),
      })));
    },
  );

  it("已开始输出时仍遵守响应头里的限流等待时间，不在预算外重发", async () => {
    const input = setup("responses");
    const network = vi.fn(async () => {
      const response = sseResponse([...streamEvents("responses").slice(0, 3), {
        type: "response.failed", sequence_number: 8,
        response: { status: "failed", error: { code: "rate_limit_exceeded", message: "synthetic-private" } },
      }]);
      response.headers.set("retry-after", "420");
      return response;
    });
    await expect(runModelRequestWithRetry(attempt => streamChatWithAiSdk({ ...input, fetchFn: network, signal: attempt.signal }), {
      provider: input.adapter.id, model: input.config.model, maxRetries: 1, idleTimeoutMs: 2000, recoverDraft: true,
    })).rejects.toMatchObject({ retryAfterMs: 420_000, modelFailure: { category: "RATE_LIMIT", status: 200 } });
    expect(network).toHaveBeenCalledOnce();
  });

  it("中转已开始原生成图后出现损坏响应，不能重放可能计费的请求", async () => {
    const input = setup("responses");
    const network = vi.fn(async () => {
      const response = sseResponse([
        { type: "response.output_item.added", output_index: 0, item: { type: "image_generation_call", id: "img1", status: "in_progress" } },
        { type: "response.output_text.delta", delta: 42 },
      ]);
      response.headers.set("retry-after-ms", "0");
      return response;
    });
    await expect(runModelRequestWithRetry(attempt => streamChatWithAiSdk({
      ...input, fetchFn: network, signal: attempt.signal, onImageStart: attempt.onImageStart,
    }), { provider: input.adapter.id, model: input.config.model, maxRetries: 2, idleTimeoutMs: 2000, recoverDraft: true }))
      .rejects.toMatchObject({ modelFailure: { status: 200 } });
    expect(network).toHaveBeenCalledOnce();
  });

  it("输出途中厂商过载保留错误类型与实际 HTTP 状态且不重发", async () => {
    const events = [...streamEvents("anthropic").slice(0, 3),
      { type: "error", error: { type: "overloaded_error", message: "synthetic-private-upstream-detail" } }];
    const network = vi.fn(async () => sseResponse(events));
    vi.stubGlobal("fetch", network);
    const input = setup("anthropic");
    const pending = runModelRequestWithRetry(attempt => streamChatWithAiSdk({ ...input, signal: attempt.signal }), {
      provider: input.config.provider, model: input.config.model, maxRetries: 2, idleTimeoutMs: 0,
    });
    await expect(pending).rejects.toMatchObject({ code: "E_MODEL_REQUEST_FAILED", modelFailure: {
      category: "OVERLOADED", vendorType: "overloaded_error", status: 200, retryable: false, runtimeCode: "E_MODEL_REQUEST_FAILED",
    } });
    expect(network).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(await pending.catch(error => error))).not.toContain("synthetic-private-upstream-detail");
  });
});

describe("模型运行入口缓存提示", () => {
  it.each([false, true])("GPT 中转原生多轮请求保留历史前缀与推理（stream=%s）", async streaming => {
    const config: VendorConfig = { provider: "自定义端点", model: "gpt-6.1-sol", baseUrl: "https://relay.test/v1",
      apiKey: "test-key", explicitTransport: "responses" };
    const adapter = getAdapterForConfig(config);
    const sent: Array<Record<string, any>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent.push(JSON.parse(init.body as string));
      return streaming ? sseResponse(streamEvents("responses", { reasoning: true }))
        : jsonResponse(responseBody("responses", { reasoning: true }));
    }));
    const run = streaming ? streamChatWithAiSdk : generateChatWithAiSdk;
    const messages: ChatMessage[] = [{ role: "system", content: "固定人设" }, { role: "user", content: "第一轮" }];
    const anotherTool = { name: "another_tool", description: "test", parameters: { type: "object" } };
    const request = { model: config.model, messages, tools: [weatherTool, anotherTool],
      promptLayers: { stablePrefix: "固定人设", mode: "chat", promptVersion: "v1" } };
    const first = await run({ adapter, config, request, timeoutMs: 2000 });
    // Simulate persistence before the next run, as the Web transcript does.
    const saved = JSON.parse(JSON.stringify(first.assistantMessage)) as ChatMessage;
    await run({ adapter, config, request: { ...request, tools: [anotherTool, weatherTool], messages: [...messages, saved, { role: "user", content: "第二轮" }] }, timeoutMs: 2000 });
    expect(sent).toHaveLength(2);
    expect(sent[0].include).toContain("reasoning.encrypted_content");
    expect(sent[0].store).toBe(false);
    expect(sent[1].input.slice(0, sent[0].input.length)).toEqual(sent[0].input);
    expect(sent[1].tools).toEqual(sent[0].tools);
    expect(sent[1].prompt_cache_key).toBe(sent[0].prompt_cache_key);
    expect(sent[0].prompt_cache_key).toMatch(/^cyrene:/);
    expect(JSON.stringify(sent[1].input)).toContain("encrypted_private");
    expect(first.usage?.cachedInput).toBe(1);
  });

  it.each(["openai", "responses"] as const)("Web 等直连 %s 调用发送缓存键并保留缓存读数", async (transport) => {
    const runtimeConfig: VendorConfig = {
      provider: PROVIDER_CAPABILITIES.find(cap => cap.id === "chatgpt")!.displayName,
      model: "gpt-5.6",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "test-key",
      explicitTransport: transport,
    };
    const adapter = getAdapterForConfig(runtimeConfig);
    const request = {
      model: runtimeConfig.model,
      messages: [{ role: "system" as const, content: "稳定的人设规则" }, { role: "user" as const, content: "你好" }],
      promptLayers: { stablePrefix: "稳定的人设规则", promptVersion: "v1", mode: "chat" },
    };
    let sent: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent = JSON.parse(init.body as string) as Record<string, unknown>;
      const body = responseBody(transport);
      body.usage = transport === "responses"
        ? { input_tokens: 18_653, output_tokens: 38, input_tokens_details: { cached_tokens: 16_384 } }
        : { prompt_tokens: 18_653, completion_tokens: 38, prompt_tokens_details: { cached_tokens: 16_384 } };
      return jsonResponse(body);
    }));

    const response = await generateChatWithAiSdk({
      adapter,
      config: runtimeConfig,
      request,
      timeoutMs: 2_000,
    });

    expect(sent?.prompt_cache_key).toMatch(/^cyrene:chatgpt:[a-f0-9]{16}$/);
    expect(response.usage).toMatchObject({ input: 18_653, output: 38, cachedInput: 16_384 });
  });
});

describe("#167 模型执行历史互通", () => {
  const configs: VendorConfig[] = [
    { ...config, provider: PROVIDER_CAPABILITIES.find(cap => cap.id === "chatgpt")!.displayName, explicitTransport: "openai", model: "gpt-5.6", baseUrl: "https://compatible.test/v1" },
    { ...config, provider: PROVIDER_CAPABILITIES.find(cap => cap.id === "chatgpt")!.displayName, explicitTransport: "responses", model: "gpt-5.6", baseUrl: "https://api.openai.com/v1" },
    { ...config, provider: PROVIDER_CAPABILITIES.find(cap => cap.id === "claude")!.displayName, model: "claude-sonnet-4-6" },
  ];

  it.each(configs.flatMap(source => configs.filter(target => target !== source).map(target => ({ source, target }))))(
    "$source.explicitTransport 到 $target.explicitTransport 的文本与工具往返", async ({ source, target }) => {
      const sourceAdapter = getAdapterForConfig(source);
      vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(responseBody(sourceAdapter.transport, { tool: true, reasoning: true }))));
      const first = await generateChatWithAiSdk({ adapter: sourceAdapter, config: source,
        request: { model: source.model, messages: [{ role: "user", content: "天气" }], tools: [weatherTool] }, timeoutMs: 2000 });
      const messages: ChatMessage[] = [{ role: "user", content: "天气" }, first.assistantMessage,
        { role: "tool", toolCallId: "call_test", content: "晴", name: "weather" }, { role: "user", content: "继续" }];
      const original = JSON.stringify(messages);
      let sent: any;
      vi.stubGlobal("fetch", vi.fn(async (_input, init) => {
        sent = JSON.parse(init.body);
        return jsonResponse(responseBody(target.explicitTransport as any));
      }));
      const next = await generateChatWithAiSdk({ adapter: getAdapterForConfig(target), config: target,
        request: { model: target.model, messages, tools: [weatherTool] }, timeoutMs: 2000 });
      expect(next.text).toBe("answer");
      const wire = JSON.stringify(sent);
      expect(wire).toContain("answer");
      expect(wire).toContain("call_test");
      expect(wire).toContain("晴");
      expect(wire).not.toContain("sig_private");
      expect(wire).not.toContain("encrypted_private");
      expect(JSON.stringify(messages)).toBe(original);
    });

  it.each(configs.slice(1))("$explicitTransport 同来源重放签名或加密推理", async source => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(responseBody(source.explicitTransport as any, { reasoning: true }))));
    const adapter = getAdapterForConfig(source);
    const first = await generateChatWithAiSdk({ adapter, config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }] }, timeoutMs: 2000 });
    const restored = JSON.parse(JSON.stringify(first.assistantMessage)) as ChatMessage;
    let sent: any;
    vi.stubGlobal("fetch", vi.fn(async (_input, init) => {
      sent = JSON.parse(init.body);
      return jsonResponse(responseBody(source.explicitTransport as any));
    }));
    await generateChatWithAiSdk({ adapter, config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }, restored, { role: "user", content: "继续" }] }, timeoutMs: 2000 });
    expect(JSON.stringify(sent)).toContain(source.explicitTransport === "anthropic" ? "sig_private" : "encrypted_private");
    expect(restored.rawAssistant).toBeUndefined();
  });

  it("工具标识转换保持配对，原历史不变", () => {
    const messages: ChatMessage[] = [{ role: "assistant", toolCalls: [{ id: "调用/一", name: "weather", arguments: '{"city":"北京"}' }] },
      { role: "tool", toolCallId: "调用/一", content: "晴" }];
    const projected = projectModelHistory(messages, modelMessageOrigin(getAdapterForConfig(config), config));
    const call = (projected[0].content as any[])[0];
    const result = (projected[1].content as any[])[0];
    expect(call.toolCallId).toMatch(/^call_[a-f0-9]+$/);
    expect(result.toolCallId).toBe(call.toolCallId);
    expect(messages[0].toolCalls?.[0].id).toBe("调用/一");
  });

  it.each(["model", "baseUrl", "apiKey"] as const)("同协议更换 %s 后不重放私有推理，切回后仍可重放", async field => {
    const source = configs[2];
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(responseBody("anthropic", { reasoning: true }))));
    const first = await generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }] }, timeoutMs: 2000 });
    const original = JSON.stringify(first.assistantMessage);
    const target = { ...source, [field]: field === "baseUrl" ? "https://another.test/v1" : "changed" };
    expect(JSON.stringify(projectModelHistory([first.assistantMessage], modelMessageOrigin(getAdapterForConfig(target), target)))).not.toContain("sig_private");
    expect(JSON.stringify(projectModelHistory([first.assistantMessage], modelMessageOrigin(getAdapterForConfig(source), source)))).toContain("sig_private");
    expect(JSON.stringify(first.assistantMessage)).toBe(original);
  });

  it("非流式兼容接口的 thinking 字段仍进入推理展示和同来源重放", async () => {
    const body = responseBody("openai");
    (body.choices as any[])[0].message.thinking = "别名推理";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    const source = configs[0];
    const result = await generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }] }, timeoutMs: 2000 });
    expect(result.thinking).toBe("别名推理");
    expect(result.assistantMessage.providerReplay?.content).toContainEqual({ type: "reasoning", text: "别名推理" });
  });

  it("保存和重启后仍保留来源及有序重放内容", async () => {
    const source = configs[2];
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(responseBody("anthropic", { tool: true, reasoning: true }))));
    const first = await generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }], tools: [weatherTool] }, timeoutMs: 2000 });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-sdk-history-"));
    roots.push(root);
    const store = new ConversationTranscriptStore(root);
    await store.append("sdk-test", { id: "assistant-1", at: 1000, kind: "assistant", payload: first.assistantMessage });
    const restored = (await new ConversationTranscriptStore(root).read("sdk-test")).entries[0];
    expect(restored.kind).toBe("assistant");
    if (restored.kind !== "assistant") throw new Error("unexpected entry");
    expect(restored.payload).toEqual(first.assistantMessage);
    const replay = projectModelHistory([restored.payload], modelMessageOrigin(getAdapterForConfig(source), source));
    expect((replay[0].content as any[]).map(part => part.type)).toEqual(["reasoning", "text", "tool-call"]);
    expect(JSON.stringify(replay)).toContain("sig_private");
  });

  it("重放补充数据损坏时仍使用通用内容", () => {
    const origin = modelMessageOrigin(getAdapterForConfig(config), config);
    const message: ChatMessage = { role: "assistant", content: "正文", providerReplay: {
      version: 1, origin, content: [null] as any,
    } };
    expect(projectModelHistory([message], origin)).toEqual([{ role: "assistant", content: [{ type: "text", text: "正文" }] }]);
  });

  it("非流式无效终态不能提交成功回复", async () => {
    const body = responseBody("openai");
    (body.choices as any[])[0].finish_reason = "unknown";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    const source = configs[0];
    await expect(generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }] }, timeoutMs: 2000 })).rejects.toThrow();
  });

  it.each(configs.flatMap(source => [false, true].map(streaming => ({ source, streaming }))))(
    "$source.explicitTransport streaming=$streaming 未开放工具仍交付调度层反馈", async ({ source, streaming }) => {
      const adapter = getAdapterForConfig(source);
      vi.stubGlobal("fetch", vi.fn(async () => streaming
        ? sseResponse(JSON.parse(JSON.stringify(streamEvents(adapter.transport, { tool: true })).replaceAll("weather", "browser_click")), adapter.transport === "openai")
        : jsonResponse(JSON.parse(JSON.stringify(responseBody(adapter.transport, { tool: true })).replaceAll("weather", "browser_click")))));
      const run = streaming ? streamChatWithSdk : generateChatWithAiSdk;
      const result = await run({ adapter, config: source, request: { model: source.model,
        messages: [{ role: "user", content: "天气" }], tools: [weatherTool] }, timeoutMs: 2000 });
      expect(result.toolCalls).toEqual([{ id: "call_test", name: "browser_click", arguments: '{"city":"北京"}' }]);
      expect(result.assistantMessage.providerReplay?.content).toContainEqual(expect.objectContaining({
        type: "tool-call", toolName: "browser_click", input: { city: "北京" },
      }));
    });

  it("未知工具的非法参数仍明确失败", async () => {
    const body = responseBody("openai", { tool: true });
    const call = (body.choices as any[])[0].message.tool_calls[0].function;
    call.name = "missing_tool";
    call.arguments = "{";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    const source = configs[0];
    await expect(generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }], tools: [weatherTool] }, timeoutMs: 2000 })).rejects.toThrow();
  });

  it.each(configs.flatMap(source => [false, true].flatMap(streaming => [[], null, 1].map(toolInput => ({ source, streaming, toolInput })))))(
    "$source.explicitTransport streaming=$streaming 拒绝非对象工具参数 $toolInput", async ({ source, streaming, toolInput }) => {
      const adapter = getAdapterForConfig(source);
      vi.stubGlobal("fetch", vi.fn(async () => streaming
        ? sseResponse(streamEvents(adapter.transport, { tool: true, toolInput }), adapter.transport === "openai")
        : jsonResponse(responseBody(adapter.transport, { tool: true, toolInput }))));
      const run = streaming ? streamChatWithSdk : generateChatWithAiSdk;
      await expect(run({ adapter, config: source, request: { model: source.model,
        messages: [{ role: "user", content: "天气" }], tools: [weatherTool] }, timeoutMs: 2000 })).rejects.toThrow();
    });

  it.each(["ECONNRESET", "ENOTFOUND", "ETIMEDOUT"])("SDK 包装的 %s 保留底层错误分类", async code => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("network failure"), { code }) });
    }));
    const source = configs[0];
    await expect(generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source,
      request: { model: source.model, messages: [{ role: "user", content: "你好" }] }, timeoutMs: 2000 })).rejects.toMatchObject({
      modelFailure: { category: code === "ETIMEDOUT" ? "TIMEOUT" : "NETWORK", vendorCode: code },
    });
  });

  it("未知旧数据恢复可见正文和工具，非法工具参数明确失败", () => {
    const origin = modelMessageOrigin(getAdapterForConfig(config), config);
    const history: ChatMessage[] = [{ role: "assistant", rawAssistant: [
      { type: "message", content: [{ type: "output_text", text: "旧正文" }] },
      { type: "function_call", call_id: "call_old", name: "weather", arguments: '{"city":"北京"}' },
    ] }, { role: "tool", toolCallId: "call_old", content: "晴" }];
    expect(JSON.stringify(projectModelHistory(history, origin))).toContain("旧正文");
    expect(() => projectModelHistory([{ role: "assistant", toolCalls: [{ id: "a", name: "weather", arguments: "{" }] }], origin)).toThrow("历史工具参数无效");
  });
  it("Responses 旧原始消息切到 Anthropic 时只发送通用内容", async () => {
    let body: any;
    vi.stubGlobal("fetch", vi.fn(async (_input, init) => {
      body = JSON.parse(init.body);
      return anthropicStream();
    }));
    const messages: ChatMessage[] = [
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好", thinking: "旧推理", rawAssistant: [
        { type: "reasoning", id: "rs_old", encrypted_content: "private" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "你好" }] },
      ] },
      { role: "user", content: "继续" },
    ];
    const response = await streamChatWithSdk({ adapter: getAdapterForConfig(config), config,
      request: { model: config.model, messages }, timeoutMs: 2000 });
    expect(response.text).toBe("继续");
    expect(body.messages[1].content).toEqual([{ type: "text", text: "你好" }]);
    expect(JSON.stringify(messages)).toContain("private");
  });

  it("新回复保存带版本和来源的重放数据", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => anthropicStream()));
    const response = await streamChatWithSdk({ adapter: getAdapterForConfig(config), config,
      request: { model: config.model, messages: [{ role: "user", content: "继续" }] }, timeoutMs: 2000 });
    expect(response.assistantMessage).toMatchObject({
      providerReplay: { version: 1, origin: { transport: "anthropic", model: "claude-test" }, content: [{ type: "text", text: "继续" }] },
    });
    expect(response.assistantMessage.rawAssistant).toBeUndefined();
    expect(JSON.stringify(response.assistantMessage)).not.toContain("test-key");
  });

  it("非流式纯图片响应返回图片且不把原生调用交给本地调度器", async () => {
    const source = configs[1];
    const base64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString("base64");
    const body = { id: "resp_image", model: source.model, created_at: 1, status: "completed",
      output: [{ id: "image_call_1", type: "image_generation_call", result: base64 }],
      usage: { input_tokens: 3, output_tokens: 2 } };
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));

    const response = await generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source, timeoutMs: 2000,
      request: { model: source.model, messages: [{ role: "user", content: "画一朵花" }],
        imageGeneration: { enabled: true, model: "gpt-image-2.5-flare" } } });

    expect(response.text).toBe("");
    expect(response.generatedImages).toEqual([{ id: "image_call_1", toolCallId: "image_call_1", base64, mime: "image/png" }]);
    expect(response.toolCalls).toEqual([]);
    expect(JSON.stringify(response.assistantMessage.providerReplay)).not.toContain(base64);
    expect(JSON.stringify(response.assistantMessage.providerReplay)).not.toContain("image_generation");
    expect(JSON.stringify(response.raw)).not.toContain(base64);
  });

  it("流式和非流式 Responses 输出得到相同的多图片列表", async () => {
    const source = configs[1];
    const base64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]).toString("base64");
    const output = ["image_call_1", "image_call_2"].map(id => ({ id, type: "image_generation_call", result: base64 }));
    const body = { id: "resp_image", model: source.model, created_at: 1, status: "completed", output,
      usage: { input_tokens: 3, output_tokens: 2 } };
    const events = [
      { type: "response.created", response: { id: body.id, model: body.model, created_at: 1, status: "in_progress" } },
      ...output.flatMap((item, output_index) => [
        { type: "response.output_item.added", output_index, item: { id: item.id, type: item.type } },
        { type: "response.output_item.done", output_index, item },
      ]),
      { type: "response.completed", response: body },
    ];
    const request = { model: source.model, messages: [{ role: "user" as const, content: "画两朵花" }],
      imageGeneration: { enabled: true, model: "gpt-image-2.5-flare" } };
    const onDelta = vi.fn();

    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    const generated = await generateChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source, timeoutMs: 2000, request });
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(events)));
    const streamed = await streamChatWithAiSdk({ adapter: getAdapterForConfig(source), config: source, timeoutMs: 2000, request, onDelta });

    expect(streamed.generatedImages).toEqual(generated.generatedImages);
    expect(streamed.toolCalls).toEqual([]);
    expect(onDelta.mock.calls.flat().some(value => (value as any)?.name === "image_generation")).toBe(false);
  });

  it("生成图历史提供可供文件工具重新发送的路径，不重放图片编码数据", () => {
    const source = configs[1];
    const origin = modelMessageOrigin(getAdapterForConfig(source), source);
    const projected = projectModelHistory([{ role: "assistant", content: "好了", attachments: [{
      id: "generated-1", kind: "image", name: "generated-1.png", filePath: "C:/private/generated-1.png",
      mime: "image/png", source: "model", byteLength: 20, status: "done",
    }] }], origin);

    expect(JSON.stringify(projected)).toContain("已生成图片：generated-1.png");
    expect(JSON.stringify(projected)).toContain("本机文件路径：C:/private/generated-1.png");
    expect(JSON.stringify(projected)).not.toContain("data:image");
  });
});
