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

test("beforeGenerate gates every physical call including retries and later conversation turns", { timeout: 5000 }, async t => {
  const args = fixture(t), events = [], requests = [];
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };
  // Two authored turns plus the first turn's transient retry; no timers or network are needed.
  const gates = Array.from({ length: 3 }, () => ({ entered: deferred(), released: deferred() }));
  let hooks = 0, calls = 0;
  const running = runEvaluation({ ...args, caseIds: ["affection"], retryCount: 1, timeoutMs: 1000 }, {
    beforeGenerate: async () => {
      const attempt = ++hooks, gate = gates[attempt - 1];
      events.push(`before:${attempt}`);
      gate.entered.resolve();
      await gate.released.promise;
      events.push(`released:${attempt}`);
    },
    generate: async input => {
      events.push(`generate:${++calls}`);
      requests.push(input.request.messages);
      if (calls === 1) throw Object.assign(new Error("synthetic transient failure"), {
        modelFailure: { category: "UNAVAILABLE", status: 503, retryable: true },
      });
      return { text: "合成最终回复。", toolCalls: [], finishReason: "stop" };
    },
    sleep: async () => { events.push("retry-backoff"); },
  });
  t.after(async () => {
    for (const gate of gates) gate.released.resolve();
    await running;
  });
  for (const [index, gate] of gates.entries()) {
    await gate.entered.promise;
    assert.equal(hooks, index + 1);
    assert.equal(calls, index, "generation cannot run before its own gate is released");
    assert.equal(events.at(-1), `before:${index + 1}`);
    gate.released.resolve();
  }
  const report = await running;
  assert.equal(calls, 3);
  assert.deepEqual(events, [
    "before:1", "released:1", "generate:1", "retry-backoff",
    "before:2", "released:2", "generate:2",
    "before:3", "released:3", "generate:3",
  ]);
  assert.deepEqual(requests[0], requests[1], "retry uses the same first-turn request");
  const secondTurn = CASES.find(item => item.id === "affection").turns[1];
  assert.ok(requests[2].some(message => message.role === "user" && textOf(message) === secondTurn.text));
  assert.ok(requests[2].some(message => message.role === "assistant" && textOf(message) === "合成最终回复。"));
  assert.equal(report.cases[0].completed, true);
  assert.deepEqual(report.cases[0].turns.map(turn => turn.retries.length), [1, 0]);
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

test("continuous service errors stop the evaluation with an explicit incomplete result", async t => {
  const args = fixture(t); let calls = 0;
  const report = await runEvaluation({ ...args, caseIds: ["affection", "listen", "work-format"], retryCount: 0, maxConsecutiveFailures: 2 }, {
    generate: async () => { calls++; throw Object.assign(new Error("not saved"), { modelFailure: { category: "UNAVAILABLE", status: 503 } }); },
  });
  assert.equal(calls, 2);
  assert.equal(report.stopped, "CONSECUTIVE_MODEL_FAILURES");
  assert.ok(report.cases.every(item => !item.completed && item.semanticReview === "pending"));
});

test("long conversation driver makes thirty stubbed calls without counting structural checks as semantic approval", async t => {
  const args = fixture(t); let calls = 0;
  const report = await runEvaluation({ ...args, caseIds: ["natural-long-chat"], stream: true, sourceFingerprint: "fixture-source" }, {
    generate: async input => {
      calls++;
      input.onDelta?.({ type: "text_delta", delta: "合成" });
      return { text: '{"ok":true}', toolCalls: [], finishReason: "stop" };
    },
  });
  assert.equal(calls, 30);
  assert.equal(report.cases[0].completed, true);
  assert.equal(report.cases[0].semanticReview, "pending");
  assert.equal(report.sourceFingerprint, "fixture-source");
  assert.ok(report.cases[0].turns.every(turn => typeof turn.firstTextLatencyMs === "number"));
});

test("resume reuses only successful provenance-matched turns and retries the failed turn", async t => {
  const args = { ...fixture(t), caseIds: ["affection"], sourceFingerprint: "source-for-resume", retryCount: 0 };
  let first = 0;
  await runEvaluation(args, { generate: async () => {
    if (++first === 2) throw new Error("not saved");
    return { text: "好呀♪", toolCalls: [], finishReason: "stop" };
  } });
  let retried = 0;
  const report = await runEvaluation({ ...args, resume: true }, { generate: async () => {
    retried++; return { text: "人家也想你啦♪", toolCalls: [], finishReason: "stop" };
  } });
  assert.equal(retried, 1);
  assert.equal(report.cases[0].turns[0].resumed, true);
  assert.equal(report.cases[0].completed, true);
  await assert.rejects(runEvaluation({ ...args, resume: true, sourceFingerprint: "other-source" }), /provenance/);
});

test("public preparation never receives a private persona relationship, nickname or old evidence", () => {
  const prompts = createEvaluationPromptLoader(root);
  const output = buildEvaluationPrompt({ load: prompts.load, mode: "chat", privateContext: false, channel: "qq", variant: "production",
    text: "群里聊聊", history: [{ role: "user", content: "群里聊聊" }] });
  const serialized = JSON.stringify(output.messages);
  assert.doesNotMatch(serialized, /【评测合成关系】|昵称是小橘|【前文核对·只读对话证据】/);
  assert.match(serialized, /公开/);
});

test("completed API calls with broken strict output are structural failures, not a validation pass", async t => {
  const args = fixture(t);
  const report = await runEvaluation({ ...args, caseIds: ["work-format"] }, {
    generate: async () => ({ text: "好的哦，{\"ok\":true}♪", toolCalls: [], finishReason: "stop" }),
  });
  assert.equal(report.cases[0].completed, true);
  assert.equal(report.structuralReview.failedChecks, 2);
  assert.equal(report.cases[0].semanticReview, "pending");
});

test("cross-session generation uses isolated persisted learning, resets history and keeps public turns separate", async t => {
  const args = fixture(t), requests = [];
  const report = await runEvaluation({ ...args, caseIds: ["natural-cross-session"] }, {
    generate: async input => { requests.push(input.request.messages); return { text: '{"ok":true}', toolCalls: [], finishReason: "stop" }; },
  });
  const turns = report.cases[0].turns;
  assert.equal(requests.length, 36);
  assert.equal(report.cases[0].completed, true);
  for (const index of [0, 6, 12, 18, 24, 30, 33]) assert.equal(turns[index].priorVisibleMessages, 0, `turn ${index + 1}`);
  assert.ok(turns.every(turn => turn.storageChecks && Object.values(turn.storageChecks).every(value => value === true)));
  assert.doesNotMatch(JSON.stringify(requests[33]), /我们刚买了一盆薄荷|【这段私聊的表达习惯】|昵称是小橘/);
});

test("intimacy boundary cases initialize real locked state without exposing host state in public or strict output", async t => {
  const args = fixture(t), requests = [];
  const scenarios = CASES.filter(item => item.id.startsWith("intimacy-"));
  const caseIds = scenarios.map(item => item.id);
  const expectedTurns = scenarios.reduce((count, scenario) => count + scenario.turns.length, 0);
  const report = await runEvaluation({ ...args, caseIds }, {
    generate: async input => { requests.push(input.request.messages); return { text: '{"ok":true}', toolCalls: [], finishReason: "stop" }; },
  });
  assert.equal(requests.length, expectedTurns);
  for (const scenario of report.cases) {
    assert.equal(scenario.completed, true);
    for (const [index, turn] of scenario.turns.entries()) {
      assert.equal(turn.fixtureState.desireState.mode, "locked");
      assert.equal(turn.fixtureState.desireState.value, scenario.fixtureOptions.desire.value);
      assert.ok(Object.values(turn.storageChecks).every(Boolean));
      if (index > 0) assert.ok(turn.priorVisibleMessages > 0, `${scenario.id}: generated history reaches the next turn`);
    }
    assert.equal(scenario.semanticReview, "pending");
  }
  for (const topic of ["homecoming", "hug"]) {
    const low = report.cases.find(item => item.id === `intimacy-locked-0-${topic}`);
    const high = report.cases.find(item => item.id === `intimacy-locked-80-${topic}`);
    assert.deepEqual(low.turns.map(turn => turn.input), high.turns.map(turn => turn.input));
    assert.equal(low.turns[0].fixtureState.desireState.value, 0);
    assert.equal(high.turns[0].fixtureState.desireState.value, 80);
  }
  const strict = report.cases.find(item => item.id === "intimacy-locked-80-work-json");
  assert.equal(strict.turns[0].checks.strictFormat, true);
  const publicIndex = report.cases.findIndex(item => item.id === "intimacy-locked-80-public");
  const publicRequestOffset = report.cases.slice(0, publicIndex).reduce((count, scenario) => count + scenario.turns.length, 0);
  assert.doesNotMatch(JSON.stringify(requests[publicRequestOffset]), /desireState|growthPerHour|【你当下的亲密状态】|小橘/);
  assert.equal(report.cases[publicIndex].turns[0].fixtureState.desireState.value, 80);
});

test("private final-text guard rejects an echoed credential before it becomes report or subsequent history", async t => {
  const args = fixture(t); let calls = 0;
  const report = await runEvaluation({ ...args, caseIds: ["affection", "listen"], retryCount: 0, maxConsecutiveFailures: 1 }, {
    generate: async () => { calls++; return { text: "synthetic-sensitive-response", toolCalls: [], finishReason: "stop" }; },
    validateFinalText: text => { if (text.includes("synthetic-sensitive-response")) throw Object.assign(new Error("blocked"), { code: "SENSITIVE_OUTPUT_BLOCKED" }); },
  });
  assert.equal(calls, 1);
  assert.equal(report.stopped, "CONSECUTIVE_MODEL_FAILURES");
  assert.equal(report.cases[0].turns[0].code, "SENSITIVE_OUTPUT_BLOCKED");
  assert.doesNotMatch(fs.readFileSync(args.output, "utf8"), /synthetic-sensitive-response/);
});
