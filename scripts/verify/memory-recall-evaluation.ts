import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeModelSettings, resolveModelSettingsProfile } from "../../src/main/settings/model-settings";
import { getAdapterForConfig, generateChatWithAiSdk } from "../../src/main/orchestrator/vendors";
import { buildEvaluationPrompt, createEvaluationPromptLoader } from "./companion-multiturn-evaluation";

/** Only accepts synthetic captures produced by the real SQLite/summary integration suite. */
export async function runMemoryRecallEvaluation(args: { root: string; fixtures: string; settingsPath: string; output: string; live: boolean }) {
  const prompts = createEvaluationPromptLoader(args.root);
  const config = args.live ? resolveModelSettingsProfile(normalizeModelSettings(JSON.parse(fs.readFileSync(args.settingsPath, "utf8")))) : undefined;
  if (args.live && (!config?.baseUrl || !config.model || !config.apiKey)) throw new Error("MODEL_PROFILE_INCOMPLETE");
  const report: any = { schema: 1, createdAt: new Date().toISOString(), syntheticOnly: true, live: args.live,
    scope: "真实临时SQLite/摘要章节/来源撤回/召回输出，经正式表达层、完整soul与Harness消息组装；只将合成召回片段发送给模型。",
    limits: "存储及召回为真实生产函数；摘要生成是确定性替身。最终回答是模型抽查，非完整LongMemEval。没有真实聊天、工具调用或长期记忆写入。",
    model: config ? { provider: config.provider, model: config.model } : undefined, cases: [] };
  const save = () => { report.promptSources = prompts.sources(); fs.mkdirSync(path.dirname(args.output), { recursive: true }); fs.writeFileSync(args.output, JSON.stringify(report, null, 2)); };
  for (const name of ["long-300", "cross-51", "withdrawn", "corrected-short"]) {
    const raw = fs.readFileSync(path.join(args.fixtures, `${name}.json`), "utf8");
    const fixture = JSON.parse(raw);
    if (fixture.syntheticOnly !== true || fixture.pipeline !== "actual-sqlite-transcript-summary-scheduler-and-recall"
      || typeof fixture.context !== "string" || fixture.context.length > 6000) throw new Error("INVALID_SYNTHETIC_FIXTURE");
    const prepared = buildEvaluationPrompt({ load: prompts.load, mode: "chat", text: fixture.query,
      history: [{ role: "user", content: fixture.query }], variant: "production", memoryContext: fixture.context });
    const item: any = { id: name, query: fixture.query, expected: fixture.expected, context: fixture.context, evidence: fixture.evidence,
      fixtureSha256: createHash("sha256").update(raw).digest("hex"), promptSha256: prepared.promptSha256,
      stablePrefixSha256: prepared.stablePrefixSha256, semanticReview: "pending" };
    report.cases.push(item);
    if (config) {
      const start = performance.now();
      try {
        const answer = await generateChatWithAiSdk({ adapter: getAdapterForConfig(config), config, timeoutMs: 90_000,
          request: { model: config.model, messages: prepared.messages, promptLayers: prepared.metadata, maxTokens: 1800 } });
        item.output = answer.text;
        item.checks = { nonempty: !!answer.text.trim(), noToolCall: answer.toolCalls.length === 0,
          noInternalLeak: !/摘要记忆|此前对话章节|来源核验|runtimeContext|synthetic/iu.test(answer.text) };
        item.usage = answer.usage;
      } catch { item.error = "MODEL_CALL_FAILED"; }
      item.latencyMs = Math.round(performance.now() - start);
    }
    save();
    console.log(`${name}: ${config ? item.error ?? "answered" : "prepared"}`);
  }
  return report;
}
