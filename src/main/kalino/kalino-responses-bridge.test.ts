import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type ServerResponse } from "node:http";
import { startKalinoResponsesBridge } from "./kalino-responses-bridge";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
const messages = [{ role: "user", content: "现在呢" }];
const usage = {
  input_tokens: 25,
  output_tokens: 12,
  total_tokens: 37,
  input_tokens_details: { cached_tokens: 4 },
  output_tokens_details: { reasoning_tokens: 5 },
};
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "click", arguments: '{"x":1}' };
const output = [{ type: "message", content: [{ type: "output_text", text: "看到了" }] }, call];
const apiKey = "upstream-private-test";
async function mock(send: (res: ServerResponse) => void, suffix = "/responses/") {
  const received = vi.fn();
  const server = createServer(async (req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) raw += chunk;
    received(req.url, req.headers, JSON.parse(raw));
    send(res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address() as { port: number };
  const bridge = await startKalinoResponsesBridge({
    baseUrl: "http://127.0.0.1:" + port + "/custom/v1" + suffix,
    model: "desktop-vision",
    apiKey,
    explicitTransport: "responses",
    responsesClient: { mode: "codex", version: "0.123.0" },
  });
  cleanup.push(() => bridge.close());
  const url = bridge.baseUrl + "/chat/completions";
  const headers = { Authorization: "Bearer " + bridge.token, "Content-Type": "application/json" };
  const post = (data: unknown) => fetch(url, { method: "POST", headers, body: JSON.stringify(data) });
  return { received, bridge, post, url, headers };
}

describe("桌面操控本机 Responses 转接", () => {
  it("将截图、指令、工具及后续结果送往固定档案，保留调用标识与用量", async () => {
    const { received, post, bridge } = await mock((res) => {
      res.end(
        JSON.stringify({ output: received.mock.calls.length === 1 ? output : output.slice(0, 1), usage }),
      );
    });
    const image = "data:image/png;base64,AAEC";
    const schema = { type: "object", properties: { x: { type: "number" } } };
    const inputs = [
      { role: "system", content: "只看屏幕" },
      { role: "developer", content: [{ type: "text", text: "先确认" }] },
      {
        role: "user",
        content: [
          { type: "text", text: "这里" },
          { type: "image_url", image_url: { url: image, detail: "high" } },
        ],
      },
    ];
    const response = await post({
      model: "ignore-me",
      stream: false,
      messages: inputs,
      previous_response_id: "not-allowed",
      store: true,
      tools: [{ type: "function", function: { name: "click", description: "点击", parameters: schema } }],
      tool_choice: { type: "function", function: { name: "click" } },
      max_completion_tokens: 200,
      max_tokens: 500,
      temperature: 0,
      top_p: 0.9,
      parallel_tool_calls: false,
      reasoning_effort: "low",
    });
    expect(response.status).toBe(200);
    const first = await response.json();
    expect(first).toMatchObject({
      object: "chat.completion",
      model: "desktop-vision",
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "看到了",
            tool_calls: [
              { type: "function", id: "call_1", function: { name: "click", arguments: call.arguments } },
            ],
          },
        },
      ],
      usage: {
        prompt_tokens: 25,
        completion_tokens: 12,
        total_tokens: 37,
        prompt_tokens_details: { cached_tokens: 4 },
        completion_tokens_details: { reasoning_tokens: 5 },
      },
    });
    expect(received.mock.calls[0][0]).toBe("/custom/v1/responses");
    expect(received.mock.calls[0][1]).toMatchObject({
      authorization: "Bearer " + apiKey,
      version: "0.123.0",
    });
    expect(received.mock.calls[0][2]).toEqual({
      model: "desktop-vision",
      store: false,
      stream: false,
      instructions: "只看屏幕\n\n先确认",
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "这里" },
            { type: "input_image", image_url: image, detail: "high" },
          ],
        },
      ],
      tools: [{ type: "function", name: "click", description: "点击", parameters: schema, strict: false }],
      tool_choice: { type: "function", name: "click" },
      max_output_tokens: 200,
      temperature: 0,
      top_p: 0.9,
      parallel_tool_calls: false,
      reasoning: { effort: "low" },
    });
    expect(JSON.stringify(received.mock.calls)).not.toContain(bridge.token);
    const next = await post({
      messages: [
        ...inputs,
        first.choices[0].message,
        { role: "tool", tool_call_id: "call_1", content: "ok" },
      ],
      max_tokens: 99,
      tool_choice: "auto",
    });
    expect((await next.json()).choices[0].finish_reason).toBe("stop");
    expect(received.mock.calls[1][2].input.slice(1)).toEqual([
      { type: "message", role: "assistant", content: "看到了" },
      { type: "function_call", name: "click", arguments: call.arguments, call_id: "call_1" },
      { type: "function_call_output", output: "ok", call_id: "call_1" },
    ]);
    expect(received.mock.calls[1][2]).toMatchObject({ max_output_tokens: 99, tool_choice: "auto" });
  });

  it("实时转发跨帧文本与工具增量，稀疏序号压紧，终态快照不重复追加", async () => {
    let complete!: () => void;
    const { post, received } = await mock((res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const event = (type: string, data: object) =>
        res.write("event: " + type + "\r\ndata: " + JSON.stringify(data) + "\r\n\r\n");
      res.write(": heartbeat\r\n\r\n");
      const frame = Buffer.from('data: {"type":"response.output_text.delta","delta":"看到"}\r\n\r\n');
      res.write(frame.subarray(0, -7));
      res.write(frame.subarray(-7));
      event("response.output_item.added", { output_index: 2, item: { ...call, arguments: "" } });
      event("response.function_call_arguments.delta", { item_id: call.id, delta: '{"x":' });
      complete = () => {
        event("response.output_text.delta", { delta: "了" });
        event("response.function_call_arguments.delta", { output_index: 2, item_id: call.id, delta: "1}" });
        event("response.function_call_arguments.done", { output_index: 2, arguments: call.arguments });
        event("response.output_item.done", { output_index: 2, item: call });
        event("response.completed", { response: { output, usage } });
        res.end("data: [DONE]\n\n");
      };
    }, "");
    const screenshot = "data:image/jpeg;base64,AAEC";
    const result = await post({
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [{ type: "function", id: "call_before", function: { name: "read", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: "call_before", content: "ok" },
        { role: "user", content: [{ type: "image_url", image_url: { url: screenshot } }] },
      ],
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(received.mock.calls[0][0]).toBe("/custom/v1/responses");
    expect(received.mock.calls[0][2].stream).toBe(true);
    expect(received.mock.calls[0][2].input).toMatchObject([
      { type: "function_call", call_id: "call_before", name: "read" },
      { type: "function_call_output", call_id: "call_before", output: "ok" },
      { role: "user", content: [{ type: "input_image", image_url: screenshot }] },
    ]);
    expect(result.headers.get("content-type")).toContain("text/event-stream");
    const reader = result.body!.pipeThrough(new TextDecoderStream()).getReader();
    let raw = "";
    while (!raw.includes('"tool_calls"') || !raw.includes('x\\"')) {
      const { done, value } = await reader.read();
      if (done) throw Error("未收到增量");
      raw += value;
    }
    expect(raw).toContain("看到");
    complete();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      raw += value;
    }
    expect(raw.endsWith("data: [DONE]\n\n")).toBe(true);
    const chunks = raw
      .trim()
      .split("\n\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line.slice(6)));
    expect(
      chunks.every((chunk) => chunk.object === "chat.completion.chunk" && chunk.id === chunks[0].id),
    ).toBe(true);
    const choices = chunks.flatMap((chunk) => chunk.choices);
    expect(choices.map((c) => c.delta.content).join("")).toBe("看到了");
    const tools = choices.flatMap((c) => c.delta.tool_calls ?? []);
    expect(tools[0]).toMatchObject({ index: 0, type: "function", id: "call_1", function: { name: "click" } });
    expect(tools.every((t) => t.index === 0)).toBe(true);
    expect(tools.map((t) => t.function.arguments).join("")).toBe(call.arguments);
    expect(choices.at(-1).finish_reason).toBe("tool_calls");
    expect(chunks.at(-1)).toMatchObject({ choices: [], usage: { total_tokens: 37 } });
  });

  it("拒绝错误令牌、其他路径、非 POST、无效请求和超过 20 MiB 的正文", async () => {
    const { received, bridge, url, headers, post } = await mock((res) => res.end());
    expect(bridge.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    expect(bridge.token).toMatch(/^[a-f0-9]{64}$/);
    for (const token of ["", "Bearer " + "a".repeat(64), "Basic " + bridge.token]) {
      expect((await fetch(url, { method: "POST", headers: { Authorization: token } })).status).toBe(401);
    }
    expect((await fetch(url, { headers })).status).toBe(404);
    expect((await fetch(url + "?x=1", { method: "POST", headers })).status).toBe(404);
    expect((await post({ messages: [{ role: "unknown" }] })).status).toBe(400);
    expect((await post({ messages, data: "a".repeat(20 * 1024 * 1024) })).status).toBe(413);
    expect(received).not.toHaveBeenCalled();
  });

  it.each([401, 429, 500, 302])("上游返回 %i 时不泄露密钥或跟随重定向", async (status) => {
    const { post, received } = await mock((res) => {
      res.writeHead(status, { Location: "/other" });
      res.end("error: " + apiKey);
    });
    const response = await post({ messages });
    expect(response.status).toBe(status === 302 ? 502 : status);
    const data = await response.json();
    expect(data.error.message).toBeTruthy();
    expect(JSON.stringify(data)).not.toContain(apiKey);
    expect(received).toHaveBeenCalledOnce();
  });

  it("流式失败只发脱敏错误，不转发原始报错", async () => {
    const { post } = await mock((res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"type":"response.output_text.delta","delta":"收到"}\n\n');
      res.end('event: response.failed\ndata: {"response":{"error":{"message":"' + apiKey + '"}}}\n\n');
    });
    const raw = await (await post({ messages, stream: true })).text();
    expect(raw).toContain('"error"');
    expect(raw).not.toContain(apiKey);
    expect(raw).not.toContain('"finish_reason":"stop"');
  });

  it("多个工具无文本时保留各自的 call_id，参数截断时不能下发成功终态", async () => {
    const { post, received } = await mock((res) => {
      const valid = received.mock.calls.length === 1;
      res.end(
        JSON.stringify({
          output: [
            call,
            { ...call, id: "fc_2", call_id: "call_2", name: "type", arguments: valid ? "{}" : '{"invalid":' },
          ],
        }),
      );
    });
    const first = await (await post({ messages })).json();
    expect(first.choices[0].message.content).toBeNull();
    expect(first.choices[0].message.tool_calls).toMatchObject([
      { id: "call_1" },
      { id: "call_2", function: { name: "type" } },
    ]);
    const broken = await post({ messages });
    expect(broken.status).toBe(502);
    expect(await broken.text()).not.toMatch(/call_1|invalid|tool_calls/);
  });

  it("仅有文本增量却没有结束事件时，客户端收到错误而非成功结束", async () => {
    const { post } = await mock((res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end('data: {"type":"response.output_text.delta","delta":"半句"}\n\ndata: [DONE]\n\n');
    });
    const raw = await (await post({ messages, stream: true })).text();
    expect(raw).toContain('"error"');
    expect(raw).not.toContain('"finish_reason":"stop"');
  });

  it("关闭回环端口立即中止在途请求，下一次运行使用新令牌", async () => {
    const closed = vi.fn();
    const { post, bridge, received, url } = await mock((res) => res.on("close", closed));
    const pending = post({ messages }).catch(() => null);
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    bridge.close();
    bridge.close();
    expect(await pending).toBeNull();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
    await expect(fetch(url)).rejects.toThrow();
    const next = await mock((res) => res.end());
    expect(next.bridge.token).not.toBe(bridge.token);
  });
});
