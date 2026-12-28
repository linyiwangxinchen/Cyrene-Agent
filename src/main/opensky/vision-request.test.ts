import { afterEach, expect, it, vi } from "vitest";
import { requestVision } from "./vision-request";
import { responsesVersion } from "../orchestrator/vendors/responses-version";
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}));

const endpoint = {
  model: "test",
  apiKey: "private",
  baseUrl: "https://example.invalid",
  onVisionWait: vi.fn(),
};
function request(signal = new AbortController().signal, timeout?: number, responses = true) {
  return requestVision(
    { ...endpoint, chatRequestTimeoutSec: timeout },
    endpoint.baseUrl,
    {},
    {},
    responses,
    signal,
  );
}
function stream() {
  let push!: (message: object) => void;
  const cancel = vi.fn();
  const response = new Response(
    new ReadableStream({
      start(c) {
        push = (message) => {
          const bytes = new TextEncoder().encode("data: " + JSON.stringify(message) + "\r\n\r\n");
          c.enqueue(bytes.slice(0, -3));
          c.enqueue(bytes.slice(-3));
        };
      },
      cancel,
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
  return { push, response, cancel };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const versions = (version: string) => ({
  version,
  source: "registry" as const,
  desktop: { version: "26.1201.10000", source: "registry" as const },
});
it("首次请求与重试均等待 Codex 版本就绪，同轮窗口标识稳定", async () => {
  vi.useFakeTimers();
  let version = "0.178.0";
  const get = vi.spyOn(responsesVersion, "get").mockImplementation(async () => {
    version = version === "0.178.0" ? "0.179.0" : "0.180.0";
    return versions(version);
  });
  vi.spyOn(responsesVersion, "peek").mockImplementation(() => versions(version));
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 504 }))
    .mockResolvedValueOnce(
      Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "完成" }] }] }),
    );
  vi.stubGlobal("fetch", fetcher);
  const pending = requestVision(
    { ...endpoint, responsesClient: { mode: "codex" } },
    endpoint.baseUrl,
    { "Content-Type": "application/json" },
    {},
    true,
    new AbortController().signal,
  );
  await vi.advanceTimersByTimeAsync(1200);
  await expect(pending).resolves.toBe("完成");
  expect(get).toHaveBeenCalledTimes(2);
  const [first, retry] = fetcher.mock.calls.map(([, init]) => init.headers);
  expect(first).toMatchObject({ Originator: "Codex Desktop", version: "0.179.0" });
  expect(retry).toMatchObject({
    Originator: "Codex Desktop",
    version: "0.180.0",
    "x-codex-window-id": first["x-codex-window-id"],
  });
  expect(retry["User-Agent"]).toContain("Codex Desktop/0.180.0");
  expect(retry["User-Agent"]).toContain("26.1201.10000");
});
it.each([
  ["standard", true, undefined],
  ["codex", false, undefined],
  ["codex", true, "0.177.1"],
] as const)(
  "固定版本、标准 Responses 和 Chat Completions 相互隔离 %s %s",
  async (mode, responses, version) => {
    const get = vi.spyOn(responsesVersion, "get");
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        output: [{ type: "message", content: [{ type: "output_text", text: "完成" }] }],
        choices: [{ message: { content: "完成" } }],
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    await requestVision(
      { ...endpoint, responsesClient: { mode, version: "0.177.1" } },
      endpoint.baseUrl,
      {},
      {},
      responses,
      new AbortController().signal,
    );
    expect(get).not.toHaveBeenCalled();
    expect(fetcher.mock.calls[0][1].headers.version).toBe(version);
  },
);
it("解析 Codex 版本时用户接管，后续不得发送图片", async () => {
  vi.spyOn(responsesVersion, "get").mockImplementation(() => new Promise(() => {}));
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const abort = new AbortController();
  const pending = requestVision(
    { ...endpoint, responsesClient: { mode: "codex" } },
    endpoint.baseUrl,
    {},
    {},
    true,
    abort.signal,
  );
  abort.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(fetcher).not.toHaveBeenCalled();
});

it.each([true, false])("每段有进展就续时，收到终态立即返回，不等长连接关闭 %s", async (responses) => {
  vi.useFakeTimers();
  const s = stream();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(s.response));
  const reply = request(undefined, 65, responses);
  await vi.advanceTimersByTimeAsync(60000);
  s.push(
    responses
      ? { type: "response.output_text.delta", delta: "完成" }
      : { choices: [{ delta: { content: "完成" } }] },
  );
  await vi.advanceTimersByTimeAsync(60000);
  s.push(
    responses
      ? { type: "response.completed", response: { status: "completed" } }
      : { choices: [{ finish_reason: "stop" }] },
  );
  expect(await reply).toBe("完成");
  expect(s.cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
it("默认等待超过 90 秒，仍在首个请求中", async () => {
  vi.useFakeTimers();
  const mock = vi.fn(async (_url: string, init: RequestInit) => {
    await new Promise((resolve) => setTimeout(resolve, 125000));
    expect(init.signal?.aborted).toBe(false);
    return Response.json({ choices: [{ message: { content: "结果" } }] });
  });
  vi.stubGlobal("fetch", mock);
  const reply = request(undefined, undefined, false);
  await vi.advanceTimersByTimeAsync(126000);
  expect(await reply).toBe("结果");
  expect(mock).toHaveBeenCalledOnce();
});
it("连续空闲超时只重试一次，未完成的增量不会被执行", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async () => {
    const s = stream();
    s.push({ type: "response.output_text.delta", delta: '{"launch":"画图"}' });
    return s.response;
  });
  vi.stubGlobal("fetch", fetcher);
  const done = expect(request(undefined, 30)).rejects.toThrow(/30 秒.*超时/);
  await vi.advanceTimersByTimeAsync(62000);
  await done;
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it("网关短时失败恢复，拒绝重试鉴权错误", async () => {
  vi.useFakeTimers();
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response("", { status: 504 }))
    .mockResolvedValueOnce(
      Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "结果" }] }] }),
    )
    .mockResolvedValueOnce(new Response("private", { status: 401 }));
  vi.stubGlobal("fetch", fetcher);
  const reply = request();
  await vi.advanceTimersByTimeAsync(1100);
  expect(await reply).toBe("结果");
  await expect(request()).rejects.toThrow(/401/);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("手动停止立即取消读取，不会重试", async () => {
  const s = stream(),
    abort = new AbortController();
  const fetcher = vi.fn().mockResolvedValue(s.response);
  vi.stubGlobal("fetch", fetcher);
  const result = request(abort.signal);
  await vi.waitFor(() => expect(s.response.body?.locked).toBe(true));
  abort.abort();
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(s.cancel).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledOnce();
});
