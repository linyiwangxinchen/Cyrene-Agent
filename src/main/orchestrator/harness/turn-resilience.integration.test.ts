import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { createConversationBridge } from "../../conversation-bridge/runtime";
import { BridgeWatchStore } from "../../conversation-bridge/watch-store";
import { RunSteering } from "./run-steering";
import { runCyreneHarness } from "./cyrene-harness";
import type { HarnessEvent, HarnessInput } from "./types";
import type { ToolDefinition } from "../tools/registry/tool-registry";
import { ToolExecutionError } from "../tools/registry/tool-execution-error";
import { ExecutionLedger } from "../execution-ledger";
import { sseResponse, streamEvents } from "../vendors/sdk-stream/model-fixtures";

vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: () => "unused" } }));
vi.mock("../../chats/chats-store", () => ({}));
vi.mock("../../chats/chats-ipc", () => ({ broadcastChatsChanged: vi.fn() }));
vi.mock("../../conversation-bridge/routing", () => ({}));
afterEach(() => vi.unstubAllGlobals());

function scenario(execute: ToolDefinition["execute"], effectKind: ToolDefinition["effectKind"] = "read") {
  const events: HarnessEvent[] = [];
  const start = vi.fn(), commit = vi.fn(), assistant = vi.fn(async () => "entry");
  const input: HarnessInput = {
    systemPrompt: "测试", messages: [{ role: "user", content: "天气" }],
    tools: [{ id: "weather", name: "天气", description: "查询天气", enabled: true, effectKind,
      inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }, execute }],
    vendorConfig: { provider: "custom", baseUrl: "https://provider.test/v1", model: "model-test", apiKey: "fixture", explicitTransport: "openai" },
    config: { modelRequestMaxRetries: 2, modelRequestIdleTimeoutMs: 4_000, totalTimeoutMs: 10_000 },
    executionLedger: new ExecutionLedger(),
    transcriptSink: { appendAssistant: assistant, appendToolStarted: start, appendToolResult: commit, closeInterruption: async () => {} },
    onEvent: event => events.push(event),
  };
  return { input, events, start, commit, assistant };
}

function mockToolRun() {
  const network = vi.fn()
    .mockResolvedValueOnce(sseResponse(streamEvents("openai", { tool: true, text: "" }), true))
    .mockResolvedValueOnce(sseResponse(streamEvents("openai", { text: "完成" }), true));
  vi.stubGlobal("fetch", network);
  return network;
}

describe("bounded turn recovery with real SDK and dispatcher", () => {
  it.each(["draft", "backoff", "tool"] as const)("steers an active %s without repeating or starting an obsolete write", async stage => {
    const gate = new RunSteering();
    const queue: Array<{ id: string; rawContent: string }> = [];
    const guide = () => gate.submit("correction", "改为只读", async () => {
      queue.push({ id: "correction", rawContent: "改为只读" });
      return { ok: true };
    }, async () => ({ ok: true }));
    const execute = vi.fn(async () => { await guide(); return "已写入"; });
    const { input, events, start, commit, assistant } = scenario(execute, "mutation");
    const requests: string[] = [];
    let resolveStalled!: () => void;
    const stall = new Promise<void>(resolve => { resolveStalled = resolve; });
    const network = vi.fn(async (_url: unknown, init: RequestInit) => {
      requests.push(String(init.body));
      if (requests.length === 1) {
        if (stage === "backoff") return new Response("temporarily unavailable", { status: 503, headers: { "Retry-After": "6" } });
        if (stage === "draft") {
          void guide();
          // The provider ignores AbortSignal. A late tool proposal still must not dispatch.
          await stall;
        }
        return sseResponse(streamEvents("openai", { tool: true, text: "" }), true);
      }
      return sseResponse(streamEvents("openai", { text: "收到" }), true);
    });
    vi.stubGlobal("fetch", network);
    input.vendorConfig.imageGeneration = { enabled: true, model: "fixture-image" };
    input.steering = gate;
    input.pollRunAdjustments = async () => queue.splice(0);
    input.onEvent = event => {
      events.push(event);
      if (stage === "backoff" && event.type === "model_retry" && event.status.phase === "waiting") void guide();
    };
    try {
      const result = await runCyreneHarness(input);
      expect(result.finalAnswer).toBe("收到");
      expect(network).toHaveBeenCalledTimes(2);
      expect(requests[1]).toContain("改为只读");
      expect(events.filter(event => event.type === "run_adjustment")).toHaveLength(1);
      expect(execute).toHaveBeenCalledTimes(stage === "tool" ? 1 : 0);
      expect(start).toHaveBeenCalledTimes(stage === "tool" ? 1 : 0);
      expect(commit).toHaveBeenCalledTimes(stage === "tool" ? 1 : 0);
      expect(assistant).toHaveBeenCalledTimes(stage === "tool" ? 2 : 1);
      expect(await guide()).toMatchObject({ ok: false, error: "no-active-run" });
    } finally {
      resolveStalled();
    }
  }, 4_000);

  it.each(["first-call", "forwarded", "approval", "admission-failed", "before-start", "record-start"] as const)(
    "commits all receipts but fences obsolete writes during %s", async stage => {
      const steering = new RunSteering();
      const queue: Array<{ id: string; rawContent: string }> = [];
      const submit = () => steering.submit("change", "先不要写入", async () => {
        await new Promise(resolve => setTimeout(resolve, 10));
        if (stage === "admission-failed") return { ok: false };
        queue.push({ id: "change", rawContent: "先不要写入" });
        return { ok: true };
      }, async () => ({ ok: true }));
      const execute = vi.fn(async () => {
        if (stage === "first-call" || stage === "admission-failed") void submit();
        if (stage === "forwarded") {
          const bridge=createConversationBridge({
            store:new BridgeWatchStore("unused"),isOwner:()=>true,requesterContext:async()=>null,
            targets:async()=>[{id:"conversation:work",kind:"conversation",conversationId:"work",label:"Work"}],
            validateTarget:async()=>true,instructionExists:async()=>false,
            snapshot:async id=>({conversationId:id,title:id,status:"running",updatedAt:1,summary:"",
              mode:id==="work"?"work":"chat",runId:id+"-1"}),
            deliver:async()=>{throw Error("unexpected send");},
            enqueue:async()=>{throw Error("missed steering");},kick:async()=>{},changed:()=>{},
            steer:async (chat,id,runId,text)=>{
              expect([chat,runId]).toEqual(["work","work-1"]);
              return steering.submit(id,text,async()=>{queue.push({id,rawContent:text});return {ok:true};},async()=>({ok:true}));
            },
          });
          const result=await bridge.send({conversationId:"phone",runId:"phone-1",mode:"chat",userQuery:"告诉Work先不要写入"},
            {kind:"instruction",conversationId:"work",message:"先不要写入"});
          expect(result).toMatchObject({state:"queued",timing:"steer",runId:"work-1"});
        }
        return "已处理";
      });
      const { input, events, start, commit, assistant } = scenario(execute, "mutation");
      input.steering = steering;
      input.pollRunAdjustments = async () => queue.splice(0);
      if (stage === "approval") input.checkPermission = async () => { void submit(); return true; };
      if (stage === "before-start") assistant.mockImplementationOnce(async () => { await submit(); return "entry"; });
      if (stage === "record-start") start.mockImplementationOnce(async () => { await submit(); });
      const batch = streamEvents("openai", { text: "", tool: true });
      for (const event of batch) {
        const calls = (event as { choices?: Array<{ delta: { tool_calls?: Array<Record<string, unknown>> } }> }).choices?.[0].delta.tool_calls;
        if (calls) calls.push({ ...calls[0], index: 1, ...(calls[0].id ? { id: "call_second" } : {}) });
      }
      const network = vi.fn().mockResolvedValueOnce(sseResponse(batch, true))
        .mockResolvedValueOnce(sseResponse(streamEvents("openai", { text: "收到" }), true));
      vi.stubGlobal("fetch", network);
      expect((await runCyreneHarness(input)).finalAnswer).toBe("收到");
      const count = stage === "first-call" || stage === "forwarded" ? 1 : stage === "admission-failed" ? 2 : 0;
      expect(execute).toHaveBeenCalledTimes(count);
      expect(start).toHaveBeenCalledTimes(stage === "record-start" ? 1 : count);
      expect(commit.mock.calls.map(([entry]) => entry.outcome)).toEqual(
        [0, 1].map(index => index < count ? "success" : "not_executed"),
      );
      expect(events.filter(event => event.type === "runtime_feedback")).toHaveLength(count < 2 ? 1 : 0);
      const request = JSON.parse(String(network.mock.calls[1][1].body));
      expect(request.messages.filter((m: { role: string }) => m.role === "tool")
        .map((m: { tool_call_id: string }) => m.tool_call_id)).toEqual(["call_test", "call_second"]);
      if (stage === "forwarded") expect(request.messages.at(-1).content).toMatch(/转交的要求.*\n先不要写入$/u);
      else if (count < 2) expect(request.messages.at(-1).content).toBe("先不要写入");
    },
  );

  it("steering interrupts tool backoff while retaining the actual first failure", async () => {
    const execute = vi.fn().mockRejectedValue(Object.assign(new Error("busy"), { status: 429, retryAfterMs: 5000 }));
    const { input, commit } = scenario(execute);
    const gate = input.steering = new RunSteering();
    const queue: Array<{ id: string; rawContent: string }> = [];
    input.pollRunAdjustments = async () => queue.splice(0);
    input.onEvent = event => {
      if (event.type === "tool_retry") void gate.submit("id", "换个方式", async () => {
        queue.push({ id: "id", rawContent: "换个方式" });
        return { ok: true };
      }, async () => ({ ok: true }));
    };
    const network = mockToolRun();
    expect((await runCyreneHarness(input)).finalAnswer).toBe("完成");
    expect(execute).toHaveBeenCalledOnce();
    expect(commit.mock.calls[0][0].outcome).toBe("failure");
    expect(network.mock.calls[1][1].body).toContain("换个方式");
  }, 2500);

  it("uses only the latest correction for query-dependent authorization in the next tool round", async () => {
    const gate = new RunSteering();
    const queue: Array<{ id: string; rawContent: string }> = [];
    const observed: string[] = [];
    const { input } = scenario(async (_args, context) => {
      observed.push(context!.userQuery);
      if (observed.length === 1) await gate.submit("id", "只读", async () => {
        queue.push({ id: "id", rawContent: "只读" });
        return { ok: true };
      }, async () => ({ ok: true }));
      return "结果";
    });
    input.toolContext = { userQuery: "发出去", mode: "work" };
    input.steering = gate;
    input.pollRunAdjustments = async () => queue.splice(0);
    const next = JSON.parse(JSON.stringify(streamEvents("openai", { tool: true })).replaceAll("call_test", "again"));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(sseResponse(streamEvents("openai", { tool: true }), true))
      .mockResolvedValueOnce(sseResponse(next, true)).mockResolvedValueOnce(sseResponse(streamEvents("openai", { text: "结束" }), true)));
    expect((await runCyreneHarness(input)).finalAnswer).toBe("结束");
    expect(observed).toEqual(["发出去", "只读"]);
    expect(input.toolContext.userQuery).toBe("发出去");
  });

  it("a failed admission cannot cancel a model request", async () => {
    const steering = new RunSteering(), signal = steering.signal;
    const result = await steering.submit("id", "abc", async () => ({ ok: false }), async () => ({ ok: false }));
    expect(result.ok).toBe(false);
    expect(steering.signal).toBe(signal);
    expect(signal.aborted).toBe(false);
  });

  it("a real TCP reset after a visible delta retries only generation, even after one mutation", async () => {
    const execute = vi.fn(async () => "完成一次写入");
    const { input, events, start, commit, assistant } = scenario(execute, "mutation");
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (requests.length === 2) {
        const delta = streamEvents("openai", { text: "中断的部分" })[0];
        response.write(`data: ${JSON.stringify(delta)}\n\n`);
        setTimeout(() => response.destroy(), 120);
        return;
      }
      const packet = requests.length === 1 ? { tool: true, text: "" } : { text: "已恢复" };
      response.end(await sseResponse(streamEvents("openai", packet), true).text());
    });
    server.listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing loopback port");
      input.vendorConfig.baseUrl = `http://127.0.0.1:${address.port}/v1`;
      const result = await runCyreneHarness(input);
      expect(result.finalAnswer).toBe("已恢复");
      expect(requests).toHaveLength(3);
      expect(JSON.parse(requests[2]).messages).toEqual(JSON.parse(requests[1]).messages);
      expect(events.find(event => event.type === "model_retry")).toMatchObject({ status: {
        phase: "waiting", category: "NETWORK", discardDraft: true,
      } });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
      expect(assistant).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(assistant.mock.calls)).not.toContain("中断的部分");
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }, 15_000);

  it.each(["openai", "anthropic", "responses"] as const)("recovers a truncated %s stream with no terminal event", async transport => {
    const { input, events } = scenario(vi.fn());
    input.vendorConfig.explicitTransport = transport;
    const partial = streamEvents(transport, { text: "旧草稿" });
    const network = vi.fn()
      .mockResolvedValueOnce(sseResponse(partial.slice(0, transport === "anthropic" ? -2 : -1)))
      .mockResolvedValueOnce(sseResponse(streamEvents(transport, { text: "重新完成" }), transport === "openai"));
    vi.stubGlobal("fetch", network);
    const result = await runCyreneHarness(input);
    expect(result.finalAnswer).toBe("重新完成");
    expect(network).toHaveBeenCalledTimes(2);
    expect(events.find(event => event.type === "model_retry")).toMatchObject({ status: { discardDraft: true } });
  }, 10_000);

  it("recovers a transient read but emits a single tool card, start and result", async () => {
    const execute = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed", { cause: { code: "EPIPE" } }))
      .mockResolvedValueOnce("已查到结果");
    const { input, events, start, commit } = scenario(execute);
    const network = mockToolRun();
    const result = await runCyreneHarness(input);
    expect(result.finalAnswer).toBe("完成");
    expect(execute).toHaveBeenCalledTimes(2);
    expect(network).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    for (const type of ["tool_start", "tool_retry", "tool_end"]) expect(events.filter(event => event.type === type)).toHaveLength(1);
  });

  it("reclassifies each tool error and stops immediately on a permanent second failure", async () => {
    const execute = vi.fn().mockRejectedValueOnce(Object.assign(new Error("socket"), { code: "EAI_AGAIN" }))
      .mockRejectedValueOnce(new ToolExecutionError("DENIED", "denied", "permission_denied"));
    const { input, events } = scenario(execute);
    mockToolRun();
    await runCyreneHarness(input);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(events.filter(event => event.type === "tool_retry")).toHaveLength(1);
  });

  it.each(["external_side_effect", "mutation", "unknown"] as const)("never retries uncertain %s results", async kind => {
    const execute = vi.fn().mockRejectedValue(Object.assign(new Error("socket"), { code: "ECONNRESET" }));
    const { input, events } = scenario(execute, kind);
    mockToolRun();
    const result = await runCyreneHarness(input);
    expect(result.finalState.uncertainEffects).toHaveLength(1);
    expect(execute).toHaveBeenCalledOnce();
    expect(events.some(event => event.type === "tool_retry")).toBe(false);
  });

  it("blocks an identical new write after an ambiguous legacy receipt even when it asks for retry", async () => {
    const execute = vi.fn(async () => JSON.stringify({ success: false, retryable: true, error: "lost" }));
    const { input, events } = scenario(execute, "mutation");
    const network = vi.fn()
      .mockResolvedValueOnce(sseResponse(streamEvents("openai", { tool: true, text: "" }), true))
      .mockResolvedValueOnce(sseResponse(streamEvents("openai", { tool: true, text: "" }), true))
      .mockResolvedValueOnce(sseResponse(streamEvents("openai", { text: "请先核对" }), true));
    vi.stubGlobal("fetch", network);
    const result = await runCyreneHarness(input);
    expect(execute).toHaveBeenCalledOnce();
    expect(result.finalState.uncertainEffects).toHaveLength(1);
    expect(events.some(event => event.type === "tool_retry")).toBe(false);
  });

  it.each(["disabled", "duration", "cancel"] as const)("respects %s during tool retry", async reason => {
    const execute = vi.fn().mockRejectedValue(reason === "disabled"
      ? new ToolExecutionError("TIMEOUT", "timeout", "timeout", false)
      : Object.assign(new Error("busy"), { status: 429, retryAfterMs: reason === "duration" ? 20_000 : 2_000 }));
    const controller = new AbortController();
    const { input, events } = scenario(execute);
    input.signal = controller.signal;
    input.onEvent = event => {
      events.push(event);
      if (event.type === "tool_retry" && reason === "cancel") controller.abort();
    };
    mockToolRun();
    const result = await runCyreneHarness(input);
    expect(execute).toHaveBeenCalledOnce();
    if (reason === "cancel") expect(result.terminateReason).toBe("cancelled");
    else expect(events.some(event => event.type === "tool_retry")).toBe(false);
  });
});
