import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

const REVISION = 1;
export function createHistoryLearning({ ctx, readings, samples, analyze, enabled, busy, now, paceMs = 500 }) {
  let controller;
  let promise;
  let progress = ctx.storage.get("history-learning") ?? { status: "idle", total: 0, processed: 0, learned: 0, skipped: 0, failed: 0 };
  const checkpoints = ctx.storage.get("history-learning-checkpoints") ?? {};
  const update = patch => { progress = { ...progress, ...patch }; ctx.storage.set("history-learning", progress); };
  if (progress.status === "running") update({ status: "interrupted", current: "" });
  async function run(ids, signal) {
    let failures = 0;
    for (const tid of ids) {
      signal.throwIfAborted();
      if (!enabled()) throw new Error("表达学习已关闭");
      const reading = readings().find(row => row.tid === tid);
      const fingerprint = createHash("sha256").update(JSON.stringify([REVISION, tid, reading?.title, reading?.bar, reading?.imported, reading?.floors])).digest("hex");
      update({ current: String(reading?.title ?? "帖子 " + tid).slice(0, 160) });
      if (checkpoints[tid] === fingerprint || !reading?.floors?.some(row => typeof row.body === "string" && row.body.trim())) {
        checkpoints[tid] = fingerprint;
        ctx.storage.set("history-learning-checkpoints", checkpoints);
        update({ processed: progress.processed + 1, skipped: progress.skipped + 1 });
        continue;
      }
      try {
        const result = await analyze(reading, { signal, expressionsOnly: true });
        signal.throwIfAborted();
        checkpoints[tid] = fingerprint;
        ctx.storage.set("history-learning-checkpoints", checkpoints);
        update({ processed: progress.processed + 1, learned: progress.learned + result.repairedExpressions });
        failures = 0;
      } catch (error) {
        signal.throwIfAborted();
        update({ processed: progress.processed + 1, failed: progress.failed + 1 });
        if (++failures >= 3) {
          update({ status: "partial", reason: "model_failures", current: "", finishedAt: now() });
          return;
        }
      }
      if (paceMs > 0 && tid !== ids.at(-1)) await pause(paceMs, undefined, { signal });
    }
    update({ status: progress.failed ? "partial" : "complete", current: "", finishedAt: now() });
  }
  return {
    get running() { return Boolean(controller); },
    snapshot: () => ({ ...progress }),
    start() {
      ctx.signal.throwIfAborted();
      if (controller || busy()) throw new Error("请等当前贴吧任务结束后再补学历史");
      if (!enabled()) throw new Error("请先在巡游设置中开启表达学习");
      if (typeof ctx.deps.llm?.generateText !== "function") throw new Error("请先配置可用的模型");
      const ids = [...new Set([...readings().map(row => row.tid), ...samples().map(row => row.tid ?? /\/p\/(\d+)/u.exec(row.source ?? "")?.[1])]
        .filter(tid => /^\d{1,20}$/u.test(tid ?? "")))];
      controller = new AbortController();
      const signal = AbortSignal.any([ctx.signal, controller.signal]);
      update({ status: "running", total: ids.length, processed: 0, learned: 0, skipped: 0, failed: 0,
        current: "", startedAt: now(), finishedAt: null, reason: "" });
      promise = run(ids, signal).catch(() => {
        update({ status: signal.aborted ? "cancelled" : "failed", current: "", finishedAt: now() });
      }).finally(() => { controller = undefined; });
      return { ...progress };
    },
    cancel() { controller?.abort(new Error("已停止历史补学")); },
    wait: () => promise,
  };
}
