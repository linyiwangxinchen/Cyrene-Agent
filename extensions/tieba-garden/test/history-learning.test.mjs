import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createForum } from "../lib/forum.mjs";
import { tiebaExpressionFingerprint } from "../lib/notes.mjs";

const quote = "你可算来了";
const answer = JSON.stringify({ summary: "重新生成的手记不覆盖原手记", evidence: [quote],
  expressions: [{ quote, scene: "原帖里老朋友回来打招呼", delivery: "顺着熟悉感逗一句", style: "playful" }] });
const reading = tid => ({ tid, title: "老朋友 " + tid, bar: "闲聊", at: 100, imported: false,
  url: "https://tieba.baidu.com/p/" + tid, summary: "原来的阅读手记", evidence: [{ quote }],
  sampleIds: [], analysisStatus: "complete", analysisError: "",
  floors: [{ post: tid + "1", body: quote, page: 1, origin: "forum_public" }] });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function until(predicate) {
  for (let i = 0; i < 80; i++) { if (await predicate()) return; await new Promise(setImmediate); }
  assert.ok(await predicate(), "history operation did not settle");
}
function fixture(t, readings = [reading("42")], samples = []) {
  const values = new Map([["config", { learn: true, modelProfileId: "existing-profile" }],
    ["forum", { readings, samples, visits: [], seen: [], forgotten: [], forgottenEvidence: [], visitsStarted: 0 }]]);
  const calls = [], instances = [];
  const llm = { supportsModelProfileSelection: true, listProfiles: async () => [{ id: "existing-profile" }],
    generateText: async (messages, options) => { calls.push({ messages, options }); return answer; } };
  const ctx = { deps: { llm }, signal: new AbortController().signal, storage: {
    get: key => structuredClone(values.get(key)), set: (key, value) => values.set(key, structuredClone(value)),
  } };
  const create = () => {
    const forum = createForum(ctx, { historyPaceMs: 0, now: () => 1234,
      page: () => { throw new Error("历史补学不应抓取网页"); } });
    instances.push(forum); return forum;
  };
  t.after(async () => { for (const forum of instances) await forum.close(); });
  return { create, values, calls, llm };
}

test("补学更新旧表达而保留手记和时间，旧来源不被凭空升级，断点可跨实例继续", async t => {
  const first = reading("42"), legacy = reading("43");
  delete legacy.floors[0].origin;
  const id = tiebaExpressionFingerprint("42", quote);
  first.sampleIds = [id];
  const original = { id, tid: "42", quote, scene: "先接住感受", delivery: "旧的通用接法", at: 12,
    source: first.url, origin: { kind: "legacy", id, unit: "42", url: first.url } };
  const f = fixture(t, [first, legacy], [original, { id: "orphan", tid: "44", quote: "原文已清理", at: 10 }]);
  const forum = f.create();
  const result = await forum.invoke("learn-history", { background: false });
  assert.equal(result.historyLearning.status, "complete");
  assert.deepEqual([result.historyLearning.processed, result.historyLearning.learned, result.historyLearning.skipped], [3, 2, 1]);
  const updated = result.samples.find(row => row.id === id);
  assert.equal(updated.delivery, "顺着熟悉感逗一句");
  assert.equal(updated.at, 12);
  assert.equal(updated.origin.kind, "forum_public");
  assert.equal(result.samples.find(row => row.tid === "43").origin.kind, "legacy");
  assert.deepEqual(result.history.find(row => row.tid === "42"), first);
  assert.equal(f.calls.length, 2);
  assert.ok(f.calls.every(row => row.options.modelProfileId === "existing-profile" && row.options.maxTokens === undefined));
  const restarted = f.create();
  const resumed = await restarted.invoke("learn-history", { background: false });
  assert.equal(resumed.historyLearning.skipped, 3);
  assert.equal(f.calls.length, 2);
});

test("取消和关闭学习阻止晚答写入；再次补学不恢复用户已经忘记的表达", async t => {
  const f = fixture(t), forum = f.create(), held = deferred(), started = deferred();
  f.llm.generateText = () => { started.resolve(); return held.promise; };
  await forum.invoke("learn-history"); await started.promise;
  await assert.rejects(forum.invoke("learn-history"), /等当前贴吧任务/);
  await forum.invoke("cancel-history-learning");
  await until(async () => !(await forum.invoke("state")).busy);
  assert.equal((await forum.invoke("state")).historyLearning.status, "cancelled");
  held.resolve(answer); await new Promise(setImmediate);
  assert.equal((await forum.invoke("state")).samples.length, 0);
  assert.equal(f.values.get("history-learning-checkpoints"), undefined);
  f.llm.generateText = async () => answer;
  let state = await forum.invoke("learn-history", { background: false });
  await forum.invoke("forget", { id: state.samples[0].id });
  // 原文更新需要再整理时，忘记记录依旧优先于模型提取结果。
  const data = f.values.get("forum"); data.readings[0].floors[0].body += "，好久没见";
  const restarted = f.create();
  state = await restarted.invoke("learn-history", { background: false });
  assert.equal(state.samples.length, 0);
  assert.equal(state.historyLearning.learned, 0);
  data.readings[0].floors[0].body += "！";
  f.values.set("forum", data);
  const next = f.create(), late = deferred(), entered = deferred();
  f.llm.generateText = () => { entered.resolve(); return late.promise; };
  await next.invoke("learn-history"); await entered.promise;
  await next.invoke("save", { learn: false });
  await until(async () => !(await next.invoke("state")).busy);
  assert.equal((await next.invoke("state")).historyLearning.status, "cancelled");
  late.resolve(answer); await new Promise(setImmediate);
  assert.equal((await next.invoke("state")).samples.length, 0);
  await assert.rejects(next.invoke("learn-history"), /开启表达学习/);
});

test("连续三次模型失败暂停且不覆盖手记，重启标明中断并重试未完成资料", async t => {
  const f = fixture(t, ["42", "43", "44", "45"].map(reading));
  let failures = 0;
  f.llm.generateText = async () => { failures++; throw new Error("模型不可用"); };
  const result = await f.create().invoke("learn-history", { background: false });
  assert.equal(failures, 3);
  assert.equal(result.historyLearning.status, "partial");
  assert.equal(result.historyLearning.reason, "model_failures");
  assert.equal(result.historyLearning.failed, 3);
  assert.ok(result.history.every(row => row.summary === "原来的阅读手记" && row.analysisStatus === "complete"));
  f.values.set("history-learning", { ...result.historyLearning, status: "running" });
  f.llm.generateText = async () => answer;
  const restarted = f.create();
  assert.equal((await restarted.invoke("state")).historyLearning.status, "interrupted");
  const done = await restarted.invoke("learn-history", { background: false });
  assert.equal(done.historyLearning.processed, 4);
  assert.equal(done.historyLearning.failed, 0);
});

test("面板按钮启动异步补学，忙碌期间仍能取消并显示保留的进度", async t => {
  const f = fixture(t), forum = f.create(), held = deferred();
  f.llm.generateText = () => held.promise;
  const dom = new JSDOM(readFileSync(new URL("../panel.html", import.meta.url), "utf8"),
    { url: "https://panel.test/", runScripts: "outside-only", pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const w = dom.window, d = w.document;
  let poll;
  w.matchMedia = () => ({ matches: false });
  w.setInterval = callback => { poll = callback; return 1; };
  w.CyrenePanel = { invoke: (_namespace, cmd, args) => forum.invoke(cmd, args) };
  w.eval(readFileSync(new URL("../panel.js", import.meta.url), "utf8"));
  const start = d.getElementById("history-learning-start"), cancel = d.getElementById("history-learning-cancel");
  await until(() => d.getElementById("garden").getAttribute("aria-busy") === "false" && !start.disabled);
  d.querySelector('[data-section="expressions"]').click(); start.click();
  await until(() => !cancel.hidden && !cancel.disabled);
  assert.equal(start.disabled, true);
  assert.match(d.getElementById("history-learning-status").textContent, /正在补学.*0\/1/);
  cancel.click();
  await until(async () => { poll(); await new Promise(setImmediate); return cancel.hidden && !start.disabled; });
  assert.match(d.getElementById("history-learning-status").textContent, /已停止，可继续/);
  held.resolve(answer); await new Promise(setImmediate);
  assert.equal((await forum.invoke("state")).samples.length, 0);
  await forum.invoke("save", { learn: false }); poll();
  await until(() => start.disabled);
});
