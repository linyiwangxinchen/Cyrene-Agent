import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "./model-runtime";
import { isExplicitStreamRequired, isExplicitStreamUnsupported } from "./stream-support";
import { AgentRuntimeError } from "../agent-runtime-error";
import { ResponsesAdapter } from "./responses-adapter";
import { getAdapterForConfig } from "./index";
import { getCapabilityOrOpenAI } from "./capabilities";
import { responseBody, streamEvents } from "./sdk-stream/model-fixtures";
import type { VendorConfig } from "./types";

const servers: Server[] = [];
const apiKey = "sk-connection-private-fixture";
const adapter = () => new ResponsesAdapter("chatgpt", getCapabilityOrOpenAI("ChatGPT（OpenAI）"));

async function endpoint(handler: (request: IncomingMessage, response: ServerResponse, body: Record<string, unknown>) => void) {
  const requests: Array<{ url: string; authorization?: string; body: Record<string, unknown> }> = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    requests.push({ url: request.url!, authorization: request.headers.authorization, body });
    handler(request, response, body);
  });
  servers.push(server);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP fixture");
  const config: VendorConfig = { provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", apiKey,
    baseUrl: `http://127.0.0.1:${address.port}/v1`, explicitTransport: "responses", testTimeoutMs: 1500 };
  return { requests, config };
}

function writeSse(response: ServerResponse, events: Array<Record<string, unknown>>) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  for (const event of events) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  response.end();
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  })));
});

describe("Responses 连接测试使用真实流式调用链路", () => {
  it("仅支持 stream:true 的端点完成测试，保留认证、路径和 store:false", async () => {
    const fixture = await endpoint((_request, response, body) => {
      if (body.stream !== true) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "stream must be true" } }));
        return;
      }
      writeSse(response, streamEvents("responses", { text: " ok " }));
    });
    expect(await adapter().testConnection(fixture.config)).toMatchObject({ ok: true, sample: "ok" });
    expect(fixture.requests).toHaveLength(1);
    expect(fixture.requests[0]).toMatchObject({ url: "/v1/responses", authorization: `Bearer ${apiKey}`,
      body: { stream: true, store: false, model: fixture.config.model } });
  });

  it.each(["missing-terminal", "missing-output", "malformed-frame", "json-instead-of-stream", "empty-text", "incomplete"])(
    "HTTP 200 的 %s 不能被误判为连接成功", async mode => {
      const fixture = await endpoint((_request, response) => {
        const events = streamEvents("responses", { text: mode === "empty-text" ? "  " : "ok" });
        if (mode === "missing-terminal") events.pop();
        if (mode === "missing-output") {
          events[events.length - 1] = { type: "response.completed", response: { id: "resp_test", status: "completed" } };
        }
        if (mode === "incomplete") {
          events[events.length - 1] = { type: "response.incomplete", response: { ...responseBody("responses", { text: "ok" }),
            status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } };
        }
        if (mode === "malformed-frame") {
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.end('event: response.completed\ndata: {"type":"response.completed",broken}\n\n');
        } else if (mode === "json-instead-of-stream") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end("{}");
        } else writeSse(response, events);
      });
      const result = await adapter().testConnection(fixture.config);
      expect(result.ok).toBe(false);
      expect(result.error).toBeTruthy();
      expect(result.sample).toBeUndefined();
      expect(fixture.requests).toHaveLength(1);
    },
  );

  it.each(["openai", "anthropic"] as const)("非流式 %s 连接测试也显示错误原文，200 错误体不会当作成功", async transport => {
    const fixture = await endpoint((_request, response) => {
      response.writeHead(fixture.requests.length === 1 ? 429 : 200, { "content-type": "application/json" });
      response.end(JSON.stringify({ type: "error", error: { message: "请等 60 秒。", type: "rate_limit_error" }, apiKey }));
    });
    const config = { ...fixture.config, provider: "custom", model: "compatible-model", explicitTransport: transport };
    const test = getAdapterForConfig(config);
    for (const status of [429, 200]) {
      const result = await test.testConnection(config);
      expect(result.ok).toBe(false);
      expect(result.error).toBe(`HTTP ${status}\n请等 60 秒。`);
      expect(JSON.stringify(result)).not.toContain(apiKey);
    }
  });

  it.each(["json", "mixed", "text", "sse", "ok-json", "ok-frame"])("连接测试和回复保留服务商 %s 错误原文，不把原文带入异常日志", async kind => {
    const original = "当前账户无权限。\nAvailable after 09:00 UTC <check>";
    const body = { error: { type: "forbidden_error", message: original }, request: { apiKey, prompt: "never leak" } };
    const event = { type: "response.failed", response: { id: "resp_1", status: "failed", ...body } };
    const frame = "event: response.failed\ndata: " + JSON.stringify(event) + "\n\n";
    const status = kind.startsWith("ok-") ? 200 : 403;
    const fixture = await endpoint((_request, response) => {
      response.writeHead(status, { "content-type": kind === "text" ? "text/plain"
        : kind === "sse" || kind === "ok-frame" ? "text/event-stream" : "application/json" });
      response.end(kind === "text" ? original : kind === "sse" || kind === "ok-frame" ? frame
        : JSON.stringify(body) + (kind === "mixed" ? frame : ""));
    });
    const result = await adapter().testConnection(fixture.config);
    expect(result.ok).toBe(false);
    expect(result.error).toContain(original);
    if (status === 403) expect(result.error).toContain("HTTP 403");
    expect(JSON.stringify(result)).not.toMatch(/never leak|sk-connection-private-fixture/);
    const error = await streamChatWithAiSdk({ config: fixture.config, adapter: adapter(), timeoutMs: 2000,
      request: { model: fixture.config.model, messages: [{ role: "user", content: "test" }] },
    }).catch(e => e);
    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect(error.displayFailure).toMatchObject({ providerMessage: original, status });
    expect(JSON.stringify(error)).not.toContain("09:00 UTC");
    // console.error uses util.inspect and includes a non-enumerable Error.cause by default.
    expect(inspect(error, { depth: null, customInspect: false })).not.toMatch(
      /09:00 UTC|never leak|sk-connection-private-fixture|requestBodyValues|responseBody|responseHeaders/,
    );
    expect(error.cause).toBeUndefined();
    expect(fixture.requests).toHaveLength(2);
  });

  it.each([
    [true, 400, "stream unsupported", true],
    [false, 422, "stream must be true", true],
    [true, 403, "stream unsupported", false],
    [false, 503, "stream must be true", false],
  ] as const)("流式协商只保留明确的拒绝信号，流模式 %s，HTTP %s", async (streaming, status, original, rejected) => {
    const fixture = await endpoint((_request, response) => {
      response.writeHead(status, { "content-type": "application/json", "retry-after": "31", "x-request-id": "fixture-req" });
      response.end(JSON.stringify({ error: { message: original }, request: { apiKey, input: "private echo" } }));
    });
    const call = streaming ? streamChatWithAiSdk : generateChatWithAiSdk;
    const error = await call({ config: fixture.config, adapter: adapter(), timeoutMs: 2000,
      request: { model: fixture.config.model, messages: [{ role: "user", content: "private input" }] },
    }).catch(e => e);
    expect(error).toBeInstanceOf(AgentRuntimeError);
    expect(error.displayFailure).toMatchObject({ providerMessage: original, status, requestId: "fixture-req" });
    expect(error.retryAfterMs).toBe(31_000);
    expect(isExplicitStreamUnsupported(error, { requireHttpStatus: true })).toBe(streaming && rejected);
    expect(isExplicitStreamRequired(error)).toBe(!streaming && rejected);
    expect(inspect(error, { depth: null })).not.toMatch(/private input|private echo|sk-connection-private-fixture|requestBodyValues|responseBody/);
    expect(fixture.requests).toHaveLength(1);
  });

  it.each([false, true])("HTTP 403（混合 SSE=%s）不泄露包含密钥的服务端回显内容", async mixed => {
    const fixture = await endpoint((_request, response) => {
      response.writeHead(403, { "content-type": "application/json" });
      const secret = JSON.stringify({ error: { type: "forbidden_error", message: `private prompt echo ${apiKey}` } });
      response.end(secret + (mixed ? '\nevent: response.failed\ndata: {"type":"response.failed"}\n\n' : ""));
    });
    const result = await adapter().testConnection(fixture.config);
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("HTTP 403") });
    expect(result.error).toContain("客户端限制");
    expect(JSON.stringify(result)).not.toMatch(/private prompt echo|sk-connection-private-fixture/);
    expect(fixture.requests).toHaveLength(1);
  });

  it("到期会中止仍保持连接的流，返回超时并释放 HTTP 请求", async () => {
    let disconnected = false;
    const fixture = await endpoint((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.flushHeaders();
      response.write(": still processing\n\n");
      response.on("close", () => { disconnected = true; });
    });
    const result = await adapter().testConnection({ ...fixture.config, testTimeoutMs: 60 });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("超时") });
    await expect.poll(() => disconnected).toBe(true);
    expect(fixture.requests).toHaveLength(1);
  });
});
