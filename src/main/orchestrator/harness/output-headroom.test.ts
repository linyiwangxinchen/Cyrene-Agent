import { afterEach, expect, it, vi } from "vitest";
import { CUSTOM_ENDPOINT_PROVIDERS } from "../../../shared/custom-endpoint-state";
import { DEFAULT_IMAGE_TOKEN_ESTIMATE } from "../context-manager";
import { getAdapterForConfig } from "../vendors";
import { modelMessageOrigin } from "../vendors/model-history";
import { setVendorRuntimeSettingsGetter } from "../vendors/runtime-settings";
import type { ChatMessage, VendorConfig } from "../vendors/types";
import { callLLM, summarizeHistory } from "./harness-llm";
import { estimateComposedInputForOutput } from "./request-budget";
import { DEFAULT_HARNESS_CONFIG } from "./types";

vi.mock("../../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("../../timeout-manager", () => ({ getTimeoutSettings: () => ({ chatRequestTimeout: 1000 }) }));
afterEach(() => { vi.unstubAllGlobals(); setVendorRuntimeSettingsGetter(null); });

const vendor: VendorConfig = { provider: "custom", explicitTransport: "openai",
  model: "fixture", baseUrl: "https://fixture.invalid/v1", apiKey: "fixture" };
const adapter = getAdapterForConfig(vendor);
const config = { ...DEFAULT_HARNESS_CONFIG, contextWindowTokens: 4096, reservedOutputTokens: 384,
  safetyMarginTokens: 128, modelRequestMaxRetries: 0 };
const messages: ChatMessage[] = [{ role: "user", content: "交付①与回读。".repeat(300) }];
const layers = { stablePrefix: "任务" };

it("普通中文和符号占用超过可借的字节余量时，仍按预留输出发起请求", async () => {
  const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response("fixture", { status: 413 }));
  vi.stubGlobal("fetch", fetch);
  await expect(callLLM(vendor, layers, messages, [], config)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetch.mock.calls[0]![1].body)).max_tokens).toBe(config.reservedOutputTokens);
  setVendorRuntimeSettingsGetter(() => ({ disableMaxToken: true }));
  await expect(callLLM({ ...vendor, provider: CUSTOM_ENDPOINT_PROVIDERS.local }, layers, messages, [], config)).rejects.toMatchObject({ reason: "output_limit_disabled" });
  expect(fetch).toHaveBeenCalledOnce();
});

it("图片成本独立于编码长度，模型历史只计实际要重放的文本与签名", () => {
  const bytes = (history: ChatMessage[]) => estimateComposedInputForOutput(adapter, vendor, history, []);
  const image = (n: number): ChatMessage => ({ role: "user", content: [{ type: "image_url",
    image_url: { url: "data:image/png;base64," + "a".repeat(n) } }] });
  expect(bytes([image(64)])).toBe(bytes([image(300_000)]));
  expect(bytes([image(64)])).toBeGreaterThan(DEFAULT_IMAGE_TOKEN_ESTIMATE);
  const origin = modelMessageOrigin(adapter, vendor);
  const privateText = "私有推理".repeat(300);
  const reply: ChatMessage = { role: "assistant", content: "完成",
    thinking: privateText, providerReplay: { version: 1, origin, content: [
      { type: "reasoning", text: privateText }, { type: "text", text: "完成" }] } };
  const sameSource = bytes([reply]);
  expect(sameSource).toBeGreaterThan(Buffer.byteLength(privateText));
  expect(sameSource).toBeLessThan(Buffer.byteLength(privateText) * 2);
  expect(bytes([{ ...reply, providerReplay: { ...reply.providerReplay!, origin: { ...origin, model: "another" } } }]))
    .toBeLessThan(512);
});

it("摘要以有界纯文本恢复孤立的旧工具记录，普通生成仍要求完整工具对", async () => {
  const history: ChatMessage[] = [{ role: "tool", name: "read_file", toolCallId: "orphan", content: "审计记录".repeat(900) }];
  const fetch = vi.fn(async (_url: unknown, _init: RequestInit) => new Response(JSON.stringify({
    choices: [{ message: { role: "assistant", content: "已记录" }, finish_reason: "stop" }],
  }), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  await expect(callLLM(vendor, layers, history, [], config)).rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED" });
  expect(fetch).not.toHaveBeenCalled();
  await expect(summarizeHistory(vendor, "任务", history, [], undefined, { budgetConfig: config })).resolves.toBe("已记录");
  expect(fetch.mock.calls.length).toBeGreaterThan(1);
  expect(fetch.mock.calls.every(([, init]) => JSON.parse(String(init.body)).messages.every((m: { role: string }) => m.role !== "tool"))).toBe(true);
});
