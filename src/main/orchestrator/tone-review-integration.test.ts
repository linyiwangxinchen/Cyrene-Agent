import { describe, expect, it, vi } from "vitest";
import { runChatLoop, type ChatLoopOptions } from "./chat-loop";
import { getAdapterForConfig } from "./vendors";
import type { ChatMessage, ChatResponse } from "./vendors/types";
import type { TranscriptSink } from "./transcript-sink";
import { DEFAULT_TIMEOUT_SETTINGS } from "../../shared/timeout-types";
import { reviewToneResponse } from "./tone-review-runtime";

vi.mock("../token-usage-store", () => ({ recordRequest: vi.fn(), recordUsage: vi.fn() }));
vi.mock("../timeout-manager", () => ({ getTimeoutSettings: () => DEFAULT_TIMEOUT_SETTINGS }));

function reply(text: string): ChatResponse {
  return { text, assistantMessage: { role: "assistant", content: text, thinking: "draft reasoning", rawAssistant: { text } },
    thinking: "draft reasoning", toolCalls: [], finishReason: "stop", raw: { text }, usage: { input: 5, output: 3 } };
}

function setup(streamChat: ChatLoopOptions["streamChat"], extra: Partial<ChatLoopOptions> = {}) {
  const settings = { provider: "ChatGPT", model: "test-model", baseUrl: "https://example.test/v1", apiKey: "test-only",
    explicitTransport: "openai" as const, contextWindowTokens: 32_000, modelRequestMaxRetries: 0 };
  const events: Array<{ type: string; delta?: string }> = [];
  const appendAssistant = vi.fn(async (_input: { message: ChatMessage }) => "entry");
  const options: ChatLoopOptions = { settings, adapter: getAdapterForConfig(settings),
    messages: [{ role: "user", content: "睡不着。" }], soulSystemBaseContent: "完整昔涟身份与恋人设定",
    runtimeContext: "本轮相处与语气", timeoutMs: 10_000, toneReviewEnabled: true, mode: "chat",
    fallbackRevealIntervalMs: 0, streamChat, onEvent: event => events.push(event),
    transcriptSink: { appendAssistant } as unknown as TranscriptSink, ...extra };
  return { options, events, appendAssistant };
}

describe("Chat 发送前独立语气检查", () => {
  it("复核包装超出所配置上下文窗口时保留原稿，不额外发请求", async () => {
    const stream = vi.fn<NonNullable<ChatLoopOptions["streamChat"]>>();
    const f = setup(stream);
    const draft = reply("普通回复");
    const result = await reviewToneResponse({
      request: { model: "test-model", messages: [{ role: "user", content: "资料".repeat(20_000) }] },
      response: draft, adapter: f.options.adapter, config: { ...f.options.settings, contextWindowTokens: 4096 }, streamChat: stream,
    });
    expect(result.text).toBe(draft.text);
    expect(stream).not.toHaveBeenCalled();
  });
  it("检查期间不展示或持久化初稿，重写正文统一进入展示、历史与用量", async () => {
    let finishCheck!: (value: ChatResponse) => void;
    let checkStarted!: () => void;
    const started = new Promise<void>(resolve => { checkStarted = resolve; });
    const stream = vi.fn<NonNullable<ChatLoopOptions["streamChat"]>>()
      .mockImplementationOnce(async input => {
        input.onDelta?.({ type: "text_delta", delta: "你肯定有心事，先别跟自己较劲。" });
        return reply("你肯定有心事，先别跟自己较劲。");
      }).mockImplementationOnce(async () => {
        checkStarted();
        return new Promise<ChatResponse>(resolve => { finishCheck = resolve; });
      }).mockResolvedValueOnce(reply("还醒着呀，小橘。"));
    const f = setup(stream);
    const pending = runChatLoop(f.options);
    await started;
    expect(f.events.some(event => event.type === "text_message_content" || event.type === "reasoning_message_content")).toBe(false);
    expect(f.appendAssistant).not.toHaveBeenCalled();
    finishCheck(reply('{"needsRewrite":true,"reason":"补入未表达的心事"}'));
    const result = await pending;
    expect(result.reply).toBe("还醒着呀，小橘。");
    expect(result.totalUsage).toMatchObject({ input: 15, output: 9 });
    expect(f.events.filter(event => event.type === "text_message_content").map(event => event.delta).join("")).toBe(result.reply);
    const saved = f.appendAssistant.mock.calls[0]?.[0] as unknown as { message: Record<string, unknown> };
    expect(saved.message).toMatchObject({ role: "assistant", content: result.reply });
    expect(saved.message.rawAssistant).toBeUndefined();
    expect(saved.message.thinking).toBeUndefined();
    const checkRequest = stream.mock.calls[1]?.[0].request;
    expect(JSON.stringify(checkRequest?.messages)).toContain("完整昔涟身份与恋人设定");
    expect(JSON.stringify(checkRequest?.messages)).toContain("本轮相处与语气");
    expect(checkRequest?.tools).toBeUndefined();
    expect(checkRequest?.imageGeneration).toBeUndefined();
  });

  it.each([{ toneReviewEnabled: false, mode: "chat" }, { toneReviewEnabled: true, mode: "work" }])(
    "关闭开关或其他模式保持原来的流式显示：%o", async extra => {
      const stream = vi.fn<NonNullable<ChatLoopOptions["streamChat"]>>().mockImplementation(async input => {
        input.onDelta?.({ type: "text_delta", delta: "原回复" });
        return reply("原回复");
      });
      const f = setup(stream, extra);
      expect((await runChatLoop(f.options)).reply).toBe("原回复");
      expect(stream).toHaveBeenCalledTimes(1);
      expect(f.events.filter(event => event.type === "text_message_content").map(event => event.delta).join("")).toBe("原回复");
    },
  );

  it("检查失败保留原稿，只展示一次", async () => {
    const stream = vi.fn<NonNullable<ChatLoopOptions["streamChat"]>>()
      .mockResolvedValueOnce(reply("原回复"))
      .mockRejectedValueOnce(new Error("service unavailable"));
    const f = setup(stream);
    expect((await runChatLoop(f.options)).reply).toBe("原回复");
    expect(stream).toHaveBeenCalledTimes(2);
    expect(f.events.filter(event => event.type === "text_message_content").map(event => event.delta).join("")).toBe("原回复");
  });

  it("检查期间取消，不发初稿也不提交历史，即使检查请求忽略取消", async () => {
    const abort = new AbortController();
    const stream = vi.fn<NonNullable<ChatLoopOptions["streamChat"]>>()
      .mockResolvedValueOnce(reply("不可提前发送的初稿"))
      .mockImplementationOnce(async () => { abort.abort(); return new Promise<ChatResponse>(() => {}); });
    const f = setup(stream, { signal: abort.signal });
    await expect(runChatLoop(f.options)).rejects.toBeDefined();
    expect(f.appendAssistant).not.toHaveBeenCalled();
    expect(f.events.some(event => event.type === "text_message_content")).toBe(false);
  });
});
