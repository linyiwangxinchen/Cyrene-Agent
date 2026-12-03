import path from "node:path";
import type { SQLInputValue } from "node:sqlite";
import type { ConversationDatabase } from "./conversation-database";
import { tokenizeRecallText, type RecallQueryPlan } from "../memory/recall-query-plan";
import { createRecallScorer, selectRecallByTopic } from "../memory/recall-presentation";
import { ensureConversationSummaryIndex, rememberSummaryIndexEpoch } from "./conversation-summary-index-schema";
import type { SummaryIndexCandidate, SummaryIndexCommands, SummaryIndexDocument, SummaryIndexMetadata, SummaryIndexScope,
  SummaryIndexSearchInput, SummaryIndexSearchResult, SummaryIndexState } from "./conversation-summary-index-types";

const FTS = "summary_index_fts";
const MAX_BATCH = 64;
const MAX_CANDIDATES = 128;
const HASH = /^[a-f0-9]{64}$/u;
type Row = Record<string, unknown>;
const fail = (code: string): never => { throw new Error(`SUMMARY_INDEX_${code}`); };
const inside = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
function absolute(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 32768 || value.includes("\0") || !path.isAbsolute(value)) fail("INVALID_PATH");
  return path.resolve(value as string);
}
function checkedScope(value: SummaryIndexScope): SummaryIndexScope {
  if (!value || typeof value.key !== "string" || !value.key || value.key.length > 512 || !["owner-chat", "workspace"].includes(value.kind)) fail("INVALID_SCOPE");
  const rootPath = absolute(value.rootPath), allowedRoot = absolute(value.allowedRoot);
  if (!inside(allowedRoot, rootPath)) fail("INVALID_SCOPE");
  return { key: value.key, kind: value.kind, rootPath, allowedRoot };
}
function state(database: ConversationDatabase, scope: SummaryIndexScope): SummaryIndexState {
  const row = database.db.prepare("SELECT * FROM summary_index_scopes WHERE scope_key=?").get(scope.key)!;
  rememberSummaryIndexEpoch(database, Number(row.epoch));
  return { epoch: Number(row.epoch), cursor: row.cursor as string | null, scanning: row.scanning === 1,
    coverage: row.coverage as SummaryIndexState["coverage"], lastCompletedAt: row.completed_at as number | null };
}
function register(database: ConversationDatabase, scope: SummaryIndexScope, seed: number): void {
  database.db.prepare("INSERT OR IGNORE INTO summary_index_scopes(scope_key,root_path,allowed_root,kind,epoch) VALUES(?,?,?,?,?)")
    .run(scope.key, scope.rootPath, scope.allowedRoot, scope.kind, seed);
  const row = database.db.prepare("SELECT root_path,allowed_root,kind FROM summary_index_scopes WHERE scope_key=?").get(scope.key)!;
  if (row.root_path !== scope.rootPath || row.allowed_root !== scope.allowedRoot || row.kind !== scope.kind) fail("SCOPE_CHANGED");
}
function resetFts(database: ConversationDatabase): void {
  database.transaction(() => {
    database.db.exec(`DROP TABLE IF EXISTS ${FTS};
      DELETE FROM summary_index_documents;
      UPDATE summary_index_scopes SET epoch=epoch+1,cursor=NULL,scanning=0,coverage='partial',completed_at=NULL;
      CREATE VIRTUAL TABLE ${FTS} USING fts5(tokens,content='',contentless_delete=1,tokenize='unicode61 remove_diacritics 0');
      INSERT INTO ${FTS}(${FTS},rank) VALUES('secure-delete',1);`);
  });
  rememberSummaryIndexEpoch(database, Number(database.db.prepare("SELECT MAX(epoch) value FROM summary_index_scopes").get()?.value ?? 0));
}
/** Index failure never rewrites CTA or summary Markdown. A new scan rebuilds only derivatives. */
function ensureFts(database: ConversationDatabase): boolean {
  const row = database.db.prepare("SELECT sql FROM sqlite_master WHERE name=? AND type='table'").get(FTS);
  if (row && /\bUSING\s+fts5\s*\(\s*tokens\s*,/iu.test(String(row.sql))) return true;
  try { resetFts(database); return true; } catch { return false; }
}
function paths(input: unknown, scope: SummaryIndexScope, max = MAX_BATCH): string[] {
  if (!Array.isArray(input) || input.length > max) fail("INVALID_BATCH");
  return [...new Set((input as unknown[]).map(value => {
    const file = absolute(value);
    if (!inside(scope.rootPath, file) || file === scope.rootPath) fail("PATH_OUTSIDE_SCOPE");
    return file;
  }))];
}
function document(input: SummaryIndexDocument, scope: SummaryIndexScope): SummaryIndexDocument {
  if (!input || !["summary", "chapter"].includes(input.kind) || typeof input.content !== "string" || input.content.length > 10000
    || !HASH.test(input.contentHash) || !Number.isFinite(input.mtimeMs) || !Number.isSafeInteger(input.size) || input.size < 0
    || (input.ctimeMs !== undefined && !Number.isFinite(input.ctimeMs))
    || (input.conversationId !== undefined && (typeof input.conversationId !== "string" || !input.conversationId || input.conversationId.length > 256))) fail("INVALID_DOCUMENT");
  const filePath = paths([input.filePath], scope)[0], summaryPath = paths([input.summaryPath], scope)[0];
  if (input.kind === "summary" ? filePath !== summaryPath || !filePath.endsWith(".md")
    : !input.chapterId || !HASH.test(input.chapterId) || filePath !== path.join(path.dirname(summaryPath), ".chapters", path.basename(summaryPath, ".md"), `${input.chapterId}.md`)) fail("INVALID_DOCUMENT_PATH");
  if (scope.kind === "owner-chat" && !input.conversationId) fail("MISSING_CONVERSATION");
  if (path.relative(scope.rootPath, filePath).split(path.sep).some(part => part === ".legacy-backups")) fail("INVALID_DOCUMENT_PATH");
  return { ...input, filePath, summaryPath };
}
function removeRows(database: ConversationDatabase, where: string, args: SQLInputValue[]): void {
  database.db.prepare(`DELETE FROM ${FTS} WHERE rowid IN (SELECT doc_id FROM summary_index_documents WHERE ${where})`).run(...args);
  database.db.prepare(`DELETE FROM summary_index_documents WHERE ${where}`).run(...args);
}
function requireEpoch(current: SummaryIndexState, epoch: unknown): number {
  if (!Number.isSafeInteger(epoch) || epoch !== current.epoch || !current.scanning) fail("STALE_EPOCH");
  return epoch as number;
}
function decode(row: Row): SummaryIndexCandidate {
  return { filePath: String(row.file_path), summaryPath: String(row.summary_path), kind: row.kind as SummaryIndexDocument["kind"],
    ...(row.chapter_id ? { chapterId: String(row.chapter_id) } : {}), ...(row.conversation_id ? { conversationId: String(row.conversation_id) } : {}),
    content: String(row.content), contentHash: String(row.content_hash), mtimeMs: Number(row.mtime_ms), size: Number(row.size),
    ...(row.ctime_ms !== null ? { ctimeMs: Number(row.ctime_ms) } : {}), ...(row.title ? { title: String(row.title) } : {}),
    updatedAt: Number(row.updated_at ?? row.mtime_ms), score: 0, topics: [] };
}
function search(database: ConversationDatabase, input: SummaryIndexSearchInput, scope: SummaryIndexScope): SummaryIndexSearchResult {
  const current = state(database, scope);
  if (!input.plan || !Array.isArray(input.plan.clauses)) fail("INVALID_QUERY");
  const plans = input.plan.scoped ?? [input.plan];
  if (plans.length > 16 || plans.some(plan => !Array.isArray(plan.clauses) || plan.clauses.length > 32)) fail("INVALID_QUERY");
  if (input.plan.kind === "recent" || input.plan.ambiguousTime && !input.plan.scoped) return { candidates: [], coverage: current.coverage };
  const summaryPaths = input.summaryPaths === undefined ? undefined : paths(input.summaryPaths, scope, 2);
  if (scope.kind === "workspace" && !summaryPaths?.length) fail("WORKSPACE_PATHS_REQUIRED");
  if (summaryPaths && !summaryPaths.length) return { candidates: [], coverage: current.coverage };
  if (input.kinds && (!Array.isArray(input.kinds) || input.kinds.some(kind => !["summary", "chapter"].includes(kind)))) fail("INVALID_QUERY");
  const conditions = ["d.scope_key= ?", "(c.deleted IS NULL OR c.deleted=0)"];
  const parameters: SQLInputValue[] = [scope.key];
  if (summaryPaths) { conditions.push("d.summary_path IN (SELECT value FROM json_each(?))"); parameters.push(JSON.stringify(summaryPaths)); }
  if (input.kinds) { conditions.push("d.kind IN (SELECT value FROM json_each(?))"); parameters.push(JSON.stringify(input.kinds)); }
  if (input.excludeConversationId) { conditions.push("(d.conversation_id IS NULL OR d.conversation_id<>?)"); parameters.push(input.excludeConversationId); }
  if (scope.kind === "owner-chat") {
    conditions.push("c.deleted=0 AND c.record_json IS NOT NULL AND c.id NOT LIKE 'channel:%'",
      "NOT EXISTS(SELECT 1 FROM transcript_entries t WHERE t.conversation_id=c.id AND ((t.kind='user' AND (t.entry_id LIKE 'channel:%' OR t.turn_id LIKE 'channel:%')) OR t.kind='delivery_receipt' OR (t.kind='presentation_patch' AND json_extract(t.entry_json,'$.payload.patch.channelSource') IS NOT NULL)))");
    if (!summaryPaths) conditions.push("json_extract(c.record_json,'$.mode')='chat' AND json_extract(c.record_json,'$.purpose') IS NULL");
  }
  const where = conditions.join(" AND ");
  const select = "d.*,json_extract(c.record_json,'$.title') AS title,json_extract(c.record_json,'$.updatedAt') AS updated_at";
  const join = "LEFT JOIN conversations c ON c.id=d.conversation_id";
  const topics = plans.flatMap(plan => plan.clauses.map(clause => tokenizeRecallText(clause, "query")).filter(tokens => tokens.length));
  if (topics.length > 32 || topics.some(tokens => tokens.length > 256)) fail("INVALID_QUERY");
  const perTopic = Math.max(1, Math.floor(MAX_CANDIDATES / Math.max(1, topics.length)));
  const rows = new Map<number, Row>();
  let bounded = false;
  try {
    for (const tokens of topics) {
      // OR preserves the existing scorer's weak matches. Phrase/topic coverage
      // and authoritative dates are checked after this bounded discovery stage.
      const expression = tokens.map(token => `"${token.replace(/"/gu, '""')}"`).join(" OR ");
      const matches = database.db.prepare(`SELECT ${select} FROM ${FTS} JOIN summary_index_documents d ON d.doc_id=${FTS}.rowid ${join}
        WHERE ${FTS} MATCH ? AND ${where} ORDER BY bm25(${FTS}),d.doc_id LIMIT ?`).all(expression, ...parameters, perTopic + 1);
      bounded ||= matches.length > perTopic;
      for (const row of matches.slice(0, perTopic)) rows.set(Number(row.doc_id), row);
    }
    if (!topics.length && plans.some(plan => plan.from !== undefined)) {
      const matches = database.db.prepare(`SELECT ${select} FROM summary_index_documents d ${join} WHERE ${where}
        ORDER BY d.mtime_ms DESC,d.doc_id LIMIT ?`).all(...parameters, MAX_CANDIDATES + 1);
      bounded ||= matches.length > MAX_CANDIDATES;
      for (const row of matches.slice(0, MAX_CANDIDATES)) rows.set(Number(row.doc_id), row);
    }
  } catch {
    try { resetFts(database); } catch { /* FTS unavailable: keep CTA intact and report degraded coverage. */ }
    return { candidates: [], coverage: "degraded" };
  }
  const scorers = plans.map(createRecallScorer);
  const ranked = [...rows.values()].map(row => {
    const item = decode(row);
    const matches = scorers.map(score => score(item.content));
    return { ...item, score: Math.max(0, ...matches.map(match => match.score)),
      topics: [...new Set(matches.flatMap((match, index) => match.topics.map(topic => index * 100 + topic)))] };
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || a.filePath.localeCompare(b.filePath));
  const limit = input.limit === undefined ? MAX_CANDIDATES : input.limit;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CANDIDATES) fail("INVALID_LIMIT");
  return { candidates: selectRecallByTopic(ranked, limit), coverage: bounded || ranked.length > limit ? "partial" : current.coverage };
}

/** Every mutation is a small synchronous worker transaction; filesystem scans run outside this worker. */
export function runSummaryIndexCommand(database: ConversationDatabase, method: string, input: any): unknown {
  const action = method.slice("summaryIndex.".length) as keyof SummaryIndexCommands;
  if (!["state", "beginScan", "upsertBatch", "lookupBatch", "finishScan", "remove", "search", "invalidate"].includes(action)) fail("UNKNOWN_COMMAND");
  const scope = checkedScope(input?.scope);
  register(database, scope, ensureConversationSummaryIndex(database));
  const ready = ensureFts(database);
  if (!ready) {
    if (action === "search") return { candidates: [], coverage: "degraded" };
    if (action === "state") return { ...state(database, scope), coverage: "degraded" };
    fail("UNAVAILABLE");
  }
  if (action === "search") return search(database, input, scope);
  if (action === "state") return state(database, scope);
  if (action === "lookupBatch") {
    const files = paths(input.filePaths, scope);
    return database.db.prepare("SELECT file_path,content_hash,mtime_ms,ctime_ms,size FROM summary_index_documents WHERE scope_key=? AND file_path IN (SELECT value FROM json_each(?))")
      .all(scope.key, JSON.stringify(files)).map(row => ({ filePath: row.file_path, contentHash: row.content_hash, mtimeMs: row.mtime_ms, size: row.size,
        ...(row.ctime_ms !== null ? { ctimeMs: row.ctime_ms } : {}) })) as SummaryIndexMetadata[];
  }
  return database.transaction(() => {
    const current = state(database, scope);
    if (action === "beginScan") {
      if (!current.scanning || input.restart) database.db.prepare("UPDATE summary_index_scopes SET epoch=epoch+1,cursor=NULL,scanning=1,coverage='partial' WHERE scope_key=?").run(scope.key);
    } else if (action === "invalidate") {
      database.db.prepare("UPDATE summary_index_scopes SET epoch=epoch+1,cursor=NULL,scanning=0,coverage='partial' WHERE scope_key=?").run(scope.key);
    } else if (action === "finishScan") {
      const epoch = requireEpoch(current, input.epoch);
      removeRows(database, "scope_key=? AND seen_epoch<>?", [scope.key, epoch]);
      database.db.prepare("UPDATE summary_index_scopes SET cursor=NULL,scanning=0,coverage='complete',completed_at=? WHERE scope_key=?").run(Date.now(), scope.key);
    } else if (action === "remove") {
      const files = paths(input.filePaths, scope);
      removeRows(database, "scope_key=? AND file_path IN (SELECT value FROM json_each(?))", [scope.key, JSON.stringify(files)]);
    } else if (action === "upsertBatch") {
      const epoch = input.epoch === undefined ? current.epoch : requireEpoch(current, input.epoch);
      if (!Array.isArray(input.documents) || input.documents.length > MAX_BATCH) fail("INVALID_BATCH");
      const documents = input.documents.map((item: SummaryIndexDocument) => document(item, scope));
      const seen = input.seenPaths === undefined ? [] : paths(input.seenPaths, scope);
      if (documents.length + seen.length > MAX_BATCH) fail("INVALID_BATCH");
      if (input.cursor !== undefined && (input.epoch === undefined || input.cursor !== null && (typeof input.cursor !== "string" || input.cursor.length > 32768))) fail("INVALID_CURSOR");
      const insert = database.db.prepare(`INSERT INTO summary_index_documents(scope_key,file_path,summary_path,kind,chapter_id,conversation_id,content,content_hash,mtime_ms,ctime_ms,size,seen_epoch)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(scope_key,file_path) DO UPDATE SET summary_path=excluded.summary_path,kind=excluded.kind,chapter_id=excluded.chapter_id,
        conversation_id=excluded.conversation_id,content=excluded.content,content_hash=excluded.content_hash,mtime_ms=excluded.mtime_ms,ctime_ms=excluded.ctime_ms,size=excluded.size,seen_epoch=excluded.seen_epoch RETURNING doc_id`);
      const removeFts = database.db.prepare(`DELETE FROM ${FTS} WHERE rowid=?`), insertFts = database.db.prepare(`INSERT INTO ${FTS}(rowid,tokens) VALUES(?,?)`);
      for (const item of documents) {
        const row = insert.get(scope.key, item.filePath, item.summaryPath, item.kind, item.chapterId ?? null, item.conversationId ?? null,
          item.content, item.contentHash, item.mtimeMs, item.ctimeMs ?? null, item.size, epoch)!;
        removeFts.run(row.doc_id!);
        insertFts.run(row.doc_id!, tokenizeRecallText(item.content, "document").join(" "));
      }
      if (seen.length) database.db.prepare("UPDATE summary_index_documents SET seen_epoch=? WHERE scope_key=? AND file_path IN (SELECT value FROM json_each(?))").run(epoch, scope.key, JSON.stringify(seen));
      if (input.cursor !== undefined) database.db.prepare("UPDATE summary_index_scopes SET cursor=? WHERE scope_key=?").run(input.cursor, scope.key);
    }
    return state(database, scope);
  });
}

export function purgeConversationSummaryIndex(database: ConversationDatabase, conversationId: string): void {
  ensureConversationSummaryIndex(database);
  if (!ensureFts(database)) return;
  database.transaction(() => removeRows(database, "conversation_id=?", [conversationId]));
}
