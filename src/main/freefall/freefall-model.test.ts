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
it("仅接受应用名，禁止混入其他操作、路径或参数", () => {
  expect(decision('{"launch":"计算器"}')).toEqual({ launch: "计算器" });
  for (const payload of [
    { launch: "C:/test.exe" },
    { launch: "https://test" },
    { launch: "cmd.exe" },
    { launch: "calc", args: "/q" },
    { launch: "画图", window: 1 },
  ])
    expect(() => decision(JSON.stringify(payload))).toThrow();
});
afterEach(() => vi.unstubAllGlobals());
const crop = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: () => ({ crop }) } }));
it.each(["openai", "responses"] as const)(
  "按屏幕顺序发送可见画面，负坐标副屏只截取已遮挡处理的局部 %s",
  async (explicitTransport) => {
    const answer = '{"window":2}';
    const send = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json(
        explicitTransport === "responses"
          ? { output: [{ type: "message", content: [{ type: "output_text", text: answer }] }] }
          : { choices: [{ message: { content: answer }, finish_reason: "stop" }] },
      ),
    );
    vi.stubGlobal("fetch", send);
    crop.mockReturnValue({ isEmpty: () => false, resize: () => ({ toJPEG: () => Buffer.from("visible") }) });
    const result = await nextStep(
      { ...model, explicitTransport },
      {
        ...frame,
        jpeg: "private",
        display: 2,
        region: [-1500, -120, 500, 360],
        screens: [
          { display: 1, jpeg: "main", size: [1000, 800], region: [0, 0, 1000, 800] },
          { display: 2, jpeg: "side", size: [800, 600], region: [-1600, -200, 1600, 1200] },
        ],
        windows: [{ name: "notes.exe", id: "123-456", title: "hidden title", display: 2, at: [51, 41] }],
      },
      ctx,
      new AbortController().signal,
    );
    expect(result).toEqual({ window: 2 });
    const payload = JSON.parse(String(send.mock.calls[0][1].body));
    const parts = payload.input?.[0].content ?? payload.messages[1].content;
    expect(parts.slice(1).map((p: any) => p.image_url.url ?? p.image_url)).toEqual(
      ["main", "side", Buffer.from("visible").toString("base64")].map((j) => "data:image/jpeg;base64," + j),
    );
    expect(JSON.stringify(parts)).not.toMatch(/private|123-456|hidden title/);
    expect(crop).toHaveBeenCalledWith({ x: 50, y: 40, width: 250, height: 180 });
    expect(() => decision('{"window":1,"line":"press #1"}')).toThrow();
  },
);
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
