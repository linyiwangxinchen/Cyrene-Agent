import { createServer, type IncomingHttpHeaders } from "node:http";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CODEX_DESKTOP_VERSION, DEFAULT_RESPONSES_CLIENT_VERSION } from "../../../shared/responses-client";
import { buildResponsesClientHeaders } from "./responses-client-headers";
import { ResponsesAdapter } from "./responses-adapter";
import { getCapabilityOrOpenAI } from "./capabilities";
import { streamChatWithAiSdk } from "./model-runtime";
import { sseResponse, streamEvents } from "./sdk-stream/model-fixtures";
import type { VendorConfig } from "./types";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const adapter = () => new ResponsesAdapter("chatgpt", getCapabilityOrOpenAI("ChatGPT（OpenAI）"));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Responses 客户端请求标识", () => {
  it("普通端点与显式关闭模式不添加身份或指纹字段", () => {
    expect(buildResponsesClientHeaders({ baseUrl: "https://api.openai.com/v1" })).toEqual({});
    expect(buildResponsesClientHeaders({ baseUrl: "https://another-relay.example/v1", responsesClient: { mode: "auto" } })).toEqual({});
    expect(buildResponsesClientHeaders({ baseUrl: "https://goupiti.chendahuang.top/v1", responsesClient: { mode: "standard", version: "0.178.0" } })).toEqual({});
  });

  it("默认兼容的 UA、Originator 与版本一致，重试与辅助请求使用稳定窗口 ID", () => {
    const first = buildResponsesClientHeaders({ baseUrl: "https://goupiti.chendahuang.top/v1" });
    const helper = buildResponsesClientHeaders({ baseUrl: "https://goupiti.chendahuang.top/v1/responses", responsesClient: { mode: "auto" } });
    const alternate = buildResponsesClientHeaders({ baseUrl: "https://another-relay.example/v1", responsesClient: { mode: "codex" } });
    expect(first.Originator).toBe("Codex Desktop");
    expect(first.version).toBe(DEFAULT_RESPONSES_CLIENT_VERSION);
    expect(first["User-Agent"]).toMatch(/^Codex Desktop\/\d+\.\d+\.\d+ \(.+; [\w-]+\) unknown \(Codex Desktop; \d+\.\d+\.\d+\)$/);
    expect(first["User-Agent"]).toContain(`Codex Desktop/${first.version} (`);
    expect(first["User-Agent"]).toContain(`unknown (Codex Desktop; ${DEFAULT_CODEX_DESKTOP_VERSION})`);
    expect(first["User-Agent"]).not.toMatch(/Cyrene|Windows_NT|; x64\)/);
    expect(first["x-codex-window-id"]).toMatch(uuid);
    expect(helper).toEqual(first);
    expect(alternate).toEqual(first);
    expect(Object.values(first).every(value => !/[\r\n]/.test(value))).toBe(true);
  });

  it.each(["0.178.0", "0.179.0-alpha.5.1"])("显式版本 %s 同时应用于 UA 和 version 头", version => {
    const headers = buildResponsesClientHeaders({ baseUrl: "https://another-relay.example/v1", responsesClient: { mode: "codex", version } });
    expect(headers.version).toBe(version);
    expect(headers["User-Agent"]).toContain(`Codex Desktop/${version} (`);
  });

  it.each(["0.177.1\r\nX-Test: injected", "not-version", "0.1", "0.177.1-" + "x".repeat(64)])(
    "非法版本 %j 回退内置版本，不进入请求头", version => {
      const headers = buildResponsesClientHeaders({ baseUrl: "https://goupiti.chendahuang.top/v1", responsesClient: { mode: "codex", version } });
      expect(headers.version).toBe(DEFAULT_RESPONSES_CLIENT_VERSION);
      expect(Object.values(headers).every(value => !/[\r\n]/.test(value))).toBe(true);
      expect(JSON.stringify(headers)).not.toContain("injected");
    },
  );

  it("连接测试和实际 SDK 调用使用相同客户端头，同时保留认证与无状态流式参数", async () => {
    const calls: Array<{ headers: Headers; body: Record<string, unknown>; url: string }> = [];
    const config: VendorConfig = { provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", apiKey: "private-fixture-key",
      baseUrl: "https://goupiti.chendahuang.top/v1", explicitTransport: "responses",
      responsesClient: { mode: "codex", version: "0.178.0" }, testTimeoutMs: 1500 };
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(url, init);
      calls.push({ url: request.url, headers: request.headers, body: JSON.parse(await request.text()) });
      return sseResponse(streamEvents("responses", { text: "ok" }));
    }));
    expect(await adapter().testConnection(config)).toMatchObject({ ok: true, sample: "ok" });
    expect(await streamChatWithAiSdk({ adapter: adapter(), config, timeoutMs: 1500,
      request: { model: config.model, messages: [{ role: "user", content: "runtime text" }] } })).toMatchObject({ text: "ok" });
    expect(calls).toHaveLength(2);
    const expected = buildResponsesClientHeaders(config);
    for (const call of calls) {
      expect(call.url).toBe("https://goupiti.chendahuang.top/v1/responses");
      expect(call.headers.get("authorization")).toBe("Bearer private-fixture-key");
      expect(call.headers.get("content-type")).toBe("application/json");
      expect(call.body).toMatchObject({ model: config.model, stream: true, store: false });
      for (const [name, value] of Object.entries(expected)) expect(call.headers.get(name)).toBe(value);
    }
  });

  it("桌面端使用原生系统和架构名称", () => {
    const headers = buildResponsesClientHeaders({ baseUrl: "https://relay.example/v1",
      responsesClient: { mode: "codex", version: "0.179.0-alpha.5.1" } });
    const agent = headers["User-Agent"];
    expect(agent).toContain(`; ${os.machine()}) unknown (Codex Desktop; ${DEFAULT_CODEX_DESKTOP_VERSION})`);
    if (process.platform === "win32") {
      expect(agent).toBe(`Codex Desktop/0.179.0-alpha.5.1 (Windows ${os.release()}; ${os.machine()}) unknown (Codex Desktop; ${DEFAULT_CODEX_DESKTOP_VERSION})`);
    }
  });

  it("真实 HTTP 边界只收到一个桌面 UA，首个请求已包含两条稳定版渠道的更新", async () => {
    const sent: IncomingHttpHeaders[] = [];
    const reply = await sseResponse(streamEvents("responses", { text: "ok" })).text();
    const server = createServer((req, res) => {
      req.resume();
      sent.push(req.headers);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(reply);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const baseUrl = `http://127.0.0.1:${port}/v1`;
      const config: VendorConfig = { provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", apiKey: "local-test",
        baseUrl, explicitTransport: "responses", responsesClient: { mode: "codex" }, testTimeoutMs: 3000 };
      const metadata: Request[] = [];
      const send = globalThis.fetch;
      vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(url, init);
        if (req.url === baseUrl + "/responses") return send(req);
        metadata.push(req);
        if (req.url === "https://registry.npmjs.org/@openai%2fcodex/latest") {
          return Response.json({ name: "@openai/codex", version: "1.9.12" });
        }
        if (req.url === "https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json") {
          return Response.json({ schemaVersion: 1, packageIdentity: "OpenAI.Codex", storeProductId: "9PLM9XGG6VKS",
            releaseVersion: "27.104.12345", buildVersion: "27.104.321.0" });
        }
        throw new Error("Unexpected URL");
      });
      expect(await adapter().testConnection(config)).toMatchObject({ ok: true, sample: "ok" });
      expect(await streamChatWithAiSdk({ adapter: adapter(), config, timeoutMs: 3000,
        request: { model: config.model, messages: [{ role: "user", content: "hello" }] } })).toMatchObject({ text: "ok" });
      expect(await adapter().testConnection({ ...config, responsesClient: { mode: "standard" } })).toMatchObject({ ok: true });
      expect(metadata.map(req => req.url).sort()).toEqual([
        "https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json",
        "https://registry.npmjs.org/@openai%2fcodex/latest",
      ]);
      for (const req of metadata) {
        expect(Object.fromEntries(req.headers)).toEqual({ accept: "application/json" });
        expect(req.credentials).toBe("omit");
        expect(req.redirect).toBe("error");
        expect(req.body).toBeNull();
      }
      expect(sent).toHaveLength(3);
      for (const headers of sent.slice(0, 2)) {
        expect(headers).toMatchObject({ originator: "Codex Desktop", version: "1.9.12", authorization: "Bearer local-test",
          "user-agent": expect.stringMatching(/^Codex Desktop\/1\.9\.12 \(.+; [\w-]+\) unknown \(Codex Desktop; 27\.104\.12345\)$/) });
      }
      expect(sent[2].originator).toBeUndefined();
      expect(sent[2].version).toBeUndefined();
      expect(sent[2]["user-agent"]).not.toContain("Codex Desktop");
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
