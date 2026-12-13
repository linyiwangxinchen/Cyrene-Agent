import { fitModelRequestToWindow } from "../harness/request-budget";
import { generateChatWithAiSdk, streamChatWithAiSdk, type ModelRunInput } from "./model-runtime";
import { createSummaryRequester } from "./summary-request";
import { textVendorConfig } from "./text-config";
import type { ChatRequest, ChatResponse } from "./types";

type TextRequest = Pick<ChatRequest, "messages" | "structuredOutput" | "temperature" | "maxTokens" | "extraBody">;

/** Collect a complete reply over the same SDK as chat, without granting tool or image capabilities. */
export async function requestText(input: Omit<ModelRunInput, "request"> & { request: TextRequest }): Promise<ChatResponse> {
  const { adapter } = input;
  const config = textVendorConfig(input.config);
  const { messages, structuredOutput, temperature, maxTokens, extraBody } = input.request;
  const request = fitModelRequestToWindow(adapter, config, {
    model: config.model, messages, stream: true,
    ...(structuredOutput ? { structuredOutput } : {}),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(extraBody ? { extraBody } : {}),
  });
  const send = createSummaryRequester(adapter.transport, generateChatWithAiSdk, streamChatWithAiSdk, { preferStreaming: true });
  return send({ ...input, config, request });
}
