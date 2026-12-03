/** Synthetic, source-backed end-to-end retrieval measurements. No model is used. */
import fs from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { ConversationDatabase } from "../../src/main/storage/conversation-database";
import { getConversationDatabase, closeConversationDatabases } from "../../src/main/storage/conversation-database-client";
import { getSummaryRetrievalIndex } from "../../src/main/memory/summary-retrieval-index";
import { summaryIndexScope } from "../../src/main/memory/summary-index-query";
import { resolveSummaryMemoryPaths } from "../../src/main/memory/summary-memory-paths";
import { writeSummaryFileAtomic } from "../../src/main/memory/summary-memory-store";
import { archiveSummaryChapter } from "../../src/main/memory/summary-memory-chapters";
import { loadSummaryMemoryContext } from "../../src/main/memory/summary-memory-context";
import { buildMemoryCompatibilityContext } from "../../src/main/memory/memory-compatibility-context";
import { buildRecallQueryPlan } from "../../src/main/memory/recall-query-plan";
import { setMemoryMode } from "../../src/main/memory/memory-mode";
import type { ChatSessionRecord } from "../../src/shared/chat-types";
import type { SummaryMemoryTurnSource } from "../../src/main/memory/summary-memory-sources";

type Counter = Record<string, number>;
interface Category { calls: Counter; paths: Set<string>; openedPaths: Set<string>; readPaths: Set<string>; bytesRead: number }
const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

/** Pass-through instrumentation: real methods/handles always supply the data.
 * SQLite's native filesystem calls are deliberately not described as JS file I/O. */
export function installFileCounters(root: string) {
  const absolute = path.resolve(root);
  let categories: Record<string, Category> = {};
  let segment: string | undefined;
  let activeHandles = 0, maximumHandles = 0;
  const restores: Array<() => void> = [];
  function track(value: unknown, operation: string): Category[] | undefined {
    if (typeof value !== "string" && !(value instanceof URL)) return;
    const file = value instanceof URL ? value.pathname : value;
    if (!inside(absolute, path.resolve(file))) return;
    const relative = path.relative(absolute, file).split(path.sep).join("/");
    const kind = relative.endsWith(".index.json") ? "chapterHint"
      : relative.endsWith(".md") ? relative.includes("/.chapters/") ? "chapter" : "summary" : "other";
    return [kind, ...(segment ? [`${segment}/${kind}`] : [])].map(key => {
      const category = categories[key] ??= { calls: {}, paths: new Set(), openedPaths: new Set(), readPaths: new Set(), bytesRead: 0 };
      category.calls[operation] = (category.calls[operation] ?? 0) + 1;
      category.paths.add(relative);
      if (operation === "openSuccess") category.openedPaths.add(relative);
      if (["handleRead", "readFile", "handleReadFile"].includes(operation)) category.readPaths.add(relative);
      return category;
    });
  }
  function wrap(name: string, replacement: (original: (...args: any[]) => any) => (...args: any[]) => any) {
    const original = (fs as any)[name];
    (fs as any)[name] = replacement(original.bind(fs));
    restores.push(() => { (fs as any)[name] = original; });
  }
  for (const name of ["lstat", "stat", "readdir", "readFile"]) wrap(name, original => async (...args) => {
    const category = track(args[0], name);
    const result = await original(...args);
    if (name === "readFile") for (const item of category ?? []) item.bytesRead += Buffer.isBuffer(result) ? result.length : Buffer.byteLength(result);
    return result;
  });
  wrap("open", original => async (...args) => {
    const tracked = track(args[0], "open");
    const handle = await original(...args);
    if (!tracked) return handle;
    track(args[0], "openSuccess");
    activeHandles++; maximumHandles = Math.max(maximumHandles, activeHandles);
    const originalRead = handle.read.bind(handle), originalReadFile = handle.readFile.bind(handle), originalClose = handle.close.bind(handle);
    handle.read = async (...readArgs: any[]) => {
      const category = track(args[0], "handleRead");
      const result = await originalRead(...readArgs);
      for (const item of category ?? []) item.bytesRead += result.bytesRead;
      return result;
    };
    handle.readFile = async (...readArgs: any[]) => {
      const category = track(args[0], "handleReadFile");
      const result = await originalReadFile(...readArgs);
      for (const item of category ?? []) item.bytesRead += Buffer.isBuffer(result) ? result.length : Buffer.byteLength(result);
      return result;
    };
    let closed = false;
    handle.close = async () => {
      try { return await originalClose(); }
      finally { if (!closed) { closed = true; activeHandles--; } }
    };
    return handle;
  });
  wrap("opendir", original => async (...args) => {
    const tracked = track(args[0], "opendir");
    const handle = await original(...args);
    if (tracked) {
      const originalRead = handle.read.bind(handle);
      handle.read = async (...readArgs: any[]) => { track(args[0], "directoryRead"); return originalRead(...readArgs); };
    }
    return handle;
  });
  return {
    reset() {
      if (activeHandles) throw new Error("SUMMARY_SCALE_COUNTER_RESET_WITH_OPEN_FILES");
      categories = {}; maximumHandles = 0; segment = undefined;
    },
    segment(name?: string) { segment = name; },
    snapshot() {
      return { maximumOpenHandles: maximumHandles, activeHandles, categories: Object.fromEntries(
        Object.entries(categories).map(([key, value]) => [key, { calls: { ...value.calls }, bytesRead: value.bytesRead,
          uniquePaths: value.paths.size, uniqueOpenedPaths: value.openedPaths.size, uniqueReadPaths: value.readPaths.size,
          openedPaths: [...value.openedPaths].sort().slice(0, 64), paths: [...value.paths].sort().slice(0, 64), pathsTruncated: value.paths.size > 64 }]),
      ) };
    },
    restore() { for (const restore of restores.reverse()) restore(); },
  };
}

export function distribution(values: number[]) {
  if (!values.length || values.some(value => !Number.isFinite(value) || value < 0)) throw new Error("SUMMARY_SCALE_INVALID_SAMPLES");
  const sorted = [...values].sort((a, b) => a - b);
  return { count: sorted.length, min: sorted[0], p50: sorted[Math.ceil(sorted.length * .5) - 1],
    p95: sorted[Math.ceil(sorted.length * .95) - 1], max: sorted.at(-1)!, mean: values.reduce((a, b) => a + b, 0) / values.length };
}

const SUMMARY_FACT = "琉璃旅馆约定入住蓝桥客栈";
const CHAPTER_FACT = "纸鸢计划约好在银叶码头集合";
const SOURCE_TIME = Date.UTC(2025, 0, 1);
const idAt = (index: number) => `summary-scale-${String(index).padStart(5, "0")}`;
function recordAt(index: number): ChatSessionRecord {
  return { id: idAt(index), title: `合成日常记录 ${index}`, identityId: null, mode: "chat", schemaVersion: 2,
    messageCount: 4, createdAt: SOURCE_TIME + index * 10_000, updatedAt: SOURCE_TIME + index * 10_000 + 4 };
}
function sourceAt(index: number, kind: string): SummaryMemoryTurnSource {
  return { conversationId: idAt(index), userTurnId: `turn-${kind}`, userEntryId: `user:v1:turn-${kind}:r1`, assistantEntryId: `answer-${kind}` };
}
function fixtureText(index: number, kind: "summary" | "chapter") {
  const fact = index === 0 && kind === "summary" ? `${SUMMARY_FACT}。`
    : index === 1 && kind === "chapter" ? `${CHAPTER_FACT}。` : `普通日常记录编号 ${index}，讨论做饭与散步。`;
  return fact + "这些是合成验收数据。饭后在附近散步，看完一本书，记录生活中的细节。".repeat(kind === "summary" ? 14 : 23);
}
function summaryPath(root: string, index: number) {
  return resolveSummaryMemoryPaths({ conversationId: idAt(index), userDataRoot: root, session: recordAt(index) }).sessionPath;
}
async function seed(root: string, size: number) {
  const started = performance.now();
  const database = new ConversationDatabase(root);
  try {
    for (let start = 0; start < size; start += 128) database.transaction(() => {
      for (let index = start; index < Math.min(start + 128, size); index++) {
        database.saveRecord(recordAt(index));
        for (const kind of ["summary", "chapter"] as const) {
          const source = sourceAt(index, kind), at = SOURCE_TIME + index * 10_000 + (kind === "summary" ? 1 : 3);
          database.append(source.conversationId, { id: source.userEntryId, kind: "user", turnId: source.userTurnId,
            revision: 1, at, payload: { text: fixtureText(index, kind) } });
          database.append(source.conversationId, { id: source.assistantEntryId, kind: "assistant", turnId: `reply-${kind}`,
            at: at + 1, payload: { role: "assistant", content: "收到，记下这条合成记录。" } });
        }
        database.db.prepare("UPDATE conversations SET transcript_imported=1 WHERE id=?").run(idAt(index));
      }
    });
  } finally { database.close(); }
  const databaseMs = performance.now() - started;
  // Production atomic writers and archive format, bounded parallel filesystem work.
  await fs.mkdir(path.join(root, "summary-memory", "sessions", ".chapters"), { recursive: true });
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (;;) {
      const index = next++;
      if (index >= size) return;
      const file = summaryPath(root, index);
      await writeSummaryFileAtomic(file, fixtureText(index, "summary"), 800, root, undefined, [sourceAt(index, "summary")]);
      await archiveSummaryChapter({ summaryPath: file, allowedRoot: root, shouldCommit: () => true,
        file: { content: fixtureText(index, "chapter"), truncated: false, sources: [sourceAt(index, "chapter")] } });
    }
  }));
  return { fixtureMs: performance.now() - started, databaseMs, conversations: size, ctaEntries: size * 4,
    summaries: size, chapters: size, chapterHints: size, currentConversationId: idAt(size - 1),
    oldestSummaryConversationId: idAt(0), chapterOnlyConversationId: idAt(1) };
}

const cases = [
  { name: "old-summary", query: "琉璃旅馆约定入住哪里？", required: [SUMMARY_FACT], forbidden: [] },
  { name: "old-chapter", query: "纸鸢计划约好在哪集合？", required: [CHAPTER_FACT], forbidden: [] },
  { name: "no-match", query: "火星琥珀陨石坐标", required: [], forbidden: [SUMMARY_FACT, CHAPTER_FACT], requireEmpty: true },
  { name: "multiple-topics", query: "琉璃旅馆约定入住哪里？另外，纸鸢计划约好在哪集合？", required: [SUMMARY_FACT, CHAPTER_FACT], forbidden: [] },
  { name: "broad-topic", query: "日常记录的编号是什么？", required: ["普通日常记录编号"], forbidden: [SUMMARY_FACT, CHAPTER_FACT] },
];

async function recall(root: string, size: number, query: string, conversationId = idAt(size - 1), counters?: ReturnType<typeof installFileCounters>) {
  const recallPlan = buildRecallQueryPlan({ query, timeZone: "Asia/Shanghai" });
  const database = getConversationDatabase(root);
  counters?.segment("loadSummaryMemoryContext");
  const context = await loadSummaryMemoryContext({ conversationId, userDataRoot: root, recallPlan, timeZone: "Asia/Shanghai",
    getSessionRecord: id => database.call<ChatSessionRecord | null>("chats.getSessionRecord", id) });
  counters?.segment("buildMemoryCompatibilityContext");
  const compatible = await buildMemoryCompatibilityContext({ mode: "summary", conversationId, query, recallPlan,
    timeZone: "Asia/Shanghai", alreadySuppliedSummaryTexts: context.recalledSummaryTexts });
  counters?.segment();
  return [context.runtimeContext, compatible].filter(Boolean).join("\n");
}
function checkOutput(output: string, required: string[], forbidden: string[]) {
  return { ok: required.every(text => output.includes(text)) && forbidden.every(text => !output.includes(text)),
    required: required.map(text => ({ text, found: output.includes(text) })), forbidden: forbidden.map(text => ({ text, found: output.includes(text) })),
    outputCharacters: output.length, outputSha256: createHash("sha256").update(output).digest("hex"),
    ...(!required.every(text => output.includes(text)) || forbidden.some(text => output.includes(text)) ? { syntheticOutput: output.slice(0, 4000) } : {}) };
}

async function timed<T>(counters: ReturnType<typeof installFileCounters>, action: () => Promise<T>) {
  counters.reset();
  const started = performance.now();
  const result = await action();
  return { elapsedMs: performance.now() - started, io: counters.snapshot(), result };
}
function requireValid(result: { ok: boolean }, name: string) {
  if (!result.ok) throw Object.assign(new Error(`SUMMARY_SCALE_ASSERTION:${name}`), { evidence: result });
}

async function cold(root: string, size: number, counters: ReturnType<typeof installFileCounters>) {
  const index = getSummaryRetrievalIndex(root), scope = summaryIndexScope(root);
  const backfill = await timed(counters, async () => { await index.start([scope]); await index.settle();
    return getConversationDatabase(root).call<{ coverage: string }>("summaryIndex.state", { scope }); });
  requireValid({ ok: backfill.result.coverage === "complete" }, "backfill-complete");
  const first = await timed(counters, () => recall(root, size, cases[0].query, undefined, counters));
  const verification = checkOutput(first.result, cases[0].required, []);
  if (!verification.ok) throw Object.assign(new Error("SUMMARY_SCALE_ASSERTION:cold-old-summary"), { evidence: { verification, backfill,
    query: await index.query({ scope, plan: buildRecallQueryPlan({ query: cases[0].query, timeZone: "Asia/Shanghai" }) }) } });
  return { backfill, firstQuery: { ...first, result: verification } };
}

async function warm(root: string, size: number, count: number, counters: ReturnType<typeof installFileCounters>) {
  const index = getSummaryRetrievalIndex(root), scope = summaryIndexScope(root);
  // The first real recall initializes the persisted index naturally; no preparatory query.
  const restart = await timed(counters, () => recall(root, size, cases[1].query, undefined, counters));
  const verification = checkOutput(restart.result, cases[1].required, []);
  requireValid(verification, "restart-old-chapter");
  await index.settle();
  const samples = [];
  for (let number = 0; number < count; number++) {
    const test = cases[number % cases.length];
    const sample = await timed(counters, () => recall(root, size, test.query, undefined, counters));
    const result = checkOutput(sample.result, test.required, test.forbidden);
    if (test.requireEmpty && sample.result.trim()) {
      throw Object.assign(new Error("SUMMARY_SCALE_ASSERTION:strict-no-match"), { evidence: { ...result, syntheticOutput: sample.result } });
    }
    requireValid(result, `hot-${number}-${test.name}`);
    const traversals = Object.entries(sample.io.categories).filter(([key]) => !key.includes("/"))
      .reduce((total, [, category]) => total + (category.calls.readdir ?? 0) + (category.calls.opendir ?? 0) + (category.calls.directoryRead ?? 0), 0);
    const opens = (segment: string, kind: string) => sample.io.categories[`${segment}/${kind}`]?.calls.open ?? 0;
    requireValid({ ok: traversals === 0 }, `hot-${number}-no-directory-traversal`);
    // These four fixed bounds follow the production call chain in summary mode.
    requireValid({ ok: opens("loadSummaryMemoryContext", "summary") <= 1 && opens("loadSummaryMemoryContext", "chapter") <= 16
      && opens("buildMemoryCompatibilityContext", "summary") <= 5 && opens("buildMemoryCompatibilityContext", "chapter") <= 16 },
    `hot-${number}-bounded-candidate-files`);
    samples.push({ number, name: test.name, query: test.query, elapsedMs: sample.elapsedMs, io: sample.io, result });
  }
  return { restartFirstQuery: { ...restart, result: verification },
    coverage: await getConversationDatabase(root).call("summaryIndex.state", { scope }), samples,
    milliseconds: distribution(samples.map(item => item.elapsedMs)),
    byCase: Object.fromEntries(cases.map(test => [test.name, distribution(samples.filter(item => item.name === test.name).map(item => item.elapsedMs))])) };
}

async function corruption(root: string, size: number, counters: ReturnType<typeof installFileCounters>) {
  const fingerprints = (database: ConversationDatabase) => ({
    ctaCount: database.db.prepare("SELECT count(*) AS count FROM transcript_entries").get()!.count,
    sampleSha256: createHash("sha256").update(JSON.stringify([0, 1, size - 1].map(index => database.entries(idAt(index), true)))).digest("hex"),
  });
  const files = [summaryPath(root, 0), summaryPath(root, 1)];
  const beforeFiles = await Promise.all(files.map(file => fs.readFile(file).then(value => createHash("sha256").update(value).digest("hex"))));
  const database = new ConversationDatabase(root);
  let before;
  try {
    before = fingerprints(database);
    // Only this disposable derived table is damaged; CTA and Markdown stay intact.
    database.db.exec("DROP TABLE summary_index_fts; CREATE TABLE summary_index_fts(tokens TEXT)");
  } finally { database.close(); }
  const recovery = await cold(root, size, counters);
  const chapter = checkOutput(await recall(root, size, cases[1].query), cases[1].required, []);
  requireValid(chapter, "corruption-recovery-old-chapter");
  await getSummaryRetrievalIndex(root).dispose(); await closeConversationDatabases();
  const reopened = new ConversationDatabase(root);
  let after;
  try { after = fingerprints(reopened); } finally { reopened.close(); }
  const afterFiles = await Promise.all(files.map(file => fs.readFile(file).then(value => createHash("sha256").update(value).digest("hex"))));
  requireValid({ ok: JSON.stringify(before) === JSON.stringify(after) && JSON.stringify(beforeFiles) === JSON.stringify(afterFiles) }, "corruption-preserved-authority-and-markdown");
  return { injectedFault: "replaced-only-derived-FTS-with-incompatible-table", recovery, chapter,
    authorityBefore: before, authorityAfter: after, summaryHashesBefore: beforeFiles, summaryHashesAfter: afterFiles };
}

async function scopeFixtures(root: string, size: number) {
  const fixtures = ["青石门", "铜叶门"].map((gate, offset) => {
    const workspaceRoot = path.join(root, `workspace-${offset}`), index = size + offset;
    const record: ChatSessionRecord = { ...recordAt(index), mode: "work",
      workspaceBinding: { workspaceRoot, displayName: `scope ${offset}`, boundAt: SOURCE_TIME } };
    return { record, workspaceRoot, fact: `虹桥工坊入口在${gate}`, source: sourceAt(index, "scope"),
      file: resolveSummaryMemoryPaths({ userDataRoot: root, conversationId: record.id, session: record }).sessionPath };
  });
  const database = new ConversationDatabase(root);
  try {
    database.transaction(() => {
      for (const fixture of fixtures) {
        database.saveRecord(fixture.record);
        database.append(fixture.record.id, { id: fixture.source.userEntryId, kind: "user", turnId: fixture.source.userTurnId,
          revision: 1, at: SOURCE_TIME, payload: { text: fixture.fact } });
        database.append(fixture.record.id, { id: fixture.source.assistantEntryId, kind: "assistant", turnId: "reply-scope",
          at: SOURCE_TIME + 1, payload: { role: "assistant", content: "收到。" } });
        database.db.prepare("UPDATE conversations SET transcript_imported=1 WHERE id=?").run(fixture.record.id);
      }
    });
  } finally { database.close(); }
  for (const fixture of fixtures) {
    await fs.mkdir(fixture.workspaceRoot);
    await writeSummaryFileAtomic(fixture.file, fixture.fact, 800, fixture.workspaceRoot, undefined, [fixture.source]);
  }
  return fixtures;
}

async function correctness(root: string, size: number) {
  const scoped = await scopeFixtures(root, size);
  const index = getSummaryRetrievalIndex(root), scope = summaryIndexScope(root), database = getConversationDatabase(root);
  await index.start([scope, ...scoped.map(item => summaryIndexScope(root, item.workspaceRoot))]); await index.settle();
  const results: Array<Record<string, unknown>> = [];
  async function verify(name: string, query: string, required: string[], forbidden: string[]) {
    const output = await recall(root, size, query);
    const result = checkOutput(output, required, forbidden);
    results.push({ name, ...result }); requireValid(result, name);
  }
  for (const [number, fixture] of scoped.entries()) {
    const output = await recall(root, size, "虹桥工坊的入口在哪里？", fixture.record.id);
    const result = checkOutput(output, [fixture.fact], [scoped[1 - number].fact]);
    requireValid(result, `workspace-${number}-scope-isolation`); results.push({ name: `workspace-${number}-scope-isolation`, ...result });
  }
  await verify("owner-does-not-recall-workspace-facts", "虹桥工坊的入口在哪里？", [], scoped.map(item => item.fact));
  const fresh = "星桥实验确定使用橙色量筒";
  await database.call("transcript.append", idAt(2), { id: "user:v1:turn-fresh:r1", kind: "user", turnId: "turn-fresh", revision: 1,
    at: SOURCE_TIME + size * 10_000, payload: { text: fresh } });
  await database.call("transcript.append", idAt(2), { id: "answer-fresh", kind: "assistant", turnId: "reply-fresh",
    at: SOURCE_TIME + size * 10_000 + 1, payload: { role: "assistant", content: "已收到。" } });
  await writeSummaryFileAtomic(summaryPath(root, 2), fresh, 800, root, undefined,
    [{ conversationId: idAt(2), userTurnId: "turn-fresh", userEntryId: "user:v1:turn-fresh:r1", assistantEntryId: "answer-fresh" }]);
  await index.settle();
  await verify("committed-write-is-searchable", "星桥实验用什么量筒？", [fresh], []);
  await database.call("transcript.append", idAt(2), { id: "edit-fresh", kind: "turn_rewind", turnId: "turn-fresh", revision: 2,
    at: SOURCE_TIME + size * 10_000 + 2, payload: { anchorUserTurnId: "turn-fresh", disposition: "replace_user", reason: "edit",
      replacementUser: { text: "星桥实验不再使用量筒。" } } });
  await verify("edited-source-is-hidden-before-reindex", "星桥实验用什么量筒？", [], [fresh]);
  await database.call("transcript.append", idAt(0), { id: "delete-summary", kind: "turn_tombstone",
    at: SOURCE_TIME + size * 10_000 + 3, payload: { targetUserTurnId: "turn-summary", reason: "pending_withdrawn" } });
  await verify("withdrawn-source-is-hidden-before-reindex", cases[0].query, [], [SUMMARY_FACT]);
  const chapterFolder = path.join(scope.rootPath, ".chapters", path.basename(summaryPath(root, 1), ".md"));
  const files = await fs.readdir(chapterFolder);
  const chapterFile = path.join(chapterFolder, files.find(file => file.endsWith(".md"))!);
  await fs.unlink(chapterFile);
  await verify("missing-candidate-file-is-hidden", cases[1].query, [], [CHAPTER_FACT]);
  await writeSummaryFileAtomic(chapterFile, fixtureText(1, "chapter"), 1200, root, undefined, [sourceAt(1, "chapter")]);
  await index.settle();
  await verify("restored-chapter-is-searchable", cases[1].query, [CHAPTER_FACT], []);
  // A real directory junction/symlink is substituted beneath a trusted root.
  const displaced = `${chapterFolder}-original`;
  await fs.rename(chapterFolder, displaced);
  await fs.writeFile(path.join(displaced, path.basename(chapterFile)), "not trusted content");
  try {
    await fs.symlink(displaced, chapterFolder, process.platform === "win32" ? "junction" : "dir");
    try { await verify("symlink-parent-is-rejected", cases[1].query, [], [CHAPTER_FACT, "not trusted content"]); }
    finally { await fs.unlink(chapterFolder); }
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    results.push({ name: "symlink-parent-is-rejected", status: "unsupported", code: (error as NodeJS.ErrnoException).code });
  } finally { await fs.rename(displaced, chapterFolder); }
  return { cases: results };
}

async function revokedRestart(root: string, size: number, counters: ReturnType<typeof installFileCounters>) {
  const results = [];
  for (const test of [
    { name: "withdrawn-source-after-process-restart", query: cases[0].query, forbidden: [SUMMARY_FACT] },
    { name: "edited-source-after-process-restart", query: "星桥实验用什么量筒？", forbidden: ["星桥实验确定使用橙色量筒"] },
  ]) {
    const sample = await timed(counters, () => recall(root, size, test.query, undefined, counters));
    const result = checkOutput(sample.result, [], test.forbidden);
    requireValid(result, test.name);
    results.push({ name: test.name, elapsedMs: sample.elapsedMs, io: sample.io, result });
  }
  return { cases: results };
}

export async function runStage(input: { stage: "seed" | "cold" | "warm" | "corruption" | "correctness" | "revoked-restart"; root: string; size: number; hot: number }) {
  if (!Number.isInteger(input.size) || input.size < 4 || input.size > 10000 || input.hot < 20) throw new Error("SUMMARY_SCALE_INVALID_SIZE");
  // Even accidental provider calls cannot leave this synthetic process.
  globalThis.fetch = async () => { throw new Error("SUMMARY_SCALE_NETWORK_DISABLED"); };
  setMemoryMode("summary");
  const counters = installFileCounters(input.root);
  try {
    if (input.stage === "seed") return await seed(input.root, input.size);
    if (input.stage === "cold") return await cold(input.root, input.size, counters);
    if (input.stage === "warm") return await warm(input.root, input.size, input.hot, counters);
    if (input.stage === "corruption") return await corruption(input.root, input.size, counters);
    if (input.stage === "correctness") return await correctness(input.root, input.size);
    if (input.stage === "revoked-restart") return await revokedRestart(input.root, input.size, counters);
    throw new Error("SUMMARY_SCALE_INVALID_STAGE");
  } finally {
    await getSummaryRetrievalIndex(input.root).dispose();
    await closeConversationDatabases();
    counters.restore();
  }
}
