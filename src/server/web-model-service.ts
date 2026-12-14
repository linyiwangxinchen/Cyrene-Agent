import path from "node:path";
import { AgentRuntimeError } from "../main/orchestrator/agent-runtime-error";
import { redactDiagnostic, withProviderMessage } from "../main/orchestrator/vendors/provider-message";
import { listXilianReferenceImages, readXilianReferenceImages } from "../main/persona/xilian-reference-images";
import { getAdapterForConfig } from "../main/orchestrator/vendors";
import { fitModelRequestToWindow } from "../main/orchestrator/harness/request-budget";
import { buildCompactionCheckpoint } from "../main/orchestrator/harness/compaction";
import { callSummarizeModel } from "../main/orchestrator/context-manager";
import { resolveModelContextWindow } from "../main/orchestrator/vendors/model-output-bounds";
import { getTranscriptCompactionDisplayMessage, TranscriptCompactionRequiredError } from "../shared/transcript-compaction-error";
import { requireUsableDraft, runModelRequestWithRetry } from "../main/orchestrator/vendors/model-retry-runner";
import { resolveModelRequestTimeoutMs } from "../main/orchestrator/config/model-timeout";
import type { ModelRetryStatus } from "../shared/model-retry";
import { generateChatWithAiSdk, streamChatWithAiSdk } from "../main/orchestrator/vendors/model-runtime";
import { isExplicitStreamRequired, isExplicitStreamUnsupported } from "../main/orchestrator/vendors/stream-support";
import type { ChatResponse, VendorConfig } from "../main/orchestrator/vendors/types";
import type { UnifiedStreamDelta } from "../main/orchestrator/vendors/sdk-stream/types";
import { alignPresetApiBase } from "../shared/api-endpoint";
import { CUSTOM_ENDPOINT_PROVIDERS } from "../shared/custom-endpoint-state";
import { isValidContextWindowTokens, resolveVisionWindow, type VisionWindowProfile } from "../shared/vision-model";
import { normalizeReasoningPreference } from "../shared/reasoning";
import { normalizeManualReasoningConfig } from "../shared/manual-reasoning";
import { getCapabilityOrOpenAI } from "../main/orchestrator/vendors/capabilities";
import { imageGenerationReady, normalizeImageGeneration } from "../shared/image-generation";
import { normalizeResponsesClient } from "../shared/responses-client";
import { validateCaptionImagePath } from "../main/chat/image-caption";
import type { ChatMessage } from "../main/orchestrator/vendors/types";
import { formatChannelAttachmentContext } from "../main/channels/agent-input";
import type { WebStore } from "./web-store";
import { WebPersonaRuntime } from "./web-persona-runtime";
import type { WebRunSource } from "./web-continuity";
import type { WebMediaStore } from "./web-media-store";
import type { GeneratedImageAttachment } from "../shared/generated-image";
import { isXilianSelfieRequest } from "../main/xilian-world/life-context";
import type { RelationshipChannel } from "../main/relationship/relationship-log-core";
import { reviewToneResponse } from "../main/orchestrator/tone-review-runtime";

const personaRuntimes = new WeakMap<WebStore, WebPersonaRuntime>();
function personaForStore(store: WebStore): WebPersonaRuntime {
  let persona = personaRuntimes.get(store);
  if (!persona) { persona = new WebPersonaRuntime(store.getDataDir(), { store }); personaRuntimes.set(store, persona); }
  return persona;
}

export function modelConfig(input: Record<string, unknown>, runtime: Record<string, unknown> = {}): VendorConfig {
  const provider = typeof input.provider === "string" && input.provider !== "自定义端点" ? input.provider : CUSTOM_ENDPOINT_PROVIDERS.cloud;
  const explicitTransport = input.explicitTransport === "anthropic" || input.explicitTransport === "responses" || input.explicitTransport === "openai"
    ? input.explicitTransport : getCapabilityOrOpenAI(provider).transport;
  const baseUrl = alignPresetApiBase(String(input.baseUrl ?? "").trim(), explicitTransport);
  const model = String(input.model ?? "").trim();
  if (!baseUrl || !model) throw new Error("请配置模型服务地址和模型名称");
  const url = new URL(baseUrl);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("模型服务地址必须是 HTTP 或 HTTPS URL");
  const normalizedImageGeneration = normalizeImageGeneration(input.imageGeneration);
  const responsesClient = normalizeResponsesClient(input.responsesClient);
  return { provider, baseUrl, model, apiKey: String(input.apiKey ?? ""), explicitTransport,
    ...(typeof runtime.disableMaxToken === "boolean" ? { disableMaxToken: runtime.disableMaxToken } : {}),
    ...(runtime.thinkingOverride === -1 || runtime.thinkingOverride === 0 || runtime.thinkingOverride === 1 ? { thinkingOverride: runtime.thinkingOverride } : {}),
    ...(typeof input.contextWindowTokens === "number" && Number.isFinite(input.contextWindowTokens) && input.contextWindowTokens > 0
      ? { contextWindowTokens: Math.floor(input.contextWindowTokens) } : {}),
    ...(imageGenerationReady(normalizedImageGeneration) ? { imageGeneration: normalizedImageGeneration } : {}),
    ...(responsesClient ? { responsesClient } : {}),
    ...(typeof input.responsesNative === "boolean" ? { responsesNative: input.responsesNative } : {}),
    reasoning: normalizeReasoningPreference(input.reasoning), manualReasoning: normalizeManualReasoningConfig(input.manualReasoning) };
}

export function modelError(error: unknown, apiKey = ""): string {
  const detail = error instanceof AgentRuntimeError ? error.displayFailure?.providerMessage : undefined;
  let message = getTranscriptCompactionDisplayMessage(error) ?? (error instanceof Error ? error.message : String(error));
  if (apiKey) message = message.split(apiKey).join("[已隐藏密钥]");
  if (/abort|cancelled|timeout|超时/i.test(message)) return "模型请求已取消或超时，请检查服务地址、网络和超时设置";
  return withProviderMessage(message.slice(0, 1000), detail);
}

export async function testModel(input: Record<string, unknown>, timeoutMs: number, runtime?: Record<string, unknown>) {
  const started = Date.now();
  try {
    const config = { ...modelConfig(input, runtime), testTimeoutMs: timeoutMs };
    const result = await getAdapterForConfig(config).testConnection(config);
    return { ...result, ...(result.error ? { error: redactDiagnostic(result.error, config.apiKey) ?? "模型连接测试失败" } : {}) };
  } catch (error) { return { ok: false, latency: Date.now() - started, error: modelError(error, String(input.apiKey ?? "")) }; }
}

export async function testVisionModel(input: Record<string, unknown>, timeoutMs: number, profiles: readonly VisionWindowProfile[] = []) {
  const started = Date.now();
  try {
    if (input.contextWindowTokens !== undefined && !isValidContextWindowTokens(input.contextWindowTokens)) {
      throw new Error("视觉模型上下文窗口须为至少 4096 的整数");
    }
    const parsed = modelConfig({ ...input, provider: "独立视觉模型", explicitTransport: "openai" });
    const config = { ...parsed, ...resolveVisionWindow(parsed, profiles) };
    const adapter = getAdapterForConfig(config);
    const request = fitModelRequestToWindow(adapter, config, {
      model: config.model, messages: [{ role: "user", content: [
        { type: "text", text: "这张图片是什么颜色？请只用一个词回答。" },
        { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAJ0lEQVR42u3NsQkAAAjAsP7/tF7hIASyp6lTCQQCgUAgEAgEgi/BAjLD/C5w/SM9AAAAAElFTkSuQmCC" } },
      ] }], maxTokens: 512, stream: false,
    });
    const result = await generateChatWithAiSdk({ adapter, config, timeoutMs, request });
    if (!result.text.trim()) throw new Error("视觉模型返回空回复");
    return { ok: true, latency: Date.now() - started, sample: result.text.slice(0, 80) };
  } catch (error) { return { ok: false, latency: Date.now() - started, error: modelError(error, String(input.apiKey ?? "")) }; }
}

export async function resolveWebModel(store: WebStore, input: { sessionId?: string; modelProfileId?: string; model?: string }) {
  const settings = await store.getSettings();
  const session = input.sessionId ? await store.get(input.sessionId) : null;
  const profile = settings.modelProfiles.find(item => item.id === (session?.modelProfileId ?? input.modelProfileId))
    ?? settings.modelProfiles.find(item => item.id === settings.defaultModelProfileId) ?? settings.modelProfiles[0];
  if (!profile) throw new Error("尚未配置模型，请在模型设置中添加模型后重试");
  const requestedModel = session ? session.model : input.model;
  const selected = typeof requestedModel === "string" && (!Array.isArray(profile.models) || profile.models.includes(requestedModel)) ? requestedModel : profile.model;
  const modelOptions = profile.modelOptions && typeof profile.modelOptions === "object" ? profile.modelOptions as Record<string, Record<string, unknown>> : {};
  const option = modelOptions[String(selected)];
  const configured = modelConfig({ ...profile, model: selected, manualReasoning: option?.manualReasoning ?? profile.manualReasoning,
    contextWindowTokens: option?.contextWindowTokens ?? profile.contextWindowTokens ?? settings.config.contextWindowTokens }, settings.config);
  const config = { ...configured, contextWindowTokens: resolveModelContextWindow(configured, getAdapterForConfig(configured).transport) };
  return { settings, session, profile, config };
}

export async function requestSessionModel(store: WebStore, sessionId: string, prompt: string, options: {
  signal?: AbortSignal; onDelta?: (delta: UnifiedStreamDelta) => void;
  onRetryStatus?: (status: ModelRetryStatus) => void;
  persona?: WebPersonaRuntime; styleId?: unknown; legacyStyle?: unknown; channel?: RelationshipChannel; media?: WebMediaStore;
  currentUserText?: string;
  /** Only index.ts can confirm that the final bubble was actually committed. */
  webRun?: WebRunSource & { afterCommit: (record: () => Promise<void>) => void };
  /** Headless channel inputs are transient and must never be persisted as model history. */
  attachments?: Array<{ name: string; text: string }>;
  imageAttachments?: Array<{ name: string; filePath: string; mime?: string }>;
} = {}): Promise<ChatResponse & { generatedAttachments?: GeneratedImageAttachment[] }> {
  const { settings, session, config } = await resolveWebModel(store, { sessionId });
  if (!session) throw new Error("对话不存在");
  const persona = options.persona ?? personaForStore(store);
  const shouldRecord = settings.config.memoryMode !== "off" && !session.messages.some(m => m.channelSource?.chatType === "group");
  const localChat = !!options.webRun && session.mode === "chat" && !options.channel;
  let webTurn: ReturnType<WebPersonaRuntime["prepareWebTurn"]>;
  if (localChat && options.webRun && shouldRecord && prompt.trim() === options.currentUserText?.trim()) {
    try { webTurn = persona.prepareWebTurn(session, options.webRun, options.currentUserText); }
    catch { console.warn("[WebPersona] 无法确认关系设置，本轮跳过记录"); }
  }
  const attachmentContext = formatChannelAttachmentContext(options.attachments);
  const modelPrompt = attachmentContext ? `${prompt}\n\n${attachmentContext}` : prompt;
  const built = await persona.build({ session, settings, config, prompt: modelPrompt, currentUserText: options.currentUserText, styleId: options.styleId, legacyStyle: options.legacyStyle, channel: options.channel });
  const messages = addWebImageAttachments(built.messages, options.imageAttachments);
  const timeoutMs = Number(settings.timeout.chatRequestTimeout ?? settings.timeout.requestTimeout) || 300_000;
  const reviewEnabled = built.mode === "chat" && settings.general.chatToneReviewEnabled === true;
  const imageGeneration = config.imageGeneration?.enabled && built.worldSnapshot && isXilianSelfieRequest(prompt)
    ? { ...config.imageGeneration, quality: "medium" as const, referenceImages: readXilianReferenceImages(
      listXilianReferenceImages([store.getDataDir(), path.join(process.cwd(), "resources")])) }
    : config.imageGeneration;
  const request = { model: config.model, messages, promptLayers: built.metadata, ...built.sampling, stream: Boolean(options.onDelta),
    ...(imageGeneration?.enabled ? { imageGeneration } : {}) };
  try {
    const adapter = getAdapterForConfig(config);
    let outgoing;
    try {
      outgoing = fitModelRequestToWindow(adapter, config, request);
    } catch (error) {
      if (!(error instanceof TranscriptCompactionRequiredError) || error.reason !== "post_compaction_over_budget" || !built.historyCount) throw error;
      const start = messages[0]?.role === "system" ? 1 : 0;
      const end = start + built.historyCount;
      const prefix = messages.slice(0, start);
      const current = messages.slice(end);
      // 先确认固定提示、运行环境、附件与当前指令能放入窗口，再对独立 Web 会话生成临时摘要。
      fitModelRequestToWindow(adapter, config, { ...request, messages: [...prefix, ...current] });
      const history = messages.slice(start, end);
      const summary = await callSummarizeModel(history, adapter, config, options.signal, { timeoutMs, timezone: built.timezone });
      const checkpoint = buildCompactionCheckpoint(summary);
      outgoing = fitModelRequestToWindow(adapter, config, { ...request, messages: [...prefix, checkpoint, ...current] });
      const recent = history.map(message => message.role).lastIndexOf("user");
      if (recent > 0) {
        try {
          outgoing = fitModelRequestToWindow(adapter, config, { ...request,
            messages: [...prefix, checkpoint, ...history.slice(recent), ...current] });
        } catch (error) {
          // 这段对话已包含在摘要中，只有空间允许时才同时保留最近一轮原话。
          if (!(error instanceof TranscriptCompactionRequiredError) ||
            (error.reason !== "post_compaction_over_budget" && error.reason !== "output_limit_disabled")) throw error;
        }
      }
    }
    const draftStartedAt = Date.now();
    const preparedRequest = outgoing;
    let stream = !!options.onDelta;
    let switched = false;
    let result = await runModelRequestWithRetry(async attempt => {
      let receivedDelta = false;
      const invoke = async (): Promise<ChatResponse> => {
        const modelInput = {
          adapter, config, request: { ...preparedRequest, stream }, timeoutMs, signal: attempt.signal,
          onStreamActivity: attempt.onStreamActivity, onImageStart: attempt.onImageStart,
        };
        if (!stream) return generateChatWithAiSdk(modelInput);
        return streamChatWithAiSdk({ ...modelInput, onDelta(delta) {
          if (attempt.signal.aborted) return;
          receivedDelta = true;
          if (reviewEnabled || !options.onDelta) { attempt.onProgress(); return; }
          if (delta.type === "text_delta" || delta.type === "reasoning_delta") attempt.onVisibleDelta();
          else attempt.onProgress();
          options.onDelta(delta);
        } });
      };
      let reply: ChatResponse;
      try { reply = await invoke(); }
      catch (error) {
        if (attempt.signal.aborted || receivedDelta || switched) throw error;
        if (stream ? !isExplicitStreamUnsupported(error, { requireHttpStatus: true }) : !isExplicitStreamRequired(error)) throw error;
        stream = !stream;
        switched = true;
        reply = await invoke();
      }
      attempt.signal.throwIfAborted();
      return requireUsableDraft(reply, adapter.id, config.model);
    }, {
      provider: adapter.id, model: config.model,
      maxRetries: typeof settings.config.modelRequestMaxRetries === "number" ? settings.config.modelRequestMaxRetries : 2,
      idleTimeoutMs: resolveModelRequestTimeoutMs({ modelRequestTimeoutSec: Number(settings.timeout.modelRequestTimeoutSec) }),
      getRemainingBudgetMs: () => timeoutMs > 0 ? timeoutMs - (Date.now() - draftStartedAt) : Infinity,
      signal: options.signal, recoverDraft: !!options.onRetryStatus, onStatus: options.onRetryStatus,
    });
    if (!stream && options.onDelta && !reviewEnabled) {
      if (result.thinking) options.onDelta({ type: "reasoning_delta", delta: result.thinking });
      if (result.text) options.onDelta({ type: "text_delta", delta: result.text });
    }
    if (reviewEnabled) {
      const remaining = timeoutMs - (Date.now() - draftStartedAt);
      if (remaining > 0) result = await reviewToneResponse({
        request: outgoing, response: result, adapter, config, signal: options.signal,
        currentUserText: options.currentUserText ?? prompt,
        timeoutMs: Math.min(60_000, remaining),
      });
      options.signal?.throwIfAborted();
      if (result.text) options.onDelta?.({ type: "text_delta", delta: result.text });
    }
    const generatedAttachments: GeneratedImageAttachment[] = [];
    for (const image of result.generatedImages ?? []) {
      try {
        if (!options.media) throw new Error("Web 图片存储不可用");
        generatedAttachments.push(await options.media.saveGeneratedImage(image));
      } catch (error) {
        console.warn("[WebMedia] 生成图片保存失败", error instanceof Error ? error.message : "unknown");
      }
    }
    if (isXilianSelfieRequest(prompt) && config.imageGeneration?.enabled && built.worldSnapshot) {
      try {
        const artifact = persona.claimXilianSelfieArtifact(built.worldSnapshot);
        if (artifact) {
          if (generatedAttachments.length > 0) {
            persona.completeXilianSelfieArtifact(artifact.id, {
              imageModel: config.imageGeneration.model,
              outputPath: generatedAttachments[0]?.previewUrl,
            });
          } else {
            persona.failXilianSelfieArtifact(artifact.id, "parse");
          }
        }
      } catch (error) {
        console.warn("[XilianWorld] Web 自拍 artifact 状态写入失败", error);
      }
    }
    if (!options.signal?.aborted && result.text.trim() && shouldRecord && (!localChat || webTurn)) {
      const record = async () => {
        try {
          if (options.signal?.aborted || (await store.getSettings()).config.memoryMode === "off") return;
          if (webTurn) {
            const current = await store.get(sessionId);
            if (current && !options.signal?.aborted) await webTurn(current, result.text);
          } else {
            await persona.recordTurn(prompt, result.text, options.channel, built.mode);
          }
        } catch { console.warn("[WebPersona] 无法保存关系线索，请检查数据目录写入权限"); }
      };
      if (options.webRun) options.webRun.afterCommit(record);
      else await record();
    }
    return {
      ...result,
      ...(generatedAttachments.length ? { generatedAttachments } : {}),
      ...(generatedAttachments.length ? { generatedImages: undefined } : {}),
    };
  } catch (error) { throw new Error(modelError(error, config.apiKey)); }
}

/** Add channel images as standard OpenAI-compatible blocks before adapter projection. */
function addWebImageAttachments(
  messages: ChatMessage[],
  images: Array<{ name: string; filePath: string; mime?: string }> | undefined,
): ChatMessage[] {
  if (!images?.length) return messages;
  const latestUserIndex = messages.map((message) => message.role).lastIndexOf("user");
  if (latestUserIndex < 0) return messages;
  const current = messages[latestUserIndex];
  const text = typeof current.content === "string"
    ? current.content
    : Array.isArray(current.content) ? current.content.filter((block) => block.type === "text").map((block) => block.text).join("\n") : "";
  const blocks: NonNullable<ChatMessage["content"]> = [{ type: "text", text }];
  for (const image of images) {
    const validated = validateCaptionImagePath(image.filePath);
    if (!validated.ok) {
      blocks.push({ type: "text", text: `图片 ${image.name} 无法读取：${validated.error}。请诚实说明暂时无法看清这张图，不要编造图片内容。` });
      continue;
    }
    blocks.push({ type: "image_url", image_url: { url: `data:${validated.mime};base64,${validated.buffer.toString("base64")}` } });
  }
  const next = messages.slice();
  next[latestUserIndex] = { ...current, content: blocks };
  return next;
}
