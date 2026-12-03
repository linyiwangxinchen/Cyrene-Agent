import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConversationDatabaseClient } from "./conversation-database-client";
import { withConversationDatabase } from "../../test-utils/conversation-storage";
import { buildRecallQueryPlan, type RecallQueryPlan } from "../memory/recall-query-plan";
import type { SummaryIndexDocument, SummaryIndexMetadata, SummaryIndexScope, SummaryIndexSearchResult, SummaryIndexState } from "./conversation-summary-index-types";

describe("persistent summary discovery index", () => {
  let root: string, client: ConversationDatabaseClient, scope: SummaryIndexScope;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-summary-index-"));
    client = new ConversationDatabaseClient(root);
    scope = { key: "owner", rootPath: path.join(root, "summary-memory", "sessions"), allowedRoot: root, kind: "owner-chat" };
  });
  afterEach(async () => { await client.close(); await fs.rm(root, { recursive: true, force: true }); });
  const call = <T = SummaryIndexState>(action: string, input: object = {}) => client.call<T>(`summaryIndex.${action}`, { scope, ...input });
  const session = (mode = "chat", purpose?: string) => client.call<{ id: string }>("chats.createSession", { mode, ...(purpose ? { purpose } : {}) });
  function doc(conversationId: string, content: string, suffix = "", target = scope): SummaryIndexDocument {
    const summaryPath = path.join(target.rootPath, `${conversationId}${suffix}.md`);
    return { filePath: summaryPath, summaryPath, kind: "summary", conversationId, content,
      contentHash: createHash("sha256").update(content).digest("hex"), mtimeMs: Date.now(), ctimeMs: Date.now(), size: Buffer.byteLength(content) };
  }
  const query = (text: string, input: object = {}) => call<SummaryIndexSearchResult>("search", { plan: buildRecallQueryPlan({ query: text }), ...input });

  it("persists scan progress and metadata across worker restart, and removes unseen documents only on completion", async () => {
    const chat = await session();
    await client.call("transcript.append", chat.id, { id: "user:u1", turnId: "u1", revision: 1, kind: "user", at: 1, payload: { text: "原始事实" } });
    const original = await client.call("transcript.audit", chat.id);
    const first = await call("beginScan");
    const a = doc(chat.id, "海棠花开", "-a"), b = doc(chat.id, "海棠花开", "-b");
    await call("upsertBatch", { epoch: first.epoch, documents: [a, b], cursor: "first-page" });
    expect(await call("state")).toMatchObject({ scanning: true, cursor: "first-page", coverage: "partial" });
    await client.close();
    expect(await call("beginScan")).toMatchObject({ epoch: first.epoch, cursor: "first-page" });
    expect(await call<SummaryIndexMetadata[]>("lookupBatch", { filePaths: [a.filePath] })).toEqual([{
      filePath: a.filePath, contentHash: a.contentHash, mtimeMs: a.mtimeMs, ctimeMs: a.ctimeMs, size: a.size,
    }]);
    await call("finishScan", { epoch: first.epoch });
    const next = await call("beginScan");
    await call("upsertBatch", { epoch: next.epoch, documents: [], seenPaths: [a.filePath], cursor: "one" });
    expect((await query("海棠")).candidates).toHaveLength(2);
    const live = doc(chat.id, "新写入海棠决定", "-live");
    await call("upsertBatch", { documents: [live] });
    await call("finishScan", { epoch: next.epoch });
    const result = await query("海棠");
    expect(result.coverage).toBe("complete");
    expect(new Set(result.candidates.map(item => item.filePath))).toEqual(new Set([a.filePath, live.filePath]));
    expect(await client.call("transcript.audit", chat.id)).toEqual(original);
    expect(withConversationDatabase(root, db => db.prepare("SELECT version FROM schema_migrations WHERE version=13").get()?.version)).toBe(13);
  });

  it("rejects stale scan mutations without deleting live writes or changing resumed progress", async () => {
    const chat = await session();
    const old = await call("beginScan");
    const current = await call("beginScan", { restart: true });
    const latest = doc(chat.id, "最新决定");
    await call("upsertBatch", { documents: [latest] });
    await expect(call("upsertBatch", { epoch: old.epoch, documents: [doc(chat.id, "迟到旧决定")], cursor: "wrong" })).rejects.toMatchObject({ code: "SUMMARY_INDEX_STALE_EPOCH" });
    await expect(call("finishScan", { epoch: old.epoch })).rejects.toMatchObject({ code: "SUMMARY_INDEX_STALE_EPOCH" });
    await call("finishScan", { epoch: current.epoch });
    expect((await query("最新决定")).candidates[0].content).toBe("最新决定");
  });

  it("checks current owner eligibility and title, including cleanup failure, while explicit paths allow current Work", async () => {
    const good = await session(), work = await session("work"), special = await session("chat", "proactive-chat"), channel = await session();
    await client.call("transcript.append", channel.id, { id: "channel:source", kind: "user", turnId: "channel:turn", revision: 1, at: 1, payload: { text: "渠道消息" } });
    const docs = [good, work, special, channel, { id: "missing" }].map(item => doc(item.id, "海棠工作安排"));
    await call("upsertBatch", { documents: docs });
    await client.call("chats.renameSession", good.id, "最新标题");
    expect((await query("海棠")).candidates.map(item => [item.conversationId, item.title])).toEqual([[good.id, "最新标题"]]);
    expect((await query("海棠", { summaryPaths: [docs[1].summaryPath] })).candidates.map(item => item.conversationId)).toEqual([work.id]);
    withConversationDatabase(root, db => db.exec("CREATE TRIGGER block_summary_cleanup BEFORE DELETE ON summary_index_documents BEGIN SELECT RAISE(ABORT,'fixture cleanup failure'); END"));
    await client.call("chats.deleteSession", good.id);
    expect((await query("海棠")).candidates).toEqual([]);
    expect(withConversationDatabase(root, db => db.prepare("SELECT COUNT(*) n FROM summary_index_documents WHERE conversation_id=?").get(good.id)?.n)).toBe(1);
  });

  it("keeps workspaces and explicitly allowed summary paths separate", async () => {
    const a: SummaryIndexScope = { key: "workspace-a", kind: "workspace", rootPath: path.join(root, "a", ".cyrene", "memory"), allowedRoot: path.join(root, "a") };
    const b: SummaryIndexScope = { key: "workspace-b", kind: "workspace", rootPath: path.join(root, "b", ".cyrene", "memory"), allowedRoot: path.join(root, "b") };
    const allowed = doc("current", "海棠当前项目", "", a), other = doc("other", "海棠其他会话", "", a), foreign = doc("foreign", "海棠外项目", "", b);
    await call("upsertBatch", { scope: a, documents: [allowed, other] });
    await call("upsertBatch", { scope: b, documents: [foreign] });
    await expect(query("海棠", { scope: a })).rejects.toMatchObject({ code: "SUMMARY_INDEX_WORKSPACE_PATHS_REQUIRED" });
    expect((await query("海棠", { scope: a, summaryPaths: [allowed.summaryPath] })).candidates.map(item => item.content)).toEqual([allowed.content]);
    await expect(query("海棠", { scope: a, summaryPaths: [foreign.summaryPath] })).rejects.toMatchObject({ code: "SUMMARY_INDEX_PATH_OUTSIDE_SCOPE" });
    await expect(call("state", { scope: { ...a, rootPath: b.rootPath, allowedRoot: b.allowedRoot } })).rejects.toMatchObject({ code: "SUMMARY_INDEX_SCOPE_CHANGED" });
  });

  it("discovers weak CJK matches and reserves independent topic candidates under the 128-row budget", async () => {
    const chat = await session();
    const documents = Array.from({ length: 150 }, (_, index) => doc(chat.id, "海棠海棠海棠生长记录", `-${index}`));
    documents.push(doc(chat.id, "石榴浇水应在清晨", "-unique"));
    for (let start = 0; start < documents.length; start += 64) await call("upsertBatch", { documents: documents.slice(start, start + 64) });
    const plan = { kind: "query", clauses: ["海棠", "石榴"], terms: ["海棠", "石榴"], exactPhrases: [] } satisfies RecallQueryPlan;
    const result = await call<SummaryIndexSearchResult>("search", { plan, limit: 16 });
    expect(result.candidates.length).toBeLessThanOrEqual(16);
    expect(result.candidates.some(item => item.content.includes("石榴"))).toBe(true);
    expect((await query("石榴火箭未知行程")).candidates.some(item => item.content.includes("石榴"))).toBe(true);
  });

  it("keeps immutable chapter identity separate from the replaceable current summary", async () => {
    const chat = await session();
    const summary = doc(chat.id, "海棠现行安排");
    const chapterId = "a".repeat(64);
    const chapter: SummaryIndexDocument = { ...summary, kind: "chapter", chapterId, content: "海棠旧章节中的精确值17.25",
      filePath: path.join(path.dirname(summary.summaryPath), ".chapters", path.basename(summary.summaryPath, ".md"), `${chapterId}.md`) };
    await call("upsertBatch", { documents: [summary, chapter] });
    const result = await query("海棠", { kinds: ["chapter"] });
    expect(result.candidates).toMatchObject([{ kind: "chapter", chapterId, filePath: chapter.filePath, summaryPath: summary.summaryPath }]);
    await expect(call("upsertBatch", { documents: [{ ...chapter, chapterId: "b".repeat(64) }] })).rejects.toMatchObject({ code: "SUMMARY_INDEX_INVALID_DOCUMENT_PATH" });
    await call("remove", { filePaths: [chapter.filePath] });
    expect((await query("海棠")).candidates).toMatchObject([{ kind: "summary", content: summary.content }]);
  });

  it("reports query truncation without marking a complete catalog dirty or scheduling a rebuild", async () => {
    const chat = await session();
    const scan = await call("beginScan");
    await call("upsertBatch", { epoch: scan.epoch,
      documents: Array.from({ length: 8 }, (_, index) => doc(chat.id, `海棠安排第${index}条`, `-${index}`)) });
    await call("finishScan", { epoch: scan.epoch });
    const limited = await query("海棠", { limit: 2 });
    expect(limited.candidates).toHaveLength(2);
    expect(limited.coverage).toBe("partial");
    expect(await call("state")).toMatchObject({ epoch: scan.epoch, scanning: false, coverage: "complete" });
    const all = await query("海棠", { limit: 128 });
    expect(all.candidates).toHaveLength(8);
    expect(all.coverage).toBe("complete");
  });

  it.each(["missing", "wrong-table", "broken-fts"])("recovers %s derived FTS without touching CTA", async failure => {
    const chat = await session();
    await client.call("transcript.append", chat.id, { id: "source", kind: "user", turnId: "source", revision: 1, at: 1, payload: { text: "不能动的原文" } });
    const before = await client.call("transcript.audit", chat.id);
    const scan = await call("beginScan");
    const item = doc(chat.id, "海棠线索");
    await call("upsertBatch", { epoch: scan.epoch, documents: [item] });
    await call("finishScan", { epoch: scan.epoch });
    withConversationDatabase(root, db => {
      if (failure === "broken-fts") {
        // Deliberately corrupt only the disposable fixture's derived FTS bytes.
        db.enableDefensive(false);
        db.exec("UPDATE summary_index_fts_data SET block=x'00' WHERE id=1");
        return;
      }
      db.exec("DROP TABLE summary_index_fts");
      if (failure === "wrong-table") db.exec("CREATE TABLE summary_index_fts(tokens TEXT)");
    });
    const broken = await query("海棠");
    expect(broken.coverage).toBe(failure === "broken-fts" ? "degraded" : "partial");
    expect(broken.candidates).toEqual([]);
    expect(await client.call("transcript.audit", chat.id)).toEqual(before);
    const recovery = await call("beginScan");
    await call("upsertBatch", { epoch: recovery.epoch, documents: [item] });
    await call("finishScan", { epoch: recovery.epoch });
    expect((await query("海棠")).candidates[0].content).toBe(item.content);
  });

  it.each(["documents-missing", "scopes-missing", "column-missing", "both-missing", "restart-missing"])("repairs %s metadata with a new epoch and unchanged CTA", async failure => {
    const chat = await session();
    await client.call("transcript.append", chat.id, { id: "kept-source", kind: "user", turnId: "kept-source", revision: 1, at: 1, payload: { text: "保留的原始记录" } });
    const before = await client.call("transcript.audit", chat.id);
    let old = await call("beginScan");
    const item = doc(chat.id, "海棠记忆");
    if (failure === "both-missing") {
      // Also proves monotonic recovery when wall time is behind the observed epoch.
      withConversationDatabase(root, db => db.prepare("UPDATE summary_index_scopes SET epoch=? WHERE scope_key=?").run(old.epoch + 1_000_000, scope.key));
      old = await call("state");
    }
    await call("upsertBatch", { epoch: old.epoch, documents: [item] });
    withConversationDatabase(root, db => {
      if (failure === "scopes-missing") db.exec("DROP TABLE summary_index_scopes");
      else if (failure === "column-missing") db.exec("ALTER TABLE summary_index_documents RENAME COLUMN content TO damaged_content");
      else if (failure === "both-missing") db.exec("DROP TABLE summary_index_documents; DROP TABLE summary_index_scopes");
      else db.exec("DROP TABLE summary_index_documents");
    });
    if (failure === "restart-missing") await client.close();
    const repaired = await call("state");
    expect(repaired).toMatchObject({ coverage: "partial", scanning: false, cursor: null });
    expect(repaired.epoch).toBeGreaterThan(old.epoch);
    expect(await call("lookupBatch", { filePaths: [item.filePath] })).toEqual([]);
    const recovery = await call("beginScan");
    await expect(call("upsertBatch", { epoch: old.epoch, documents: [doc(chat.id, "迟到旧扫描")] })).rejects.toMatchObject({ code: "SUMMARY_INDEX_STALE_EPOCH" });
    await expect(call("finishScan", { epoch: old.epoch })).rejects.toMatchObject({ code: "SUMMARY_INDEX_STALE_EPOCH" });
    await call("upsertBatch", { epoch: recovery.epoch, documents: [item] });
    await call("finishScan", { epoch: recovery.epoch });
    expect((await query("海棠")).candidates[0].content).toBe(item.content);
    expect(await client.call("transcript.audit", chat.id)).toEqual(before);
    expect(withConversationDatabase(root, db => db.prepare("SELECT version FROM schema_migrations WHERE version=13").get()?.version)).toBe(13);
  });

  it("rejects unsafe paths, recovery-only copies and oversized batches atomically", async () => {
    const chat = await session();
    const good = doc(chat.id, "安全文件");
    await expect(call("upsertBatch", { documents: [good, { ...good, filePath: path.join(root, "outside.md"), summaryPath: path.join(root, "outside.md") }] })).rejects.toMatchObject({ code: "SUMMARY_INDEX_PATH_OUTSIDE_SCOPE" });
    expect(await call("lookupBatch", { filePaths: [good.filePath] })).toEqual([]);
    const backup = path.join(scope.rootPath, ".legacy-backups", "note.md");
    await expect(call("upsertBatch", { documents: [{ ...good, filePath: backup, summaryPath: backup }] })).rejects.toMatchObject({ code: "SUMMARY_INDEX_INVALID_DOCUMENT_PATH" });
    await expect(call("upsertBatch", { documents: Array.from({ length: 65 }, () => good) })).rejects.toMatchObject({ code: "SUMMARY_INDEX_INVALID_BATCH" });
    await expect(call("lookupBatch", { filePaths: Array.from({ length: 65 }, () => good.filePath) })).rejects.toMatchObject({ code: "SUMMARY_INDEX_INVALID_BATCH" });
  });
});
