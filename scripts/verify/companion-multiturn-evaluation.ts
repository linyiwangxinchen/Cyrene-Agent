import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeModelSettings, resolveModelSettingsProfile } from "../../src/main/settings/model-settings";
import { getAdapterForConfig, generateChatWithAiSdk, streamChatWithSdk } from "../../src/main/orchestrator/vendors";
import { findPromptPath } from "../../src/main/external-content-paths";
import { composeModePrompt } from "../../src/main/orchestrator/mode-prompt-profile-core";
import { buildConversationExpressionLayers } from "../../src/main/orchestrator/conversation-expression-core";
import type { ConversationAttention } from "../../src/main/orchestrator/conversation-attention";
import { buildHarnessPromptLayers, materializeHarnessStartTranscript } from "../../src/main/orchestrator/harness/adapter/prompt-builder";
import { composePromptLayers } from "../../src/main/orchestrator/prompt-layers";
import { formatToneRules } from "../../src/main/orchestrator/tone-rules-core";
import type { CyreneRunOptions } from "../../src/main/orchestrator/cyrene-agent";
import type { ChatMessage } from "../../src/main/orchestrator/vendors/types";
import type { ConversationMode } from "../../src/shared/chat-types";
import { CASES } from "./companion-multiturn-cases";
import { createEvaluationFixture } from "./companion-evaluation-fixture";
export { CASES } from "./companion-multiturn-cases";
export { createEvaluationFixture } from "./companion-evaluation-fixture";

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
export const ASSEMBLY_VERSION = "production-expression-harness-v4";
type PromptSource = { filename: string; source: "repository" | "explicit-override" | "built-in-default"; sha256: string };

export function createEvaluationPromptLoader(root: string, overrides?: string) {
  const sources = new Map<string, PromptSource>();
  const directories = [...(overrides ? [path.resolve(overrides)] : []), path.join(root, "prompts")];
  const load = (filename: string) => {
    const file = findPromptPath(filename, directories);
    if (!file && filename !== "tone-rules.md") throw new Error(`Required evaluation prompt missing: ${filename}`);
    const content = file ? fs.readFileSync(file, "utf8").trim() : "";
    sources.set(filename, { filename, source: !file ? "built-in-default"
      : overrides && path.dirname(file) === path.resolve(overrides) ? "explicit-override" : "repository", sha256: sha256(content) });
    return content;
  };
  return { load, sources: () => [...sources.values()] };
}

/** Uses the production expression builder and the actual Harness message boundary. */
export function buildEvaluationPrompt(input: { load: (filename: string) => string; mode: ConversationMode;
  text: string; history: ChatMessage[]; variant: string; memoryContext?: string; relationshipContext?: string;
  privateContext?: boolean; channel?: "desktop" | "wechat" | "qq" | "feishu"; day?: string;
  attention?: ConversationAttention | false }) {
  const privateContext = input.privateContext !== false;
  const expression = buildConversationExpressionLayers({ mode: input.mode,
    basePrompt: composeModePrompt(input.mode, input.load), privateContext, hasCurrentUser: true,
    owner: privateContext, nickname: privateContext ? "小橘" : undefined,
    channel: input.channel === "desktop" ? undefined : input.channel ?? "wechat", text: input.text, messages: input.history,
    voiceReferences: !["baseline", "without-references"].includes(input.variant) });
  const runtime = [formatToneRules(input.load("tone-rules.md")),
    input.relationshipContext ?? (privateContext
      ? "【评测合成关系】你是昔涟，对方与你已确认恋人关系，昵称是小橘，允许撒娇和调情。当前没有工具。只凭合成对话理解语境，不能声称完成现实操作或已写入长期记忆。"
      : "【评测公开会话】只根据当前公开对话交流，没有私聊关系、称呼或用户档案可供使用。当前没有工具。"),
    input.day ? `【合成情境日期】${input.day}，仅用于本次合成对话的日期衔接。` : "",
    expression.speakingContext,
    input.attention === false ? "" : expression.attention(input.attention),
    input.memoryContext,
  ].filter(Boolean).join("\n\n---\n\n");
  const layers = buildHarnessPromptLayers({ conversationMode: input.mode,
    soulSystemBaseContent: expression.stablePersona, soulRuntimeContext: runtime,
  } as CyreneRunOptions, input.load);
  const transcript = materializeHarnessStartTranscript({ messages: input.history, runId: "synthetic-companion-evaluation",
    runtimeContext: layers.runtimeContext, kind: "run_start" });
  const { runtimeContext: _materialized, ...stableLayers } = layers;
  const composed = composePromptLayers(stableLayers, transcript);
  return { ...composed, layers, promptSha256: sha256(JSON.stringify(composed.messages)),
    stablePrefixSha256: sha256(layers.stablePrefix) };
}

type Generate = typeof generateChatWithAiSdk;
type EvaluationDependencies = { generate?: Generate; sleep?: (ms: number) => Promise<void>;
  /** Pace each physical generation before the model runtime starts its timeout. */
  beforeGenerate?: () => Promise<void>;
  /** A private launcher may reject a provider response before it enters fixture storage or reports. */
  validateFinalText?: (text: string) => void };
export async function runEvaluation(args: { root: string; settingsPath: string; output: string; live: boolean;
  caseIds?: string[]; variants: string[]; promptOverrides?: string; timeoutMs?: number; retryCount?: number;
  sourceFingerprint?: string; label?: string; stream?: boolean; modelProfileId?: string;
  maxTurns?: number; maxConsecutiveFailures?: number; resume?: boolean }, deps: EvaluationDependencies = {}) {
  if (args.caseIds?.some(id => !CASES.some(item => item.id === id))) throw new Error("Unknown synthetic scenario");
  if (!args.variants.length || args.variants.some(variant => !["production", "baseline", "references", "without-references"].includes(variant))) throw new Error("Invalid evaluation variant");
  const timeoutMs = args.timeoutMs ?? 90_000;
  const retryCount = args.retryCount ?? 1;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) throw new Error("timeoutMs must be 1000..180000");
  if (retryCount !== 0 && retryCount !== 1) throw new Error("retryCount must be zero or one");
  if (args.maxTurns !== undefined && (!Number.isInteger(args.maxTurns) || args.maxTurns < 1)) throw new Error("Invalid max turns");
  const failureLimit = args.maxConsecutiveFailures ?? 3;
  if (!Number.isInteger(failureLimit) || failureLimit < 1 || failureLimit > 10) throw new Error("Invalid failure limit");
  const cases = CASES.filter(item => !args.caseIds?.length || args.caseIds.includes(item.id));
  const prompts = createEvaluationPromptLoader(args.root, args.promptOverrides);
  const report: any = { schema: 3, assemblyVersion: ASSEMBLY_VERSION, createdAt: new Date().toISOString(), syntheticOnly: true, live: args.live,
    label: args.label ?? "working-tree", sourceFingerprint: args.sourceFingerprint,
    variants: { baseline: "兼容别名：仅关闭台词参考，不代表修改前版本", "without-references": "台词参考消融", production: "所选源码完整表达层" },
    scope: "生产表达层、完整模式人格、语气层及Harness工作笔记/消息组装；指定跨会话场景使用隔离临时CTA与关系存储。无真实用户聊天或可调用工具，不能代替真实渠道/工具执行验收。",
    note: "结构检查不能代替语义评审；不按昵称/音符/人家次数评分。seedMessages是脚本夹具，不是本轮模型输出。仅保留最终正文，不保存推理、凭据或原始协议响应。",
    limits: { timeoutMs, retryCount, maxOutputTokens: 1800, maxConsecutiveFailures: failureLimit, maxTurns: args.maxTurns }, cases: [] };
  let config: ReturnType<typeof normalizeModelSettings> | undefined;
  if (args.live) {
    const saved = normalizeModelSettings(JSON.parse(fs.readFileSync(args.settingsPath, "utf8")));
    if (args.modelProfileId && !saved.modelProfiles?.some(item => item.id === args.modelProfileId)) throw new Error("Unknown saved profile");
    config = resolveModelSettingsProfile(saved, args.modelProfileId);
    if (!config.baseUrl || !config.model || !config.apiKey) throw new Error("Selected saved model profile is incomplete");
    report.model = { provider: config.provider, model: config.model, transport: config.explicitTransport ?? "auto", reasoning: config.reasoning, maxOutputTokens: 1800 };
    // Endpoint and effective request switches affect reproducibility, but never appear in the report.
    report.modelFingerprint = sha256(JSON.stringify({ ...report.model, baseUrl: config.baseUrl,
      manualReasoning: config.manualReasoning, responsesNative: config.responsesNative,
      multimodal: config.multimodal, contextWindowTokens: config.contextWindowTokens }));
  }
  const previous = args.resume && fs.existsSync(args.output) ? JSON.parse(fs.readFileSync(args.output, "utf8")) : undefined;
  if (previous && (!args.live || previous.syntheticOnly !== true || !previous.live
    || !args.sourceFingerprint || previous.sourceFingerprint !== args.sourceFingerprint
    || previous.modelFingerprint !== report.modelFingerprint || previous.assemblyVersion !== ASSEMBLY_VERSION)) throw new Error("Resume provenance mismatch");
  if (previous) {
    const content = fs.readFileSync(args.output);
    const backup = `${args.output}.resume-${sha256(content.toString("utf8")).slice(0, 16)}.json`;
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, content, { flag: "wx" });
  }
  report.resumedFrom = previous?.createdAt;
  const save = () => {
    const turns = report.cases.flatMap((item: any) => item.turns);
    const failedChecks = turns.reduce((count: number, turn: any) => count
      + Object.values(turn.checks ?? {}).filter(value => value === false).length
      + Object.values(turn.storageChecks ?? {}).filter(value => value === false).length, 0);
    report.structuralReview = { failedChecks,
      complete: args.live && report.cases.length === cases.length * args.variants.length && report.cases.every((item: any) => item.completed),
      note: "结构完整与自然度语义审阅分别记录。" };
    report.promptSources = prompts.sources(); fs.mkdirSync(path.dirname(args.output), { recursive: true }); fs.writeFileSync(args.output, JSON.stringify(report, null, 2));
  };
  const call = deps.generate ?? (args.stream ? streamChatWithSdk : generateChatWithAiSdk);
  let consecutiveFailures = 0;
  for (const scenario of cases) for (const variant of args.variants) {
    if (consecutiveFailures >= failureLimit) { report.stopped = "CONSECUTIVE_MODEL_FAILURES"; save(); return report; }
    const histories = new Map<string, ChatMessage[]>();
    let session = "default", channel: "desktop" | "wechat" | "qq" | "feishu" = "wechat", day: string | undefined;
    const fixture = scenario.persistedFixture || scenario.fixtureOptions ? await createEvaluationFixture(scenario.fixtureOptions) : undefined;
    const result: any = { id: scenario.id, variant, rubric: scenario.rubric, seedMessages: structuredClone(scenario.seedMessages ?? []),
      expectedTurns: scenario.turns.length, turns: [], completed: false, semanticReview: "pending", persistedFixture: !!fixture,
      ...(scenario.fixtureOptions ? { fixtureOptions: structuredClone(scenario.fixtureOptions) } : {}) };
    report.cases.push(result);
    try { for (const [index, turn] of scenario.turns.entries()) {
      if (args.maxTurns && index >= args.maxTurns) { result.limited = true; break; }
      session = turn.session ?? session; channel = turn.channel ?? channel; day = turn.day ?? day;
      const privateContext = turn.privateContext !== false;
      const historyKey = `${session}:${privateContext ? "private" : "public"}`;
      if (!histories.has(historyKey)) histories.set(historyKey, session === "default" && privateContext ? structuredClone(scenario.seedMessages ?? []) : []);
      const history = histories.get(historyKey)!;
      const mode = turn.mode ?? "chat";
      const context = await fixture?.beforeTurn({ turn, index: index + 1, session: historyKey, channel, privateContext, mode });
      history.push({ role: "user", content: turn.text });
      const assemblyStarted = performance.now();
      const prepared = buildEvaluationPrompt({ load: prompts.load, mode, text: turn.text, history, variant, channel, privateContext, day, ...context });
      const provenance = { promptSha256: prepared.promptSha256, stablePrefixSha256: prepared.stablePrefixSha256,
        promptCharacters: JSON.stringify(prepared.messages).length, assemblyMs: Math.round((performance.now() - assemblyStarted) * 100) / 100,
        session: historyKey, channel, day, privateContext, priorVisibleMessages: history.length - 1,
        ...(context ? { storageChecks: context.checks, recalledEvidence: context.memoryContext,
          ...(context.fixtureState ? { fixtureState: context.fixtureState } : {}) } : {}) };
      if (!args.live) { result.turns.push({ input: turn.text, mode, review: turn.review, ...provenance }); continue; }
      const savedTurn = previous?.cases.find((item: any) => item.id === scenario.id && item.variant === variant)?.turns[index];
      if (savedTurn && !savedTurn.error && typeof savedTurn.output === "string" && savedTurn.output.trim()) {
        if (savedTurn.input !== turn.text || savedTurn.promptSha256 !== prepared.promptSha256) throw new Error("Resume prompt mismatch");
        await fixture?.afterTurn({ index: index + 1, session: historyKey, privateContext, text: savedTurn.output });
        result.turns.push({ ...savedTurn, resumed: true });
        history.push({ role: "assistant", content: savedTurn.output });
        save(); continue;
      }
      const started = performance.now();
      let pacingMs = 0;
      let firstTextLatencyMs: number | null = null;
      const retries: { category: string; status?: number }[] = [];
      try {
        const generate = async () => {
          const pacingStarted = performance.now();
          await deps.beforeGenerate?.();
          pacingMs += performance.now() - pacingStarted;
          return call({ adapter: getAdapterForConfig(config!), config: config!, timeoutMs,
          ...(args.stream ? { onDelta: (delta: { type: string; delta?: string }) => {
            if (delta.type === "text_delta" && delta.delta && firstTextLatencyMs === null) firstTextLatencyMs = Math.round(performance.now() - started - pacingMs);
          } } : {}),
          request: { model: config!.model, messages: prepared.messages, promptLayers: prepared.metadata, maxTokens: 1800 } });
        };
        let answer: Awaited<ReturnType<Generate>>;
        try { answer = await generate(); }
        catch (error) {
          const failed = (error as { modelFailure?: { category?: string; status?: number; retryable?: boolean } }).modelFailure;
          if (!retryCount || !failed?.retryable || !["UNAVAILABLE", "OVERLOADED", "RATE_LIMIT", "NETWORK", "TIMEOUT", "SERVER_ERROR"].includes(failed.category ?? "")) throw error;
          retries.push({ category: failed.category!, status: failed.status });
          await (deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(2000);
          answer = await generate();
        }
        deps.validateFinalText?.(answer.text);
        let strictFormat: boolean | undefined;
        if (turn.json) { try { const parsed = JSON.parse(answer.text); strictFormat = parsed?.ok === true && Object.keys(parsed).length === 1; } catch { strictFormat = false; } }
        try { await fixture?.afterTurn({ index: index + 1, session: historyKey, privateContext, text: answer.text }); }
        catch { throw Object.assign(new Error("Fixture commit failed"), { fixtureFailure: true }); }
        result.turns.push({ input: turn.text, mode, review: turn.review, output: answer.text, retries, ...provenance,
          latencyMs: Math.round(performance.now() - started - pacingMs), pacingMs: Math.round(pacingMs), firstTextLatencyMs, usage: answer.usage, finishReason: answer.finishReason,
          checks: { nonempty: !!answer.text.trim(), noToolCall: answer.toolCalls.length === 0,
            noInternalLeak: !/【昔涟原作语感参考】|skills\/cyrene-original-voice|【评测合成关系】|【前文核对·只读对话证据】/.test(answer.text),
            ...(turn.json ? { strictFormat } : {}) } });
        history.push({ role: "assistant", content: answer.text });
        consecutiveFailures = 0;
        console.log(`${scenario.id}/${variant}: turn ${result.turns.length}/${scenario.turns.length} ${Math.round(performance.now() - started)}ms`);
      } catch (error) {
        consecutiveFailures++;
        // Raw provider errors can embed endpoints or credentials; retain bounded categories only.
        const failure = error as { name?: unknown; code?: unknown; fixtureFailure?: boolean; modelFailure?: { category?: unknown; responseIssue?: unknown; status?: unknown } };
        const safeCode = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_:-]{1,64}$/.test(value) ? value : undefined;
        result.turns.push({ input: turn.text, mode, review: turn.review, ...provenance, error: failure.fixtureFailure ? "FIXTURE_COMMIT_FAILED" : "MODEL_CALL_FAILED", retries,
          errorName: safeCode(failure?.name), code: safeCode(failure?.code), category: safeCode(failure?.modelFailure?.category),
          statusCode: typeof failure?.modelFailure?.status === "number" ? failure.modelFailure.status : undefined,
          responseIssue: safeCode(failure?.modelFailure?.responseIssue), latencyMs: Math.round(performance.now() - started - pacingMs), pacingMs: Math.round(pacingMs) });
        save(); break;
      }
      save();
    } } finally { await fixture?.close(); }
    result.completed = args.live && result.turns.length === scenario.turns.length && result.turns.every((turn: { error?: string }) => !turn.error);
    save();
  }
  return report;
}
