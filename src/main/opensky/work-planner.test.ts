import { afterEach, expect, it, vi } from "vitest";
import { sseResponse, streamEvents } from "../orchestrator/vendors/sdk-stream/model-fixtures";
import { planWithWork } from "./work-planner";

vi.mock("electron", () => ({ app: { getPath: () => "" }, nativeImage: {} }));
vi.mock("../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("../timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 1000 }) }));
afterEach(() => {
  vi.unstubAllGlobals();
});

const plan = { approach: "查阅官方帮助后返回当前文档", checks: ["核对布局预览"] };
const request = () => ({
  context: { task: "用 Studio 预览布局", app: "所有屏幕", language: "zh", history: [] },
  id: "test-conversation",
  root: "D:\\Test",
  runId: "test-run",
  signal: new AbortController().signal,
  access: { browser: true, api: true },
  lookup: vi.fn(async () => ["公开资料示例"]),
  endpoint: {
    provider: "custom",
    apiKey: "fixture",
    baseUrl: "https://fixture.invalid/v1",
    model: "fixture",
  },
});

it.each(["openai", "responses"] as const)(
  "Work 实际调用只读搜索，将资料带回下一轮且不递归调用桌面工具 %s",
  async (protocol) => {
    const bodies: string[] = [];
    const input = request();
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      const events = streamEvents(
        protocol,
        bodies.length === 1
          ? { tool: true, text: "", toolInput: { query: "Studio" } }
          : { text: JSON.stringify(plan) },
      );
      return sseResponse(
        JSON.parse(JSON.stringify(events).replaceAll("weather", "web_search")),
        protocol === "openai",
      );
    });
    vi.stubGlobal("fetch", fetch);
    const result = await planWithWork({
      ...input,
      endpoint: { ...input.endpoint, explicitTransport: protocol },
    });
    expect(bodies).toHaveLength(2);
    expect(input.lookup).toHaveBeenCalledWith("Studio");
    expect(bodies[1]).toContain("公开资料示例");
    expect(bodies[0]).not.toMatch(/desktop_control|run_shell|ask_user|tool_search/);
    expect(result).toMatchObject(plan);
  },
);

it("模型生成的屏幕内容不能用来搜索", async () => {
  const input = request();
  let round = 0;
  vi.stubGlobal("fetch", async () => {
    const events = streamEvents(
      "openai",
      ++round === 1
        ? { tool: true, text: "", toolInput: { query: "屏幕日志错误号" } }
        : { text: JSON.stringify(plan) },
    );
    return sseResponse(JSON.parse(JSON.stringify(events).replaceAll("weather", "web_search")), true);
  });
  expect(await planWithWork(input)).toMatchObject(plan);
  expect(input.lookup).not.toHaveBeenCalled();
});
