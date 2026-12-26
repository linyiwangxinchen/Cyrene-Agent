import { afterEach, describe, expect, it, vi } from "vitest";
import { runToneReview, type ToneReviewOptions } from "./tone-review";
import type { ChatRequest, ChatResponse } from "./vendors/types";

const response = (text: string, extra: Partial<ChatResponse> = {}): ChatResponse => ({
  text, assistantMessage: { role: "assistant", content: text }, toolCalls: [], finishReason: "stop", raw: {}, ...extra,
});
const request = (extra: Partial<ChatRequest> = {}): ChatRequest => ({
  model: "test-model", messages: [{ role: "system", content: "完整 Soul。恋人关系。保留昵称、调情与亲近。" },
    { role: "user", content: "睡不着。" }], ...extra,
});
const run = (generate: ToneReviewOptions["generate"], extra: Partial<ToneReviewOptions> = {}) => runToneReview({
  request: request(), draft: response("先别逼自己睡着，想说话我就听，想安静我就陪。"), generate, ...extra,
});

afterEach(() => vi.useRealTimers());

describe("independent tone review", () => {
  it("keeps an accepted draft exactly, with one additional call and no review text", async () => {
    const draft = "想挨着你坐，一起吃蛋糕♪\n";
    const generate = vi.fn(async () => response('{"needsRewrite":false}', { thinking: "private review", usage: { input: 21, output: 4 } }));
    expect(await run(generate, { draft: response(draft) })).toEqual({ text: draft, status: "accepted", calls: [{ stage: "check", usage: { input: 21, output: 4 } }] });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("checks then rewrites once, preserving complete persona and only visible evidence", async () => {
    const original = request({
      messages: [...request().messages,
        { role: "assistant", content: "我查一下。", thinking: "hidden thinking", rawAssistant: "hidden raw", providerReplay: { content: [], origin: {} as never, version: 1 },
          toolCalls: [{ id: "done", name: "lookup", arguments: '{"topic":"weather"}' }] },
        { role: "tool", content: "工具结果：没有下雨", toolCallId: "done" },
        { role: "user", content: "【本轮上下文】高性欲，当前喜欢主动亲近。" }],
      tools: [{ name: "danger", description: "not available to review", parameters: {} }], toolChoiceIntent: { mode: "must_call", toolName: "danger" },
      imageGeneration: { enabled: true, model: "image" }, resolveToolImage: vi.fn(), extraBody: { privateSetting: "not forwarded" },
    });
    const before = JSON.stringify(original);
    const generate = vi.fn<ToneReviewOptions["generate"]>()
      .mockResolvedValueOnce(response('{"needsRewrite":true,"reason":"初稿脑补了心理原因"}', { usage: { input: 10, output: 3 } }))
      .mockResolvedValueOnce(response("还醒着呀，小橘。想抱抱你♪", { thinking: "private rewrite", usage: { input: 14, output: 5 } }));
    const result = await run(generate, { request: original });
    expect(result).toEqual({ text: "还醒着呀，小橘。想抱抱你♪", status: "rewritten", calls: [
      { stage: "check", usage: { input: 10, output: 3 } }, { stage: "rewrite", usage: { input: 14, output: 5 } },
    ] });
    expect(generate).toHaveBeenCalledTimes(2);
    for (const [outgoing, context] of generate.mock.calls) {
      expect(outgoing.model).toBe("test-model");
      expect(outgoing.tools).toBeUndefined();
      expect(outgoing.toolChoiceIntent).toBeUndefined();
      expect(outgoing.imageGeneration).toBeUndefined();
      expect(outgoing.resolveToolImage).toBeUndefined();
      expect(outgoing.extraBody).toBeUndefined();
      const material = JSON.stringify(outgoing.messages);
      expect(material).toContain("完整 Soul");
      expect(material).toContain("工具结果：没有下雨");
      expect(material).toContain("高性欲，当前喜欢主动亲近");
      expect(material).not.toMatch(/hidden thinking|hidden raw|providerReplay|privateSetting/);
      expect(context.signal.aborted).toBe(true); // Requests are disposed after review.
      expect(context.timeoutMs).toBeGreaterThan(0);
    }
    expect(generate.mock.calls[1][0].messages.at(-1)?.content).toContain("初稿脑补了心理原因");
    expect(JSON.stringify(result)).not.toContain("初稿脑补");
    expect(JSON.stringify(original)).toBe(before);
  });

  it.each([
    "", "not json", '{"needsRewrite":"false"}', '{"needsRewrite":true,"reason":[]}',
    '{"needsRewrite":false,"reply":"leak"}', '{"needsRewrite":false}\n{"needsRewrite":true}',
    '检查结果：{"needsRewrite":false}',
  ])("falls back without retry or rewrite for malformed verdict %j", async verdict => {
    const generate = vi.fn(async () => response(verdict));
    const result = await run(generate);
    expect(result.status).toBe("failed");
    expect(result.text).toContain("先别逼自己");
    expect(result.reason).toBe("invalid_check_response");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("accepts a complete fenced JSON verdict", async () => {
    expect((await run(async () => response('```json\n{"needsRewrite":false}\n```'))).status).toBe("accepted");
  });

  it.each([
    { finishReason: "length" }, { refusal: "refused" },
    { toolCalls: [{ id: "call", name: "send", arguments: "{}" }] },
    { generatedImages: [{} as never] },
  ] satisfies Partial<ChatResponse>[])("rejects incomplete or non-text checks: %j", async invalid => {
    const generate = vi.fn(async () => response('{"needsRewrite":false}', invalid));
    expect((await run(generate)).status).toBe("failed");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it.each(["", "<think>internal</think>正文", "检查结果：可以这样说", '{"needsRewrite":false}'])
    ("rejects an invalid rewrite without exposing its contents: %j", async text => {
      const generate = vi.fn<ToneReviewOptions["generate"]>()
        .mockResolvedValueOnce(response('{"needsRewrite":true}')).mockResolvedValueOnce(response(text));
      expect(await run(generate)).toMatchObject({ status: "failed", reason: "invalid_rewrite_response", text: "先别逼自己睡着，想说话我就听，想安静我就陪。" });
      expect(generate).toHaveBeenCalledTimes(2);
    });

  it("keeps an ordinary question or affectionate desire when the checker finds no issue", async () => {
    const draft = "想亲你一下♪ 你的那份是什么口味？";
    const result = await run(async outgoing => {
      const scope = outgoing.messages[0].content as string;
      expect(scope).toContain("非露骨的亲近意愿不是语气错误");
      expect(scope).toContain("真正好奇的问题");
      return response('{"needsRewrite":false}');
    }, { draft: response(draft) });
    expect(result.text).toBe(draft);
  });

  it.each([
    { draft: response('{"ok":true}') }, { draft: response("```powershell\nGet-Date\n```") },
    { draft: response("", { generatedImages: [{} as never] }) },
    { draft: response("正在调用。", { toolCalls: [{ id: "x", name: "lookup", arguments: "{}" }] }) },
    { request: request({ structuredOutput: { mode: "json_object" } }) },
    { request: request({ messages: [{ role: "user", content: "请严格输出 JSON" }] }) },
    { request: request({ messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,private" } }] }] }) },
    { draft: response("未完整", { finishReason: "length" }) },
  ] satisfies Partial<ToneReviewOptions>[])("does not reinterpret structured/tool/image output: %j", async extra => {
    const generate = vi.fn();
    expect((await run(generate, extra)).status).toBe("skipped");
    expect(generate).not.toHaveBeenCalled();
  });

  it.each([
    "详情看 https://different.invalid/page，明天 7 点执行 `npm test`。",
    "详情看 https://example.invalid/page，明天 8 点执行 `npm test`。",
    "详情看 https://example.invalid/page，明天 7 点执行 `npm start`。",
  ])("rejects changed facts in protected literals: %s", async rewritten => {
    const draft = "你可以在 https://example.invalid/page 看详情，明天 7 点执行 `npm test`。";
    const generate = vi.fn<ToneReviewOptions["generate"]>()
      .mockResolvedValueOnce(response('{"needsRewrite":true}')).mockResolvedValueOnce(response(rewritten));
    expect(await run(generate, { draft: response(draft) })).toMatchObject({ text: draft, status: "failed" });
  });

  it("accepts changed wording around unchanged literals", async () => {
    const draft = "你可以在 https://example.invalid/page 看详情，明天 7 点执行 `npm test`。";
    const rewritten = "详情看 https://example.invalid/page，明天 7 点执行 `npm test`。";
    const generate = vi.fn<ToneReviewOptions["generate"]>()
      .mockResolvedValueOnce(response('{"needsRewrite":true}')).mockResolvedValueOnce(response(rewritten));
    expect(await run(generate, { draft: response(draft) })).toMatchObject({ text: rewritten, status: "rewritten" });
  });

  it("falls back to the original on provider failure and does not expose a raw error", async () => {
    const result = await run(async () => { throw new Error("secret provider header"); });
    expect(result).toMatchObject({ status: "failed", reason: "request_failed", calls: [] });
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("preserves check usage on rewrite failure", async () => {
    const generate = vi.fn<ToneReviewOptions["generate"]>()
      .mockResolvedValueOnce(response('{"needsRewrite":true}', { usage: { input: 8, output: 2 } }))
      .mockRejectedValueOnce(new Error("failed"));
    expect(await run(generate)).toMatchObject({ status: "failed", calls: [{ stage: "check", usage: { input: 8, output: 2 } }] });
  });

  it("finds a strict user instruction before an injected runtime-context message", async () => {
    const generate = vi.fn();
    const result = await run(generate, { request: request({ messages: [
      { role: "user", content: "请原样输出：好的，我知道啦" },
      { role: "user", content: "<runtime_context>\n普通聊天语气与身份\n</runtime_context>" },
    ] }) });
    expect(result).toMatchObject({ status: "skipped", reason: "strict_output" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("uses authoritative current text when a materialized internal message hides the user", async () => {
    const generate = vi.fn();
    const result = await run(generate, { currentUserText: "请原样输出：好的，我知道啦", request: request({ messages: [
      { role: "user", content: "请原样输出：好的，我知道啦" },
      { role: "user", content: "本轮运行已经开始；根据最新状态继续。" },
    ] }) });
    expect(result).toMatchObject({ status: "skipped", reason: "strict_output" });
    expect(generate).not.toHaveBeenCalled();
  });

  it("does not infer strict output from history when explicit current text is empty", async () => {
    const generate = vi.fn(async () => response('{"needsRewrite":false}'));
    const result = await run(generate, { currentUserText: "", request: request({ messages: [
      { role: "user", content: "请原样输出：旧的要求" },
    ] }) });
    expect(result.status).toBe("accepted");
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it("reports completed usage before cancellation of the later rewrite", async () => {
    const controller = new AbortController();
    const onCall = vi.fn();
    const pending = run(async (_request, context) => {
      if (context.stage === "check") return response('{"needsRewrite":true}', { usage: { input: 8, output: 2 } });
      controller.abort();
      return new Promise<ChatResponse>(() => {});
    }, { signal: controller.signal, onCall });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(onCall.mock.calls).toEqual([[{ stage: "check", usage: { input: 8, output: 2 } }]]);
  });

  it("does not turn an accounting callback failure into a rewrite failure", async () => {
    expect((await run(async () => response('{"needsRewrite":false}'), { onCall() { throw new Error("accounting unavailable"); } })).status).toBe("accepted");
  });

  it("throws on pre-cancellation even when the draft would otherwise be skipped", async () => {
    const controller = new AbortController(); controller.abort();
    const generate = vi.fn();
    await expect(run(generate, { signal: controller.signal, draft: response("{}") })).rejects.toMatchObject({ name: "AbortError" });
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(["check", "rewrite"] as const)("cancels during %s without returning a draft", async stage => {
    const controller = new AbortController();
    let entered!: () => void;
    const enteredStage = new Promise<void>(resolve => { entered = resolve; });
    let activeSignal: AbortSignal | undefined;
    const pending = run(async (_request, context) => {
      if (context.stage !== stage) return response('{"needsRewrite":true}');
      activeSignal = context.signal; entered();
      return new Promise<ChatResponse>(() => {}); // Simulates a provider ignoring abort.
    }, { signal: controller.signal });
    await enteredStage;
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(activeSignal?.aborted).toBe(true);
  });

  it("enforces a hard deadline even if the provider ignores abort and resolves late", async () => {
    vi.useFakeTimers();
    let finish!: (response: ChatResponse) => void;
    let activeSignal: AbortSignal | undefined;
    const pending = run(async (_request, context) => {
      activeSignal = context.signal;
      return new Promise<ChatResponse>(resolve => { finish = resolve; });
    }, { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result).toMatchObject({ status: "timed_out", reason: "budget_exhausted", calls: [] });
    expect(activeSignal?.aborted).toBe(true);
    finish(response('{"needsRewrite":true}', { usage: { input: 9, output: 3 } }));
    await vi.advanceTimersByTimeAsync(1);
    expect(result.calls).toEqual([]);
  });

  it("shares the deadline between checking and rewriting", async () => {
    vi.useFakeTimers();
    let rewriteBudget = 0;
    const pending = run(async (_request, context) => {
      if (context.stage === "check") {
        await new Promise(resolve => setTimeout(resolve, 70));
        return response('{"needsRewrite":true}', { usage: { input: 4, output: 2 } });
      }
      rewriteBudget = context.timeoutMs;
      return new Promise<ChatResponse>(() => {});
    }, { timeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toMatchObject({ status: "timed_out", calls: [{ stage: "check", usage: { input: 4, output: 2 } }] });
    expect(rewriteBudget).toBe(30);
  });

  it("does not issue a call when the remaining budget is exhausted", async () => {
    const generate = vi.fn();
    expect((await run(generate, { timeoutMs: 0 })).status).toBe("timed_out");
    expect(generate).not.toHaveBeenCalled();
  });
});

it.each([
 ["固定相机是你提的。我只是画了张表。","固定相机的主意是我想的呀，你帮我画了张表。"],
 ["只列了3次记录的空表，一次都没测。","刚测了3次，结果我都记好啦。"],
 ["我还没发给他。","我已经发给他了。"],
])("keeps provenance on final send: %s", async (draft,edited)=>{
 const reviewed=await run(async(_,ctx)=>response(ctx.stage==="check"?'{"needsRewrite":true}':edited),{draft:response(draft)});
 expect(reviewed.text).toBe(draft);
});
