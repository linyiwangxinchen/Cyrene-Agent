import type { ConversationDatabase } from "../storage/conversation-database";
import { companionEventRef, scrubLegacySnapshot } from "./companion-state-privacy";
import { createInitialCompanionState, reduceCompanionState } from "./companion-state-reducer";
import type { CompanionStateEvent, CompanionStateSnapshot } from "./companion-state-types";

/** v14 kept unverified excerpts in both the event log and its derived snapshot.
 * Rebuild only these two projections. Transcripts, runs and relationship history
 * remain in their own stores. Each scope now owns its idempotency keys. */
export function migrateCompanionState(database: ConversationDatabase): void {
  const db = database.db;
  if (db.prepare("SELECT 1 FROM schema_migrations WHERE version=15").get()) return;
  database.transaction(() => {
    const legacy = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='companion_state_events'").get();
    if (legacy) db.exec("ALTER TABLE companion_state_events RENAME TO companion_state_events_v14");
    db.exec(`
      CREATE TABLE IF NOT EXISTS companion_state_snapshots(
        scope_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL,
        snapshot_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE companion_state_events(
        event_id TEXT NOT NULL, scope_id TEXT NOT NULL, revision INTEGER NOT NULL,
        kind TEXT NOT NULL, source TEXT NOT NULL, correlation_id TEXT NOT NULL,
        conversation_id TEXT, occurred_at INTEGER NOT NULL, payload_json TEXT NOT NULL,
        PRIMARY KEY(scope_id, event_id), UNIQUE(scope_id, revision));
    `);
    if (legacy) {
      const selectEvents = db.prepare("SELECT * FROM companion_state_events_v14 WHERE scope_id=? ORDER BY revision");
      const copy = db.prepare("INSERT INTO companion_state_events VALUES(?,?,?,?,?,?,?,?,?)");
      const snapshot = db.prepare("SELECT snapshot_json FROM companion_state_snapshots WHERE scope_id=?");
      const save = db.prepare("INSERT OR REPLACE INTO companion_state_snapshots VALUES(?,?,?,?,?)");
      const scopes = db.prepare("SELECT scope_id FROM companion_state_snapshots UNION SELECT scope_id FROM companion_state_events_v14").all();
      for (const { scope_id } of scopes) {
        const scopeId = String(scope_id);
        const saved = snapshot.get(scopeId);
        const previous: CompanionStateSnapshot | undefined = saved && JSON.parse(String(saved.snapshot_json));
        let state: CompanionStateSnapshot | undefined;
        for (const row of selectEvents.iterate(scopeId)) {
          const event: CompanionStateEvent = companionEventRef(JSON.parse(String(row.payload_json)));
          if (!state) {
            state = createInitialCompanionState(scopeId, event.occurredAt, previous?.timezone);
            event.initialTimezone = state.timezone;
          }
          state = reduceCompanionState(state, event);
          copy.run(row.event_id, scopeId, row.revision, row.kind, row.source, row.correlation_id, row.conversation_id, row.occurred_at, JSON.stringify(event));
        }
        if (previous && (!state || state.revision < previous.revision)) state = scrubLegacySnapshot(previous);
        if (state) save.run(scopeId, state.schemaVersion, state.revision, JSON.stringify(state), state.generatedAt);
      }
      db.exec("DROP TABLE companion_state_events_v14");
    }
    db.exec("INSERT OR IGNORE INTO schema_migrations VALUES(14), (15)");
  });
}
