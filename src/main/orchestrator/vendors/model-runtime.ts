import { generateText, streamText, stepCountIs, NoSuchToolError, type AssistantContent, type LanguageModelUsage, type ModelMessage } from "ai";
import { createThinkFilter } from "../../chat/think-filter";
import { AgentRuntimeError } from "../agent-runtime-error";
import { TranscriptCompactionRequiredError } from "../../../shared/transcript-compaction-error";
import { prepareModelCall } from "./model-factory";
import { recoverPortableMessage, type HistoryProjectionDiagnostic } from "./model-history";
import { isProviderError, providerMessage, sdkProviderMessage } from "./provider-message";
import { classifyModelFailure } from "./model-error-classifier";
import { readRetryAfterMs } from "./model-retry-policy";
import { isExplicitStreamRequired, isExplicitStreamUnsupported } from "./stream-support";
import { dumpResponse } from "./prompt-dump";
import type { ChatRequest, ChatResponse, ChatVendorAdapter, VendorConfig } from "./types";
import { CyreneStreamAccumulator } from "./sdk-stream/accumulator";
import { ResponsesOutputTracker } from "./sdk-stream/responses-output";
import type { StreamDiagnostic, UnifiedStreamDelta } from "./sdk-stream/types";
import { generateImage, IMAGE_TOOL, ImageServiceError, imageToolInput } from "./image-service";
import { collectGeneratedImages, sanitizeGeneratedImageRaw, stripGeneratedImageReplay } from "./generated-image-output";
import type { GeneratedImageOutput } from "../../../shared/generated-image";
import { normalizeToolSpecsForCache } from "../prompt-layers";
import type { ModelFailureInfo, ModelResponseIssue } from "../../../shared/model-error";

class ModelResponseParseError extends AgentRuntimeError {
  constructor(message: string, readonly responseIssue: ModelResponseIssue) {
    super("E_MODEL_RESPONSE_PARSE_FAILED", message);
  }
}

export interface ModelRunInput {
  adapter: ChatVendorAdapter;
  request: ChatRequest;
  config: VendorConfig;
  timeoutMs: number;
  signal?: AbortSignal;
  onStreamActivity?: () => void;
  onImageStart?: () => void;
  fetchFn?: typeof fetch;
  onDelta?: (delta: UnifiedStreamDelta) => void;
  onDiagnostic?: (diagnostic: StreamDiagnostic) => void;
  onHistoryDiagnostic?: (diagnostic: HistoryProjectionDiagnostic) => void;
}

function usageDelta(usage: LanguageModelUsage): UnifiedStreamDelta {
  return { type: "usage", inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    cachedInputTokens: usage.inputTokenDetails.cacheReadTokens, cacheCreationTokens: usage.inputTokenDetails.cacheWriteTokens };
}

function finishDelta(reason: string): UnifiedStreamDelta {
  return { type: "finish", reason: reason === "tool-calls" ? "tool_calls" : reason === "content-filter" ? "content_filter" : reason };
}

export const streamChatWithAiSdk = (input: ModelRunInput): Promise<ChatResponse> => runModel(input, true);
export const generateChatWithAiSdk = (input: ModelRunInput): Promise<ChatResponse> => runModel(input, false);

async function runModel(input: ModelRunInput, streaming: boolean): Promise<ChatResponse> {
  const controller = new AbortController();
  const callerAbort = () => controller.abort(input.signal?.reason);
  if (input.signal?.aborted) callerAbort();
  else input.signal?.addEventListener("abort", callerAbort, { once: true });
  let timedOut = false;
  const timer = input.timeoutMs > 0 && Number.isFinite(input.timeoutMs) ? setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("模型响应超时", "TimeoutError"));
  }, input.timeoutMs) : undefined;
  let traceId = "";
  let httpStatus = 0;
  const secrets = [input.config.apiKey, input.request.imageGeneration?.apiKey];
  let providerDetail: string | undefined;
  let frameFailure: ModelFailureInfo | undefined;
  let retryAfterMs: number | undefined;
  const captureError = (body: unknown) => {
    providerDetail ??= providerMessage(body, ...secrets);
    if (httpStatus < 200 || httpStatus >= 300 || frameFailure || !isProviderError(body)) return;
    const info = classifyModelFailure({ provider: input.adapter.id, model: input.request.model,
      status: httpStatus, error: body, secrets });
    if (info.category !== "UNKNOWN") frameFailure = info;
  };
  let receivedDelta = false;
  let generatingImage = false;
  let imageStarted = false;
  const signalImageStart = () => {
    if (imageStarted) return;
    input.onImageStart?.();
    imageStarted = true;
  };
  const imageCalls = new Set<number>();
  const accumulator = new CyreneStreamAccumulator();
  const filter = createThinkFilter("leading-only");
  const commit = (delta: UnifiedStreamDelta) => {
    controller.signal.throwIfAborted();
    accumulator.apply(delta);
    if (delta.type === "tool_call_start" && delta.nameDelta === IMAGE_TOOL.name
      || delta.type === "tool_call_end" && delta.name === IMAGE_TOOL.name) imageCalls.add(delta.index);
    if ("index" in delta && imageCalls.has(delta.index)) return;
    if (streaming) { receivedDelta = true; input.onDelta?.(delta); }
  };
  const text = (value: string) => {
    const visible = filter.push(value);
    const thinking = filter.takeThinking();
    if (thinking) commit({ type: "reasoning_delta", delta: thinking });
    if (visible) commit({ type: "text_delta", delta: visible });
  };
  const flush = () => {
    const visible = filter.flush();
    const thinking = filter.takeThinking();
    if (thinking) commit({ type: "reasoning_delta", delta: thinking });
    if (visible) commit({ type: "text_delta", delta: visible });
  };
  try {
    if (controller.signal.aborted) throw controller.signal.reason;
    // 所有入口统一稳定工具顺序并应用缓存提示；Web 直调和辅助调用也走这里。
    const normalizedRequest = { ...input.request,
      ...(input.request.tools ? { tools: normalizeToolSpecsForCache(input.request.tools) } : {}) };
    const effectiveRequest = input.adapter.applyCacheHints?.(normalizedRequest, input.config) ?? normalizedRequest;
    const prepared = prepareModelCall({ ...input, request: effectiveRequest, stream: streaming, onRequest: id => { traceId = id; },
      onResponseStatus: (status, headers) => {
        httpStatus = status;
        // 流中途失败时，SDK 的 error 事件常常不再携带响应头。
        retryAfterMs = readRetryAfterMs(headers);
      },
      onProviderError: captureError,
      onRefusal: reason => commit({ type: "refusal", reason }),
      onHistoryDiagnostic: diagnostic => {
        input.onHistoryDiagnostic?.(diagnostic);
        if (diagnostic.omittedPrivateParts || diagnostic.legacyMessages) console.info("[model-history]", diagnostic);
      } });
    const { origin, ...options } = prepared;
    const common = { ...options, allowSystemInMessages: true, maxRetries: 0, stopWhen: stepCountIs(1), abortSignal: controller.signal,
      ...(Object.keys(options.tools).length ? { toolOrder: Object.keys(options.tools) } : {}) };
    let responseMessages: ModelMessage[];
    let raw: unknown;
    let aliasReasoning = "";
    let streamedRefusal = "";
    let generatedImages: GeneratedImageOutput[] = [];
    let responsesTerminal: Record<string, unknown> | undefined;
    if (streaming) {
      // SDK 默认 onError 会输出含请求体/供应商正文的异常；统一由下方 error 事件抛出并安全分类。
      const result = streamText({ ...common, streamRetries: 0, includeRawChunks: true, onError: () => {} });
      const toolIndices = new Map<string, number>();
      const toolIndex = (id: string): number => {
        if (!toolIndices.has(id)) toolIndices.set(id, toolIndices.size);
        return toolIndices.get(id)!;
      };
      let finish: UnifiedStreamDelta | undefined;
      const outputTracker = new ResponsesOutputTracker();
      // 消费一次完整事件流；错误不能被 onError 吞掉后当作成功历史保存。
      for await (const part of result.stream) {
        if (controller.signal.aborted) throw controller.signal.reason;
        switch (part.type) {
          case "raw": {
            const event = asRecord(part.rawValue);
            if (isProviderError(event)) captureError(event);
            if (input.adapter.transport === "openai") {
              const delta = chatChoice(event, "delta");
              if (typeof delta?.refusal === "string") {
                streamedRefusal += delta.refusal;
                commit({ type: "refusal", reason: streamedRefusal });
              }
              // 仅补 SDK 未识别的兼容端别名，不重复处理标准推理增量。
              if (delta?.reasoning_content == null && delta?.reasoning == null && typeof delta?.thinking === "string") {
                aliasReasoning += delta.thinking;
                commit({ type: "reasoning_delta", delta: delta.thinking });
              }
              break;
            }
            if (input.adapter.transport !== "responses") break;
            if (event?.type === "response.refusal.delta" && typeof event.delta === "string") {
              streamedRefusal += event.delta;
              commit({ type: "refusal", reason: streamedRefusal });
            }
            // 兼容端可能直接执行原生图片工具，随后才报流损坏。此时再生成有重复计费风险。
            if (asRecord(event?.item)?.type === "image_generation_call" || event?.type === "response.image_generation_call.in_progress"
              || event?.type === "response.image_generation_call.generating" || event?.type === "response.image_generation_call.partial_image") {
              signalImageStart();
            }
            outputTracker.observe(event);
            if (event?.type === "response.completed" || event?.type === "response.incomplete") {
              responsesTerminal = asRecord(event.response);
              if (Array.isArray(responsesTerminal?.output)
                && responsesTerminal.output.some(item => asRecord(item)?.type === "image_generation_call")) signalImageStart();
            }
            break;
          }
          case "text-delta": text(part.text); break;
          case "reasoning-delta": commit({ type: "reasoning_delta", delta: part.text }); break;
          case "tool-input-start": flush(); commit({ type: "tool_call_start", index: toolIndex(part.id), id: part.id, nameDelta: part.toolName }); break;
          case "tool-input-delta": commit({ type: "tool_call_arguments_delta", index: toolIndex(part.id), id: part.id, delta: part.delta }); break;
          case "tool-call": {
            if (part.providerExecuted && isGeneratedImageTool(part.toolName)) {
              signalImageStart();
              break;
            }
            const argumentsJson = toolArguments(part);
            flush();
            commit({ type: "tool_call_end", index: toolIndex(part.toolCallId), id: part.toolCallId,
              terminalSnapshot: true, name: part.toolName, arguments: argumentsJson });
            break;
          }
          case "tool-result":
            // A compatible relay may return a legacy native result without a requested function call.
            if (isGeneratedImageTool(part.toolName)) signalImageStart();
            generatedImages = collectGeneratedImages([part], generatedImages);
            break;
          case "error": throw part.error;
          case "abort": throw controller.signal.reason ?? new DOMException("模型请求已取消", "AbortError");
          case "finish":
            flush();
            if (part.finishReason === "error" || part.finishReason === "other") throw new ModelResponseParseError("模型流缺少有效终态", "missing_terminal");
            commit(usageDelta(part.totalUsage));
            finish = finishDelta(part.finishReason);
            break;
        }
      }
      if (!finish) throw new ModelResponseParseError("模型流没有完成", "missing_terminal");
      const staticResults = await result.staticToolResults;
      if (staticResults.some(part => isGeneratedImageTool(part.toolName))) signalImageStart();
      generatedImages = collectGeneratedImages(staticResults, generatedImages);
      if (input.adapter.transport === "responses") {
        if (!responsesTerminal || !Array.isArray(responsesTerminal.output)) {
          throw new ModelResponseParseError("Responses 终态缺少完整输出", "missing_terminal");
        }
        responsesTerminal = outputTracker.reconcile(responsesTerminal, accumulator.snapshot(), responsesTerminal.status === "completed");
        const refusal = providerRefusal(responsesTerminal);
        if (refusal) commit({ type: "refusal", reason: refusal });
        for (const value of responsesTerminal.output as unknown[]) {
          const item = asRecord(value);
          if (item?.type !== "function_call") continue;
          if (!item.call_id || !item.name || typeof item.arguments !== "string" || item.status === "incomplete" || item.status === "in_progress") {
            throw new ModelResponseParseError("Responses 工具调用尚未完成", "invalid_tool_input");
          }
        }
        const terminalMessage = recoverPortableMessage({ role: "assistant", rawAssistant: responsesTerminal.output });
        for (const call of terminalMessage.toolCalls ?? []) {
          const argumentsJson = serializedToolArguments(call.arguments);
          commit({ type: "tool_call_end", index: toolIndex(call.id), id: call.id, terminalSnapshot: true,
            name: call.name, arguments: argumentsJson });
        }
      }
      responseMessages = await result.responseMessages;
      raw = await result.response;
      reportWarnings(await result.warnings);
      commit(finish);
    } else {
      const result = await generateText({ ...common, include: { responseBody: true } });
      if (result.toolCalls.some(call => call.providerExecuted && isGeneratedImageTool(call.toolName))
        || result.toolResults.some(part => isGeneratedImageTool(part.toolName))) signalImageStart();
      if (result.finishReason === "error" || result.finishReason === "other") {
        throw new ModelResponseParseError("模型响应缺少有效终态", "missing_terminal");
      }
      const refusal = providerRefusal(asRecord(result.response.body));
      if (refusal) commit({ type: "refusal", reason: refusal });
      text(result.text);
      if (result.reasoningText) commit({ type: "reasoning_delta", delta: result.reasoningText });
      else if (input.adapter.transport === "openai") {
        const message = chatChoice(asRecord(result.response.body), "message");
        if (typeof message?.thinking === "string") {
          aliasReasoning = message.thinking;
          commit({ type: "reasoning_delta", delta: aliasReasoning });
        }
      }
      result.toolCalls.forEach((call, index) => {
        if (call.providerExecuted && isGeneratedImageTool(call.toolName)) return;
        const argumentsJson = toolArguments(call);
        commit({ type: "tool_call_end", index, id: call.toolCallId, terminalSnapshot: true,
          name: call.toolName, arguments: argumentsJson });
      });
      flush();
      generatedImages = collectGeneratedImages(result.toolResults);
      commit(usageDelta(result.usage));
      commit(finishDelta(result.finishReason));
      responseMessages = result.responseMessages;
      raw = result.response;
      reportWarnings(result.warnings);
    }
    if (controller.signal.aborted) throw controller.signal.reason;
    const finalized = accumulator.finalize(raw);
    const imageCall = finalized.toolCalls.find(call => call.name === IMAGE_TOOL.name);
    if (imageCall) {
      const image = input.request.imageGeneration;
      if (!image?.enabled || finalized.refusal || finalized.finishReason === "length") {
        throw new ModelResponseParseError("本轮图片工具不可用或请求不完整", "invalid_tool_input");
      }
      // Resolve the local call once, after a valid text terminal event. It is an attachment, not a pending harness tool.
      controller.signal.throwIfAborted();
      generatingImage = true;
      const request = imageToolInput(imageCall, input.request.messages, image);
      signalImageStart();
      generatedImages = [await generateImage({ ...request, image,
        signal: controller.signal, onStreamActivity: input.onStreamActivity })];
      finalized.toolCalls = finalized.toolCalls.filter(call => call.name !== IMAGE_TOOL.name);
      if (finalized.toolCalls.length) finalized.assistantMessage.toolCalls = finalized.toolCalls;
      else {
        delete finalized.assistantMessage.toolCalls;
        finalized.finishReason = "stop";
      }
    }
    // max_tokens / length 是有效终态。推理耗尽输出预算时不能误报解析失败，
    // 也不能把没有正文或工具调用的结果当作成功历史保存。
    if (finalized.finishReason === "length" && !finalized.text && !finalized.toolCalls.length && !generatedImages.length && !finalized.refusal) {
      throw new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "模型已达到本次输出上限，尚未生成正文或工具调用。", {
        modelFailure: { provider: input.adapter.id, model: input.request.model, category: "OUTPUT_LIMIT",
          status: httpStatus, runtimeCode: "E_MODEL_REQUEST_FAILED", retryable: false },
      });
    }
    if (finalized.thinking && !finalized.text.trim() && !finalized.toolCalls.length && !generatedImages.length && !finalized.refusal
      && finalized.finishReason !== "content_filter") {
      throw new ModelResponseParseError("模型只返回思考内容，没有正常回复或工具调用", "reasoning_only");
    }
    let content: Exclude<AssistantContent, string> = responseMessages.flatMap(message => message.role === "assistant"
      ? typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content : []);
    if (responsesTerminal) content = reconcileResponsesReplay(content, responsesTerminal);
    if (aliasReasoning) content.unshift({ type: "reasoning", text: aliasReasoning });
    const replayContent = stripGeneratedImageReplay(content);
    const response: ChatResponse = { ...finalized, raw: sanitizeGeneratedImageRaw(finalized.raw),
      ...(generatedImages.length ? { generatedImages } : {}),
      assistantMessage: { ...finalized.assistantMessage,
        providerReplay: { version: 1, origin, content: JSON.parse(JSON.stringify(replayContent)) as typeof content } } };
    if (traceId) dumpResponse(traceId, { transport: input.adapter.transport, ok: true, ...response,
      generatedImages: generatedImages.map(image => ({ id: image.id, mime: image.mime,
        byteLength: Math.max(0, Math.floor(image.base64.length * 3 / 4)
          - (image.base64.endsWith("==") ? 2 : image.base64.endsWith("=") ? 1 : 0)) })) });
    return response;
  } catch (error) {
    if (traceId) dumpResponse(traceId, { transport: input.adapter.transport, ok: false, raw: null,
      error: error instanceof AgentRuntimeError && error.modelFailure?.category === "OUTPUT_LIMIT" ? "OUTPUT_LIMIT"
        : responseIssue(error) ?? (error instanceof Error ? error.name : "ModelError") });
    if (input.signal?.aborted) throw input.signal.reason instanceof Error ? input.signal.reason : new DOMException("模型请求已取消", "AbortError");
    if (generatingImage) {
      // Replaying the successful text request after a failed image call could generate and bill a second image.
      const message = timedOut ? "GPT Image 成图超时" : error instanceof ImageServiceError ? error.message : "GPT Image 成图未完成";
      throw new AgentRuntimeError("E_MODEL_REQUEST_FAILED", message, {
        providerMessage: error instanceof ImageServiceError ? error.providerMessage : undefined,
        modelFailure: { provider: "GPT Image", model: input.request.imageGeneration?.model ?? "", category: "UNKNOWN",
          ...(error instanceof ImageServiceError && error.status ? { status: error.status } : {}),
          runtimeCode: "E_MODEL_REQUEST_FAILED", retryable: false },
      });
    }
    if (error instanceof TranscriptCompactionRequiredError) throw error;
    providerDetail ??= sdkProviderMessage(error, ...secrets);
    if (!timedOut && error instanceof AgentRuntimeError && error.modelFailure?.category === "OUTPUT_LIMIT") throw error;
    // 首帧就失败时 SDK 会提前抛错；非流式错误和中途出错也要按同一套规则识别。
    const accepted = httpStatus >= 200 && httpStatus < 300;
    if (!timedOut && accepted && !frameFailure) {
      const sdk = asRecord(error);
      if (isProviderError(sdk?.data)) captureError(sdk?.data);
      else if (isProviderError(sdk)) captureError(sdk);
      else if (typeof sdk?.responseBody === "string") {
        try {
          const body: unknown = JSON.parse(sdk.responseBody);
          if (isProviderError(body)) captureError(body);
        } catch { /* 损坏的响应继续按协议错误处理 */ }
      }
    }
    const acceptedFailure = receivedDelta || isAcceptedProtocolFailure(error);
    if (!timedOut && accepted && (acceptedFailure || frameFailure)) {
      const failure = frameFailure ?? classifyModelFailure({ provider: input.adapter.id, model: input.request.model, error, secrets });
      const issue = frameFailure ? undefined : input.adapter.transport === "responses" && !streaming && isMissingResponsesOutput(error)
        ? "invalid_response_schema" : responseIssue(error);
      const category = issue || failure.category === "UNKNOWN" ? "RESPONSE_FORMAT" : failure.category;
      const code = category === "RESPONSE_FORMAT" ? "E_MODEL_RESPONSE_PARSE_FAILED" : "E_MODEL_REQUEST_FAILED";
      // 仅可丢弃草稿的调用方能重试半截流。首帧的明确临时错误保留原有的摘要重试能力。
      throw new AgentRuntimeError(code,
        error instanceof AgentRuntimeError ? error.message : "模型服务已接收请求，但返回的内容未能正常完成。", {
          retryAfterMs: retryAfterMs ?? readRetryAfterMs(error), providerMessage: providerDetail,
          modelFailure: { ...failure, category, status: httpStatus, runtimeCode: code,
            ...(receivedDelta || !frameFailure ? { retryable: false } : {}),
            ...(category === "RESPONSE_FORMAT" ? { responseIssue: issue ?? "invalid_response_schema" } : {}) },
        });
    }
    if (!timedOut && error instanceof AgentRuntimeError && !providerDetail) throw error;
    const failure = classifyModelFailure({ provider: input.adapter.id, model: input.request.model, error, secrets });
    // Node 会打印非枚举的 Error.cause，包括 SDK 的请求体、响应正文和请求头。
    // 在这里提取重试所需的信号，日志与 IPC 均不携带 SDK 异常本身。
    const streamRejection = timedOut ? undefined
      : streaming && isExplicitStreamUnsupported(error, { requireHttpStatus: true }) ? "unsupported"
      : !streaming && isExplicitStreamRequired(error) ? "required" : undefined;
    throw new AgentRuntimeError(timedOut ? "E_MODEL_REQUEST_TIMEOUT" : "E_MODEL_REQUEST_FAILED", timedOut ? "模型响应超时，请稍后重试。"
      : failure.status ? `模型请求失败：HTTP ${failure.status}` : "模型服务请求失败。", {
      streamRejection, providerMessage: providerDetail, modelFailure: timedOut ? { ...failure, category: "TIMEOUT" } : failure,
      retryAfterMs: retryAfterMs ?? readRetryAfterMs(error),
    });
  } finally {
    if (timer) clearTimeout(timer);
    input.signal?.removeEventListener("abort", callerAbort);
  }
}

/** Responses SDK 对无 error 且缺 output 的 HTTP 200 自行补 500；该数字不是上游状态。 */
function isMissingResponsesOutput(error: unknown): boolean {
  const sdk = asRecord(error);
  if (sdk?.name !== "AI_APICallError" || sdk.statusCode !== 500) return false;
  try {
    const body = typeof sdk.responseBody === "string" ? asRecord(JSON.parse(sdk.responseBody)) : asRecord(sdk.responseBody);
    return !!body && body.error == null && body.output == null;
  } catch { return false; }
}

function responseIssue(error: unknown): ModelResponseIssue | undefined {
  if (error instanceof ModelResponseParseError) return error.responseIssue;
  const name = asRecord(error)?.name;
  if (name === "AI_InvalidToolInputError" || name === "AI_ToolCallRepairError") return "invalid_tool_input";
  if (error instanceof SyntaxError || name === "AI_JSONParseError" || name === "AI_TypeValidationError"
    || name === "AI_InvalidResponseDataError") return "invalid_response_schema";
  return undefined;
}

function isAcceptedProtocolFailure(error: unknown): boolean {
  if (error instanceof AgentRuntimeError) return error.code === "E_MODEL_RESPONSE_PARSE_FAILED";
  const sdk = asRecord(error);
  if (error instanceof SyntaxError || sdk?.name === "AI_JSONParseError" || sdk?.name === "AI_TypeValidationError"
    || sdk?.name === "AI_InvalidResponseDataError") return true;
  if (typeof sdk?.statusCode !== "number") return false;
  if (sdk.statusCode < 500) return ![408, 409, 425, 429].includes(sdk.statusCode);
  if (sdk.statusCode !== 500) return false;
  // 未指定状态的 SSE 错误默认也是 500。保留流内明确的上游服务故障的重试语义。
  const frame = asRecord(sdk.data);
  const details = asRecord(asRecord(frame?.response)?.error) ?? asRecord(frame?.error) ?? frame;
  return ![details?.code, details?.type].some(value => /^(?:500|server_error|internal_server_error|internal_error)$/.test(String(value)));
}

function reportWarnings(warnings: ReadonlyArray<{ type: string }> | undefined): void {
  if (warnings?.length) console.warn("[model-sdk]", { code: "MODEL_PROVIDER_WARNINGS", types: warnings.map(warning => warning.type) });
}

function isGeneratedImageTool(name: string): boolean {
  return name === "image_generation" || name.endsWith(".image_generation");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function chatChoice(body: Record<string, unknown> | undefined, field: "message" | "delta"): Record<string, unknown> | undefined {
  return Array.isArray(body?.choices) ? asRecord(asRecord(body.choices[0])?.[field]) : undefined;
}

/** SDK 未统一暴露拒答字段；保留厂商明确的拒答标记，供结构化输出和业务层判定。 */
function providerRefusal(body: Record<string, unknown> | undefined): string | undefined {
  const refusal = chatChoice(body, "message")?.refusal;
  if (typeof refusal === "string" && refusal) return refusal;
  if (!Array.isArray(body?.output)) return undefined;
  const parts: string[] = [];
  for (const value of body.output) {
    const item = asRecord(value);
    if (item?.type !== "message" || !Array.isArray(item.content)) continue;
    for (const value of item.content) {
      const part = asRecord(value);
      if (part?.type === "refusal" && typeof part.refusal !== "string") {
        throw new ModelResponseParseError("模型拒答标记格式无效", "invalid_response_schema");
      }
      if (part?.type === "refusal" && typeof part.refusal === "string") parts.push(part.refusal);
    }
  }
  return parts.join("") || undefined;
}

/** 工具是否开放由调度层反馈；生成与重放接受同样的参数对象范围。 */
function toolArguments(call: { input: unknown; invalid?: boolean; error?: unknown }): string {
  if (call.invalid && !NoSuchToolError.isInstance(call.error)) throw new ModelResponseParseError("模型返回了无效的工具参数", "invalid_tool_input");
  if (!asRecord(call.input)) throw new ModelResponseParseError("工具参数必须是 JSON 对象", "invalid_tool_input");
  return JSON.stringify(call.input);
}

/** Sparse Responses terminals can introduce calls not yet parsed by the SDK. */
function serializedToolArguments(argumentsJson: string): string {
  let input: unknown;
  try { input = JSON.parse(argumentsJson); }
  catch { throw new ModelResponseParseError("模型返回了无效的工具参数", "invalid_tool_input"); }
  return toolArguments({ input });
}

/** 只补 SDK 未覆盖的终态内容，并按完整输出顺序排列；沿用既有兼容端终态补全语义。 */
function reconcileResponsesReplay(content: Exclude<AssistantContent, string>, terminal: Record<string, unknown>): Exclude<AssistantContent, string> {
  const ordered: typeof content = [];
  const consumed = new Set<(typeof content)[number]>();
  for (const value of terminal.output as unknown[]) {
    const item = asRecord(value);
    if (!item) continue;
    const matches = content.filter(part => part.type === "tool-call" ? part.toolCallId === item.call_id
      : typeof item.id === "string" && "providerOptions" in part && part.providerOptions?.openai?.itemId === item.id);
    matches.forEach(part => consumed.add(part));
    if (matches.length) {
      ordered.push(...matches.map(part => part.type === "reasoning" && item.type === "reasoning" && typeof item.encrypted_content === "string"
        ? { ...part, providerOptions: { ...part.providerOptions, openai: {
          ...part.providerOptions?.openai, reasoningEncryptedContent: item.encrypted_content,
        } } } : part));
      continue;
    }
    const nativeId = typeof item.id === "string" && item.id ? { itemId: item.id } : {};
    const providerOptions = { openai: nativeId };
    if (item.type === "function_call") {
      ordered.push({ type: "tool-call", toolCallId: String(item.call_id), toolName: String(item.name),
        input: JSON.parse(String(item.arguments)), providerOptions });
    } else if (item.type === "reasoning" && typeof item.encrypted_content === "string") {
      const text = Array.isArray(item.summary) ? item.summary.map(part => String(asRecord(part)?.text ?? "")).join("\n") : "";
      ordered.push({ type: "reasoning", text, providerOptions: { openai: {
        ...nativeId, reasoningEncryptedContent: item.encrypted_content,
      } } });
    }
  }
  ordered.push(...content.filter(part => !consumed.has(part)));
  return ordered;
}
