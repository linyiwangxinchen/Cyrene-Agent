import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebStore } from "./web-store";
import { WebPersonaRuntime } from "./web-persona-runtime";
import { RelationshipLogStore } from "../main/relationship/relationship-log-core";
import { modelConfig, requestSessionModel, resolveWebModel, testModel, testVisionModel } from "./web-model-service";
import { responseBody, streamEvents } from "../main/orchestrator/vendors/sdk-stream/model-fixtures";
import type { UnifiedStreamDelta } from "../main/orchestrator/vendors/sdk-stream/types";
import { WebFeatureStore } from "./web-feature-store";
import { WebMediaStore } from "./web-media-store";
import { CUSTOM_ENDPOINT_PROVIDERS } from "../shared/custom-endpoint-state";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(transport: "openai" | "anthropic" | "responses", options: {
  delay?: number; status?: number; statusMessage?: string; generatedImage?: boolean; streamRequired?: boolean;
  jsonRequired?: boolean; unexpectedSse?: boolean; streamFailure?: "before-text" | "after-text"; reasoning?: boolean;
  streamFailureCode?: string; overloadFirstRequest?: boolean;
  toneReviewEnabled?: boolean; responseTexts?: string[]; onRequest?: (number: number) => void;
} = {}) {
  const requests: Array<{ url?: string; body: any; headers: import("node:http").IncomingHttpHeaders }> = [];
  const server: Server = createServer(async (req, res) => {
    req.setEncoding("utf8");
    let text = ""; for await (const chunk of req) text += chunk;
    const body = JSON.parse(text); requests.push({ url: req.url, body, headers:req.headers });
    options.onRequest?.(requests.length);
    if (options.generatedImage && req.url?.endsWith("/pictures/responses")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "completed", output: [{ id: "image-call", type: "image_generation_call",
        result: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }] }));
      return;
    }
    const responseText = options.responseTexts?.[requests.length - 1] ?? "真实的模型回复";
    if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
    if (res.destroyed) return;
    if (options.status) { res.writeHead(options.status, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: options.statusMessage ?? "upstream rejected", type: "invalid_request_error" } })); return; }
    if (!body.stream && options.streamRequired) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "Stream must be set to true" } })); return;
    }
    if (body.stream && options.jsonRequired) {
      res.writeHead(422, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { type: "invalid_request_error", message: "Stream must be set to false" } })); return;
    }
    if (body.stream || options.unexpectedSse) {
      res.writeHead(200, { "content-type": "text/event-stream", "retry-after": "0" });
      const events = streamEvents(transport, { text: responseText });
      const overloaded = options.overloadFirstRequest && requests.length === 1;
      const failure = overloaded ? "before-text" : options.streamFailure;
      if (failure === "before-text") events.length = 0;
      if (failure === "after-text") events.splice(events.findIndex(event => event.type === "response.output_text.delta") + 1);
      if (failure) events.push({ type: "error", code: overloaded ? "overloaded" : options.streamFailureCode ?? "bad_stream",
        message: overloaded ? "upstream overloaded" : "streaming is not supported", param: null, sequence_number: 5 });
      for (const event of events) res.write(`event: ${event.type ?? "data"}\ndata: ${JSON.stringify(event)}\n\n`);
      if (transport === "openai") res.write("data: [DONE]\n\n"); res.end();
    } else {
      let payload: any = responseBody(transport, { text: options.generatedImage ? "" : responseText, reasoning: options.reasoning });
      if (options.generatedImage && transport === "responses") payload = { ...payload, output: [{ id: "fc1", call_id: "img1",
        type: "function_call", name: "image_generation", arguments: JSON.stringify({ prompt: "昔涟自拍" }), status: "completed" }] };
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(payload));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const address = server.address() as { port: number };
  const data = await mkdtemp(path.join(os.tmpdir(), "cyrene-model-test-")); cleanup.push(() => rm(data, { recursive: true, force: true }));
  const store = new WebStore(data);
  await store.patchSettings("general", { chatToneReviewEnabled: options.toneReviewEnabled ?? false });
  const profile = { id: "chosen", provider: "自定义端点", model: "default-model", models: ["default-model", "session-model"], baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "test-only-key", explicitTransport: transport };
  await store.setModelProfiles([{ ...profile, id: "other", baseUrl: "http://127.0.0.1:1", model: "wrong" }, profile], "other");
  const session = await store.create({ mode: "chat", identityId: null });
  await store.updateSession(session.id, { modelProfileId: "chosen", model: "session-model" });
  await store.patchMessage(session.id, "user", { role: "user", content: "你好", modelContext: "你好" });
  await store.patchMessage(session.id, "assistant", { content: "", runSnapshot: { status: "running", updatedAt: Date.now() } });
  return { store, session, profile, requests, data };
}

async function addOversizedHistory(f: Awaited<ReturnType<typeof fixture>>) {
  await f.store.setModelProfiles([{ ...f.profile, contextWindowTokens: 32_000 }], "chosen");
  await f.store.patchMessage(f.session.id, "old-question", { role: "user", content: "🚀".repeat(9000) });
  await f.store.patchMessage(f.session.id, "new-user", { role: "user", content: "继续说" });
}

function expectSameBoundedTurn(initial: any, retried: any) {
  expect(retried.input ?? retried.messages).toEqual(initial.input ?? initial.messages);
  expect(retried.system).toEqual(initial.system);
  expect(JSON.stringify(retried)).toContain("cyrene_compaction_checkpoint");
  const cap = (body: any) => body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens;
  expect(cap(initial)).toBeGreaterThan(0);
  expect(cap(retried)).toBe(cap(initial));
}

describe("headless model service", () => {
  it.each(["draft","edited","cancelled","unconfirmed","off","long","lateToggle","readError"] as const)(
    "web chat only records the turn that reached the user (%s)", async scenario=>{
      const response = scenario==="long" ? "这是她认真答应会继续读完的故事。".repeat(45) : "记得呀。";
      const f=await fixture("openai",{responseTexts:[response]});
      const persona=new WebPersonaRuntime(f.data);
      const write=vi.spyOn(RelationshipLogStore.prototype,"recordTurn");
      const prepare=vi.spyOn(persona,"prepareWebTurn");
      const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
      try {
        const id=f.session.id, runId="run-success";
        await f.store.patchMessage(id,"assistant",{runSnapshot:{status:"running",runId,updatedAt:Date.now()}});
        if (scenario==="off") await f.store.patchSettings("config",{memoryMode:"off"});
        if (scenario==="readError") prepare.mockImplementationOnce(()=>{throw Error("fixture");});
        let save:(()=>Promise<void>)|undefined;
        const result=await requestSessionModel(f.store,id,scenario==="unconfirmed" ? "另外的原文" : "你好",{
          persona,currentUserText:"你好",webRun:{assistantId:"assistant",runId,afterCommit:hook=>{save=hook;}},
        });
        expect(result.text).toBe(response);
        expect(write).not.toHaveBeenCalled();
        if(scenario==="lateToggle") await f.store.patchSettings("config",{memoryMode:"off"});
        if(scenario!=="draft") await f.store.patchMessage(id,"assistant",{
          content:scenario==="edited" ? response+"变动" : response,runSnapshot:{status:"terminal",runId,
            terminalStatus:scenario==="cancelled" ? "cancelled" : "success",updatedAt:Date.now()},
        });
        await save?.();
        if(scenario==="long"){
          expect(write).toHaveBeenCalledOnce();
          expect(write).toHaveBeenCalledWith(expect.objectContaining({excludeContinuity:true,userText:"你好",assistantText:response}));
          const saved=await write.mock.results[0].value;
          expect(saved).toMatchObject({continuity:"off",webUserId:"user"});
          expect(saved.assistantText).toBe(response.slice(0,500)+"...");
        } else expect(write).not.toHaveBeenCalled();
      } finally {write.mockRestore();prepare.mockRestore();warn.mockRestore();}
    });
  it.each(["conversation", "recipient"] as const)(
    "independent Web only recalls an interest across chats with both grants (%s at source)", async original => {
      const response = "我想学摄影，想从第一张树影开始。";
      const f = await fixture("openai", { responseTexts:[response] });
      const source = f.session.id;
      const runId = "private-web-interest";
      const persona = new WebPersonaRuntime(f.data, {store:f.store});
      await persona.updateRelationshipPreferences({conversationContinuity:original});
      const text = "你想试试摄影吗？";
      await f.store.patchMessage(source, "user", {content:text, modelContext:text});
      await f.store.patchMessage(source, "assistant", {runSnapshot:{runId, status:"running", updatedAt:Date.now()}});
      let commit: (() => Promise<void>) | undefined;
      const result = await requestSessionModel(f.store, source, text, {
        persona, currentUserText:text, webRun:{runId, assistantId:"assistant", afterCommit:save => {commit=save;}},
      });
      await f.store.patchMessage(source, "assistant", {content:result.text, runSnapshot:{
        runId, status:"terminal", terminalStatus:"success", updatedAt:Date.now(),
      }});
      await commit!();
      await persona.updateRelationshipPreferences({conversationContinuity:"recipient"});
      const store = new WebStore(f.data);
      const next = await store.create({identityId:null, mode:"chat"});
      await store.updateSession(next.id, {modelProfileId:"chosen", model:"session-model"});
      // A real request after reopening the store. The original two bubbles must
      // stay in their chat even when the projected interest may be used.
      const prompt = "你以前喜欢摄影吗？";
      const ask = async () => {
        await requestSessionModel(store, next.id, prompt, {currentUserText:prompt});
        const request = JSON.stringify(f.requests.at(-1)!.body);
        expect(request).not.toContain("第一张树影");
        return request.includes("两人聊到");
      };
      expect(await ask()).toBe(original === "recipient");
      if (original !== "recipient") return;
      const changed = new WebPersonaRuntime(f.data, {store});
      await changed.updateRelationshipPreferences({conversationContinuity:"conversation"});
      expect(await ask()).toBe(false);
      await changed.updateRelationshipPreferences({conversationContinuity:"recipient"});
      expect(await ask()).toBe(true);
      await store.patchMessage(source,"user",{channelSource:{channel:"wechat",chatType:"group"}});
      expect(await ask()).toBe(false);
      await store.patchMessage(source,"user",{channelSource:undefined});
      await store.patchMessage(source,"assistant",{content:"我改主意了。"});
      expect(await ask()).toBe(false);
      await store.patchMessage(source,"assistant",{content:result.text});
      expect(await ask()).toBe(true);
      await store.patchMessage(next.id,"bound",{role:"user",content:prompt,channelSource:{channel:"wechat",chatType:"private"}});
      expect(await ask()).toBe(false);
      await store.patchMessage(next.id,"bound",{channelSource:undefined});
      expect(await ask()).toBe(true);
      expect(await store.delete(source)).toBe(true);
      expect(await ask()).toBe(false);
    });
  it("only carries a web exchange across restart after both messages are committed and still agree", async () => {
    const f = await fixture("openai", { responseTexts: ["现在就开始好奇了。"] });
    const userText = "我给你准备了个东西，暂时不能告诉你。";
    const runId = "real-server-run";
    const id = f.session.id;
    await f.store.patchMessage(id, "user", { content:userText, modelContext:userText });
    await f.store.patchMessage(id, "assistant", { runSnapshot:{runId, status:"running", updatedAt:Date.now()} });
    let commit: (() => Promise<void>) | undefined;
    const result = await requestSessionModel(f.store, id, userText, { currentUserText:userText,
      webRun: { runId, assistantId:"assistant", afterCommit: save => { commit = save; } } });
    const ask = async () => {
      const persona = new WebPersonaRuntime(f.data);
      const { config, settings, session } = await resolveWebModel(f.store, {sessionId:id});
      const built = await persona.build({session:session!, settings, config, prompt:"还好奇吗？", currentUserText:"还好奇吗？"});
      return JSON.stringify(built.messages);
    };
    expect(commit).toBeTypeOf("function");
    expect(await ask()).not.toContain("【还记挂的一件小事】");
    const success = {runId, status:"terminal" as const, terminalStatus:"success" as const, updatedAt:Date.now()};
    await f.store.patchMessage(id, "assistant", {content:result.text, runSnapshot:success});
    await commit!();
    expect(await ask()).toContain("【还记挂的一件小事】");
    await f.store.patchMessage(id, "assistant", {runSnapshot:{...success, terminalStatus:"cancelled"}});
    expect(await ask()).not.toContain("【还记挂的一件小事】");
    await f.store.patchMessage(id, "assistant", {runSnapshot:{...success, runId:"different"}});
    expect(await ask()).not.toContain("【还记挂的一件小事】");
    await f.store.patchMessage(id, "assistant", {runSnapshot:success, content:"我不想知道了。"});
    expect(await ask()).not.toContain("【还记挂的一件小事】");
    await f.store.patchMessage(id, "assistant", {content:result.text});
    await f.store.patchMessage(id, "user", {content:"今天不聊了。", modelContext:"今天不聊了。"});
    expect(await ask()).not.toContain("【还记挂的一件小事】");
    await f.store.patchMessage(id, "user", {content:userText, modelContext:userText});
    await writeFile(path.join(f.data, "memory.json"), JSON.stringify({forgetting:{sourceKeys:[JSON.stringify([id,"assistant"])]}}));
    expect(await ask()).not.toContain("【还记挂的一件小事】");
  });
  it.each(["openai", "anthropic", "responses"] as const)("%s 独立检查后只发送最终重写，不暴露初稿与检查 JSON", async transport => {
    const seen: UnifiedStreamDelta[] = [];
    const f = await fixture(transport, { toneReviewEnabled: true,
      responseTexts: ["你肯定有心事，想说话我就听。", '{"needsRewrite":true,"reason":"脑补心事和陪伴说明"}', "还醒着呀，小橘。"],
      onRequest: number => { if (number > 1) expect(seen).toHaveLength(0); },
    });
    const result = await requestSessionModel(f.store, f.session.id, "睡不着。", { onDelta: delta => seen.push(delta) });
    expect(result.text).toBe("还醒着呀，小橘。");
    expect(result.assistantMessage.content).toBe(result.text);
    expect(result.assistantMessage.providerReplay).toBeUndefined();
    expect(result.assistantMessage.rawAssistant).toBeUndefined();
    expect(seen).toEqual([{ type: "text_delta", delta: result.text }]);
    expect(f.requests).toHaveLength(3);
    for (const auxiliary of f.requests.slice(1)) {
      expect(auxiliary.body.tools ?? []).toHaveLength(0);
      expect(JSON.stringify(auxiliary.body)).toContain("睡不着");
    }
  });

  it("独立检查通过不重写，检查格式错误保留初稿", async () => {
    for (const check of ['{"needsRewrite":false}', "not json"]) {
      const f = await fixture("responses", { toneReviewEnabled: true, responseTexts: ["喜欢你呀♪", check] });
      const seen: UnifiedStreamDelta[] = [];
      expect((await requestSessionModel(f.store, f.session.id, "想你了", { onDelta: delta => seen.push(delta) })).text).toBe("喜欢你呀♪");
      expect(f.requests).toHaveLength(2);
      expect(seen).toEqual([{ type: "text_delta", delta: "喜欢你呀♪" }]);
    }
  });
  it("同一大窗口档案在官方 qwen-max 上按 32K 分片并重建，在自定义同名中转上使用档案", async () => {
    const f = await fixture("openai");
    await addOversizedHistory(f);
    const model = "qwen-max";
    const selected = { ...f.profile, model, models: [model], contextWindowTokens: 256_000 };
    const official = "https://dashscope.aliyuncs.com/compatible-mode/v1";
    await f.store.setModelProfiles([{ ...selected, baseUrl: official }], "chosen");
    await f.store.updateSession(f.session.id, { model });
    const fetchLocal = globalThis.fetch;
    const redirect = vi.spyOn(globalThis, "fetch").mockImplementation((url, init) => {
      const service = new URL(String(url)).origin;
      if (service !== new URL(official).origin && service !== new URL(f.profile.baseUrl).origin) throw new Error("unexpected test endpoint");
      return fetchLocal(f.profile.baseUrl + "/chat/completions", init);
    });
    try {
      expect((await resolveWebModel(f.store, { sessionId: f.session.id })).config.contextWindowTokens).toBe(32_768);
      await requestSessionModel(f.store, f.session.id, "继续说");
      const bodies = f.requests.map(entry => entry.body);
      expect(bodies.length).toBeGreaterThan(2);
      for (const segment of bodies.slice(0, -1)) {
        const bytes = segment.messages.reduce((size: number, message: { content: string }) => size + Buffer.byteLength(message.content), 0);
        expect(bytes + segment.max_tokens + 1024 + 16).toBeLessThanOrEqual(32_768);
      }
      expect(JSON.stringify(bodies.at(-1).messages)).toContain("cyrene_compaction_checkpoint");
      await f.store.setModelProfiles([selected], "chosen");
      expect((await resolveWebModel(f.store, { sessionId: f.session.id })).config.contextWindowTokens).toBe(256_000);
      await requestSessionModel(f.store, f.session.id, "继续说");
      expect(f.requests).toHaveLength(bodies.length + 1);
      expect(JSON.stringify(f.requests.at(-1)!.body.messages)).not.toContain("cyrene_compaction_checkpoint");
    } finally { redirect.mockRestore(); }
  });

  it("独立 Web 按请求的档案应用开关，两个并发服务互不覆盖", async () => {
    const [custom, preset] = await Promise.all([fixture("openai"), fixture("anthropic")]);
    await Promise.all([custom.store.patchSettings("config", { disableMaxToken: true }), preset.store.patchSettings("config", { disableMaxToken: true })]);
    await custom.store.setModelProfiles([{ ...custom.profile, provider: CUSTOM_ENDPOINT_PROVIDERS.local }], "chosen");
    await preset.store.setModelProfiles([{ ...preset.profile, provider: "Claude（Anthropic）" }], "chosen");
    await Promise.all([requestSessionModel(custom.store, custom.session.id, "你好"), requestSessionModel(preset.store, preset.session.id, "你好")]);
    expect(custom.requests[0].body).not.toHaveProperty("max_tokens");
    expect(preset.requests[0].body.max_tokens).toBeGreaterThan(0);
    await custom.store.patchSettings("config", { disableMaxToken: false });
    await requestSessionModel(custom.store, custom.session.id, "再来一轮");
    expect(custom.requests.at(-1)!.body.max_tokens).toBeGreaterThan(0);
  });

  it("Web 视觉设置往返保留窗口，连接检查遵守已保存档案并发送实际图片和限额", async () => {
    const f = await fixture("openai");
    const vision = { baseUrl: f.profile.baseUrl, model: "vlm-test", apiKey: "fixture-only", contextWindowTokens: 8192 };
    await f.store.patchSettings("config", { vision });
    const reopened = new WebStore(f.data);
    expect((await reopened.getPublicSettings()).config.vision).toMatchObject({ apiKey: "", hasApiKey: true, contextWindowTokens: 8192 });
    await expect(reopened.patchSettings("config", { vision: { ...vision, contextWindowTokens: 1024 } })).rejects.toThrow("4096");
    const saved = (await reopened.getSettings()).config.vision as Record<string, unknown>;
    const profiles = [{ ...f.profile, models: [vision.model], modelOptions: { [vision.model]: { contextWindowTokens: 4096 } } }];
    expect(await testVisionModel(saved, 4000, profiles)).toMatchObject({ ok: false, error: expect.stringContaining("容量") });
    expect(f.requests).toHaveLength(0);
    expect(await testVisionModel(saved, 4000)).toMatchObject({ ok: true, sample: "真实的模型回复" });
    expect(f.requests).toHaveLength(1);
    expect(f.requests[0].body).toMatchObject({ model: vision.model, max_tokens: 512 });
    expect(f.requests[0].body.messages[0].content).toContainEqual(expect.objectContaining({ type: "image_url" }));
  });

  it.each(["openai", "anthropic", "responses"] as const)("%s 渠道压缩后遇到明确拒绝非流式的 400，只以同一额度改用 SSE 一次", async transport => {
    const f = await fixture(transport, { streamRequired: true });
    await addOversizedHistory(f);
    const result = await requestSessionModel(f.store, f.session.id, "继续说", { channel: "wechat" });
    expect(result.text).toBe("真实的模型回复");
    const bodies = f.requests.map(entry => entry.body);
    expect(bodies.length).toBeGreaterThan(3);
    expect(bodies.slice(0, -2).filter(body => !body.stream)).toHaveLength(transport === "openai" ? 1 : 0);
    const [initial, retried] = bodies.slice(-2);
    expect(initial.stream).not.toBe(true);
    expect(retried.stream).toBe(true);
    expectSameBoundedTurn(initial, retried);
  });

  it.each(["openai", "anthropic", "responses"] as const)("%s 浏览器压缩后遇到明确拒绝流式的 422，只以同一额度改用 JSON 并各显示一次推理和正文", async transport => {
    const f = await fixture(transport, { jsonRequired: true, reasoning: true });
    await addOversizedHistory(f);
    const deltas: UnifiedStreamDelta[] = [];
    const result = await requestSessionModel(f.store, f.session.id, "继续说", { onDelta: delta => deltas.push(delta) });
    expect(result).toMatchObject({ text: "真实的模型回复", thinking: "reason" });
    expect(deltas).toEqual([{ type: "reasoning_delta", delta: "reason" }, { type: "text_delta", delta: result.text }]);
    const bodies = f.requests.map(entry => entry.body);
    expect(bodies.length).toBeGreaterThan(3);
    expect(bodies.slice(0, -2).filter(body => body.stream)).toHaveLength(transport === "openai" ? 0 : 1);
    const [initial, retried] = bodies.slice(-2);
    expect(initial.stream).toBe(true);
    expect(retried.stream).not.toBe(true);
    expectSameBoundedTurn(initial, retried);
  });

  it("Responses 已返回 200 后，即使网关给错响应格式也不会再次生成", async () => {
    const f = await fixture("responses", { unexpectedSse: true });
    await expect(requestSessionModel(f.store, f.session.id, "你好")).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
  });

  it.each(["before-text", "after-text"] as const)("HTTP 200 中的错误事件即使写着不支持流式，也不会重发：%s", async streamFailure => {
    const f = await fixture("responses", { streamFailure, streamFailureCode: "invalid_request" });
    const text: string[] = [];
    await expect(requestSessionModel(f.store, f.session.id, "你好", {
      onDelta(delta) { if (delta.type === "text_delta") text.push(delta.delta); },
    })).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
    expect(text.join("")).toBe(streamFailure === "before-text" ? "" : "真实的模型回复");
  });

  it("浏览器收到增量后取消，后续流错误不会触发 JSON 重发", async () => {
    const f = await fixture("responses", { streamFailure: "after-text" });
    const controller = new AbortController();
    await expect(requestSessionModel(f.store, f.session.id, "你好", { signal: controller.signal,
      onDelta(delta) { if (delta.type === "text_delta") controller.abort(); },
    })).rejects.toThrow(/取消|超时/);
    expect(f.requests).toHaveLength(1);
  });

  it("Responses 摘要遇到 HTTP 200 内的流错误也不会重发", async () => {
    const f = await fixture("responses", { streamFailure: "before-text" });
    await addOversizedHistory(f);
    const failure = await requestSessionModel(f.store, f.session.id, "继续说").catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(f.requests.map(entry => entry.body.stream), String(failure)).toEqual([true]);
  });

  it("摘要流在任何输出前明确报告过载时保留既有重试", async () => {
    const f = await fixture("responses", { overloadFirstRequest: true });
    await addOversizedHistory(f);
    await expect(requestSessionModel(f.store, f.session.id, "继续说")).resolves.toMatchObject({ text: "真实的模型回复" });
    const [first, second] = f.requests;
    expect(first.body.stream).toBe(true);
    expect(second.body).toEqual(first.body);
  });

  it("普通模型错误中的 upstream 不会触发 Web 流式重发", async () => {
    const f = await fixture("openai", { status: 400, statusMessage: "upstream model not supported" });
    await expect(requestSessionModel(f.store, f.session.id, "你好", { onDelta() {} })).rejects.toThrow();
    expect(f.requests).toHaveLength(1);
  });

  it("sends the saved thinking effort through the real SDK wire request", async () => {
    const f = await fixture("responses");
    await f.store.setModelProfiles([{ ...f.profile, provider: "ChatGPT（OpenAI）", model: "gpt-6.1-sol", models: ["gpt-6.1-sol"], reasoning: { mode: "on", effort: "high" } }], "chosen");
    await f.store.updateSession(f.session.id, { model: "gpt-6.1-sol" });
    await requestSessionModel(f.store, f.session.id, "你好", { onDelta() {} });
    expect(f.requests[0].body.reasoning).toMatchObject({ effort: "high" });
  });

  it("uses a local function for Web image generation without exposing image credentials to the text model", async () => {
    const f = await fixture("responses");
    await f.store.setModelProfiles([{
      ...f.profile,
      provider: "ChatGPT（OpenAI）",
      model: "gpt-6-astra",
      models: ["gpt-6-astra"],
      explicitTransport: "responses",
      imageGeneration: { enabled: true, model: "gpt-image-2", baseUrl: f.profile.baseUrl + "/pictures/responses",
        apiKey: "image-only", responsesModel: "image-relay" },
    }], "chosen");
    await f.store.updateSession(f.session.id, { model: "gpt-6-astra" });
    await requestSessionModel(f.store, f.session.id, "给我一张昔涟自拍");
    expect(f.requests[0].body.tools).toContainEqual(expect.objectContaining({
      type: "function", name: "image_generation",
    }));
    expect(JSON.stringify(f.requests[0].body)).toContain("昔涟图片生成约束");
    expect(JSON.stringify(f.requests[0].body)).toContain("拍摄原因");
    expect(JSON.stringify(f.requests[0].body)).toContain("正在做");
  });

  it("persists a Web selfie image and returns a browser attachment", async () => {
    const f = await fixture("responses", { generatedImage: true });
    await f.store.setModelProfiles([{
      ...f.profile,
      provider: "ChatGPT（OpenAI）",
      model: "gpt-6-astra",
      models: ["gpt-6-astra"],
      explicitTransport: "responses",
      imageGeneration: { enabled: true, model: "gpt-image-2", baseUrl: f.profile.baseUrl + "/pictures/responses",
        apiKey: "image-only", responsesModel: "image-relay", responsesClient:{mode:"standard",version:"2.3.4"} },
    }], "chosen");
    await f.store.updateSession(f.session.id, { model: "gpt-6-astra" });
    const result = await requestSessionModel(f.store, f.session.id, "给我一张昔涟自拍", { media: new WebMediaStore(f.data) });
    expect(result.text).toBe("");
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1].url).toBe("/v1/pictures/responses");
    expect(f.requests[0].headers).not.toHaveProperty("x-codex-window-id");
    expect(f.requests[1].headers).toMatchObject({originator:"Codex Desktop",version:"2.3.4",authorization:"Bearer image-only",
      "user-agent":expect.stringContaining("Codex Desktop/2.3.4"),"x-codex-window-id":expect.any(String)});
    expect(f.requests[1].body).toMatchObject({ model: "image-relay", tools: [{ type: "image_generation", model: "gpt-image-2.5-flare" }] });
    expect(JSON.stringify(f.requests[1].body)).not.toContain("你好");
    expect(result.generatedAttachments).toHaveLength(1);
    expect(result.generatedAttachments?.[0]).toMatchObject({ source: "model", previewUrl: expect.stringContaining("/api/media/files/") });
  });
  it("forwards channel attachments as model context and image blocks", async () => {
    const f = await fixture("openai");
    const imagePath = path.join(f.data, "incoming.png");
    await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    await requestSessionModel(f.store, f.session.id, "看一下", {
      attachments: [{ name: "说明.txt", text: "用户通过微信发送了文件：/tmp/说明.txt" }],
      imageAttachments: [{ name: "截图.png", filePath: imagePath, mime: "image/png" }],
    });
    const payload = JSON.stringify(f.requests[0].body);
    expect(payload).toContain("【本轮附件内容】");
    expect(f.requests[0].body.messages.at(-1).content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "image_url" }),
    ]));
  });

  it("uses the session model's smaller window and stops an oversized current turn before HTTP", async () => {
    const f = await fixture("openai");
    await f.store.setModelProfiles([{ ...f.profile, contextWindowTokens: 64_000,
      modelOptions: { "session-model": { contextWindowTokens: 4096 } } }], "chosen");
    await expect(requestSessionModel(f.store, f.session.id, "🚀".repeat(2200))).rejects.toThrow("模型输入容量");
    expect(f.requests).toHaveLength(0);
  });

  it("summarizes oversized Web history on the chosen model and retains the original conversation", async () => {
    const f = await fixture("openai");
    await f.store.setModelProfiles([{ ...f.profile, contextWindowTokens: 32_768 }], "chosen");
    const log = "74ab1df3c09be62a".repeat(3000);
    await f.store.patchMessage(f.session.id, "old-log", { role: "model", content: log, at: 10 });
    const before = await f.store.get(f.session.id);
    await requestSessionModel(f.store, f.session.id, "继续上一个任务");
    expect(f.requests.length).toBeGreaterThan(2);
    expect(f.requests.every(r => r.body.model === "session-model")).toBe(true);
    const last = f.requests.at(-1)!.body;
    expect(JSON.stringify(last.messages)).toContain("cyrene_compaction_checkpoint");
    expect(JSON.stringify(last.messages)).not.toContain(log);
    expect(last.messages.at(-1).content).toContain("继续上一个任务");
    expect((await f.store.get(f.session.id))?.messages).toEqual(before?.messages);
  });
  it.each(["openai", "anthropic", "responses"] as const)("uses the %s protocol, selected profile/model, and one copy of the user turn", async transport => {
    const f = await fixture(transport);
    const deltas: string[] = [];
    const result = await requestSessionModel(f.store, f.session.id, "你好", { onDelta: delta => { if (delta.type === "text_delta") deltas.push(delta.delta); } });
    expect(result.text).toBe("真实的模型回复"); expect(deltas.join("")).toBe(result.text);
    expect(f.requests[0].body.model).toBe("session-model");
    expect(f.requests[0].url).toBe(transport === "openai" ? "/v1/chat/completions" : transport === "anthropic" ? "/v1/messages" : "/v1/responses");
    const history = f.requests[0].body.messages ?? f.requests[0].body.input;
    const userTextBlocks = history.filter((message: any) => message.role === "user").flatMap((message: any) => typeof message.content === "string" ? [message.content] : message.content.map((block: any) => block.text ?? ""));
    expect(userTextBlocks.filter((text: string) => /(?:^|\n\n)你好$/.test(text))).toHaveLength(1);
    expect(userTextBlocks.some((text: string) => text.includes("<runtime_context>"))).toBe(true);
    expect(userTextBlocks.at(-1)).toMatch(/(?:^|\n\n)你好$/);
    const payload = JSON.stringify(f.requests[0].body);
    expect(payload).toContain("更换底层模型不等于更换昔涟");
    expect(payload).toContain("不要主动讲解模型");
    expect(history.some((message: any) => message.role === "assistant")).toBe(false);
  });
  it("sends saved persona style and user context to the provider and records a successful turn", async () => {
    const f = await fixture("openai");
    const features = new WebFeatureStore(f.data);
    await features.patchProfile({ callPreference: "小夏" });
    await features.patchMemory({ l1: { currentProject: "小夏的菜园" } });
    await requestSessionModel(f.store, f.session.id, "你好", { styleId: "healing" });
    const payload = JSON.stringify(f.requests[0].body);
    expect(payload).toContain("小夏的菜园");
    expect(payload).toContain("称呼偏好：小夏");
    expect(payload).toContain("[表达风格]");
    const { RelationshipLogStore } = await import("../main/relationship/relationship-log-core");
    const relationship = new RelationshipLogStore(path.join(f.data, "relationship-log.json"));
    expect(JSON.parse(await relationship.exportData()).entries).toHaveLength(1);
  });
  it("does not replace delayed replies with a local fallback", async () => {
    const f = await fixture("openai", { delay: 1800 });
    expect((await requestSessionModel(f.store, f.session.id, "你好")).text).toBe("真实的模型回复");
  });
  it("reports provider errors and aborts active requests", async () => {
    const failed = await fixture("openai", { status: 401 });
    expect(await testModel(failed.profile, 5000)).toMatchObject({ ok: false });
    await expect(requestSessionModel(failed.store, failed.session.id, "你好")).rejects.toThrow();
    const delayed = await fixture("openai", { delay: 5000 });
    const controller = new AbortController(); const request = requestSessionModel(delayed.store, delayed.session.id, "你好", { signal: controller.signal });
    setTimeout(() => controller.abort(), 50); await expect(request).rejects.toThrow(/取消|超时/);
  });
  it("aligns known MiniMax bases while preserving custom gateways and explicit protocols", () => {
    expect(modelConfig({ model: "gpt-6.1-sol", baseUrl: "https://relay.test/v1", explicitTransport: "responses", responsesNative: false }).responsesNative).toBe(false);
    expect(modelConfig({ provider: "MiniMax（稀宇科技）", model: "MiniMax-M3", baseUrl: "https://api.minimaxi.com/v1", explicitTransport: "anthropic" }).baseUrl).toBe("https://api.minimaxi.com/anthropic");
    expect(modelConfig({ model: "custom", baseUrl: "https://example.com/custom/v1", explicitTransport: "anthropic" }).baseUrl).toBe("https://example.com/custom/v1");
  });
});
