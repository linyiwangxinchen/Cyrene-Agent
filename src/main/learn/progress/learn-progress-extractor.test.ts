import { createServer } from "node:http";
import { once } from "node:events";
import { responseBody } from "../../orchestrator/vendors/sdk-stream/model-fixtures";
import { expect, it, vi } from "vitest";
import { getAdapterForConfig } from "../../orchestrator/vendors";
import { extractProgress } from "./learn-progress-extractor";

it("学习进度提取按所选窗口校验完整教学输入，保留短提取请求", async () => {
  const bodies: Array<{ max_tokens?: number; stream: boolean }> = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    bodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(responseBody("openai", { text: '{"hasMeaningfulChange":true,"topic":"光谱"}' })));
  });
  server.listen(0, "127.0.0.1");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("缺少本地端口");
    const cfg = { provider: "custom", baseUrl: `http://127.0.0.1:${addr.port}/v1`, apiKey: "fixture", model: "fixture", contextWindowTokens: 4096 };
    const deps = { cfg, adapter: getAdapterForConfig(cfg), systemPrompt: "教师", userMessage: "光谱是什么？", assistantMessage: "回答" };
    await expect(extractProgress({ ...deps, assistantMessage: "🔭".repeat(1800) })).resolves.toBeNull();
    expect(bodies).toHaveLength(0);
    await expect(extractProgress(deps)).resolves.toMatchObject({ hasMeaningfulChange: true, topic: "光谱" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.stream).toBe(true);
    expect(bodies[0]!.max_tokens ?? 4096).toBeLessThanOrEqual(4096);
  } finally {
    warn.mockRestore();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
