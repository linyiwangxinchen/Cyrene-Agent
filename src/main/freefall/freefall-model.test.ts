import { afterEach, expect, it, vi } from "vitest";
import { nextStep, decision } from "./freefall-model";
const model = { apiKey: "test-token", model: "test", baseUrl: "https://example.test/v1", provider: "openai" };
const frame = {
  frame: 1,
  size: [101, 97] as [number, number],
  jpeg: "dGVzdA==",
  elements: [{ n: 1, title: "名字" }],
};
const ctx = { task: "查看测试程序", app: "test.exe", history: [], language: "zh" };
afterEach(() => vi.unstubAllGlobals());
it("逐帧请求 Chat Completions，携带应用内控件且拒绝重定向", async () => {
  const response = {
    choices: [
      {
        message: { content: JSON.stringify({ line: "press #1", label: "单击", risk: "none" }) },
        finish_reason: "stop",
      },
    ],
  };
  const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json(response));
  vi.stubGlobal("fetch", send);
  expect(await nextStep(model, frame, ctx, new AbortController().signal)).toMatchObject({ line: "press #1" });
  const [url, opts] = send.mock.calls[0];
  expect(url).toBe(model.baseUrl + "/chat/completions");
  expect(opts).toMatchObject({ redirect: "error", credentials: "omit" });
  const user = JSON.parse(String(opts.body)).messages[1].content;
  expect(user[0].text).toContain("名字");
  expect(user[1].image_url.url).toBe("data:image/jpeg;base64,dGVzdA==");
  expect(opts.body).not.toContain(model.apiKey);
});
it.each([true, false])("Responses 正确处理 SSE 与 JSON，图像不落盘且路径不重复 %s", async (stream) => {
  const result = { done: "已核对" };
  const data = {
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(result) }] }],
  };
  const reply = stream
    ? new Response(
        "data: " +
          JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify(result) }) +
          "\n\ndata: " +
          JSON.stringify({ type: "response.completed", response: data }) +
          "\n\n",
        { headers: { "content-type": "text/event-stream" } },
      )
    : Response.json(data);
  const send = vi.fn(async (_url: string, _init: RequestInit) => reply);
  vi.stubGlobal("fetch", send);
  const url = model.baseUrl + "/responses";
  expect(await nextStep({ ...model, baseUrl: url }, frame, ctx, new AbortController().signal)).toEqual(
    result,
  );
  const [where, opts] = send.mock.calls[0];
  expect(where).toBe(url);
  const body = JSON.parse(String(opts.body));
  expect(body.store).toBe(false);
  expect(body.input[0].content[1].type).toBe("input_image");
});
it.each([
  '{"line":"open cmd","risk":"none","label":"a"}',
  '{"done":"好","line":"click 2 4"}',
  '{"line":"press #3\\npress #4","risk":"none","label":"a"}',
  '{"line":"press #1","label":"a"}',
  "null",
])("不执行不完整或越界的决定 %s", (text) => {
  expect(() => decision(text)).toThrow();
});
it("忽略上游错误里的密钥和截图", async () => {
  vi.stubGlobal("fetch", async () => new Response(model.apiKey, { status: 403 }));
  await expect(nextStep(model, frame, ctx, new AbortController().signal)).rejects.toThrow(
    /^视觉模型请求失败（403）/,
  );
});
