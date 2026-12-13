import { afterEach, describe, expect, it, vi } from "vitest";
import { streamEvents } from "../orchestrator/vendors/sdk-stream/model-fixtures";
import { runProactiveModel } from "./proactive-model";

vi.mock("../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));

const refusal = "Stream must be set to true";
const input = {
  settings: { provider: "自定义", baseUrl: "https://fixture.invalid/v1", model: "test", apiKey: "test-only",
    explicitTransport: "responses" as const },
  timeoutMs: 5_000,
  messages: [{role:"system" as const, content:"只在合适的时候开口。"}, {role:"user" as const,content:"还想问当时那件事吗？"}],
};
afterEach(() => vi.unstubAllGlobals());

describe("compatibility of optional outreach with a streaming-only model", () => {
  it.each(["decision","message"] as const)("receives the complete %s, with no tools and no duplicate attempt", async parse => {
    const requests: Record<string,unknown>[] = [];
    const text = parse === "decision" ? '{"decision":"hold","resumeOn":"user_message"}' : "我还挺好奇那圈白边的。";
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const body=JSON.parse(init.body);
      requests.push(body);
      if(!body.stream) return new Response(JSON.stringify({error:{message:refusal}}),{status:400});
      const events=streamEvents("responses", {text});
      return new Response(events.map(e=>"event: "+e.type+"\ndata: "+JSON.stringify(e)+"\n\n").join(""),
        {status:200,headers:{"Content-Type":"text/event-stream"}});
    }));
    const result=await runProactiveModel({...input,parse});
    expect(requests.map(r => Boolean(r.stream))).toEqual([true]);
    for (const body of requests) {
      expect(body.tools ?? []).toEqual([]);
      expect(JSON.stringify(body)).toContain("当时那件事");
    }
    expect(result).toEqual(parse === "decision" ? {kind:"hold",resumeOn:"user_message"} : {kind:"send",text});
  });

  it.each([[400,"bad model"], [500,refusal], [429,refusal], [401,refusal], [200,"{"]] as const)(
    "never resubmits a response with status %s and body %s", async (status,body) => {
      const send=vi.fn(async () => new Response(body,{status}));
      vi.stubGlobal("fetch", send);
      expect((await runProactiveModel(input)).kind).not.toBe("send");
      expect(send).toHaveBeenCalledTimes(1);
    });
  it("never bypasses a custom transport", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    const fetchFn = vi.fn(async () => new Response(refusal,{status:422}));
    expect(await runProactiveModel({...input,fetchFn})).toEqual({kind:"error",reason:"http_422"});
    expect(send).not.toHaveBeenCalled();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
