import { expect,it,vi,afterEach } from "vitest";
import type { ChatMessage, VendorConfig } from "../orchestrator/vendors/types";
import { runLifeModel } from "./model";

const doubles=vi.hoisted(()=>({request:vi.fn(),adapter:vi.fn()}));
vi.mock("../orchestrator/vendors/text-request",()=>({requestText:doubles.request}));
vi.mock("../orchestrator/vendors",()=>({getAdapterForConfig:doubles.adapter}));

const config:VendorConfig={provider:"OpenAI",apiKey:"fixture",baseUrl:"https://example.test/v1",model:"test-profile",
  explicitTransport:"responses",responsesClient:{mode:"codex",version:"0.177.4"},contextWindowTokens:1_000_000};
const messages:ChatMessage[]=[{role:"system",content:"人格"},{role:"user",content:"材料"}];
afterEach(()=>vi.resetAllMocks());

it("uses the configured text adapter and original signal, without any tool access",async()=>{
  const adapter={},control=new AbortController(),usage=vi.fn();
  doubles.adapter.mockReturnValue(adapter);
  doubles.request.mockResolvedValueOnce({text:"{}",usage:{input:300,output:22,cachedInput:90},finishReason:"stop"});
  expect(await runLifeModel(config,messages,control.signal,usage)).toBe("{}");
  expect(doubles.adapter).toHaveBeenCalledWith(config);
  expect(doubles.request).toHaveBeenCalledWith({adapter,config,signal:control.signal,timeoutMs:94_000,request:{messages,maxTokens:2550}});
  expect(usage).toHaveBeenCalledWith("test-profile",{input:300,output:22,cachedInput:90});
});
it.each([{refusal:"declined"},{toolCalls:[{name:"send"}]},...["length","tool_calls","content_filter","error"].map(finishReason=>({finishReason}))])(
  "rejects incomplete text while counting returned usage %j",async result=>{
    const usage=vi.fn();
    doubles.request.mockResolvedValueOnce({text:'{"action":"rest"}',...result,usage:{input:44,output:7}});
    await expect(runLifeModel(config,messages,new AbortController().signal,usage)).rejects.toThrow("INCOMPLETE");
    expect(usage).toHaveBeenCalledWith("test-profile",{input:44,output:7});
  });
it("rejects pre-cancelled, multimodal and tool-bearing material before sending",async()=>{
  const cancelled=new AbortController();cancelled.abort();
  await expect(runLifeModel(config,messages,cancelled.signal)).rejects.toThrow("INVALID");
  for(const item of [{role:"tool",content:"text"},{role:"user",content:[]},{role:"user",content:"text",toolCallId:"id"}]){
    await expect(runLifeModel(config,[item as ChatMessage],new AbortController().signal)).rejects.toThrow("INVALID");
  }
  expect(doubles.request).not.toHaveBeenCalled();
});
