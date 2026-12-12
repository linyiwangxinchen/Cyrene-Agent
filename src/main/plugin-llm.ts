import type { PluginLlmGenerateOptions, PluginLlmMessage, PluginLlmService } from "../plugins/api";
import type { LlmClient } from "./services/llm/llm-client";
import { getDefaultModelProfile, listSavedModelProfiles, resolveModelSettingsProfile, type ModelSettings } from "./settings/model-settings";
import { getTimeoutSettings } from "./timeout-manager";
import { resolveModelRequestTimeoutMs } from "./orchestrator/config/model-timeout";
import { runModelRequestWithRetry } from "./orchestrator/vendors/model-retry-runner";
import { getAdapterForConfig, type StructuredOutputRequest } from "./orchestrator/vendors";
import { classifyStructuredOutputEndpoint, resolveStructuredOutputProfile } from "./orchestrator/structured-output/profiles";
import { getModelRequestDiagnostics, type ModelRequestDiagnostics } from "../shared/model-request-diagnostics";

export type EnqueuePluginLlmTask = <T>(
  label: string,
  task: () => Promise<T>,
  options?: { log?: boolean; retryRateLimit?: boolean },
) => Promise<T>;

/** Resolve fresh settings per invocation, rather than retaining a startup-time model. */
export function createPluginLlmService(deps: {
  loadModelSettings: () => ModelSettings;
  llmClient: LlmClient;
  enqueueTask: EnqueuePluginLlmTask;
}): PluginLlmService {
  return {
    supportsModelProfileSelection: true,
    listProfiles: async () => {
      const settings = deps.loadModelSettings();
      const defaultId = getDefaultModelProfile(settings)?.id;
      return listSavedModelProfiles(settings).map((profile) => ({
        id: profile.id, name: profile.displayName || profile.model || profile.provider, model: profile.model,
        isDefault: defaultId === profile.id,
      }));
    },
    generateText: (messages, options) => pluginGenerateText(messages, deps.loadModelSettings(), deps.llmClient, deps.enqueueTask, options),
  };
}

function clampInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  field: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${field} 必须是 ${min}-${max} 的整数`);
  }
  return value;
}

function safePurpose(value: string | undefined): string {
  const normalized = value?.trim().replace(/[^a-zA-Z0-9._:-]+/g, "-");
  return normalized?.slice(0, 80) || "unknown";
}

function outputError(code: "PLUGIN_LLM_TRUNCATED" | "PLUGIN_LLM_EMPTY" | "PLUGIN_LLM_REFUSAL", diagnostics?: ModelRequestDiagnostics): Error {
  const message = code === "PLUGIN_LLM_TRUNCATED" ? "模型达到输出上限，未生成完整正文，请检查所选模型的输出设置后重试"
    : code === "PLUGIN_LLM_REFUSAL" ? "模型拒绝了本次请求，未生成可用正文"
      : "模型未返回可用正文，请稍后重试";
  return Object.assign(new Error(message), { code, ...(diagnostics ? { diagnostics } : {}) });
}

function jsonOutput(settings: ModelSettings): StructuredOutputRequest {
  const adapter = getAdapterForConfig(settings);
  const profile = resolveStructuredOutputProfile({
    provider: adapter.id, model: settings.model, transport: adapter.transport,
    endpointKind: classifyStructuredOutputEndpoint({ providerId: adapter.id,
      configuredBaseUrl: settings.baseUrl, officialBaseUrl: adapter.capability.baseUrl }),
  });
  // Generic JSON has no user schema. Only known official OpenAI-compatible contracts
  // receive native JSON mode; arbitrary relays and Anthropic use the prompt contract.
  return adapter.transport !== "anthropic" && profile.mode !== "prompt_json"
    ? { mode: "json_object" } : { mode: "prompt_json", sendJsonObjectHint: false };
}

export async function pluginGenerateText(
  messages: PluginLlmMessage[],
  settings: ModelSettings,
  llmClient: LlmClient,
  enqueueTask: EnqueuePluginLlmTask,
  options: PluginLlmGenerateOptions = {},
  defaultTimeoutMs = getTimeoutSettings().chatRequestTimeout,
): Promise<string> {
  options.signal?.throwIfAborted();
  const profileId = options.modelProfileId;
  if (profileId !== undefined && (typeof profileId !== "string" || !profileId.trim()
    || !listSavedModelProfiles(settings).some(profile => profile.id === profileId))) {
    throw Object.assign(new Error("所选模型配置已不存在，请重新选择或改为跟随主模型"), { code: "PLUGIN_LLM_PROFILE_NOT_FOUND" });
  }
  settings = resolveModelSettingsProfile(settings, profileId);
  if (!settings.apiKey.trim()) {
    throw new Error("未配置 API Key，请先在设置页配置主聊天模型");
  }
  if (!settings.model.trim()) {
    throw new Error("未配置主聊天模型名称");
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error("插件模型请求至少需要一条消息");
  }
  if (options.responseFormat !== undefined && options.responseFormat !== "text" && options.responseFormat !== "json") {
    throw new Error("responseFormat 必须是 text 或 json");
  }

  const maxTokens = options.maxTokens === undefined ? undefined
    : clampInteger(options.maxTokens, 0, 1, Number.MAX_SAFE_INTEGER, "maxTokens");
  const timeoutMs = clampInteger(options.timeoutMs, defaultTimeoutMs, 0, 2_147_483_647, "timeoutMs");
  const label = `plugin:${safePurpose(options.purpose)}`;
  const wantsJson = options.responseFormat === "json";
  // Keep format instructions in the leading system prefix. Anthropic-compatible
  // relays do not necessarily accept the SDK's mid-conversation system extension.
  const requestMessages = wantsJson ? [{ role: "system" as const,
    content: "本次调用只返回完整有效的 JSON 对象（或调用方明确要求的 JSON 数组）。遵守原有字段要求，不加 Markdown 围栏、解释、前后缀或思考内容。" }, ...messages] : messages;
  const structuredOutput = wantsJson ? jsonOutput(settings) : undefined;
  const idleTimeoutMs = resolveModelRequestTimeoutMs(getTimeoutSettings());

  const queued = enqueueTask(
    label,
    async () => {
      // Queue wait is not part of the generation budget, and cancellation prevents a late request.
      options.signal?.throwIfAborted();
      const startedAt = Date.now();
      // Main chat has a per-attempt timeout and no default whole-turn deadline.
      // An explicit plugin deadline also bounds its retries and Retry-After waits.
      const remainingBudget = () => options.timeoutMs !== undefined && timeoutMs > 0
        ? Math.max(0, timeoutMs - (Date.now() - startedAt)) : timeoutMs > 0 ? timeoutMs : Infinity;
      const outcome = await runModelRequestWithRetry(async attempt => {
        try {
          const result = await llmClient.chatNonStream(
            settings, requestMessages, undefined,
            timeoutMs > 0 ? Math.max(1, remainingBudget()) : 0, label, undefined,
            { ...(maxTokens !== undefined ? { maxTokens } : {}), ...(structuredOutput ? { structuredOutput } : {}),
              onStreamActivity: attempt.onStreamActivity },
            attempt.signal,
          );
          return { result };
        } catch (error) {
          options.signal?.throwIfAborted();
          const diagnostics = getModelRequestDiagnostics(error);
          // A finished but unusable answer needs caller-directed output recovery, not
          // another identical network attempt under the transport retry policy.
          if (diagnostics.category === "OUTPUT_LIMIT") return { error: outputError("PLUGIN_LLM_TRUNCATED", diagnostics) };
          if (error && typeof error === "object" && "modelFailure" in error
            && (error.modelFailure as { responseIssue?: string } | undefined)?.responseIssue === "reasoning_only") {
            return { error: outputError("PLUGIN_LLM_EMPTY", diagnostics) };
          }
          throw error;
        }
      }, { provider: settings.provider, model: settings.model,
        maxRetries: settings.modelRequestMaxRetries ?? 5, idleTimeoutMs, signal: options.signal,
        getRemainingBudgetMs: remainingBudget });
      options.signal?.throwIfAborted();
      if (outcome.error) throw outcome.error;
      const result = outcome.result!;
      if (result.refusal || ["content_filter", "content-filter"].includes(result.finishReason)) throw outputError("PLUGIN_LLM_REFUSAL");
      if (["length", "max_tokens"].includes(result.finishReason)) throw outputError("PLUGIN_LLM_TRUNCATED");
      let text = result.text?.trim();
      if (!text && wantsJson && result.finishReason === "stop" && result.structuredValue !== null && typeof result.structuredValue === "object") {
        try { text = JSON.stringify(result.structuredValue); } catch { /* Keep a stable empty-output failure. */ }
      }
      if (!text) throw outputError("PLUGIN_LLM_EMPTY");
      return text;
    },
    { retryRateLimit: false },
  );
  const signal = options.signal;
  if (!signal) return queued;
  // A stopped plugin must not wait behind another long-running background task.
  // The queued task remains guarded above and cannot send a late request.
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => { signal.removeEventListener("abort", onAbort); reject(signal.reason ?? new DOMException("插件请求已取消", "AbortError")); };
    signal.addEventListener("abort", onAbort, { once: true });
    queued.then(value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); });
    if (signal.aborted) onAbort();
  });
}
