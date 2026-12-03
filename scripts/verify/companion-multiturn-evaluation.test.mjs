import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEvaluationModule } from "./companion-multiturn-evaluation.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { buildEvaluationPrompt, createEvaluationPromptLoader, runEvaluation, CASES } = await loadEvaluationModule();
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-evaluation-offline-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const settingsPath = path.join(directory, "synthetic-settings.json");
  fs.writeFileSync(settingsPath, JSON.stringify({ provider: "ChatGPT", model: "gpt-4.1", apiKey: "synthetic-key-not-a-credential",
    baseUrl: "https://synthetic.invalid/v1", explicitTransport: "responses", responsesNative: true }));
  return { directory, settingsPath, output: path.join(directory, "result.json"), root, live: true, variants: ["production"] };
}
function prepare(mode, history, load = createEvaluationPromptLoader(root).load) {
  return buildEvaluationPrompt({ load, mode, history, text: history.at(-1).content, variant: "production" });
}
const textOf = message => typeof message.content === "string" ? message.content : (message.content ?? []).map(item => item.text ?? "").join("");

test("production assembly keeps full soul and unconditional Chat notebook while dynamic originals stay outside the cache prefix", () => {
  const raw = "我说的是海报，没让你走呀。";
  const history = [{ role: "user", content: "海报好了" }, { role: "assistant", content: "文字清楚啦。" }, { role: "user", content: raw }];
  const chat = prepare("chat", history);
  assert.ok(chat.layers.stablePrefix.includes(fs.readFileSync(path.join(root, "prompts/soul.md"), "utf8").trim()));
  assert.match(chat.layers.stablePrefix, /工作笔记/);
  assert.ok(!chat.layers.stablePrefix.includes("文字清楚啦。"));
  assert.ok(!chat.layers.stablePrefix.includes("前文核对"));
  assert.equal(chat.messages.filter(message => message.role === "user" && message.content === raw).length, 1);
  assert.match(textOf(chat.messages.at(-1)), /前文核对/);
  const next = prepare("chat", [...history, { role: "assistant", content: "海报那句话删掉就好，我在呢♪" }, { role: "user", content: "继续聊吧" }]);
  assert.equal(next.stablePrefixSha256, chat.stablePrefixSha256);
  assert.notEqual(next.promptSha256, chat.promptSha256);
  const work = prepare("work", history);
  for (const filename of ["work_system.md", "work_identity.md", "work_remark.md", "canon_quotes_lite.md", "cyrene_harness.md", "tool_usage.md"]) {
    assert.ok(work.layers.stablePrefix.includes(fs.readFileSync(path.join(root, "prompts", filename), "utf8").trim()), filename);
  }
  assert.doesNotMatch(textOf(work.messages.at(-1)), /前文核对/);
});

test("explicit synthetic prompt overrides use production lookup order in both persona and Harness without silently reading user data", t => {
  const args = fixture(t);
  const override = path.join(args.directory, "overrides"); fs.mkdirSync(override);
  fs.writeFileSync(path.join(override, "soul.md"), "SYNTHETIC SOUL OVERRIDE");
  fs.writeFileSync(path.join(override, "cyrene_harness.md"), "SYNTHETIC HARNESS OVERRIDE");
  const prompts = createEvaluationPromptLoader(root, override);
  const prepared = prepare("work", [{ role: "user", content: "解释一下" }], prompts.load);
  assert.match(prepared.layers.stablePrefix, /SYNTHETIC SOUL OVERRIDE/);
  assert.match(prepared.layers.stablePrefix, /SYNTHETIC HARNESS OVERRIDE/);
  assert.equal(prompts.sources().find(item => item.filename === "soul.md").source, "explicit-override");
  assert.equal(prompts.sources().find(item => item.filename === "work_identity.md").source, "repository");
  assert.ok(prompts.sources().every(item => !JSON.stringify(item).includes(args.directory)));
});

test("source roles and tool protocol survive preparation; internal/tool messages are absent from correction evidence", () => {
  const toolCall = { id: "call_synthetic", name: "read_file", arguments: '{"path":"sample"}' };
  const history = [
    { role: "user", content: "读一下样例" },
    { role: "assistant", content: "TOOL_DRAFT", toolCalls: [toolCall] },
    { role: "tool", content: "TOOL_RESULT", toolCallId: toolCall.id },
    { role: "assistant", content: "样例已读到。" },
    { role: "user", content: "INTERNAL_FACT", visibility: "internal", internal: { kind: "state_delta", revision: 1 } },
    { role: "user", content: "你刚才说了什么？" },
  ];
  const before = structuredClone(history), result = prepare("chat", history);
  assert.deepEqual(history, before);
  assert.deepEqual(result.messages.find(message => message.toolCalls)?.toolCalls, [toolCall]);
  assert.equal(result.messages.find(message => message.role === "tool").toolCallId, toolCall.id);
  const evidence = textOf(result.messages.at(-1));
  assert.doesNotMatch(evidence, /TOOL_DRAFT|TOOL_RESULT|INTERNAL_FACT/);
  assert.match(evidence, /样例已读到/);
});

test("real provider request sees shared layers and unchanged current user, with no model configuration saved in the report", async t => {
  const args = fixture(t), requests = [];
  const fetchBefore = globalThis.fetch;
  t.after(() => { globalThis.fetch = fetchBefore; });
  globalThis.fetch = async (url, init) => {
    requests.push(JSON.parse(await new Request(url, init).text()));
    return new Response(JSON.stringify({ id: "resp_synthetic", created_at: 1, status: "completed", model: "gpt-4.1",
      output: [{ id: "msg_synthetic", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: '{"ok":true}', annotations: [] }] }],
      usage: { input_tokens: 3, output_tokens: 2 } }), { headers: { "content-type": "application/json" } });
  };
  const report = await runEvaluation({ ...args, caseIds: ["work-format"], timeoutMs: 1000 });
  assert.equal(requests.length, 3);
  assert.equal(report.cases[0].completed, true);
  const expected = CASES.find(item => item.id === "work-format").turns;
  for (let i = 0; i < requests.length; i++) {
    const wire = requests[i];
    const stable = wire.instructions ?? wire.input.filter(item => ["system", "developer"].includes(item.role)).map(textOf).join("\n");
    assert.match(stable, /工作笔记/);
    assert.equal(wire.input.filter(item => item.role === "user" && textOf(item) === expected[i].text).length, 1);
  }
  assert.equal(report.cases[0].turns[1].checks.strictFormat, true);
  assert.equal(report.cases[0].turns[2].checks.strictFormat, true);
  assert.doesNotMatch(fs.readFileSync(args.output, "utf8"), /synthetic-key-not-a-credential|synthetic\.invalid|apiKey|baseUrl/);
});

test("transient failure retries once, stops this scenario and cannot become a semantic pass", async t => {
  const args = fixture(t); let calls = 0, sleeps = 0;
  const report = await runEvaluation({ ...args, caseIds: ["quoted-stop"] }, {
    generate: async () => { calls++; throw Object.assign(new Error("PRIVATE RAW ERROR"), {
      modelFailure: { category: "UNAVAILABLE", status: 503, retryable: true } }); },
    sleep: async () => { sleeps++; },
  });
  assert.equal(calls, 2); assert.equal(sleeps, 1);
  assert.equal(report.cases[0].completed, false);
  assert.equal(report.cases[0].semanticReview, "pending");
  assert.equal(report.cases[0].turns.length, 1);
  assert.equal(report.cases[0].turns[0].retries.length, 1);
  assert.doesNotMatch(fs.readFileSync(args.output, "utf8"), /PRIVATE RAW ERROR/);
});

test("non-retryable failure is not retried and dry run never loads model settings or pretends to have generated history", async t => {
  const args = fixture(t); let calls = 0;
  await runEvaluation({ ...args, caseIds: ["actual-correction"] }, {
    generate: async () => { calls++; throw Object.assign(new Error("denied"), { modelFailure: { category: "AUTH", retryable: false } }); },
  });
  assert.equal(calls, 1);
  const report = await runEvaluation({ ...args, settingsPath: "does-not-exist", live: false, caseIds: ["everyday-continuity"] });
  assert.equal(report.cases[0].turns.length, 10);
  assert.equal(report.cases[0].completed, false);
  assert.ok(report.cases[0].turns.every(turn => !turn.output));
});
