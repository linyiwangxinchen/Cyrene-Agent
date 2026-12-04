import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pluginGenerateText, type EnqueuePluginLlmTask } from "./plugin-llm";
import { createLlmClient } from "./services/llm/llm-client";
import type { ModelSettings } from "./settings/model-settings";
import type { Transport } from "./orchestrator/vendors/types";
import { responseBody, streamEvents } from "./orchestrator/vendors/sdk-stream/model-fixtures";

vi.mock("./token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("./chat-api-utils", () => ({ appendApiLog: vi.fn() }));
vi.mock("./timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 765_432 }) }));
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.restoreAllMocks(); });
const enqueue: EnqueuePluginLlmTask = async (_label, task) => task();

async function fixture(transport: Transport, kind: "success" | "limit" | "rate" | "rate-once" | "broken" = "success", retryAfterSec = 70) {
  const requests: Array<Record<string, any>> = [];
  const server = createServer(async (req, res) => {
    let input = "";
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    requests.push(body);
    if (kind === "rate" || kind === "rate-once" && requests.length === 1) {
      res.writeHead(429, { "content-type": "application/json", "retry-after": String(retryAfterSec) });
      res.end(JSON.stringify({ error: { type: "rate_limit_error", message: "too many requests" } }));
      return;
    }
    if (transport === "responses") {
      if (!body.stream) { res.writeHead(400); res.end("stream required"); return; }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const events = streamEvents(transport, { text: '{"summary":"已读完","evidence":["原句"],"expressions":[]}' });
      if (kind === "broken") events.pop();
      for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
      return;
    }
    const result = responseBody(transport, { text: kind === "limit" ? "" : '{"summary":"已读完","evidence":["原句"],"expressions":[]}' }) as any;
    if (kind === "limit") result.choices[0].finish_reason = "length";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(result));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const port = (server.address() as { port: number }).port;
  const settings = { provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", apiKey: "test-key", chatRequestTimeoutSec: 120,
    baseUrl: `http://127.0.0.1:${port}/v1`, explicitTransport: transport, contextWindowTokens: 32_000,
    reasoning: { mode: "on", effort: "high" }, modelRequestMaxRetries: 0 } as ModelSettings;
  return { settings, requests };
}

describe("插件文本服务的本地 HTTP 验证", () => {
  it.each(["openai", "responses", "anthropic"] as const)("%s 通过真实 SDK 完整交付 JSON，兼容中转不强塞原生 JSON 字段", async transport => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture(transport);
    const text = await pluginGenerateText([{ role: "user", content: "依据原句写手记" }], f.settings, createLlmClient(), enqueue,
      { responseFormat: "json", maxTokens: 4096, timeoutMs: 5000 });
    expect(JSON.parse(text)).toMatchObject({ summary: "已读完", evidence: ["原句"] });
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0].response_format).toBeUndefined();
    expect(f.requests[0].text?.format).toBeUndefined();
    expect(f.requests[0].tools).toBeUndefined();
    if (transport === "responses") expect(f.requests[0]).toMatchObject({ stream: true, store: false, max_output_tokens: 4096 });
    expect(JSON.stringify(f.requests[0])).toContain("JSON");
  });

  it("HTTP 200 length 且无正文映射为预算耗尽，不误报 JSON 解析错误", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("openai", "limit");
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], f.settings, createLlmClient(), enqueue,
      { responseFormat: "json", maxTokens: 4096 })).rejects.toMatchObject({ code: "PLUGIN_LLM_TRUNCATED" });
    expect(f.requests).toHaveLength(1);
  });

  it("缺失完成帧不当作可修复的空正文，也不重放相同请求", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("responses", "broken");
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], f.settings, createLlmClient(), enqueue,
      { responseFormat: "json" })).rejects.toMatchObject({ modelFailure: { category: "RESPONSE_FORMAT" } });
    expect(f.requests).toHaveLength(1);
  });

  it("HTTP 429 在用户关闭重试时保留限流类别和 Retry-After", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("responses", "rate");
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], f.settings, createLlmClient(), enqueue,
      { responseFormat: "json" })).rejects.toMatchObject({ modelFailure: { category: "RATE_LIMIT", status: 429 }, retryAfterMs: 70_000 });
    expect(f.requests).toHaveLength(1);
  });

  it("真实 SDK 按主模型重试设置从429恢复，后台队列只执行一次", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("responses", "rate-once", 0);
    const queueOptions: unknown[] = [];
    const queue: EnqueuePluginLlmTask = async (_label, task, options) => { queueOptions.push(options); return task(); };
    const result = await pluginGenerateText([{ role: "user", content: "写手记" }], { ...f.settings, modelRequestMaxRetries: 1 }, createLlmClient(), queue,
      { responseFormat: "json" });
    expect(JSON.parse(result).summary).toBe("已读完");
    expect(f.requests).toHaveLength(2);
    expect(queueOptions).toEqual([{ retryRateLimit: false }]);
  });

  it("真实429严格执行首次加两次，不叠加SDK或队列重试", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("openai", "rate", 0);
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], { ...f.settings, modelRequestMaxRetries: 2 }, createLlmClient(), enqueue))
      .rejects.toMatchObject({ modelFailure: { category: "RATE_LIMIT", status: 429 } });
    expect(f.requests).toHaveLength(3);
  });

  it("真实 Retry-After 超出显式总预算时只发送一次", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const f = await fixture("openai", "rate");
    await expect(pluginGenerateText([{ role: "user", content: "写手记" }], { ...f.settings, modelRequestMaxRetries: 5 }, createLlmClient(), enqueue,
      { timeoutMs: 5000 })).rejects.toMatchObject({ code: "E_MODEL_REQUEST_TIMEOUT" });
    expect(f.requests).toHaveLength(1);
  });
});
