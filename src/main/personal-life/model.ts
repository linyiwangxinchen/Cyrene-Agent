import type { VendorConfig, ChatMessage } from "../orchestrator/vendors/types";
import { getAdapterForConfig } from "../orchestrator/vendors";
import { requestText } from "../orchestrator/vendors/text-request";

/** Purely textual, same transport as normal Chat. No external actions, even if a provider proposes one. */
export async function runLifeModel(config:VendorConfig, messages:ChatMessage[], signal:AbortSignal,
  usage?:(model:string, input?:{input:number;output:number;cachedInput?:number;cacheCreation?:number})=>void) {
  if(signal.aborted || messages.some(m=>!["user","system"].includes(m.role) || typeof m.content!=="string" ||
    m.toolCallId || m.toolCalls?.length))throw new Error("INVALID_LIFE_INPUT");
  const result=await requestText({
    adapter:getAdapterForConfig(config),config,signal,
    request:{messages,maxTokens:2550},timeoutMs:94_000,
  });
  usage?.(config.model,result.usage);
  if(signal.aborted || result.refusal || result.toolCalls?.length || ["length","tool_calls","content_filter","error"].includes(result.finishReason))
    throw new Error("INCOMPLETE_LIFE_RESULT");
  return result.text ?? "";
}
