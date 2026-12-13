import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { loadCanonExperiment } from "../../src/main/canon-experience/source";
import { CanonExperienceStore } from "../../src/main/canon-experience/store";
import { runCanonReplay, CANON_REPLAY_POLICY_HASH, CANON_REPLAY_POLICY_VERSION, CANON_REPLAY_DEFAULT_MAX_OUTPUT_TOKENS } from "../../src/main/canon-experience/replay";
import { buildCanonRecall, validateCanonState, canonBranchesEqual } from "../../src/main/canon-experience/recall";
import { CanonExperienceError, type CanonGenerate, type CanonReplayManifest } from "../../src/main/canon-experience/types";
import { normalizeModelSettings, resolveModelSettingsProfile, resolveSessionModelSettings, getDefaultModelProfile } from "../../src/main/settings/model-settings";
import { getProfileSelectableModels } from "../../src/shared/session-model";
import { getAdapterForConfig } from "../../src/main/orchestrator/vendors";
import { streamChatWithAiSdk } from "../../src/main/orchestrator/vendors/model-runtime";
import type { ChatRequest } from "../../src/main/orchestrator/vendors/types";
import { buildEvaluationPrompt, createEvaluationPromptLoader } from "./companion-multiturn-evaluation.ts";
import { CANON_CHAT_CASES } from "./canon-experience-cases";
import { compileCyreneJourney, CYRENE_HOLDOUTS } from "./cyrene-journey";
import { reviewCanonBehavior } from "../../src/main/canon-experience/behavior-review";
import { getModelRequestDiagnostics } from "../../src/shared/model-request-diagnostics";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const failure = (error: unknown) => error instanceof CanonExperienceError ? error.code : "E_CANON_EXPERIMENT_FAILED";

export function readExperimentJson(file: string): any {
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new CanonExperienceError("E_CANON_JSON_LIMIT");
  return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
}

function canonicalDestination(file: string): string {
  let existing = path.resolve(file);
  const tail: string[] = [];
  while (!fs.existsSync(existing)) {
    tail.unshift(path.basename(existing));
    const parent = path.dirname(existing);
    if (parent === existing) throw new CanonExperienceError("E_CANON_OUTPUT_PATH");
    existing = parent;
  }
  const resolved = path.resolve(fs.realpathSync(existing), ...tail);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function within(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return !relative || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

export function validateReportDestination(file: string, protectedFiles: string[], protectedDirectories: string[], blind: boolean): void {
  const destination = canonicalDestination(file);
  if (path.extname(file).toLowerCase() !== ".json" || protectedFiles.some(item => canonicalDestination(item) === destination)
    || protectedDirectories.some(item => within(canonicalDestination(item), destination))) throw new CanonExperienceError("E_CANON_OUTPUT_PATH");
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) throw new CanonExperienceError("E_CANON_OUTPUT_PATH");
    const previous = readExperimentJson(file);
    if (previous?.schema !== 1 || previous?.isolatedExperiment !== true || (blind && !Array.isArray(previous?.items))) {
      throw new CanonExperienceError("E_CANON_OUTPUT_NOT_EXPERIMENT");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }
}

export function writeExperimentReport(file: string, value: unknown, validate: () => void): void {
  validate();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  validate();
  const temporary = path.join(path.dirname(file), `.canon-report-${randomUUID()}.tmp`);
  try {
    const descriptor = fs.openSync(temporary, "wx", 0o600);
    try { fs.writeFileSync(descriptor, JSON.stringify(value, null, 2) + "\n", "utf8"); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    validate();
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error; }
  }
}

function parseArgs(argv: string[]) {
  const command = argv[0] ?? "inspect";
  if (!["inspect", "replay", "review", "evaluate"].includes(command)) throw new CanonExperienceError("E_CANON_COMMAND");
  const values = new Map<string, string>();
  const allowed = new Set(["--manifest", "--corpus-root", "--profile-root", "--profile", "--output", "--settings", "--model-profile", "--model", "--responses-client", "--base-url", "--api-key-env",
    "--max-scenes", "--max-calls", "--max-output-tokens", "--timeout-ms", "--batch-timeout-ms", "--case", "--max-cases", "--max-turns", "--branches", "--through-scene"]);
  let live = false, journey = false;
  for (let i = 1; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--live") { if (live) throw new CanonExperienceError("E_CANON_ARGUMENT"); live = true; continue; }
    if (flag === "--journey") { if (journey) throw new CanonExperienceError("E_CANON_ARGUMENT"); journey = true; continue; }
    if (!allowed.has(flag) || values.has(flag) || !argv[i + 1] || argv[i + 1].startsWith("--")) throw new CanonExperienceError("E_CANON_ARGUMENT");
    values.set(flag, argv[++i]);
  }
  const number = (key: string, fallback: number, maximum: number) => {
    const value = values.has(key) ? Number(values.get(key)) : fallback;
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new CanonExperienceError("E_CANON_BUDGET");
    return value;
  };
  if (journey === values.has("--manifest") || !values.has("--corpus-root")) throw new CanonExperienceError("E_CANON_INPUT_REQUIRED");
  if (command !== "replay" && values.has("--batch-timeout-ms")) throw new CanonExperienceError("E_CANON_ARGUMENT");
  if (command !== "evaluate" && values.has("--through-scene")) throw new CanonExperienceError("E_CANON_ARGUMENT");
  return { command, live, journey, values, number };
}

export function createLiveCaller(settingsPath: string, profileId: string | undefined, timeoutMs: number, maxOutputTokens: number,
  modelOverride?: string, clientMode?: "auto" | "standard" | "codex", baseUrl?: string, apiKeyEnv?: string) {
  const saved = normalizeModelSettings(readExperimentJson(settingsPath));
  if (profileId && !saved.modelProfiles?.some(profile => profile.id === profileId)) throw new CanonExperienceError("E_CANON_MODEL_PROFILE");
  const profile = profileId ? saved.modelProfiles?.find(item => item.id === profileId) : getDefaultModelProfile(saved);
  const selectable = profile ? getProfileSelectableModels(profile) : [saved.model];
  if (modelOverride && (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(modelOverride)
    || !selectable.includes(modelOverride))) throw new CanonExperienceError("E_CANON_MODEL_NOT_IN_PROFILE");
  const selected = profile && modelOverride ? resolveSessionModelSettings(saved, { modelProfileId: profile.id, model: modelOverride })
    : resolveModelSettingsProfile(saved, profileId);
  if (baseUrl) {
    let url: URL;
    try { url = new URL(baseUrl); } catch { throw new CanonExperienceError("E_CANON_ENDPOINT_INVALID"); }
    if (url.username || url.password || url.search || url.hash || (url.protocol !== "https:"
      && !(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
      throw new CanonExperienceError("E_CANON_ENDPOINT_INVALID");
    }
  }
  const environmentKey = apiKeyEnv && Object.hasOwn(process.env, apiKeyEnv) ? process.env[apiKeyEnv] : undefined;
  if (apiKeyEnv && (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(apiKeyEnv) || typeof environmentKey !== "string"
    || !/^[\x21-\x7e]{1,4096}$/u.test(environmentKey))) {
    throw new CanonExperienceError("E_CANON_CREDENTIAL_ENV_INVALID");
  }
  const config = { ...selected, ...(!profile && modelOverride ? { model: modelOverride } : {}),
    ...(baseUrl ? { baseUrl } : {}), ...(apiKeyEnv ? { apiKey: environmentKey! } : {}),
    ...(clientMode ? { responsesClient: { ...selected.responsesClient, mode: clientMode } } : {}) };
  if (!config.apiKey || !config.baseUrl || !config.model) throw new CanonExperienceError("E_CANON_MODEL_CONFIGURATION");
  let lastStarted = 0;
  let calls = 0;
  let lastFailure: Record<string, unknown> | undefined;
  const call = async (request: ChatRequest, signal?: AbortSignal) => {
    if (signal?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
    const delay = Math.max(0, 3000 - (Date.now() - lastStarted));
    if (delay) await new Promise<void>((resolve, reject) => {
      const finish = () => { signal?.removeEventListener("abort", abort); resolve(); };
      const timer = setTimeout(finish, delay);
      const abort = () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(new CanonExperienceError("E_CANON_CANCELLED")); };
      signal?.addEventListener("abort", abort, { once: true });
    });
    if (signal?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
    lastStarted = Date.now();
    calls++;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const answer = await Promise.race([
        streamChatWithAiSdk({ adapter: getAdapterForConfig(config), config, request, timeoutMs, signal: controller.signal }),
        new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new CanonExperienceError("E_CANON_MODEL_TIMEOUT")); }, timeoutMs); }),
      ]);
      if (signal?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
      if (!answer.text.trim() || answer.refusal || answer.toolCalls.length || answer.generatedImages?.length
        || ["length", "max_tokens", "content_filter", "error"].includes(answer.finishReason ?? "")) {
        lastFailure = { category: "INCOMPLETE_RESPONSE", textCharacters: answer.text.length,
          finishReason: ["length", "max_tokens", "content_filter", "error", "stop", "tool_calls"].includes(answer.finishReason ?? "") ? answer.finishReason : "unknown" };
        throw new CanonExperienceError("E_CANON_MODEL_RESPONSE");
      }
      return answer;
    } catch (error) {
      if (signal?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
      if (error instanceof CanonExperienceError) throw error;
      lastFailure = { ...getModelRequestDiagnostics(error) };
      throw new CanonExperienceError("E_CANON_MODEL_FAILED");
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      controller.abort();
    }
  };
  const generate: CanonGenerate = async request => {
    const answer = await call({ model: config.model, stream: true, maxTokens: request.maxOutputTokens,
      messages: [{ role: "system", content: request.system }, { role: "user", content: request.material }] }, request.signal);
    return { text: answer.text, usage: { inputTokens: answer.usage?.input, outputTokens: answer.usage?.output } };
  };
  return { call, generate, calls: () => calls, failure: () => lastFailure, model: config.model,
    modelFingerprint: hash({ provider: config.provider, model: config.model, baseUrl: config.baseUrl, reasoning: config.reasoning,
      explicitTransport: config.explicitTransport, responsesClient: config.responsesClient, maxOutputTokens }) };
}

export async function runCanonExperienceCli(argv: string[], root: string) {
  const args = parseArgs(argv);
  const manifestPath = args.journey ? undefined : path.resolve(args.values.get("--manifest")!);
  const corpusRoot = path.resolve(args.values.get("--corpus-root")!);
  const journey = args.journey ? compileCyreneJourney(corpusRoot) : undefined;
  const experiment = journey?.experiment ?? loadCanonExperiment(corpusRoot, readExperimentJson(manifestPath!) as CanonReplayManifest);
  const { manifest } = experiment;
  const output = path.resolve(args.values.get("--output") ?? path.join(root, "artifacts/canon-experience-report.json"));
  const profileRoot = path.resolve(args.values.get("--profile-root") ?? path.join(root, "artifacts/canon-experience-profiles"));
  const defaultSettingsPath = path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "Cyrene/model-settings.json");
  const settingsPath = path.resolve(args.values.get("--settings") ?? defaultSettingsPath);
  const productionDirectory = path.dirname(path.resolve(defaultSettingsPath));
  if ([corpusRoot, productionDirectory].some(directory => within(canonicalDestination(directory), canonicalDestination(profileRoot)))) {
    throw new CanonExperienceError("E_CANON_PROFILE_ROOT");
  }
  const protectedFiles = [...(manifestPath ? [manifestPath] : []), settingsPath, defaultSettingsPath];
  const protectedDirectories = [corpusRoot, productionDirectory, path.join(profileRoot, "canon-experience")];
  const validateOutput = () => validateReportDestination(output, protectedFiles, protectedDirectories, false);
  const validateBlindOutput = () => validateReportDestination(`${output}.blind.json`, [...protectedFiles, output], protectedDirectories, true);
  validateOutput();
  if (args.command === "evaluate" && args.live) validateBlindOutput();
  const store = new CanonExperienceStore(profileRoot, args.values.get("--profile") ?? "pilot");
  const branches: unknown = args.values.has("--branches") ? JSON.parse(args.values.get("--branches")!) : {};
  if (!branches || typeof branches !== "object" || Array.isArray(branches)
    || Object.values(branches).some(value => typeof value !== "string")) throw new CanonExperienceError("E_CANON_BRANCHES");
  const report: Record<string, any> = { schema: 1, createdAt: new Date().toISOString(), command: args.command,
    live: args.live, manifestId: manifest.id, manifestHash: experiment.manifestHash,
    replayPolicyVersion: CANON_REPLAY_POLICY_VERSION, replayPolicyHash: CANON_REPLAY_POLICY_HASH,
    isolatedExperiment: true, productionPersonaChanged: false, productionMemoriesChanged: false,
    note: "原著来源、角色视角与生成解释分别保存；结构检查不能替代角色自然度盲评。" };
  const save = () => writeExperimentReport(output, report, validateOutput);
  if (args.command === "inspect") {
    if (args.live) throw new CanonExperienceError("E_CANON_INSPECT_IS_OFFLINE");
    report.status = "validated";
    report.documents = manifest.documents.length;
    if (journey) report.journey = journey.index;
    report.evidence = manifest.evidence.length;
    report.scenes = manifest.scenes.map(scene => ({ id: scene.id, phase: scene.phase, memoryEpoch: scene.memoryEpoch,
      order: scene.order, inputCount: scene.input.length, outcomeCount: scene.outcome.length }));
    save();
    return { output, status: report.status, scenes: manifest.scenes.length };
  }
  if (args.command === "review") {
    if (args.live) throw new CanonExperienceError("E_CANON_INSPECT_IS_OFFLINE");
    const state = store.load();
    if (!state?.entries.length) throw new CanonExperienceError("E_CANON_REPLAY_REQUIRED");
    const excluded = journey ? CYRENE_HOLDOUTS : new Set<string>();
    report.behaviors = reviewCanonBehavior(experiment, state, { exclude: excluded });
    report.heldOut = state.entries.filter(e => excluded.has(e.sceneId)).map(e => {
      const scene = manifest.scenes.find(s => s.id === e.sceneId)!;
      return { id: e.sceneId, firstResponse: e.firstResponse, input: scene.input, outcome: scene.outcome };
    });
    report.completedScenes = state.entries.length;
    report.status = "review-candidates";
    save();
    return { output, status: report.status, scenes: state.entries.length, behaviors: report.behaviors.rows.length };
  }
  const timeoutMs = args.number("--timeout-ms", 60_000, 180_000);
  const maxOutputTokens = args.number("--max-output-tokens", CANON_REPLAY_DEFAULT_MAX_OUTPUT_TOKENS, 32768);
  report.limits = { timeoutMs, maxOutputTokens };
  if (args.command === "replay" && args.live && manifest.scenes.some(scene => !manifest.seeds.some(seed =>
    seed.phase === scene.phase && seed.memoryEpoch === scene.memoryEpoch && Boolean(seed.selfNames?.length)))) {
    throw new CanonExperienceError("E_CANON_SUBJECT_BINDING_REQUIRED");
  }
  const selected = args.values.get("--model-profile");
  const clientMode = args.values.get("--responses-client");
  if (clientMode && !["auto", "standard", "codex"].includes(clientMode)) throw new CanonExperienceError("E_CANON_CLIENT_MODE");
  const caller = args.live ? createLiveCaller(settingsPath, selected, timeoutMs, maxOutputTokens, args.values.get("--model"),
    clientMode as "auto" | "standard" | "codex" | undefined, args.values.get("--base-url"), args.values.get("--api-key-env")) : undefined;
  if (caller) { report.model = caller.model; report.modelFingerprint = caller.modelFingerprint; }
  if (args.command === "replay") {
    if (!caller) throw new CanonExperienceError("E_CANON_LIVE_FLAG_REQUIRED");
    const batchTimeout = args.number("--batch-timeout-ms", timeoutMs, 3_600_000);
    report.limits.batchTimeoutMs = batchTimeout;
    const policyPath = path.join(profileRoot, "canon-experience", args.values.get("--profile") ?? "pilot", "replay-policy.json");
    const policy = { schema: 1, isolatedExperiment: true, kind: "canon-replay-policy", manifestHash: experiment.manifestHash,
      policyVersion: CANON_REPLAY_POLICY_VERSION, policyHash: CANON_REPLAY_POLICY_HASH, modelFingerprint: caller.modelFingerprint, maxOutputTokens };
    const validatePolicy = () => validateReportDestination(policyPath, protectedFiles, [corpusRoot, productionDirectory], false);
    validatePolicy();
    if (fs.existsSync(policyPath)) {
      if (hash(readExperimentJson(policyPath)) !== hash(policy)) throw new CanonExperienceError("E_CANON_PROFILE_POLICY_CHANGED");
    } else {
      if (store.load()?.entries.length) throw new CanonExperienceError("E_CANON_PROFILE_POLICY_MISSING");
      writeExperimentReport(policyPath, policy, validatePolicy);
    }
    const usage = { reportedCalls: 0, inputTokens: 0, outputTokens: 0 };
    const generate: CanonGenerate = async request => {
      const answer = await caller.generate(request);
      const { inputTokens, outputTokens } = answer.usage ?? {};
      if (typeof inputTokens === "number" && typeof outputTokens === "number") {
        usage.reportedCalls++;
        usage.inputTokens += inputTokens;
        usage.outputTokens += outputTokens;
      }
      return answer;
    };
    const result = await runCanonReplay({ experiment, store, generate,
      branchSelections: branches as Record<string, string>, maxScenes: args.number("--max-scenes", 1, 1000),
      maxCalls: args.number("--max-calls", 2, 2000), maxOutputTokens, timeoutMs: batchTimeout });
    report.usage = usage;
    report.status = result.status;
    report.completedScenes = result.completedScenes;
    report.totalCompletedScenes = result.state.entries.length;
    report.calls = result.calls;
    report.errorCode = result.errorCode;
    report.modelFailure = caller.failure();
    report.interpretationsAreNotCanon = true;
    save();
    return { output, status: result.status, completedScenes: result.completedScenes, calls: result.calls, errorCode: result.errorCode };
  }
  const state = store.load();
  if (!state?.entries.length) throw new CanonExperienceError("E_CANON_REPLAY_REQUIRED");
  validateCanonState(experiment, state, true);
  if (args.values.has("--branches") && !canonBranchesEqual(state.branchSelections, branches as Record<string, string>)) {
    throw new CanonExperienceError("E_CANON_BRANCH_CHANGED");
  }
  const through = args.values.get("--through-scene");
  const last = through ? state.entries.find(e => e.sceneId === through) : state.entries.at(-1);
  if (!last) throw new CanonExperienceError("E_CANON_CHECKPOINT");
  const scope = { phase: last.phase, memoryEpoch: last.memoryEpoch, order: last.order, maxChars: 8000 };
  report.evaluationCheckpoint = { sceneId:last.sceneId, phase:last.phase, memoryEpoch:last.memoryEpoch, order:last.order };
  const prompts = createEvaluationPromptLoader(root);
  const requestedCase = args.values.get("--case");
  if (requestedCase && !CANON_CHAT_CASES.some(item => item.id === requestedCase)) throw new CanonExperienceError("E_CANON_CASE");
  const cases = CANON_CHAT_CASES.filter(item => !requestedCase || item.id === requestedCase).slice(0, args.number("--max-cases", caller ? 1 : 24, 24));
  const maxTurns = args.number("--max-turns", caller ? 1 : 5, 5);
  const maxCalls = args.number("--max-calls", 4, 512);
  const plannedCalls = cases.reduce((n, item) => n + Math.min(maxTurns, item.turns.length) * 4, 0);
  if (caller && plannedCalls > maxCalls) throw new CanonExperienceError("E_CANON_BUDGET_BEFORE_START");
  report.status = caller ? "running" : "prepared";
  report.semanticReview = "pending";
  report.caseCount = cases.length;
  report.plannedCalls = plannedCalls;
  report.variants = { A: "共同表达基线，关闭生产往事和个人联想", B: "增加本阶段可见原文与核对过的视角边界", C: "再加经历理解与未知", D: "再加当时的行为观察和有依据的倾向候选（尚非稳定人格）" };
  report.results = [];
  save();
  for (const scenario of cases) for (const variant of ["A", "B", "C", "D"] as const) {
    const history: Array<{ role: "user" | "assistant"; content: string }> = [];
    const item: Record<string, any> = { caseId: scenario.id, variant, category: scenario.category, rubric: scenario.rubric, turns: [] };
    report.results.push(item);
    for (const turn of scenario.turns.slice(0, maxTurns)) {
      history.push({ role: "user", content: turn.text });
      const userTurns = history.filter(message => message.role === "user").slice(-6).map(message => message.content);
      const recallQuery = userTurns.join("\n");
      const memoryContext = variant === "A" ? "" : buildCanonRecall(experiment, state, { ...scope, query: recallQuery, userTurns,
        includeInterpretations: variant !== "B", includeTendencies: variant === "D", includeBehaviors:variant === "D",
        excludedScenes: journey ? CYRENE_HOLDOUTS : undefined });
      const prepared = buildEvaluationPrompt({ load: prompts.load, mode: turn.mode ?? "chat", text: turn.text,
        history, variant: "production", channel: "wechat", memoryContext, attention:false });
      const entry: Record<string, any> = { input: turn.text, mode: turn.mode ?? "chat", promptHash: hash(prepared.messages),
        memoryHash: hash(memoryContext), memoryCharacters:memoryContext.length, recallQueryHash: hash(recallQuery),
        promptCharacters: JSON.stringify(prepared.messages).length,
        ...(caller ? {} : { preparationOnly: true, noModelResponse: true }) };
      item.turns.push(entry);
      if (caller) {
        const started = Date.now();
        try {
          const answer = await caller.call({ model: caller.model, messages: prepared.messages, promptLayers: prepared.metadata,
            stream: true, maxTokens: maxOutputTokens });
          entry.output = answer.text;
          entry.latencyMs = Date.now() - started;
          entry.usage = answer.usage;
          history.push({ role: "assistant", content: answer.text });
        } catch (error) {
          entry.errorCode = failure(error);
          entry.modelFailure = caller.failure();
          report.status = "failed";
          report.calls = caller.calls();
          report.promptSources = prompts.sources();
          save();
          return { output, status: "failed", calls: caller.calls(), errorCode: entry.errorCode };
        }
      }
      save();
    }
  }
  report.status = caller ? "completed" : "prepared";
  report.calls = caller?.calls() ?? 0;
  report.promptSources = prompts.sources();
  report.scope = "相同生产表达层、合成恋人关系与无工具对话；未修改生产档案。本评测不执行独立语气检查重写。离线准备不包含模型回答，不能视为聊天效果验收。";
  save();
  // The label mapping stays in the private report; the review file does not reveal variants.
  if (caller) {
    const blinded = [...report.results].sort((a, b) => hash([manifest.id, a.caseId, a.variant]).localeCompare(hash([manifest.id, b.caseId, b.variant])));
    const review = blinded.map((item, index) => ({ reviewId: `R${String(index + 1).padStart(3, "0")}`, caseId: item.caseId,
      turns: item.turns.map((turn: Record<string, any>) => ({ input: turn.input, output: turn.output })),
      review: { roleConsistency: null, naturalConversation: null, specificIssues: "" } }));
    writeExperimentReport(`${output}.blind.json`, { schema: 1, isolatedExperiment: true, semanticReview: "pending", items: review }, validateBlindOutput);
    report.blindMapping = blinded.map((item, index) => ({ reviewId: review[index].reviewId, caseId: item.caseId, variant: item.variant }));
    save();
  }
  return { output, status: report.status, cases: cases.length, calls: report.calls, semanticReview: "pending" };
}
