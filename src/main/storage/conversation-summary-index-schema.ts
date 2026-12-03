import type { ConversationDatabase } from "./conversation-database";

const states = new WeakMap<ConversationDatabase, { schemaVersion: number; seed: number }>();
const SCOPE_COLUMNS = ["scope_key", "root_path", "allowed_root", "kind", "epoch", "cursor", "scanning", "coverage", "completed_at"];
const DOCUMENT_COLUMNS = ["doc_id", "scope_key", "file_path", "summary_path", "kind", "chapter_id", "conversation_id", "content", "content_hash", "mtime_ms", "ctime_ms", "size", "seen_epoch"];
const COLUMN_TYPES: Record<string, string[]> = {
  summary_index_scopes: ["TEXT", "TEXT", "TEXT", "TEXT", "INTEGER", "TEXT", "INTEGER", "TEXT", "INTEGER"],
  summary_index_documents: ["INTEGER", "TEXT", "TEXT", "TEXT", "TEXT", "TEXT", "TEXT", "TEXT", "TEXT", "REAL", "REAL", "INTEGER", "INTEGER"],
};

export function rememberSummaryIndexEpoch(database: ConversationDatabase, epoch: number): void {
  const state = states.get(database);
  if (state && Number.isSafeInteger(epoch)) state.seed = Math.max(state.seed, epoch);
}

function validTable(database: ConversationDatabase, table: string, names: string[]): boolean {
  const entry = database.db.prepare("SELECT type FROM sqlite_master WHERE name=?").get(table);
  if (entry?.type !== "table") return false;
  const columns = database.db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.length !== names.length || columns.some((column, index) => column.name !== names[index] || column.type !== COLUMN_TYPES[table][index])) return false;
  if (table === "summary_index_scopes") return columns[0].pk === 1 && columns[0].type === "TEXT";
  if (columns[0].pk !== 1 || columns[0].type !== "INTEGER") return false;
  // Upsert correctness requires the scoped path constraint, not merely matching column names.
  return database.db.prepare(`PRAGMA index_list(${table})`).all().some(index => index.unique === 1
    && database.db.prepare(`SELECT name FROM pragma_index_info(?) ORDER BY seqno`).all(String(index.name))
      .map(column => column.name).join(",") === "scope_key,file_path");
}

/** Check only the disposable feature schema. SQLite schema_version avoids repeating
 * PRAGMA table inspection on hot queries while still observing external damage. */
export function ensureConversationSummaryIndex(database: ConversationDatabase): number {
  const schemaVersion = Number(database.db.prepare("PRAGMA schema_version").get()!.schema_version);
  const previous = states.get(database);
  if (previous?.schemaVersion === schemaVersion) return previous.seed;
  if (validTable(database, "summary_index_scopes", SCOPE_COLUMNS) && validTable(database, "summary_index_documents", DOCUMENT_COLUMNS)) {
    const max = Number(database.db.prepare("SELECT MAX(epoch) value FROM summary_index_scopes").get()?.value ?? 0);
    const seed = Math.max(previous?.seed ?? 0, Date.now(), max);
    states.set(database, { schemaVersion, seed });
    return seed;
  }
  let lastEpoch = previous?.seed ?? 0;
  // A partially damaged schema can still retain a higher scan generation.
  for (const sql of ["SELECT MAX(epoch) value FROM summary_index_scopes", "SELECT MAX(seen_epoch) value FROM summary_index_documents"]) {
    try { const value = Number(database.db.prepare(sql).get()?.value ?? 0); if (Number.isSafeInteger(value)) lastEpoch = Math.max(lastEpoch, value); }
    catch { /* Missing/renamed columns are exactly what the derivative repair handles. */ }
  }
  const seed = Math.max(Date.now(), lastEpoch + 1);
  database.transaction(() => database.db.exec(`
    DROP TABLE IF EXISTS summary_index_fts;
    DROP TABLE IF EXISTS summary_index_documents;
    DROP TABLE IF EXISTS summary_index_scopes;
    CREATE TABLE summary_index_scopes(
      scope_key TEXT PRIMARY KEY, root_path TEXT NOT NULL, allowed_root TEXT NOT NULL, kind TEXT NOT NULL,
      epoch INTEGER NOT NULL DEFAULT 0, cursor TEXT, scanning INTEGER NOT NULL DEFAULT 0,
      coverage TEXT NOT NULL DEFAULT 'partial', completed_at INTEGER
    );
    CREATE TABLE summary_index_documents(
      doc_id INTEGER PRIMARY KEY, scope_key TEXT NOT NULL REFERENCES summary_index_scopes(scope_key) ON DELETE CASCADE,
      file_path TEXT NOT NULL, summary_path TEXT NOT NULL, kind TEXT NOT NULL, chapter_id TEXT, conversation_id TEXT,
      content TEXT NOT NULL, content_hash TEXT NOT NULL, mtime_ms REAL NOT NULL, ctime_ms REAL, size INTEGER NOT NULL,
      seen_epoch INTEGER NOT NULL, UNIQUE(scope_key,file_path)
    );
    CREATE INDEX summary_index_scope_path ON summary_index_documents(scope_key,summary_path);
    CREATE INDEX summary_index_conversation ON summary_index_documents(conversation_id);
    INSERT OR IGNORE INTO schema_migrations VALUES(13);
  `));
  states.set(database, { schemaVersion: Number(database.db.prepare("PRAGMA schema_version").get()!.schema_version), seed });
  return seed;
}

export function migrateConversationSummaryIndex(database: ConversationDatabase): void {
  ensureConversationSummaryIndex(database);
  database.db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES(13)").run();
}
