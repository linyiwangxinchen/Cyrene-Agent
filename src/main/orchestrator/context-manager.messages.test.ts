import { afterEach, describe, expect, it, vi } from "vitest";
import { callSummarizeModel } from "./context-manager";
import type { AgentLoopSettings } from "./cyrene-agent";
import { getAdapterForConfig } from "./vendors";
import { jsonResponse, responseBody, sseResponse, streamEvents } from "./vendors/sdk-stream/model-fixtures";

const settings: AgentLoopSettings = {
  provider: "自定义端点", model: "deepseek-v4.1-flash", baseUrl: "https://relay.test", apiKey: "fixture-key",
  explicitTransport: "anthropic", contextWindowTokens: 4096,
};
const adapter = getAdapterForConfig(settings);
const history = [{ role: "user" as const, content: "已确认输出路径 /storage/aurora，继续校验报告。" }];
const summary = "已确认 /storage/aurora，待校验报告。";

function unsignedThinkingEvents(text = summary): Array<Record<string, unknown>> {
  const events = streamEvents("anthropic", { reasoning: true, text })
    .filter(event => (event.delta as { type?: string } | undefined)?.type !== "signature_delta");
  for (const event of events) {
    if (event.type === "content_block_start") {
      delete (event.content_block as Record<string, unknown>).signature;
    }
  }
  return events;
}

describe("Anthropic Messages 压缩", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("接收 DeepSeek 的无签名思考流，只把正文作为摘要", async () => {
    const network = vi.fn<typeof fetch>(async (_url, init) => {
      const request = JSON.parse(init!.body as string);
      if (request.stream === true) return sseResponse(unsignedThinkingEvents());
      // 实际中转的非流式 JSON 省略 signature，整份响应会被 SDK 拒收。
      return jsonResponse({ ...responseBody("anthropic"), content: [
        { type: "thinking", thinking: "reason" }, { type: "text", text: summary },
      ] });
    });
    vi.stubGlobal("fetch", network);
    const recordResponse = vi.fn();

    await expect(callSummarizeModel(history, adapter, settings, undefined, { timeoutMs: 2_000, recordResponse }))
      .resolves.toBe(summary);
    expect(network).toHaveBeenCalledTimes(1);
    const [endpoint, init] = network.mock.calls[0]!;
    expect(endpoint).toBe("https://relay.test/v1/messages");
    expect(JSON.parse(init!.body as string)).toMatchObject({
      model: settings.model, stream: true, max_tokens: 819, thinking: { type: "enabled" },
    });
    expect(recordResponse).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      text: summary, thinking: "reason", finishReason: "stop",
    }));
  });

  it("收到停止原因但未收到 message_stop 时拒绝摘要且不重复请求", async () => {
    const network = vi.fn(async () => sseResponse(unsignedThinkingEvents().filter(event => event.type !== "message_stop")));
    vi.stubGlobal("fetch", network);
    const recordResponse = vi.fn();

    await expect(callSummarizeModel(history, adapter, settings, undefined, { timeoutMs: 2_000, recordResponse }))
      .rejects.toMatchObject({ code: "E_MODEL_RESPONSE_PARSE_FAILED",
        modelFailure: { status: 200, responseIssue: "missing_terminal" } });
    expect(network).toHaveBeenCalledTimes(1);
    expect(recordResponse).not.toHaveBeenCalled();
  });

  it("服务端明确拒绝流式时可用非流式 Messages", async () => {
    const modes: boolean[] = [];
    const network = vi.fn<typeof fetch>(async (_url, init) => {
      const streaming = JSON.parse(init!.body as string).stream === true;
      modes.push(streaming);
      if (streaming) {
        return new Response(JSON.stringify({ type: "error", error: {
          type: "invalid_request_error", message: "stream must be false",
        } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      return jsonResponse(responseBody("anthropic", { text: summary, reasoning: true }));
    });
    vi.stubGlobal("fetch", network);

    await expect(callSummarizeModel(history, adapter, settings, undefined, { timeoutMs: 2_000 }))
      .resolves.toBe(summary);
    expect(modes).toEqual([true, false]);
  });
});
