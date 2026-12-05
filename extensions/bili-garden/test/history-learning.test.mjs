import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { GardenStore } from "../lib/store.mjs";
import { GardenService } from "../lib/service.mjs";
import { HistoryExpressionLearning } from "../lib/history-learning.mjs";
import { forgetExpression, locateVideoExpression, rememberExpression } from "../lib/expressions.mjs";

const BV = "BV1JcnW6pEFT", BV2 = "BV1bNns6BEEA";
const quote = "你可算来了";
const answer = bvid => JSON.stringify({ expressions: [{ bvid, quote, scene: "熟人回来打招呼", delivery: "顺着熟悉感逗一句。", style: "playful" }] });
function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "bili-history-"));
  let store = new GardenStore(root);
  store.saveConfig({ learnExpressions: true });
  const ctx = { signal: new AbortController().signal };
  let calls = 0;
  const llm = { generateText: async messages => { calls++; return answer(JSON.parse(messages[1].content)[0].bvid); } };
  const jobs = [];
  function job() { const value = new HistoryExpressionLearning({ store, llm, config: () => store.config(), signal: ctx.signal, busy: () => false, paceMs: 0 }); jobs.push(value); return value; }
  t.after(async () => { for (const value of jobs) await value.close(); store.close(); rmSync(root, { recursive: true, force: true }); });
  return { root, store, llm, ctx, job, calls: () => calls,
    reopen() { store.close(); store = new GardenStore(root); return store; } };
}
function seed(store, bvid = BV) {
  store.put("video", bvid, { bvid, title: "旧视频", readAt: 1234 });
  store.put("evidence", bvid, { bvid, source: "subtitle", text: quote, segments: [{ from: 1, to: 2, text: quote }] });
}

test("历史补学刷新同一原句的接法、保留时间和手记，重启后不重复请求", async t => {
  const f = fixture(t); seed(f.store);
  const evidence = f.store.get("evidence", BV);
  const reference = locateVideoExpression(BV, quote, { video: evidence });
  const old = rememberExpression(f.store, reference.source.url, quote, "旧场景", quote, { style: "playful", delivery: "旧接法" }, reference.source);
  f.store.put("expression", old.id, { ...old, at: 100 });
  f.store.put("report", "old", { summary: "保留原手记", day: "2026-01-01" });
  f.store.put("video", BV2, { bvid: BV2, title: "只剩阅读记录", readAt: 111 });
  const job = f.job(); job.start(); await job.promise;
  assert.equal(f.calls(), 1);
  assert.deepEqual([job.snapshot().processed, job.snapshot().skipped, job.snapshot().learned], [2, 1, 1]);
  const saved = f.store.get("expression", old.id);
  assert.equal(saved.delivery, "顺着熟悉感逗一句。");
  assert.equal(saved.at, 100);
  assert.equal(f.store.get("video", BV).readAt, 1234);
  assert.equal(f.store.get("report", "old").summary, "保留原手记");
  f.reopen(); const restarted = f.job(); restarted.start(); await restarted.promise;
  assert.equal(f.calls(), 1);
  assert.equal(restarted.snapshot().skipped, 2);
});

test("取消返回后模型晚答不写入，恢复后仅处理未完成记录", async t => {
  const f = fixture(t); seed(f.store);
  let finish, ready;
  const started = new Promise(resolve => { ready = resolve; });
  f.llm.generateText = () => { ready(); return new Promise(resolve => { finish = resolve; }); };
  const job = f.job(); job.start(); await started;
  assert.throws(() => job.start(), /当前/);
  job.cancel(); await job.promise;
  assert.equal(job.snapshot().status, "cancelled");
  finish(answer(BV)); await new Promise(setImmediate);
  assert.deepEqual(f.store.list("expression"), []);
  assert.equal(f.store.get("expression-history-checkpoint", BV), null);
  f.llm.generateText = async () => answer(BV);
  job.start(); await job.promise;
  assert.equal(job.snapshot().status, "complete");
  const id = f.store.list("expression")[0].id;
  forgetExpression(f.store, id);
  // 来源更新会重新检查，仍然不能恢复用户忘记的句子。
  const original = f.store.get("evidence", BV);
  f.store.put("evidence", BV, { ...original, text: original.text + "。" });
  job.start(); await job.promise;
  assert.deepEqual(f.store.list("expression"), []);
});

test("已保存评论在重启后也能补学，缺少原文的历史补齐资料后可以重试", async t => {
  const f = fixture(t);
  f.store.put("comments", BV, { bvid: BV, rows: [{ id: "123", text: quote }] });
  f.store.put("video", BV2, { bvid: BV2, readAt: 12 });
  const store = f.reopen(), job = f.job();
  job.start(); await job.promise;
  assert.equal(job.snapshot().learned, 1);
  assert.equal(job.snapshot().skipped, 1);
  assert.equal(store.list("expression")[0].evidence.kind, "video_comment");
  assert.match(store.list("expression")[0].source, /#reply123$/u);
  seed(store, BV2);
  job.start(); await job.promise;
  assert.equal(job.snapshot().learned, 1);
  assert.equal(job.snapshot().skipped, 1);
  assert.equal(f.calls(), 2);
});

test("连续失败暂停，成功记录才打断点；中断状态在重启后可继续", async t => {
  const f = fixture(t);
  for (const bvid of [BV, BV2, "BV17x411w7KC", "BV1xx411c7mD"]) seed(f.store, bvid);
  let calls = 0;
  f.llm.generateText = async () => { calls++; throw new Error("provider unavailable"); };
  const job = f.job(); job.start(); await job.promise;
  assert.equal(calls, 3);
  assert.equal(job.snapshot().status, "partial");
  assert.equal(job.snapshot().failed, 3);
  assert.deepEqual(f.store.list("expression-history-checkpoint"), []);
  f.store.put("meta", "expression-history-learning", { ...job.snapshot(), status: "running" });
  f.llm.generateText = async messages => answer(JSON.parse(messages[1].content)[0].bvid);
  const restart = f.job(); assert.equal(restart.snapshot().status, "interrupted");
  restart.start(); await restart.promise;
  assert.equal(restart.snapshot().processed, 4);
  assert.equal(restart.snapshot().failed, 0);
});

test("面板调用启动本地补学无需登录或网络抓取，关闭学习立即取消", async t => {
  const f = fixture(t); seed(f.store);
  let finish;
  f.llm.generateText = () => new Promise(resolve => { finish = resolve; });
  const service = new GardenService({ id: "bili-garden", ...f.ctx, storage: { rootDir: () => f.root }, deps: { llm: f.llm } },
    fileURLToPath(new URL("../", import.meta.url)), { store: f.store, schedule: false,
      client: { account: async () => { throw new Error("不应访问登录接口"); } },
      runtime: { status: () => ({ installed: false }), close: async () => {}, stopWorker: () => {} } });
  await service.dispatch("learn-history");
  await Promise.resolve();
  await assert.rejects(service.start(), /已有任务/);
  await service.dispatch("config", { learnExpressions: false });
  await service.historyLearning.promise;
  assert.equal(service.historyLearning.snapshot().status, "cancelled");
  finish?.(answer(BV)); await new Promise(setImmediate);
  assert.deepEqual(f.store.list("expression"), []);
  await assert.rejects(service.dispatch("learn-history"), /开启表达学习/);
});
