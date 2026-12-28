import { afterEach, expect, it, vi } from "vitest";
import { nextStep, decision, planTask } from "../opensky/model";
const model = { apiKey: "test-token", model: "test", baseUrl: "https://example.test/v1", provider: "openai" };
const frame = {
  frame: 1,
  size: [101, 97] as [number, number],
  jpeg: "dGVzdA==",
  elements: [{ n: 1, title: "名字", role: "button", x: 1, y: 2, w: 48, h: 30 }],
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
it.each([
  ['{"window":8}', "window"],
  ['{"launch":"C:/private/app.exe"}', "app"],
  ['{"steps":[{"action":"click","x":110,"y":75,"effect":"none"}]}', "overview"],
  ['{"steps":[{"action":"open","text":"Studio","effect":"run"}]}', "effect"],
  ['{"launch":"Studio","args":"private"}', "format"],
])("无效的总览操作只报固定原因，不复用过期截图 %s", async (answer, reason) => {
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: answer } }] }),
  );
  vi.stubGlobal("fetch", send);
  await expect(
    nextStep(model, { ...frame, frame: 0, windows: [] }, ctx, new AbortController().signal),
  ).rejects.toMatchObject({ reason, message: expect.not.stringContaining("private") });
  expect(send).toHaveBeenCalledOnce();
  const system = JSON.parse(String(send.mock.calls[0][1].body)).messages[0].content;
  expect(system).toContain("只读总览");
  expect(system).not.toContain("click_control");
});
it("进度只记有效检查项，最终复核不照抄上轮的结论", async () => {
  const goal = { approach: "对照", checks: ["首行", "末行"] };
  const state: Parameters<typeof nextStep>[2] = { ...ctx, goal };
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ steps: [{ action: "wait", effect: "none" }], verified: [2, 2, 6] }),
          },
        },
      ],
    }),
  );
  vi.stubGlobal("fetch", send);
  await nextStep(model, frame, state, new AbortController().signal);
  expect(state.verified).toEqual([2]);
  state.review = "上次的未经核对结论";
  await nextStep(model, frame, state, new AbortController().signal);
  const contents = JSON.parse(String(send.mock.calls[1][1].body)).messages[1].content;
  const prompt = JSON.parse(contents[0].text);
  expect(prompt).toMatchObject({ goal, review: true });
  expect(prompt.verified).toBeUndefined();
  expect(contents[0].text).not.toContain(state.review);
  for (const verified of [[0], [7], [1, "运行"], { approved: true }]) {
    expect(() =>
      decision(JSON.stringify({ steps: [{ action: "wait", effect: "none" }], verified })),
    ).toThrow();
  }
});
it("先看文字目标，丢弃计划里越权的检索、付费生图和直接操作", async () => {
  const proposed = {
    approach: "核对已有窗口",
    checks: [null, "", "对照两个版本"],
    publicTopic: "版本",
    reference: "compose",
    steps: [{ action: "click" }],
  };
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: JSON.stringify(proposed) } }] }),
  );
  vi.stubGlobal("fetch", send);
  const goal = await planTask(
    model,
    "对照两个版本",
    {
      paper: false,
      canCompose: false,
      canResearch: false,
    },
    new AbortController().signal,
  );
  expect(goal).toEqual({ approach: proposed.approach, checks: ["对照两个版本"] });
  const parts = JSON.parse(String(send.mock.calls[0][1].body)).messages[1].content;
  expect(parts.map((part: { type: string }) => part.type)).toEqual(["text"]);
});
const crop = vi.hoisted(() => vi.fn());
const resize = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({
  nativeImage: { createFromBuffer: () => ({ crop, resize, isEmpty: () => false }) },
}));
it("跨窗口核对只保留同一任务切换前的可见局部，旧图不能当作实时画面", async () => {
  const encoded = Buffer.from("masked").toString("base64");
  crop.mockReturnValue({ isEmpty: () => false, resize: () => ({ toJPEG: () => Buffer.from("masked") }) });
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: '{"startMenu":true}' } }] }),
  );
  vi.stubGlobal("fetch", send);
  const current = { ...ctx };
  const signal = new AbortController().signal;
  await nextStep(
    model,
    {
      ...frame,
      display: 1,
      region: [0, 0, 101, 97],
      screens: [{ display: 1, jpeg: "screen", region: [0, 0, 640, 480], size: [640, 480] }],
    },
    current,
    signal,
  );
  const latest: Parameters<typeof nextStep>[1] = {
    ...frame,
    frame: 0,
    screens: [{ display: 1, jpeg: "live", region: [0, 0, 640, 480], size: [640, 480] }],
  };
  await nextStep(model, latest, current, signal);
  await nextStep(model, latest, { ...ctx }, signal);
  const parts = JSON.parse(String(send.mock.calls[1][1].body)).messages[1].content;
  expect(JSON.parse(parts[0].text).previousView).toContain("不能据此操作");
  expect(parts[1].image_url.url).toContain(encoded);
  expect(parts[2].image_url.url).toContain("live");
  expect(JSON.stringify(parts)).not.toContain(frame.jpeg);
  expect(String(send.mock.calls[2][1].body)).not.toContain(encoded);
});
it("高分屏总览压缩后同尺度调整窗口点位，参考图独立排列", async () => {
  resize.mockReturnValue({ toJPEG: () => Buffer.from("thumbnail") });
  const send = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content: '{"window":1}' } }] }),
  );
  vi.stubGlobal("fetch", send);
  await nextStep(
    model,
    {
      ...frame,
      frame: 0,
      screens: [{ display: 1, jpeg: "original", region: [0, 0, 3840, 2160], size: [3840, 2160] }],
      windows: [{ id: "1-2", display: 1, at: [1920, 1080], title: "private", name: "editor.exe" }],
    },
    ctx,
    new AbortController().signal,
    ["reference"],
  );
  const request = JSON.parse(String(send.mock.calls[0][1].body));
  const content = request.messages[1].content;
  expect(JSON.parse(content[0].text)).toMatchObject({
    referenceCount: 1,
    screens: [{ size: [1600, 900] }],
    windows: [{ at: [800, 450] }],
  });
  expect(content[1].image_url.url).toContain("reference");
  expect(content[2].image_url.url).toContain(Buffer.from("thumbnail").toString("base64"));
  expect(JSON.stringify(content)).not.toMatch(/private|original/);
});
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
        windows: [
          { name: "editor.exe", id: "hidden-main", title: "private", display: 1, at: [50, 50] },
          { name: "notes.exe", id: "123-456", title: "hidden title", display: 2, at: [51, 41] },
        ],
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
        message: {
          content: JSON.stringify({
            steps: [{ action: "click", x: 500, y: 500, effect: "none" }],
            label: "单击",
          }),
        },
        finish_reason: "stop",
      },
    ],
  };
  const send = vi.fn(async (_url: string, _init: RequestInit) => Response.json(response));
  vi.stubGlobal("fetch", send);
  expect(await nextStep(model, frame, ctx, new AbortController().signal)).toMatchObject({
    line: "click 51 49",
  });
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
