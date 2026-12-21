/**
 * Local CLI integration checks. All writable sources, settings, profiles and
 * reports live in per-test temporary directories. The only model endpoint is a
 * loopback HTTP fixture, not an external provider or a semantic model review.
 * Archive preparation uses the real replay/store with a labeled callback fake.
 * Run: node --test scripts/verify/canon-experience.test.mjs
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { createRequire, Module } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.env.CYRENE_PROMPT_DUMP = "0";
const built = await build({
  stdin: {
    contents: [
      'export { runCanonExperienceCli } from "./scripts/verify/canon-experience";',
      'export { loadCanonExperiment } from "./src/main/canon-experience/source";',
      'export { CanonExperienceStore } from "./src/main/canon-experience/store";',
      'export { runCanonReplay } from "./src/main/canon-experience/replay";',
    ].join("\n"),
    resolveDir: root,
    sourcefile: "canon-cli-integration-entry.ts",
    loader: "ts",
  },
  bundle: true, platform: "node", format: "cjs", packages: "external", write: false,
  plugins: [{ name: "isolated-headless", setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "headless" }));
    builder.onLoad({ filter: /.*/, namespace: "headless" }, () => ({ loader: "js", contents:
      "export const app={isPackaged:false,getPath(){throw Error('E_HEADLESS_PATH_DISABLED')},getAppPath(){return process.cwd()}};" }));
  } }],
});
const virtualFilename = path.join(root, "scripts/verify/.canon-experience-test.cjs");
const compiled = new Module(virtualFilename);
compiled.filename = virtualFilename;
compiled.paths = createRequire(virtualFilename).resolve.paths("ai") ?? [];
compiled._compile(built.outputFiles[0].text, virtualFilename);
const { runCanonExperienceCli, loadCanonExperiment, CanonExperienceStore, runCanonReplay } = compiled.exports;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const read = file => fs.readFileSync(file);
const json = file => JSON.parse(read(file).toString("utf8"));
const saveJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n");
const canonFailure = error => typeof error?.code === "string" && /^(?:E_)?CANON_[A-Z0-9_]+$/u.test(error.code);
const messageText = message => typeof message?.content === "string" ? message.content
  : (message?.content ?? []).map(part => part.text ?? "").join("");

function replayFixtureReply(_attempt, body) {
  const material = JSON.parse(typeof body.input === "string" ? body.input
    : messageText((body.messages ?? body.input).at(-1)));
  return JSON.stringify(material.outcome
    ? { kind: "interpretation", impressions: [{ text: "我已经把这张纸收好了。", evidenceIds: [material.outcome[0].evidenceId] }], openQuestions: [], tendencies: [] }
    : { text: "我先把这张纸收好。", evidenceIds: [material.input[0].evidenceId] });
}

function selectFixtureProfile(argv, profile) {
  const result = [...argv];
  result[result.indexOf("--profile") + 1] = profile;
  return result;
}

function savedModelProfile(f) {
  const current = json(f.settingsPath);
  const defaultModel = "canon-fixture-model", alternateModel = "canon-profile-alternate";
  const controls = effort => ({ manualReasoning: { style: "openai-effort", supportedEfforts: [effort],
    defaultEffort: effort, supportsDisable: false } });
  const profile = { id: "saved-local-profile", provider: "OpenAI", model: defaultModel,
    models: [defaultModel, alternateModel], baseUrl: current.baseUrl, apiKey: current.apiKey,
    explicitTransport: "openai", reasoning: { mode: "on" }, responsesClient: { mode: "standard" },
    modelOptions: { [defaultModel]: controls("low"), [alternateModel]: controls("high") } };
  saveJson(f.settingsPath, { ...current, modelProfiles: [profile], defaultModelProfileId: profile.id });
  return { id: profile.id, defaultModel, alternateModel };
}

function fixtureEnvironment(t, name, value) {
  const previous = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
}

async function fixture(t, response = () => "本地假模型回复，仅检查调用路径。") {
  const tempRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(tempRoot, "cyrene-canon-cli-"));
  const requests = [];
  const externalRequests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    if (url.hostname !== "127.0.0.1") {
      externalRequests.push(url.hostname);
      throw new Error("E_TEST_EXTERNAL_NETWORK_BLOCKED");
    }
    return originalFetch(input, init);
  };
  const server = http.createServer(async (request, result) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { result.writeHead(400).end("invalid fixture request"); return; }
    requests.push({ url: request.url, body, headers: { ...request.headers } });
    if (!["/v1/chat/completions", "/v1/responses"].includes(request.url)) {
      result.writeHead(404).end("fixture route unavailable"); return;
    }
    const reply = response(requests.length, body, request.headers);
    if (reply === null) return; // Timeout fixture; aborted socket is closed in cleanup.
    if (typeof reply === "object" && reply.status) {
      result.writeHead(reply.status, { "content-type": "application/json" });
      result.end(JSON.stringify({ error: { message: reply.error ?? "local fixture error", type: "server_error", code: "server_error" } }));
      return;
    }
    const text = typeof reply === "string" ? reply : reply.text;
    const finishReason = typeof reply === "string" ? "stop" : reply.finishReason ?? "stop";
    result.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    if (request.url === "/v1/responses") {
      const send = event => result.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      const item = { id: "msg_local_canon_fixture", type: "message", role: "assistant", status: "in_progress", content: [] };
      const part = { type: "output_text", text, annotations: [] };
      const initial = { id: "resp_local_canon_fixture", object: "response", created_at: 1, model: body.model, status: "in_progress", output: [] };
      send({ type: "response.created", response: initial });
      send({ type: "response.output_item.added", output_index: 0, item });
      send({ type: "response.content_part.added", output_index: 0, item_id: item.id, content_index: 0, part: { ...part, text: "" } });
      send({ type: "response.output_text.delta", output_index: 0, item_id: item.id, content_index: 0, delta: text });
      send({ type: "response.output_text.done", output_index: 0, item_id: item.id, content_index: 0, text });
      send({ type: "response.content_part.done", output_index: 0, item_id: item.id, content_index: 0, part });
      const completedItem = { ...item, status: "completed", content: [part] };
      send({ type: "response.output_item.done", output_index: 0, item: completedItem });
      send({ type: "response.completed", response: { ...initial, status: "completed", output: [completedItem],
        usage: { input_tokens: 8, output_tokens: 8, total_tokens: 16 } } });
      result.end();
      return;
    }
    const frame = (delta, finishReason, usage) => ({
      id: "chatcmpl-local-canon-fixture", object: "chat.completion.chunk", created: 1,
      model: body.model, choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    });
    result.write(`data: ${JSON.stringify(frame({ role: "assistant", content: text }, null))}\n\n`);
    result.write(`data: ${JSON.stringify(frame({}, finishReason, { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 }))}\n\n`);
    result.end("data: [DONE]\n\n");
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    globalThis.fetch = originalFetch;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(externalRequests, [], "the integration test must not use external network");
    // Validate the resolved recursive-delete target remains this named temp dir.
    const actual = fs.realpathSync(directory);
    assert.equal(path.dirname(actual), tempRoot);
    assert.ok(path.basename(actual).startsWith("cyrene-canon-cli-"));
    fs.rmSync(actual, { recursive: true, force: true });
  });
  const corpusRoot = path.join(directory, "corpus");
  const profileRoot = path.join(directory, "profiles");
  fs.mkdirSync(corpusRoot);
  const sourcePath = path.join(corpusRoot, "synthetic.md");
  fs.writeFileSync(sourcePath, [
    "# 明确标注的合成测试资料", "昔涟：这一页只是本地测试种子。",
    "昔涟：先收好这张纸。", "昔涟：纸已经收好了。",
    "昔涟：再看一眼行李。", "昔涟：现在可以出发了。", "",
  ].join("\n"));
  const evidence = (id, line, order, access = "experienced") => ({
    id, source: { documentId: "D01", startLine: line, endLine: line }, layer: "dialogue", access,
    visibleTo: ["cyrene"], phase: "P01", memoryEpoch: "M01", knownAt: order, branchPath: {},
  });
  const manifest = {
    schema: 1, id: "canon-cli-synthetic-fixture", subjectId: "cyrene", reviewed: true,
    documents: [{ id: "D01", relativePath: "synthetic.md", sha256: sha(read(sourcePath)) }],
    evidence: [evidence("E000", 2, 0, "inherited"), evidence("E001", 3, 1), evidence("E002", 4, 1),
      evidence("E003", 5, 2), evidence("E004", 6, 2)],
    seeds: [{ phase: "P01", memoryEpoch: "M01", evidenceIds: ["E000"], selfNames: ["昔涟"] }],
    scenes: [
      { id: "S01", order: 1, phase: "P01", memoryEpoch: "M01", requires: [], input: ["E001"], outcome: ["E002"] },
      { id: "S02", order: 2, phase: "P01", memoryEpoch: "M01", requires: ["S01"], input: ["E003"], outcome: ["E004"] },
    ],
  };
  const manifestPath = path.join(directory, "manifest.json");
  saveJson(manifestPath, manifest);
  const settingsPath = path.join(directory, "synthetic-model-settings.json");
  saveJson(settingsPath, { mode: "manual", provider: "OpenAI", model: "canon-fixture-model",
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "local-fixture-key-not-a-credential",
    explicitTransport: "openai", responsesClient: { mode: "standard" } });
  const output = path.join(directory, "report.json");
  const statePath = path.join(profileRoot, "canon-experience/pilot/state.json");
  const argv = (command, extra = [], report = output) => [command,
    "--manifest", manifestPath, "--corpus-root", corpusRoot,
    "--profile-root", profileRoot, "--profile", "pilot",
    "--settings", settingsPath, "--output", report, ...extra];
  const run = (command, extra, report) => runCanonExperienceCli(argv(command, extra, report), root);
  const seedArchive = async () => {
    const experiment = loadCanonExperiment(corpusRoot, manifest);
    const store = new CanonExperienceStore(profileRoot, "pilot");
    const generatedByCallback = [];
    const replay = await runCanonReplay({ experiment, store, branchSelections: {}, maxScenes: 2,
      maxCalls: 4, timeoutMs: 5000, now: () => new Date("2026-12-12T00:00:00.000Z"),
      generate: async request => {
        generatedByCallback.push(request.stage);
        const material = JSON.parse(request.material);
        const ids = [...material.inheritedSeed, ...material.input, ...(material.outcome ?? [])].map(item => item.evidenceId);
        return { text: request.stage === "react"
          ? JSON.stringify({ text: "合成回调反应，不是模型验收。", evidenceIds: [material.input[0].evidenceId] })
          : JSON.stringify({ kind: "interpretation", impressions: [{ text: "合成回调构造的纸张印象，不是模型验收。", evidenceIds: [ids.at(-1)] }],
            openQuestions: ["合成回调保留的问题。"], tendencies: [{ text: "合成回调构造的细心候选，未被真实模型验证。", evidenceIds: [ids.at(-1)] }] }) };
      },
    });
    assert.equal(replay.status, "completed");
    assert.deepEqual(generatedByCallback, ["react", "assimilate", "react", "assimilate"]);
    assert.equal(requests.length, 0, "fixture archive callback does not use the fake HTTP model");
    return { experiment, store, replay };
  };
  return { directory, corpusRoot, profileRoot, manifestPath, sourcePath, settingsPath,
    output, statePath, manifest, requests, argv, run, seedArchive };
}

test("synthetic study CLI checkpoints a partial pair, replays it without resending and keeps ratings isolated", async t => {
  const f = await fixture(t, (call, body) => {
    if (JSON.stringify(body).includes("独立评读中文私聊")) {
      return JSON.stringify({ truth: "=", continuity: "=", ease: "=", character: "=", overall: "=",
        reason: "只检查顺序，不评价实际效果。", concernA: "", concernB: "" });
    }
    return "仅供本地协议检查的回答 " + call;
  });
  const source = read(f.settingsPath);
  const run = async (...extra) => {
    const { stdout } = await promisify(execFile)(process.execPath, [
      "scripts/verify/canon-experience.mjs", "study", "--suite", "everyday", "--case", "ROOF",
      "--compare", "--judge", "--live", "--settings", f.settingsPath, "--output", f.output, ...extra,
    ], { cwd: root, windowsHide: true, timeout: 60000 });
    return JSON.parse(stdout.trim().split(/\r?\n/u).at(-1));
  };
  const limit = await run("--max-calls", "3");
  assert.equal(limit.status, "limit");
  assert.equal(f.requests.length, 3);
  const partial = json(f.output);
  assert.equal(partial.answers.length, 3);
  assert.equal(partial.sent, 0);
  assert.deepEqual(partial.results, []);
  const complete = await run("--max-calls", "5", "--resume");
  assert.equal(complete.status, "complete");
  assert.equal(complete.totalCalls, 8);
  assert.equal(f.requests.length, 8);
  const done = json(f.output);
  assert.deepEqual(done.answers.slice(0,3), partial.answers);
  assert.deepEqual(done.results[0].control, [1,3,5].map(n => "仅供本地协议检查的回答 " + n));
  assert.deepEqual(done.results[0].current, [2,4,6].map(n => "仅供本地协议检查的回答 " + n));
  const { scores, picks } = done.results[0].attentionVotes;
  assert.notEqual(scores[0].leftIsA, scores[1].leftIsA);
  assert.equal(picks.overall, "tie");
  assert.ok(f.requests.every(r => r.body.stream && r.body.model === "canon-fixture-model"));
  assert.equal((await run("--max-calls", "3", "--resume")).calls, 0);
  assert.equal(f.requests.length, 8);
  assert.doesNotMatch(read(f.output).toString(), /local-fixture-key|127\.0\.0\.1|synthetic-model-settings/u);
  assert.deepEqual(read(f.settingsPath), source);
  assert.equal(fs.existsSync(f.statePath), false);
});

test("inspect succeeds offline and can replace only its own experiment report", async t => {
  const f = await fixture(t);
  const settingsBefore = read(f.settingsPath), sourceBefore = read(f.sourcePath);
  const first = await f.run("inspect");
  assert.equal(first.status, "validated");
  assert.equal(json(f.output).isolatedExperiment, true);
  const second = await f.run("inspect");
  assert.equal(second.status, "validated");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.deepEqual(read(f.sourcePath), sourceBefore);
});

test("offline evaluation prepares four arms without a model response or semantic pass", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const stateBefore = read(f.statePath), settingsBefore = read(f.settingsPath);
  const result = await f.run("evaluate", ["--case", "SF01", "--max-turns", "1"]);
  const report = json(f.output);
  assert.equal(result.status, "prepared");
  assert.equal(result.calls, 0);
  assert.equal(report.semanticReview, "pending");
  assert.equal(report.results.length, 4);
  assert.deepEqual(report.results.map(item => item.variant), ["A", "B", "C", "D"]);
  for (const item of report.results) {
    assert.equal(item.turns.length, 1);
    assert.equal(item.turns[0].preparationOnly, true);
    assert.equal(item.turns[0].noModelResponse, true);
    assert.equal(Object.hasOwn(item.turns[0], "output"), false);
  }
  assert.equal(f.requests.length, 0);
  assert.deepEqual(read(f.statePath), stateBefore);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
});

test("evaluation can revisit a completed checkpoint without rolling the archive back", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const before = read(f.statePath);
  const earlier = ["--through-scene", "S01"];
  await f.run("evaluate", [...earlier, "--case", "RC01", "--max-turns", "1"]);
  assert.deepEqual(json(f.output).evaluationCheckpoint, { sceneId: "S01", phase: "P01", memoryEpoch: "M01", order:1 });
  await assert.rejects(f.run("evaluate", ["--through-scene", "S03", "--live"]), e => e.code === "E_CANON_CHECKPOINT");
  await assert.rejects(f.run("replay", earlier), e => e.code === "E_CANON_ARGUMENT");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(read(f.statePath), before);
});

test("a different manifest is rejected before arm A can make any live call", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const before = read(f.statePath);
  saveJson(f.manifestPath, { ...f.manifest, id: "different-valid-manifest" });
  await assert.rejects(f.run("evaluate", ["--live", "--case", "SF01", "--max-turns", "1", "--max-calls", "4"]),
    error => error?.code === "E_CANON_ARCHIVE_MISMATCH");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(read(f.statePath), before);
});

test("an insufficient total evaluation budget is rejected before any live call", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const settingsBefore = read(f.settingsPath), stateBefore = read(f.statePath);
  await assert.rejects(f.run("evaluate", ["--live", "--case", "SF01", "--max-turns", "1", "--max-calls", "3"]),
    error => error?.code === "E_CANON_BUDGET_BEFORE_START");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.deepEqual(read(f.statePath), stateBefore);
});

test("output cannot overwrite settings, manifest, source, or archive state", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const protectedFiles = [f.settingsPath, f.manifestPath, f.sourcePath, f.statePath];
  const snapshots = new Map(protectedFiles.map(file => [file, read(file)]));
  for (const file of protectedFiles) {
    await assert.rejects(f.run("inspect", [], file), canonFailure, `must reject output target ${path.basename(file)}`);
    assert.deepEqual(read(file), snapshots.get(file));
  }
  assert.equal(f.requests.length, 0);
});

test("output aliases and unrelated existing files are not replaced", async t => {
  const f = await fixture(t);
  const settingsBefore = read(f.settingsPath);
  const hardLink = path.join(f.directory, "settings-hardlink.json");
  fs.linkSync(f.settingsPath, hardLink);
  await assert.rejects(f.run("inspect", [], hardLink), canonFailure);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.deepEqual(read(hardLink), settingsBefore);
  const unrelated = path.join(f.directory, "unrelated.json");
  saveJson(unrelated, { keep: "this is not an experiment report" });
  const unrelatedBefore = read(unrelated);
  await assert.rejects(f.run("inspect", [], unrelated), canonFailure);
  assert.deepEqual(read(unrelated), unrelatedBefore);
  const symlink = path.join(f.directory, "settings-symlink.json");
  try { fs.symlinkSync(f.settingsPath, symlink, "file"); }
  catch (error) {
    if (!["EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) throw error;
    t.diagnostic("symlink case unavailable on this host; hardlink and unrelated-file protections were exercised");
    return;
  }
  await assert.rejects(f.run("inspect", [], symlink), canonFailure);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.equal(f.requests.length, 0);
});

test("the live path uses the loopback model, retains Soul/relationship, and never exposes saved credentials", { timeout: 30000 }, async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const settingsBefore = read(f.settingsPath), stateBefore = read(f.statePath);
  const result = await f.run("evaluate", ["--live", "--case", "SF01", "--max-turns", "1", "--max-calls", "4", "--timeout-ms", "10000"]);
  const report = json(f.output);
  assert.equal(result.status, "completed");
  assert.equal(result.calls, 4);
  assert.equal(f.requests.length, 4);
  assert.equal(report.semanticReview, "pending", "fake-model completion is not naturalness validation");
  const soul = fs.readFileSync(path.join(root, "prompts/soul.md"), "utf8").trim();
  const messageText = message => typeof message.content === "string" ? message.content : (message.content ?? []).map(part => part.text ?? "").join("");
  for (const { body } of f.requests) {
    const text = body.messages.map(messageText).join("\n");
    assert.ok(text.includes(soul), "the entire repository Soul is retained");
    assert.match(text, /小橘/);
    assert.match(text, /恋人/);
    assert.equal(body.tools?.length ?? 0, 0);
    assert.equal(body.max_tokens ?? body.max_completion_tokens, 8192);
  }
  assert.doesNotMatch(read(f.output).toString("utf8"), /local-fixture-key-not-a-credential|http:\/\/127\.0\.0\.1|"apiKey"|"baseUrl"/);
  const blind = json(`${f.output}.blind.json`);
  assert.equal(blind.semanticReview, "pending");
  assert.equal(blind.items.length, 4);
  assert.ok(blind.items.every(item => !Object.hasOwn(item, "variant")));
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.deepEqual(read(f.statePath), stateBefore);
});

test("a valid reaction followed by malformed assimilation never commits half a scene", { timeout: 15000 }, async t => {
  const f = await fixture(t, attempt => attempt === 1
    ? JSON.stringify({ text: "本地假模型反应，未经过语义验证。", evidenceIds: ["E001"] })
    : "this is deliberately not JSON");
  const result = await f.run("replay", ["--live", "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"]);
  assert.equal(result.status, "failed");
  assert.equal(result.completedScenes, 0);
  assert.equal(result.calls, 2);
  assert.equal(f.requests.length, 2);
  assert.equal(fs.existsSync(f.statePath), false);
  assert.equal(json(f.output).status, "failed");
});

test("a timed-out first response leaves no archive entry", { timeout: 5000 }, async t => {
  const f = await fixture(t, () => null);
  const result = await f.run("replay", ["--live", "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "200"]);
  assert.equal(result.status, "failed");
  assert.equal(result.completedScenes, 0);
  assert.ok(f.requests.length <= 1);
  assert.equal(fs.existsSync(f.statePath), false);
});

test("replay pins prompt policy, model and output budget before any resume call", { timeout: 15000 }, async t => {
  const f = await fixture(t, (_attempt, body) => {
    const material = JSON.parse(body.messages.at(-1).content);
    return JSON.stringify(material.outcome
      ? { kind: "interpretation", impressions: [{ text: "我已经把这张纸收好了。", evidenceIds: [material.outcome[0].evidenceId] }], openQuestions: [], tendencies: [] }
      : { text: "我先把这张纸收好。", evidenceIds: [material.input[0].evidenceId] });
  });
  // This archive is made by the actual CLI and loopback model, with a fresh
  // profile. It does not reuse the callback-created archive or bypass policy.
  assert.equal(fs.existsSync(f.statePath), false);
  const result = await f.run("replay", ["--live", "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"]);
  assert.equal(result.status, "limited");
  assert.equal(result.completedScenes, 1);
  assert.equal(f.requests.length, 2);
  for (const { body } of f.requests) assert.equal(body.max_tokens ?? body.max_completion_tokens, 8192);
  const policyPath = path.join(f.profileRoot, "canon-experience/pilot/replay-policy.json");
  const policy = json(policyPath);
  assert.equal(policy.policyVersion, "subjective-4");
  assert.equal(policy.maxOutputTokens, 8192);
  assert.equal(policy.manifestHash, json(f.statePath).manifestHash);
  assert.equal(policy.modelFingerprint, json(f.output).modelFingerprint);
  const stateBefore = read(f.statePath), settingsBefore = read(f.settingsPath);
  const manifestBefore = read(f.manifestPath), policyBefore = read(policyPath);
  const resumeArgs = ["--live", "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"];
  const rejectedWithoutCalls = async extra => {
    const previousCalls = f.requests.length;
    await assert.rejects(f.run("replay", [...resumeArgs, ...extra]), error => error?.code === "E_CANON_PROFILE_POLICY_CHANGED");
    assert.equal(f.requests.length, previousCalls);
    assert.deepEqual(read(f.statePath), stateBefore);
  };
  await rejectedWithoutCalls(["--max-output-tokens", "4096"]);
  assert.deepEqual(read(policyPath), policyBefore);
  await rejectedWithoutCalls(["--responses-client", "codex"]);
  await rejectedWithoutCalls(["--base-url", `${json(f.settingsPath).baseUrl}/changed-fixture-path`]);
  saveJson(f.settingsPath, { ...json(f.settingsPath), model: "different-local-fixture-model" });
  await rejectedWithoutCalls([]);
  fs.writeFileSync(f.settingsPath, settingsBefore);
  saveJson(policyPath, { ...policy, policyHash: "0".repeat(64) });
  const olderPolicy = read(policyPath);
  await rejectedWithoutCalls([]);
  assert.deepEqual(read(policyPath), olderPolicy, "a prior prompt policy must not be silently migrated");
  fs.writeFileSync(policyPath, policyBefore);
  saveJson(f.manifestPath, { ...f.manifest, id: "different-local-fixture-manifest" });
  await rejectedWithoutCalls([]);
  fs.writeFileSync(f.manifestPath, manifestBefore);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.deepEqual(read(policyPath), policyBefore);
});

test("legacy callback archives stay intact; bounded failure diagnostics use fresh replay profiles", { timeout: 15000 }, async t => {
  let responseMode = "length";
  const f = await fixture(t, () => responseMode === "length"
    ? { text: JSON.stringify({ text: "我先看好这张纸。", evidenceIds: ["E001"] }), finishReason: "length" }
    : { status: 503, error: "PRIVATE_UPSTREAM_ERROR local-fixture-key-not-a-credential https://private.invalid/fixture" });
  await f.seedArchive(); // Deliberately has no CLI replay-policy.json.
  const stateBefore = read(f.statePath), settingsBefore = read(f.settingsPath);
  const policyPath = path.join(f.profileRoot, "canon-experience/pilot/replay-policy.json");
  await assert.rejects(f.run("replay", ["--live", "--max-scenes", "1", "--max-calls", "2"]),
    error => error?.code === "E_CANON_PROFILE_POLICY_MISSING");
  assert.equal(f.requests.length, 0);
  assert.equal(fs.existsSync(policyPath), false);
  assert.deepEqual(read(f.statePath), stateBefore);

  // A policy-free legacy archive is never retrofitted for these network checks:
  // length testing uses an explicitly new profile, while evaluate is documented
  // to accept legacy fixtures without claiming they came from the live policy.
  const lengthOutput = path.join(f.directory, "length-report.json");
  const lengthArgs = f.argv("replay", ["--live", "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"], lengthOutput);
  lengthArgs[lengthArgs.indexOf("--profile") + 1] = "fresh-length-profile";
  const lengthResult = await runCanonExperienceCli(lengthArgs, root);
  assert.equal(lengthResult.status, "failed");
  assert.equal(lengthResult.completedScenes, 0);
  assert.equal(json(lengthOutput).modelFailure.finishReason, "length");
  assert.equal(json(lengthOutput).modelFailure.category, "INCOMPLETE_RESPONSE");
  assert.equal(fs.existsSync(path.join(f.profileRoot, "canon-experience/fresh-length-profile/state.json")), false);
  assert.equal(f.requests.length, 1);

  responseMode = "503";
  const before503Calls = f.requests.length;
  const result503 = await f.run("evaluate", ["--live", "--case", "SF01", "--max-turns", "1", "--max-calls", "4", "--timeout-ms", "10000"]);
  const report503 = json(f.output);
  assert.equal(result503.status, "failed");
  assert.equal(f.requests.length, before503Calls + 1, "a 503 diagnostic check must not introduce hidden retries");
  assert.equal(report503.results[0].turns[0].modelFailure.httpStatus, 503);
  assert.match(report503.results[0].turns[0].modelFailure.category, /SERVER_ERROR|UNAVAILABLE|OVERLOADED/);
  for (const output of [lengthOutput, f.output]) {
    assert.doesNotMatch(read(output).toString("utf8"), /PRIVATE_UPSTREAM_ERROR|local-fixture-key-not-a-credential|private\.invalid|http:\/\/127\.0\.0\.1|"apiKey"|"baseUrl"/);
  }
  assert.deepEqual(read(f.statePath), stateBefore);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  assert.equal(fs.existsSync(policyPath), false);
});

test("live replay without an explicit subject binding is rejected before HTTP or policy creation", async t => {
  const f = await fixture(t);
  const unboundManifest = {
    ...f.manifest,
    seeds: f.manifest.seeds.map(({ selfNames: _intentionallyMissing, ...seed }) => seed),
  };
  saveJson(f.manifestPath, unboundManifest);
  const manifestBefore = read(f.manifestPath), settingsBefore = read(f.settingsPath);
  const inspected = await f.run("inspect");
  assert.equal(inspected.status, "validated", "legacy manifests remain readable offline");
  await assert.rejects(f.run("replay", ["--live", "--max-scenes", "1", "--max-calls", "2"]),
    error => error?.code === "E_CANON_SUBJECT_BINDING_REQUIRED");
  assert.equal(f.requests.length, 0);
  assert.equal(fs.existsSync(f.statePath), false);
  assert.equal(fs.existsSync(path.join(f.profileRoot, "canon-experience/pilot/replay-policy.json")), false);
  assert.deepEqual(read(f.manifestPath), manifestBefore);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
});

test("saved-profile model selection preserves model-specific wire controls and rejects out-of-profile or mixed-policy resumes", { timeout: 20000 }, async t => {
  const f = await fixture(t, replayFixtureReply);
  const profile = savedModelProfile(f);
  const settingsBefore = read(f.settingsPath);
  const options = ["--live", "--model-profile", profile.id, "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"];
  const alternate = await f.run("replay", [...options, "--model", profile.alternateModel]);
  assert.equal(alternate.status, "limited");
  assert.equal(alternate.completedScenes, 1);
  assert.equal(f.requests.length, 2);
  assert.ok(f.requests.every(request => request.body.model === profile.alternateModel && request.body.reasoning_effort === "high"));
  const stateBefore = read(f.statePath);
  const policyPath = path.join(f.profileRoot, "canon-experience/pilot/replay-policy.json");
  const policyBefore = read(policyPath);
  await assert.rejects(f.run("replay", [...options, "--model", profile.defaultModel]),
    error => error?.code === "E_CANON_PROFILE_POLICY_CHANGED");
  await assert.rejects(f.run("replay", [...options, "--model", "model-outside-the-saved-profile"]),
    error => error?.code === "E_CANON_MODEL_NOT_IN_PROFILE");
  assert.equal(f.requests.length, 2, "model boundary and policy checks precede every physical call");
  assert.deepEqual(read(f.statePath), stateBefore);
  assert.deepEqual(read(policyPath), policyBefore);
  const defaultOutput = path.join(f.directory, "default-model-report.json");
  const defaultArgs = selectFixtureProfile(f.argv("replay", [...options, "--model", profile.defaultModel], defaultOutput), "fresh-default-model");
  const defaultResult = await runCanonExperienceCli(defaultArgs, root);
  assert.equal(defaultResult.status, "limited");
  assert.equal(f.requests.length, 4);
  for (const request of f.requests.slice(2)) {
    assert.equal(request.body.model, profile.defaultModel);
    assert.equal(request.body.reasoning_effort, "low");
  }
  assert.notEqual(json(defaultOutput).modelFingerprint, json(f.output).modelFingerprint);
  assert.deepEqual(read(f.settingsPath), settingsBefore);
});

test("endpoint/client/env overrides use only loopback Responses wire auth and never persist the token", { timeout: 20000 }, async t => {
  const f = await fixture(t, replayFixtureReply);
  const loopback = globalThis.fetch;
  const releases = new Map([
    ["https://registry.npmjs.org/@openai%2fcodex/latest", { name: "@openai/codex", version: "1.2.3" }],
    ["https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json", { schemaVersion: 1,
      packageIdentity: "OpenAI.Codex", storeProductId: "9PLM9XGG6VKS", releaseVersion: "27.105.12345" }],
  ]);
  globalThis.fetch = (input, init) => {
    const release = releases.get(input);
    if (!release) return loopback(input, init);
    assert.deepEqual(init.headers, { accept: "application/json" });
    assert.equal(init.credentials, "omit");
    assert.equal(init.body, undefined);
    return Promise.resolve(Response.json(release));
  };
  const endpoint = json(f.settingsPath).baseUrl;
  const envName = "CYRENE_CANON_TEST_ENDPOINT_KEY";
  const envToken = "local-env-fixture-token-not-a-real-credential";
  fixtureEnvironment(t, envName, envToken);
  saveJson(f.settingsPath, { ...json(f.settingsPath), baseUrl: "https://saved-endpoint-must-not-be-used.invalid/v1",
    explicitTransport: "responses", responsesClient: { mode: "standard" } });
  const settingsBefore = read(f.settingsPath);
  const fingerprints = new Set();
  for (const mode of ["auto", "standard", "codex"]) {
    const output = path.join(f.directory, `override-${mode}-report.json`);
    const args = selectFixtureProfile(f.argv("replay", ["--live", "--base-url", endpoint,
      "--api-key-env", envName, "--responses-client", mode,
      "--max-scenes", "1", "--max-calls", "2", "--timeout-ms", "10000"], output), `fresh-override-${mode}`);
    const start = f.requests.length;
    const result = await runCanonExperienceCli(args, root);
    assert.equal(result.status, "limited");
    assert.equal(result.completedScenes, 1);
    assert.equal(f.requests.length, start + 2);
    for (const request of f.requests.slice(start)) {
      assert.equal(request.url, "/v1/responses");
      assert.equal(request.headers.authorization, `Bearer ${envToken}`);
      assert.equal(JSON.stringify(request.body).includes(envToken), false);
      if (mode === "codex") {
        assert.equal(request.headers.originator, "Codex Desktop");
        assert.match(request.headers["user-agent"], /^Codex Desktop\/1\.2\.3 \(.+\) unknown \(Codex Desktop; 27\.105\.12345\)$/);
        assert.equal(request.headers.version, "1.2.3");
      } else assert.equal(request.headers.originator, undefined);
    }
    const report = json(output);
    fingerprints.add(report.modelFingerprint);
    const text = read(output).toString("utf8");
    assert.equal(text.includes(envToken), false);
    assert.equal(text.includes(endpoint), false);
    assert.doesNotMatch(text, /"apiKey"|"baseUrl"/);
  }
  assert.equal(fingerprints.size, 3, "client selection participates in replay policy provenance");
  assert.deepEqual(read(f.settingsPath), settingsBefore);
  const visit = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) assert.equal(read(file).includes(Buffer.from(envToken)), false,
        "the env-only token must not occur in any temporary config, policy, state, or report");
    }
  };
  visit(f.directory);
});

test("invalid env credentials, external plain HTTP, and credential/query/fragment URLs fail before model calls", async t => {
  const f = await fixture(t);
  await f.seedArchive();
  const settingsBefore = read(f.settingsPath), stateBefore = read(f.statePath);
  const envName = "CYRENE_CANON_TEST_INVALID_KEY";
  const missingName = "CYRENE_CANON_TEST_MISSING_KEY";
  fixtureEnvironment(t, envName, "local-valid-fixture-token");
  fixtureEnvironment(t, missingName, undefined);
  const options = ["--live", "--case", "SF01", "--max-turns", "1", "--max-calls", "4"];
  const rejected = async (extra, code) => {
    await assert.rejects(f.run("evaluate", [...options, ...extra]), error => error?.code === code);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(read(f.settingsPath), settingsBefore);
    assert.deepEqual(read(f.statePath), stateBefore);
  };
  await rejected(["--api-key-env", missingName], "E_CANON_CREDENTIAL_ENV_INVALID");
  await rejected(["--api-key-env", "not-an-env-name"], "E_CANON_CREDENTIAL_ENV_INVALID");
  for (const value of ["", "   ", "fixture\rkey", "fixture\nkey", "fixture\tkey", "fixture\u0001key", "fixture\u007fkey", "fixture-é-key", "x".repeat(4097)]) {
    process.env[envName] = value;
    await rejected(["--api-key-env", envName], "E_CANON_CREDENTIAL_ENV_INVALID");
  }
  const endpoint = json(f.settingsPath).baseUrl;
  const withCredentials = new URL(endpoint);
  withCredentials.username = "fixture-user";
  withCredentials.password = "fixture-password";
  for (const url of ["http://non-loopback-fixture.invalid/v1", withCredentials.href,
    `${endpoint}?credential=fixture`, `${endpoint}#fixture`, "file:///synthetic-model-endpoint"]) {
    await rejected(["--base-url", url], "E_CANON_ENDPOINT_INVALID");
  }
  await rejected(["--responses-client", "unrecognized-client"], "E_CANON_CLIENT_MODE");
});
