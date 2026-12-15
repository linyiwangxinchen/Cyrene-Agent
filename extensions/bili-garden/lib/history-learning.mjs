import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { learnReadExpressions } from "./expression-learning.mjs";

const REVISION = 2;
const KEY = "expression-history-learning";

export class HistoryExpressionLearning {
  constructor({ store, llm, config, signal, busy, now = Date.now, paceMs = 500 }) {
    Object.assign(this, { store, llm, config, signal, busy, now, paceMs });
    this.progress = store.get("meta", KEY, { status: "idle", total: 0, processed: 0, learned: 0, skipped: 0, failed: 0 });
    if (this.progress.status === "running") this.update({ status: "interrupted", current: "" });
  }
  get running() { return Boolean(this.controller); }
  snapshot() { return { ...this.progress }; }
  update(patch) {
    this.progress = { ...this.progress, ...patch };
    this.store.put("meta", KEY, this.progress);
  }
  start() {
    this.signal.throwIfAborted();
    if (this.running || this.busy()) throw new Error("请等当前小花园任务结束后再补学历史");
    if (!this.config().learnExpressions) throw new Error("请先在设置中开启表达学习");
    if (typeof this.llm?.generateText !== "function") throw new Error("请先配置可用的模型");
    const ids = [...new Set([
      ...this.store.list("evidence", 10000).map(row => row.bvid ?? row.id),
      ...this.store.list("comments", 10000).map(row => row.bvid ?? row.id),
      ...this.store.list("video", 10000).filter(row => row.readAt || row.picked).map(row => row.bvid ?? row.id),
      ...this.store.list("expression", 10000).map(row => /\/video\/(BV[\da-z]{10})/iu.exec(row.source ?? "")?.[1]),
    ].filter(id => /^BV[\da-z]{10}$/iu.test(id ?? "")))];
    this.controller = new AbortController();
    const signal = AbortSignal.any([this.signal, this.controller.signal]);
    this.update({ status: "running", total: ids.length, processed: 0, learned: 0, skipped: 0, failed: 0,
      current: "", startedAt: this.now(), finishedAt: null, reason: "" });
    this.promise = this.run(ids, signal).catch(() => {
      this.update({ status: signal.aborted ? "cancelled" : "failed", current: "", finishedAt: this.now() });
    }).finally(() => { this.controller = undefined; });
    return this.snapshot();
  }
  cancel() { this.controller?.abort(new Error("已停止历史补学")); }
  async run(ids, signal) {
    let failures = 0;
    for (const id of ids) {
      signal.throwIfAborted();
      if (!this.config().learnExpressions) throw new Error("表达学习已关闭");
      const video = this.store.get("evidence", id);
      const comments = this.store.get("comments", id)?.rows ?? [];
      const fingerprint = createHash("sha256").update(JSON.stringify([REVISION, video, comments])).digest("hex");
      this.update({ current: String(this.store.get("video", id)?.title ?? id).slice(0, 160) });
      if (this.store.get("expression-history-checkpoint", id)?.fingerprint === fingerprint) {
        this.update({ processed: this.progress.processed + 1, skipped: this.progress.skipped + 1 });
        continue;
      }
      // 取分布在全片的连续窗口，不能把等距抽出的两句当成紧邻的对话。
      const segments = (video?.segments ?? []).map((row, index) => ({ ...row, index }));
      const excerpts = (segments.length <= 20 ? segments : Array.from({ length: 5 }, (_, n) => {
        const offset = Math.floor(n * (segments.length - 4) / 4);
        return segments.slice(offset, offset + 4);
      }).flat()).filter(row => typeof row.text === "string" && row.to > row.from);
      let result;
      try {
        result = await learnReadExpressions({ store: this.store, llm: this.llm, config: this.config, signal,
          readings: new Map([[id, { excerpts }]]), comments: new Map([[id, comments]]), refreshExisting: true });
        signal.throwIfAborted();
        if (result.status === "disabled") throw new Error("表达学习已关闭");
      } catch (error) {
        signal.throwIfAborted();
        result = { status: "failed", reason: "model_request_failed" };
      }
      const failed = result.status === "failed";
      failures = failed ? failures + 1 : 0;
      // 失败不写完成标记；重启或再次点击只补未完成的资料。
      if (!failed) this.store.put("expression-history-checkpoint", id, { fingerprint, at: this.now(), status: result.status });
      this.update({ processed: this.progress.processed + 1, learned: this.progress.learned + (result.count ?? 0),
        skipped: this.progress.skipped + Number(result.status === "skipped"), failed: this.progress.failed + Number(failed) });
      if (failures >= 3) {
        this.update({ status: "partial", reason: "model_failures", current: "", finishedAt: this.now() });
        return;
      }
      if (this.paceMs > 0 && id !== ids.at(-1)) await pause(this.paceMs, undefined, { signal });
    }
    this.update({ status: this.progress.failed ? "partial" : "complete", current: "", finishedAt: this.now() });
  }
  async close() { this.cancel(); await this.promise; }
}
