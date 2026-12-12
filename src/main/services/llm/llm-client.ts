import type { ModelSettings } from "../../settings/model-settings";
import { getAdapterForConfig, generateChatWithAiSdk, streamChatWithSdk } from "../../orchestrator/vendors";
import type {
  ChatResponse,
  StructuredOutputRequest,
  VendorConfig,
} from "../../orchestrator/vendors";
import { AgentRuntimeError } from "../../orchestrator/agent-runtime-error";
import { streamChatWithAiSdk } from "../../orchestrator/vendors/model-runtime";
import { isDeepSeekMessagesModel } from "../../orchestrator/vendors/streaming-connection-test";
import { fitModelRequestToWindow } from "../../orchestrator/harness/request-budget";
import {
  createVisibleStreamFilter,
  stripThinkBlocks,
} from "../../chat-stream-utils";
import { recordUsage, recordRequest } from "../../token-usage-store";
import { appendApiLog } from "../../chat-api-utils";

export interface LlmClient {
  chat(
    settings: ModelSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    logTiming?: boolean,
  ): Promise<string>;

  stream(
    settings: ModelSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    onChunk: (text: string) => void,
    logTiming?: boolean,
  ): Promise<string>;

  chatNonStream(
    settings: LlmRequestSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    reasoningOverride?: ModelSettings["reasoning"],
    options?: {
      structuredOutput?: StructuredOutputRequest;
      maxTokens?: number;
      extraBody?: Record<string, unknown>;
      /** Transport activity for the caller's idle timeout, including non-streaming response bytes. */
      onStreamActivity?: () => void;
    },
    signal?: AbortSignal,
  ): Promise<{
    text: string;
    thinking?: string;
    finishReason: string;
    refusal?: string;
    structuredValue?: unknown;
  }>;
}

/** 模型请求所需的已解析配置子集；供非聊天业务复用同一套厂商请求实现。 */
export type LlmRequestSettings = Pick<
  ModelSettings,
  "provider" | "baseUrl" | "model" | "apiKey" | "explicitTransport" | "reasoning" | "manualReasoning"
> & Pick<Partial<ModelSettings>, "contextWindowTokens" | "responsesNative" | "responsesClient" | "thinkingOverride" | "disableMaxToken">;

function buildVendorConfig(settings: LlmRequestSettings): VendorConfig {
  return {
    provider: settings.provider,
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
    explicitTransport: settings.explicitTransport,
    reasoning: settings.reasoning,
    manualReasoning: settings.manualReasoning,
    contextWindowTokens: settings.contextWindowTokens,
    responsesNative: settings.responsesNative,
    responsesClient: settings.responsesClient,
    thinkingOverride: settings.thinkingOverride,
    disableMaxToken: settings.disableMaxToken,
  };
}

function recordModelUsage(model: string, response: ChatResponse): void {
  recordRequest(model);
  if (response.usage) {
    recordUsage(response.usage.input, response.usage.output, 1, response.usage.cachedInput, model, response.usage.cacheCreation);
  }
}

function logRequestFailure(label: string, startedAt: number, error: unknown, signal?: AbortSignal): void {
  const elapsed = Date.now() - startedAt;
  if (signal?.aborted) {
    console.log(`[TIMING] ${label} CANCELLED at ${elapsed}ms`);
  } else if (error instanceof AgentRuntimeError && error.code === "E_MODEL_REQUEST_TIMEOUT") {
    console.log(`[TIMING] ${label} TIMEOUT at ${elapsed}ms`);
  } else {
    console.log(`[TIMING] ${label} ERROR at ${elapsed}ms: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function createLlmClient(): LlmClient {
  async function stream(
    settings: ModelSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    onChunk: (text: string) => void,
    logTiming = true,
  ): Promise<string> {
    const startTime = Date.now();
    if (logTiming) {
      console.log(
        `[TIMING] ${label} START model=${JSON.stringify(settings.model)} timeout=${timeoutMs}ms msgLen=${messages.length} sysLen=${messages[0]?.content?.length ?? 0}`,
      );
    }

    const cfg = buildVendorConfig(settings);

    try {
      const adapter = getAdapterForConfig(cfg);
      const visibleFilter = createVisibleStreamFilter();
      const response = await streamChatWithSdk({
        adapter,
        config: cfg,
        request: fitModelRequestToWindow(adapter, cfg, {
          model: cfg.model,
          messages,
          ...(temperature !== undefined ? { temperature } : {}),
          stream: true,
        }),
        timeoutMs,
        onDelta: (delta) => {
          if (delta.type !== "text_delta") return;
          const visibleDelta = visibleFilter.push(delta.delta);
          if (visibleDelta) onChunk(visibleDelta);
        },
      });
      recordModelUsage(settings.model, response);

      const visibleTail = visibleFilter.flush();
      if (visibleTail) {
        onChunk(visibleTail);
      }

      const result = stripThinkBlocks(response.text);
      if (logTiming) {
        console.log(`[TIMING] ${label} OK in ${Date.now() - startTime}ms resultLen=${result.length}`);
      }
      appendApiLog(label, messages, response.text, result);
      return result;
    } catch (err) {
      if (logTiming) logRequestFailure(label, startTime, err);
      throw err;
    }
  }

  async function chat(
    settings: ModelSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    logTiming = true,
  ): Promise<string> {
    return stream(settings, messages, temperature, timeoutMs, label, () => {}, logTiming);
  }

  async function chatNonStream(
    settings: LlmRequestSettings,
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
    temperature: number | undefined,
    timeoutMs: number,
    label: string,
    reasoningOverride?: ModelSettings["reasoning"],
    options?: {
      structuredOutput?: StructuredOutputRequest;
      maxTokens?: number;
      extraBody?: Record<string, unknown>;
      onStreamActivity?: () => void;
    },
    signal?: AbortSignal,
  ): Promise<{
    text: string;
    thinking?: string;
    finishReason: string;
    refusal?: string;
    structuredValue?: unknown;
  }> {
    const cfg: VendorConfig = {
      ...buildVendorConfig(settings),
      reasoning: reasoningOverride ?? settings.reasoning,
    };
    const adapter = getAdapterForConfig(cfg);
    const useStream = adapter.transport === "responses"
      || adapter.transport === "anthropic" && isDeepSeekMessagesModel(cfg.model);
    const chatRequest = {
      model: cfg.model,
      messages,
      ...(temperature !== undefined ? { temperature } : {}),
      stream: useStream,
      ...(options?.structuredOutput ? { structuredOutput: options.structuredOutput } : {}),
      ...(options?.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...(options?.extraBody ? { extraBody: options.extraBody } : {}),
    };

    const startTime = Date.now();
    console.log(
      `[TIMING] ${label} START (non-stream) model=${JSON.stringify(settings.model)} timeout=${timeoutMs}ms msgLen=${messages.length} sysLen=${messages[0]?.content?.length ?? 0}`,
    );

    try {
      // 部分 Responses 服务只接受流式；DeepSeek Messages 的非流式 thinking 缺少
      // Anthropic 签名。使用完整流式协议收集正文，不伪造签名，也不在失败后重复生成。
      const generate = useStream ? streamChatWithAiSdk : generateChatWithAiSdk;
      const parsed = await generate({
        adapter,
        config: cfg,
        request: fitModelRequestToWindow(adapter, cfg, chatRequest),
        timeoutMs,
        signal,
        onStreamActivity: options?.onStreamActivity,
      });
      recordModelUsage(settings.model, parsed);
      const totalTime = Date.now() - startTime;
      console.log(`[TIMING] ${label} OK in ${totalTime}ms resultLen=${parsed.text.length}`);
      return {
        text: parsed.text,
        thinking: parsed.thinking,
        finishReason: parsed.finishReason,
        refusal: parsed.refusal,
        structuredValue: parsed.structuredValue,
      };
    } catch (error) {
      logRequestFailure(label, startTime, error, signal);
      throw error;
    }
  }

  return { chat, stream, chatNonStream };
}
