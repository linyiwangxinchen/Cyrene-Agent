import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConversationDatabase } from "../storage/conversation-database-client";
import type { SummaryIndexScope } from "../storage/conversation-summary-index-types";
import { withConversationDatabase } from "../../test-utils/conversation-storage";
import { SummaryRetrievalIndex, getSummaryRetrievalIndex } from "./summary-retrieval-index";
import { buildRecallQueryPlan } from "./recall-query-plan";
import { resolveSummaryMemoryPaths } from "./summary-memory-paths";
import { archiveSummaryChapter } from "./summary-memory-chapters";
import { readSummaryFile, writeSummaryFileAtomic, deleteSummaryFile } from "./summary-memory-store";
import { subscribeSummaryIndexEvents } from "./summary-index-events";

describe("summary retrieval index with actual Markdown and database worker", () => {
  let root: string;
  let scope: SummaryIndexScope;
  let services: SummaryRetrievalIndex[];
  const plan = () => buildRecallQueryPlan({ query: "松风旅行安排" });
  const make = (options: ConstructorParameters<typeof SummaryRetrievalIndex>[1] = {}) => {
    const service = new SummaryRetrievalIndex(root, { watch: null, batchDelayMs: 60_000, ...options });
    services.push(service);
    return service;
  };
  const query = (service: SummaryRetrievalIndex) => service.query({ scope, plan: plan() });
  async function record(content = "松风旅行安排在湖边旅馆。") {
    const db = getConversationDatabase(root);
    const { id } = await db.call<{ id: string }>("chats.createSession", { mode: "chat", title: "合成旅行" });
    const source = { conversationId: id, userTurnId: "turn", userEntryId: "user:v1:turn:r1", assistantEntryId: "answer" };
    await db.call("transcript.append", id, { id: source.userEntryId, kind: "user", turnId: source.userTurnId, revision: 1, at: 1000, payload: { text: content } });
    await db.call("transcript.append", id, { id: source.assistantEntryId, kind: "assistant", turnId: "reply", at: 1001, payload: { role: "assistant", content: "记得啦" } });
    const file = resolveSummaryMemoryPaths({ conversationId: id, userDataRoot: root }).sessionPath;
    await writeSummaryFileAtomic(file, content, 800, root, undefined, [source]);
    return { id, source, file };
  }
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-summary-index-"));
    scope = { key: "owner-chat", kind: "owner-chat", rootPath: path.join(root, "summary-memory", "sessions"), allowedRoot: root };
    services = [];
  });
  afterEach(async () => {
    await Promise.all(services.map(service => service.dispose()));
    vi.restoreAllMocks();
    await getConversationDatabase(root).close();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("indexes only tracked files and verified immutable chapters, ignoring legacy and forged hints", async () => {
    const item = await record();
    const chapter = await archiveSummaryChapter({ summaryPath: item.file, allowedRoot: root,
      file: await readSummaryFile(item.file, 800, root), shouldCommit: () => true });
    const chapterDir = path.join(path.dirname(item.file), ".chapters", path.basename(item.file, ".md"));
    await fs.writeFile(path.join(chapterDir, `${chapter}.index.json`), JSON.stringify({ version: 1, id: chapter, content: "索引伪造内容", createdAt: 0 }));
    await writeSummaryFileAtomic(path.join(scope.rootPath, `${"a".repeat(64)}.md`), "松风旅行 legacy", 800, root);
    await writeSummaryFileAtomic(path.join(scope.rootPath, `${"b".repeat(64)}.md`), "松风旅行错配来源", 800, root, undefined, [item.source]);
    await fs.mkdir(path.join(scope.rootPath, ".legacy-backups"));
    await fs.copyFile(item.file, path.join(scope.rootPath, ".legacy-backups", path.basename(item.file)));
    const service = make();
    await service.start([scope]); await service.settle();
    const result = await query(service);
    expect(result.coverage).toBe("complete");
    expect(result.candidates.map(row => row.kind).sort()).toEqual(["chapter", "summary"]);
    expect(result.candidates.every(row => row.content === "松风旅行安排在湖边旅馆。")).toBe(true);
    await fs.writeFile(path.join(chapterDir, `${chapter}.md`), (await fs.readFile(item.file, "utf8")).replace("湖边旅馆", "篡改地点"));
    service.reconcile(); await service.settle();
    expect((await query(service)).candidates.map(row => row.kind)).toEqual(["summary"]);
  });

  it("bounds the first query to one batch and does not scan directories on warm queries", async () => {
    await Promise.all(Array.from({ length: 140 }, (_, index) => record(`松风旅行安排第${index}处。`)));
    const service = make();
    const first = await query(service);
    expect(first.coverage).toBe("partial");
    expect(first.candidates.length).toBeLessThanOrEqual(64);
    await service.settle();
    const open = vi.spyOn(fs, "open"), opendir = vi.spyOn(fs, "opendir"), readdir = vi.spyOn(fs, "readdir");
    // More matches than the SQL candidate budget remain partial, but must not
    // trigger another filesystem scan of an already complete catalog.
    for (let index = 0; index < 5; index++) {
      expect((await query(service)).coverage).toBe("partial");
      await service.settle();
    }
    expect(open).not.toHaveBeenCalled(); expect(opendir).not.toHaveBeenCalled(); expect(readdir).not.toHaveBeenCalled();
  });

  it("closes the bounded scanner's directory handle when disabled before completion", async () => {
    await record();
    await Promise.all(Array.from({ length: 80 }, (_, index) => fs.writeFile(path.join(scope.rootPath, `ignored-${index}.tmp`), "synthetic")));
    const original = fs.opendir.bind(fs);
    const handles: Array<{ close: ReturnType<typeof vi.spyOn> }> = [];
    vi.spyOn(fs, "opendir").mockImplementation((async (...args: Parameters<typeof fs.opendir>) => {
      const handle = await original(...args);
      handles.push({ close: vi.spyOn(handle, "close") });
      return handle;
    }) as typeof fs.opendir);
    const service = make();
    expect((await query(service)).coverage).toBe("partial");
    expect(handles.length).toBeGreaterThan(0);
    service.setEnabled(false); await service.settle();
    expect(handles.every(handle => handle.close.mock.calls.length === 1)).toBe(true);
  });

  it("incrementally updates and deletes committed files without reopening directory enumerators", async () => {
    const item = await record();
    const service = make(); await service.start([scope]); await service.settle();
    const opendir = vi.spyOn(fs, "opendir");
    await writeSummaryFileAtomic(item.file, "松风旅行安排改到北山。", 800, root, undefined, [item.source]);
    await service.settle();
    expect((await query(service)).candidates[0].content).toContain("北山");
    await deleteSummaryFile(item.file, root); await service.settle();
    expect((await query(service)).candidates).toEqual([]);
    expect(opendir).not.toHaveBeenCalled();
  });

  it("reuses persistent metadata after restart and detects an offline same-size edit via ctime", async () => {
    const item = await record();
    const first = make(); await first.start([scope]); await first.settle(); await first.dispose();
    await getConversationDatabase(root).close();
    const restarted = make();
    const open = vi.spyOn(fs, "open");
    await restarted.start([scope]); await restarted.settle();
    expect((await query(restarted)).candidates).toHaveLength(1);
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
    await restarted.dispose(); await getConversationDatabase(root).close();
    const stat = await fs.stat(item.file);
    await fs.writeFile(item.file, (await fs.readFile(item.file, "utf8")).replace("湖边旅馆", "山间旅馆"));
    await fs.utimes(item.file, stat.atime, stat.mtime);
    const changed = make(); await changed.start([scope]); await changed.settle();
    expect((await query(changed)).candidates[0].content).toContain("山间旅馆");
  });

  it("repairs external changes with OS notifications, including rename and deletion", async () => {
    const item = await record();
    const service = make({ watch: undefined, batchDelayMs: 5 });
    await service.start([scope]); await service.settle();
    const replacement = `${item.file}.external.tmp`;
    await fs.writeFile(replacement, (await fs.readFile(item.file, "utf8")).replace("湖边旅馆", "溪边木屋"));
    await fs.rename(replacement, item.file);
    await vi.waitFor(async () => expect((await query(service)).candidates[0]?.content).toContain("溪边木屋"), { timeout: 5000 });
    await fs.unlink(item.file);
    await vi.waitFor(async () => expect((await query(service)).candidates).toEqual([]), { timeout: 5000 });
  });

  it("periodically repairs missed events and discovers a directory created after startup", async () => {
    const service = make({ reconcileMs: 25, batchDelayMs: 1 });
    await service.start([scope]);
    const item = await record(); await service.settle();
    await fs.writeFile(item.file, (await fs.readFile(item.file, "utf8")).replace("湖边旅馆", "海边小院"));
    await vi.waitFor(async () => expect((await query(service)).candidates[0]?.content).toContain("海边小院"), { timeout: 5000 });
    await fs.unlink(item.file);
    await vi.waitFor(async () => expect((await query(service)).candidates).toEqual([]), { timeout: 5000 });
  });

  it("keeps committed summaries after index failures and recovers without regenerating them", async () => {
    const item = await record();
    const database = getConversationDatabase(root);
    let broken = false;
    const service = make({ database: { call: async <T>(name: string, ...args: unknown[]) => {
      if (broken && name === "summaryIndex.upsertBatch") throw new Error("synthetic index unavailable");
      return database.call<T>(name, ...args);
    } } });
    await service.start([scope]); await service.settle(); broken = true;
    await expect(writeSummaryFileAtomic(item.file, "松风旅行安排换了新地点。", 800, root, undefined, [item.source])).resolves.toBeUndefined();
    await service.settle();
    expect((await query(service)).coverage).toBe("degraded");
    expect((await readSummaryFile(item.file, 800, root)).content).toContain("新地点");
    broken = false; service.reconcile(); await service.settle();
    expect((await query(service)).candidates[0].content).toContain("新地点");
  });

  it("does not publish a batch whose source read completed after memory was disabled", async () => {
    await record();
    const db = getConversationDatabase(root);
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const writes = vi.fn();
    const service = make({ database: { call: async <T>(name: string, ...args: unknown[]) => {
      if (name === "summaryIndex.lookupBatch") { reached(); await gate; }
      if (name === "summaryIndex.upsertBatch") writes();
      return db.call<T>(name, ...args);
    } } });
    const running = query(service);
    await waiting; service.setEnabled(false); service.setEnabled(true); release();
    expect(await running).toEqual({ candidates: [], coverage: "partial" });
    expect(writes).not.toHaveBeenCalled();
    await service.settle();
    expect((await query(service)).candidates).toHaveLength(1);
  });

  it("waits out a released scope before re-registering it and prevents late old batches from publishing", async () => {
    const item = await record();
    const db = getConversationDatabase(root);
    let release!: () => void, reached!: () => void, blocked = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const writes: string[] = [];
    const service = make({ database: { call: async <T>(name: string, ...args: unknown[]) => {
      if (name === "summaryIndex.lookupBatch" && !blocked) { blocked = true; reached(); await gate; }
      if (name === "summaryIndex.upsertBatch") writes.push(...(args[0] as { documents: Array<{content: string}> }).documents.map(row => row.content));
      return db.call<T>(name, ...args);
    } } });
    const old = query(service); await waiting;
    const releasing = service.releaseScope(scope.key);
    const fresh = query(service);
    await writeSummaryFileAtomic(item.file, "松风旅行安排使用最新地点。", 800, root, undefined, [item.source]);
    release(); await releasing;
    expect(await old).toEqual({ candidates: [], coverage: "partial" });
    await fresh; await service.settle();
    expect((await query(service)).candidates[0].content).toContain("最新地点");
    expect(writes.every(text => text.includes("最新地点"))).toBe(true);
  });

  it("finishes settle when its partially scanned scope is released during a batch", async () => {
    await record();
    await Promise.all(Array.from({ length: 160 }, (_, index) => fs.writeFile(path.join(scope.rootPath, `ignored-${index}.tmp`), "synthetic")));
    const db = getConversationDatabase(root);
    let release!: () => void, reached!: () => void, writes = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const service = make({ database: { call: async <T>(name: string, ...args: unknown[]) => {
      if (name === "summaryIndex.upsertBatch" && ++writes === 2) { reached(); await gate; }
      return db.call<T>(name, ...args);
    } } });
    await service.start([scope]);
    const settling = service.settle();
    await waiting;
    const releasing = service.releaseScope(scope.key);
    release();
    await Promise.all([settling, releasing]);
    expect(writes).toBe(2);
  });

  it("rebuilds only derived rows after an index reset and preserves transcript entries", async () => {
    const item = await record();
    const service = make(); await service.start([scope]); await service.settle();
    withConversationDatabase(root, db => db.exec("DROP TABLE summary_index_fts"));
    expect((await query(service)).coverage).not.toBe("complete");
    await service.settle();
    expect((await query(service)).candidates).toHaveLength(1);
    expect(withConversationDatabase(root, db => db.prepare("SELECT count(*) AS n FROM transcript_entries WHERE conversation_id=?").get(item.id)?.n)).toBe(2);
  });

  it("recovers a stale scan epoch once when FTS is rebuilt during bounded backfill", async () => {
    await record();
    await Promise.all(Array.from({ length: 80 }, (_, index) => fs.writeFile(path.join(scope.rootPath, `ignored-${index}.tmp`), "synthetic")));
    const errors = vi.fn();
    const service = make({ onError: errors });
    expect((await query(service)).coverage).toBe("partial");
    withConversationDatabase(root, db => db.exec("DROP TABLE summary_index_fts"));
    expect((await query(service)).coverage).toBe("partial");
    await service.settle();
    expect((await query(service)).candidates).toHaveLength(1);
    expect((await query(service)).coverage).toBe("complete");
    expect(errors.mock.calls.filter(([error]) => error.message === "SUMMARY_INDEX_STALE_EPOCH")).toHaveLength(1);
  });

  it("drops an in-flight search result after its workspace scope is released", async () => {
    await record();
    const db = getConversationDatabase(root);
    let release!: () => void, reached!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { reached = resolve; });
    const service = make({ database: { call: async <T>(name: string, ...args: unknown[]) => {
      const result = await db.call<T>(name, ...args);
      if (name === "summaryIndex.search") { reached(); await gate; }
      return result;
    } } });
    await service.start([scope]); await service.settle();
    const running = query(service); await waiting;
    await service.releaseScope(scope.key); release();
    expect(await running).toEqual({ candidates: [], coverage: "partial" });
  });

  it("restricts workspaces to the explicit current summary paths and never indexes other folders", async () => {
    const item = await record();
    const workspace = path.join(root, "project");
    const workScope: SummaryIndexScope = { key: workspace, kind: "workspace", allowedRoot: workspace, rootPath: path.join(workspace, ".cyrene", "memory") };
    const file = path.join(workScope.rootPath, "workspace.md");
    await writeSummaryFileAtomic(file, "松风旅行安排项目资料。", 1200, workspace, undefined, [item.source]);
    const service = make(); await service.start([workScope]); await service.settle();
    expect((await service.query({ scope: workScope, summaryPaths: [file], plan: plan() })).candidates).toHaveLength(1);
    expect((await service.query({ scope: workScope, summaryPaths: [item.file], plan: plan() })).candidates).toEqual([]);
    await expect(service.query({ scope: { ...workScope, key: "outside", rootPath: root }, plan: plan() })).rejects.toThrow("SUMMARY_INDEX_INVALID_SCOPE");
  });

  it("rejects linked directories without reading their targets", async () => {
    const outside = path.join(root, "outside"); await fs.mkdir(outside);
    await fs.mkdir(path.dirname(scope.rootPath), { recursive: true });
    await fs.symlink(outside, scope.rootPath, process.platform === "win32" ? "junction" : "dir");
    const open = vi.spyOn(fs, "open");
    const service = make();
    expect((await query(service)).coverage).toBe("degraded");
    expect(open).not.toHaveBeenCalled();
  });

  it("replaces a disposed singleton and does not let observer errors fail committed writes", async () => {
    const first = getSummaryRetrievalIndex(root); services.push(first);
    await first.dispose();
    const second = getSummaryRetrievalIndex(root); services.push(second);
    expect(second).not.toBe(first);
    const stop1 = subscribeSummaryIndexEvents(() => { throw new Error("synthetic synchronous observer"); });
    const stop2 = subscribeSummaryIndexEvents(async () => { throw new Error("synthetic rejected observer"); });
    try {
      const item = await record();
      expect((await readSummaryFile(item.file, 800, root)).content).toContain("湖边旅馆");
      await expect(deleteSummaryFile(item.file, root)).resolves.toBeUndefined();
    } finally { stop1(); stop2(); }
  });
});
