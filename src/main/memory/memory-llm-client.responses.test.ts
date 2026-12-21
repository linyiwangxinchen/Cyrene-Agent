import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { invokeMemoryLlm, invokeMemoryStructuredOutput } from "./memory-llm-client";
import { formatMemoryLlmError } from "./memory-llm-errors";
import { parseMemoryJudgeResult, validateMemoryJudgeBusiness, parseWikiExtractionResult, validateWikiExtractionBusiness, WIKI_MEMORY_JSON_SCHEMA } from "./memory-schemas";
import { recordRequest, recordUsage } from "../token-usage-store";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "../orchestrator/vendors/sdk-stream/model-fixtures";

vi.mock("../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("./memory-llm-shared", () => ({ loadMemoryModelConfig: vi.fn(), stripThinkBlocks: (text: string) => text }));
vi.mock("../runtime-policy", () => ({ resolveTimeoutPolicy: () => ({ totalMs: 2_000 }), resolveMaxOutputTokens: () => 500 }));
vi.mock("../timeout-manager", () => ({ getTimeoutSettings: () => ({}) }));

const config = { source: "inherited-main" as const, provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol",
  baseUrl: "https://relay.test/v1", apiKey: "fixture-secret", explicitTransport: "responses" as const };
const options = { operation: "wiki" as const, systemPrompt: "只保存有依据的知识。", userPrompt: "用户确认 /storage。",
  maxOutputTokens: 5000, parseSchema: parseWikiExtractionResult, validateBusiness: validateWikiExtractionBusiness, config };

describe("Memory Responses 的实际 SDK 兼容", () => {
  it.each(["codex", "standard"] as const)("记忆请求保留档案的 %s 客户端配置", async mode => {
    let sent = new Headers();
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent = new Headers(init.headers);
      return sseResponse(streamEvents("responses", { text: '{"candidates":[]}' }));
    }));
    await expect(invokeMemoryStructuredOutput({ ...options, config: { ...config,
      baseUrl: mode === "codex" ? "https://relay.test/v1" : "https://goupiti.chendahuang.top/v1",
      responsesClient: { mode, version: "0.178.0" },
    } })).resolves.toEqual({ candidates: [] });
    expect(sent.get("originator")).toBe(mode === "codex" ? "Codex Desktop" : null);
    if (mode === "codex") expect(sent.get("user-agent")).toMatch(/^Codex Desktop\/0\.178\.0 \(/);
    expect(sent.get("version")).toBe(mode === "codex" ? "0.178.0" : null);
    expect(sent.get("authorization")).toBe("Bearer fixture-secret");
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("仅流式中转可以完成 Wiki 提取，并且保留预算、原始提示和一次用量", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      sent.push(body);
      if (body.stream !== true) return new Response('{"error":{"message":"stream must be true"}}', { status: 400 });
      return sseResponse(streamEvents("responses", { text: '{"candidates":[]}', reasoning: true }));
    }));
    await expect(invokeMemoryStructuredOutput(options)).resolves.toEqual({ candidates: [] });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ stream: true, store: false, max_output_tokens: 5000 });
    expect(JSON.stringify(sent[0]!.input)).toContain("/storage");
    expect(JSON.stringify(sent[0])).toContain(options.systemPrompt);
    expect(recordRequest).toHaveBeenCalledExactlyOnceWith("gpt-6.1-sol");
    expect(recordUsage).toHaveBeenCalledExactlyOnceWith(3, 2, 1, 1, "gpt-6.1-sol", undefined);
  });

  it("仅流式中转的无效 JSON 仍进入现有 repair，而不是绕过 schema 校验", async () => {
    const sent: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent.push(JSON.parse(init.body as string));
      return sseResponse(streamEvents("responses", { text: sent.length === 1 ? "not JSON" : '{"candidates":[]}' }));
    }));
    await expect(invokeMemoryStructuredOutput(options)).resolves.toEqual({ candidates: [] });
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1]!.input)).toContain("NO_JSON_OBJECT");
    expect(sent.every(body => body.stream === true)).toBe(true);
  });

  it("官方端点尊重显式 Responses profile，不借用 Chat Completions 的 JSON schema 规则", async () => {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent = JSON.parse(init.body as string);
      return sseResponse(streamEvents("responses", { text: '{"candidates":[]}' }));
    }));
    await expect(invokeMemoryStructuredOutput({ ...options, config: { ...config, baseUrl: "https://api.openai.com/v1" } }))
      .resolves.toEqual({ candidates: [] });
    expect(sent).not.toHaveProperty("text.format");
    expect(sent.stream).toBe(true);
  });

  it("显式 Chat Completions 请求流式 JSON schema 并兼容直接返回 JSON 的网关", async () => {
    let sent: Record<string, unknown> = {};
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      sent = JSON.parse(init.body as string);
      return jsonResponse(responseBody("openai", { text: '{"candidates":[]}' }));
    }));
    await expect(invokeMemoryStructuredOutput({ ...options, config: { ...config, model: "gpt-5-sol",
      baseUrl: "https://api.openai.com/v1", explicitTransport: "openai" } })).resolves.toEqual({ candidates: [] });
    expect(sent).not.toHaveProperty("max_tokens");
    expect(sent.stream).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(sent).toMatchObject({ max_completion_tokens: 5000,
      response_format: { type: "json_schema", json_schema: { name: "memory_wiki", strict: true, schema: WIKI_MEMORY_JSON_SCHEMA } } });
  });

  it("缺少终态的流不会成为可保存记忆或计入成功用量", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(streamEvents("responses", { text: '{"candidates":[]}' })
      .filter(event => event.type !== "response.completed"))));
    await expect(invokeMemoryStructuredOutput(options)).rejects.toMatchObject({ failureCode: "MODEL_RESPONSE_PARSE_FAILED",
      diagnostics: { runtimeCode: "E_MODEL_RESPONSE_PARSE_FAILED" } });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recordRequest).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it.each(["openai", "anthropic", "responses"] as const)("%s 认证失败保留 HTTP 诊断且不重复请求或把私密正文写入日志", async transport => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: {
      message: "fixture-secret private-prompt", code: "invalid_api_key", type: "authentication_error",
    } }), { status: 401, headers: { "content-type": "application/json" } })));
    const error = await invokeMemoryStructuredOutput({ ...options, config: { ...config, explicitTransport: transport } }).catch(error => error);
    expect(error).toMatchObject({ failureCode: "MODEL_HTTP_ERROR", diagnostics: { category: "AUTH", httpStatus: 401 } });
    expect(formatMemoryLlmError(error)).toContain("HTTP 401");
    expect(formatMemoryLlmError(error)).not.toContain("fixture-secret");
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("private-prompt");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recordRequest).not.toHaveBeenCalled();
  });

  it.each(["openai", "anthropic", "responses"] as const)("%s 已接受请求但返回损坏协议时不协商或重发", async transport => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("invalid wire response", {
      headers: { "content-type": transport === "responses" ? "text/event-stream" : "application/json" },
    })));
    await expect(invokeMemoryStructuredOutput({ ...options, config: { ...config, explicitTransport: transport } }))
      .rejects.toMatchObject({ failureCode: "MODEL_RESPONSE_PARSE_FAILED" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recordRequest).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it.each(["openai", "anthropic"] as const)("%s 旧文本入口不会保存达到输出上限的半份结果", async transport => {
    const body = responseBody(transport, { text: "partial" });
    if (transport === "openai") (body.choices as Array<Record<string, unknown>>)[0]!.finish_reason = "length";
    else body.stop_reason = "max_tokens";
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(body)));
    await expect(invokeMemoryLlm({ operation: "compress", config: { ...config, explicitTransport: transport },
      messages: [{ role: "user", content: "test" }], maxOutputTokens: 500,
    })).rejects.toMatchObject({ failureCode: "TRUNCATED_OUTPUT" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(recordRequest).not.toHaveBeenCalled();
  });

  it("提前取消不会发送网络请求", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const controller = new AbortController();
    controller.abort();
    await expect(invokeMemoryStructuredOutput({ ...options, signal: controller.signal })).rejects.toMatchObject({ failureCode: "CANCELLED" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("旧 Memory 文本入口同样聚合 Responses 流并拒绝半份结果", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(streamEvents("responses", { text: "legacy complete" }))));
    await expect(invokeMemoryLlm({ operation: "compress", config, messages: [{ role: "user", content: "test" }], maxOutputTokens: 500 }))
      .resolves.toMatchObject({ text: "legacy complete" });
    expect(recordRequest).toHaveBeenCalledTimes(1);
    vi.mocked(fetch).mockImplementation(async () => sseResponse([
      ...streamEvents("responses", { text: "partial" }).filter(event => event.type !== "response.completed"),
      { type: "response.incomplete", response: { ...responseBody("responses", { text: "partial" }), status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" } } },
    ]));
    // legacy 没有结构化 repair，也不能把截断正文交给记忆写入方。
    await expect(invokeMemoryLlm({ operation: "compress", config, messages: [{ role: "user", content: "test" }], maxOutputTokens: 500 }))
      .rejects.toMatchObject({ failureCode: "TRUNCATED_OUTPUT" });
    expect(recordRequest).toHaveBeenCalledTimes(1);
  });
});

describe("Memory Judge 的真实 HTTP 协议协商", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it.each([
    { transport: "openai" as const, streaming: true },
    { transport: "anthropic" as const, streaming: true },
    { transport: "responses" as const, streaming: false },
  ])("$transport 可以通过仅接受 stream=$streaming 的端点完成 judge 和 repair", async ({ transport, streaming }) => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    const sent: Array<Record<string, unknown>> = [];
    let generations = 0;
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
      sent.push(body);
      if ((body.stream === true) !== streaming) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: `stream must be ${streaming}` } }));
        return;
      }
      const text = ++generations === 1 ? "not JSON" : '{"candidates":[],"entities":[]}';
      const reply = streaming ? sseResponse(streamEvents(transport, { text })) : jsonResponse(responseBody(transport, { text }));
      response.writeHead(200, { "content-type": reply.headers.get("content-type")! });
      response.end(await reply.text());
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address() as { port: number };
      await expect(invokeMemoryStructuredOutput({ ...options, operation: "judge",
        config: { ...config, model: "fixture-model", explicitTransport: transport, baseUrl: `http://127.0.0.1:${address.port}/v1` },
        parseSchema: parseMemoryJudgeResult, validateBusiness: validateMemoryJudgeBusiness,
      })).resolves.toEqual({ candidates: [], entities: [] });
      expect(sent.map(body => body.stream === true)).toEqual(streaming ? [true, true] : [true, false, false]);
      expect(JSON.stringify(sent.at(-1))).toContain("NO_JSON_OBJECT");
      expect(generations).toBe(2);
      expect(recordRequest).toHaveBeenCalledTimes(2);
      expect(recordUsage).toHaveBeenCalledTimes(2);
      await expect(invokeMemoryLlm({ operation: "compress", messages: [{ role: "user", content: "test" }], maxOutputTokens: 500,
        config: { ...config, model: "fixture-model", explicitTransport: transport, baseUrl: `http://127.0.0.1:${address.port}/v1` },
      })).resolves.toMatchObject({ text: '{"candidates":[],"entities":[]}' });
      expect(sent.map(body => body.stream === true)).toEqual(streaming ? [true, true, true] : [true, false, false, true, false]);
      expect(generations).toBe(3);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
