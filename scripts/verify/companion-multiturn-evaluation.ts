import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeModelSettings, resolveModelSettingsProfile } from "../../src/main/settings/model-settings";
import { getAdapterForConfig, generateChatWithAiSdk } from "../../src/main/orchestrator/vendors";
import { findPromptPath } from "../../src/main/external-content-paths";
import { composeModePrompt } from "../../src/main/orchestrator/mode-prompt-profile-core";
import { buildConversationExpressionLayers } from "../../src/main/orchestrator/conversation-expression-core";
import { buildHarnessPromptLayers, materializeHarnessStartTranscript } from "../../src/main/orchestrator/harness/adapter/prompt-builder";
import { composePromptLayers } from "../../src/main/orchestrator/prompt-layers";
import { formatToneRules } from "../../src/main/orchestrator/tone-rules-core";
import type { CyreneRunOptions } from "../../src/main/orchestrator/cyrene-agent";
import type { ChatMessage } from "../../src/main/orchestrator/vendors/types";
import type { ConversationMode } from "../../src/shared/chat-types";
import { CASES } from "./companion-multiturn-cases";
export { CASES } from "./companion-multiturn-cases";

const sha256 = (content: string) => createHash("sha256").update(content).digest("hex");
export const ASSEMBLY_VERSION = "production-expression-harness-v2";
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
  text: string; history: ChatMessage[]; variant: string; memoryContext?: string }) {
  const expression = buildConversationExpressionLayers({ mode: input.mode,
    basePrompt: composeModePrompt(input.mode, input.load), privateContext: true, hasCurrentUser: true,
    owner: true, nickname: "小橘", channel: "wechat", text: input.text, messages: input.history,
    voiceReferences: input.variant !== "baseline" });
  const runtime = [formatToneRules(input.load("tone-rules.md")),
    "【评测合成关系】你是昔涟，对方与你已确认恋人关系，昵称是小橘，允许撒娇和调情。当前没有工具。只凭合成对话理解语境，不能声称完成现实操作或已写入长期记忆。",
    expression.speakingContext,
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
type EvaluationDependencies = { generate?: Generate; sleep?: (ms: number) => Promise<void> };
export async function runEvaluation(args: { root: string; settingsPath: string; output: string; live: boolean;
  caseIds?: string[]; variants: string[]; promptOverrides?: string; timeoutMs?: number; retryCount?: number }, deps: EvaluationDependencies = {}) {
  if (args.caseIds?.some(id => !CASES.some(item => item.id === id))) throw new Error("Unknown synthetic scenario");
  if (!args.variants.length || args.variants.some(variant => !["production", "baseline", "references"].includes(variant))) throw new Error("Invalid evaluation variant");
  const timeoutMs = args.timeoutMs ?? 90_000;
  const retryCount = args.retryCount ?? 1;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) throw new Error("timeoutMs must be 1000..180000");
  if (retryCount !== 0 && retryCount !== 1) throw new Error("retryCount must be zero or one");
  const cases = CASES.filter(item => !args.caseIds?.length || args.caseIds.includes(item.id));
  const prompts = createEvaluationPromptLoader(args.root, args.promptOverrides);
  const report: any = { schema: 2, assemblyVersion: ASSEMBLY_VERSION, createdAt: new Date().toISOString(), syntheticOnly: true, live: args.live,
    scope: "生产共用表达层、完整模式人格、语气层与真实Harness工作笔记及消息组装；合成关系，无真实记忆、聊天数据库或可调用工具。",
    note: "结构检查不能代替语义评审；不按昵称/音符/人家次数评分。seedMessages是脚本夹具，不是本轮模型输出。仅保留最终正文，不保存推理、凭据或原始协议响应。",
    limits: { timeoutMs, retryCount, maxOutputTokens: 1800 }, cases: [] };
  let config: ReturnType<typeof normalizeModelSettings> | undefined;
  if (args.live) {
    config = resolveModelSettingsProfile(normalizeModelSettings(JSON.parse(fs.readFileSync(args.settingsPath, "utf8"))));
    if (!config.baseUrl || !config.model || !config.apiKey) throw new Error("Selected saved model profile is incomplete");
    report.model = { provider: config.provider, model: config.model, transport: config.explicitTransport ?? "auto", reasoning: config.reasoning, maxOutputTokens: 1800 };
  }
  const save = () => { report.promptSources = prompts.sources(); fs.mkdirSync(path.dirname(args.output), { recursive: true }); fs.writeFileSync(args.output, JSON.stringify(report, null, 2)); };
  const call = deps.generate ?? generateChatWithAiSdk;
  for (const scenario of cases) for (const variant of args.variants) {
    const history: ChatMessage[] = structuredClone(scenario.seedMessages ?? []);
    const result: any = { id: scenario.id, variant, rubric: scenario.rubric, seedMessages: structuredClone(scenario.seedMessages ?? []),
      expectedTurns: scenario.turns.length, turns: [], completed: false, semanticReview: "pending" };
    report.cases.push(result);
    for (const turn of scenario.turns) {
      const mode = turn.mode ?? "chat";
      history.push({ role: "user", content: turn.text });
      const prepared = buildEvaluationPrompt({ load: prompts.load, mode, text: turn.text, history, variant });
      const provenance = { promptSha256: prepared.promptSha256, stablePrefixSha256: prepared.stablePrefixSha256,
        promptCharacters: JSON.stringify(prepared.messages).length };
      if (!args.live) { result.turns.push({ input: turn.text, mode, review: turn.review, ...provenance }); continue; }
      const started = performance.now();
      const retries: { category: string; status?: number }[] = [];
      try {
        const generate = () => call({ adapter: getAdapterForConfig(config!), config: config!, timeoutMs,
          request: { model: config!.model, messages: prepared.messages, promptLayers: prepared.metadata, maxTokens: 1800 } });
        let answer: Awaited<ReturnType<Generate>>;
        try { answer = await generate(); }
        catch (error) {
          const failed = (error as { modelFailure?: { category?: string; status?: number; retryable?: boolean } }).modelFailure;
          if (!retryCount || !failed?.retryable || !["UNAVAILABLE", "OVERLOADED", "RATE_LIMIT", "NETWORK", "TIMEOUT"].includes(failed.category ?? "")) throw error;
          retries.push({ category: failed.category!, status: failed.status });
          await (deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(2000);
          answer = await generate();
        }
        let strictFormat: boolean | undefined;
        if (turn.json) { try { const parsed = JSON.parse(answer.text); strictFormat = parsed?.ok === true && Object.keys(parsed).length === 1; } catch { strictFormat = false; } }
        result.turns.push({ input: turn.text, mode, review: turn.review, output: answer.text, retries, ...provenance,
          latencyMs: Math.round(performance.now() - started), usage: answer.usage, finishReason: answer.finishReason,
          checks: { nonempty: !!answer.text.trim(), noToolCall: answer.toolCalls.length === 0,
            noInternalLeak: !/【昔涟原作语感参考】|skills\/cyrene-original-voice|【评测合成关系】|【前文核对·只读对话证据】/.test(answer.text),
            ...(turn.json ? { strictFormat } : {}) } });
        history.push({ role: "assistant", content: answer.text });
        console.log(`${scenario.id}/${variant}: turn ${result.turns.length}/${scenario.turns.length} ${Math.round(performance.now() - started)}ms`);
      } catch (error) {
        // Raw provider errors can embed endpoints or credentials; retain bounded categories only.
        const failure = error as { name?: unknown; code?: unknown; modelFailure?: { category?: unknown; responseIssue?: unknown; status?: unknown } };
        const safeCode = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_:-]{1,64}$/.test(value) ? value : undefined;
        result.turns.push({ input: turn.text, mode, review: turn.review, ...provenance, error: "MODEL_CALL_FAILED", retries,
          errorName: safeCode(failure?.name), code: safeCode(failure?.code), category: safeCode(failure?.modelFailure?.category),
          statusCode: typeof failure?.modelFailure?.status === "number" ? failure.modelFailure.status : undefined,
          responseIssue: safeCode(failure?.modelFailure?.responseIssue), latencyMs: Math.round(performance.now() - started) });
        save(); break;
      }
      save();
    }
    result.completed = args.live && result.turns.length === scenario.turns.length && result.turns.every((turn: { error?: string }) => !turn.error);
    save();
  }
  return report;
}
