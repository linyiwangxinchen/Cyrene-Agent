import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { key, fingerprint, type Entry, type BackupIndex } from "./format";
import type { LifeStore, DeskData } from "../personal-life/store";
import type { MemoryStore } from "../memory/memory-types";
import type { CompanionRecord } from "../../shared/companion";
import type { BondProgressState } from "../../shared/companion-progress";
import type { Archived } from "../personal-life/volumes";
import { writeMemoryFile } from "../memory/memory-store-io";

export type Relationship = {
  revision: number;
  records: CompanionRecord[];
  bondProgress: BondProgressState;
  repairCases: unknown[];
  commitments: unknown[];
  speech: unknown[];
  dailySummaries: unknown[];
  relationshipState?: { sharedGoals?: string[]; milestones?: string[] };
};
export const tables = `
CREATE TABLE IF NOT EXISTS transfer_receipts(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS transfer_versions(k TEXT PRIMARY KEY, source TEXT, local TEXT);
CREATE TABLE IF NOT EXISTS transfer_discarded(id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS transfer_review(id TEXT PRIMARY KEY, category TEXT, at INTEGER, body TEXT);
`;
function dbRead<T>(file: string, read: (db: DatabaseSync) => T) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}
function has(db: DatabaseSync, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
}
const recovery = "owner-merge.pending.json";
export function recover(root: string) {
  const file = path.join(root, recovery);
  if (!fs.existsSync(file)) return;
  const { id, previous } = JSON.parse(fs.readFileSync(file, "utf8"));
  const desk = path.join(root, "relationship-log.life.sqlite");
  const committed =
    fs.existsSync(desk) &&
    dbRead(
      desk,
      (db) => has(db, "transfer_receipts") && db.prepare("SELECT 1 FROM transfer_receipts WHERE id=?").get(id)
    );
  if (!committed) writeMemoryFile(path.join(root, "memory.json"), previous);
  fs.unlinkSync(file);
}
export function beginJournal(root: string, id: string, previous: MemoryStore) {
  const file = path.join(root, recovery),
    temp = file + ".new";
  fs.writeFileSync(temp, JSON.stringify({ id, previous }), { mode: 0o600, flush: true });
  fs.renameSync(temp, file);
  return () => fs.unlinkSync(file);
}
export function baseline(root: string): BackupIndex | undefined {
  const f = path.join(root, "owner-backup.index.json");
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8"));
}
export function saveBaseline(root: string, index: BackupIndex) {
  const file = path.join(root, "owner-backup.index.json");
  fs.writeFileSync(file + ".new", JSON.stringify(index), { mode: 0o600, flush: true });
  fs.renameSync(file + ".new", file);
}
export function reviews(store: LifeStore, id?: string, offset = 0) {
  if (!store.exists()) return { pending: 0 };
  return dbRead(store.file, (db) => {
    if (!has(db, "transfer_review")) return { pending: 0 };
    const pending = Number(db.prepare("SELECT COUNT(*) AS n FROM transfer_review").get()!.n);
    if (id) {
      const row = db.prepare("SELECT category,body FROM transfer_review WHERE id=?").get(id);
      return {
        pending,
        category: row ? String(row.category) : undefined,
        detail: row ? JSON.stringify(JSON.parse(String(row.body)).value, null, 2).slice(0, 64000) : undefined,
      };
    }
    const records = db
      .prepare("SELECT id,category AS kind,at FROM transfer_review ORDER BY at DESC,id LIMIT 20 OFFSET ?")
      .all(offset) as { id: string; kind: string; at: number }[];
    return { pending, records };
  });
}
export function snapshot(root: string, store: LifeStore, memory: MemoryStore, relationship: Relationship) {
  const desk = store.read();
  const entries: Entry[] = [],
    removed: string[] = [],
    receipts = new Set<string>(),
    seen = new Map<string, { source: string; local: string }>();
  const pending = new Set<string>(),
    inspections = new Map<string, Entry>(),
    discarded = new Set<string>();
  const add = (domain: Entry["domain"], kind: string, id: string, value: unknown, at = 0) => {
    if (value != null) entries.push({ domain, kind, id, value, at: Number.isSafeInteger(at) ? at : 0 });
  };
  for (const part of ["l0", "l1"] as const)
    for (const [field, value] of Object.entries(memory[part])) {
      if (typeof value !== "string" || !value) continue;
      const source = memory.profileSources?.[(part === "l0" ? "L0." : "L1.") + field];
      add(
        "memory",
        part,
        field,
        { value, manual: source?.ownerManaged === true, source },
        part === "l0" ? memory.l0.updatedAt : memory.l1.generatedAt
      );
    }
  for (const id of memory.forgetting?.memoryIds ?? []) removed.push("memory/event/" + id);
  for (const m of memory.l2) {
    if (m.consolidationPending || m.status === "superseded" || m.status === "merged") continue;
    const { embedding, ragId, syncStatus, lastAccessedAt, accessCount, ...record } = m;
    add("memory", "event", m.id, record, m.createdAt);
  }
  add("memory", "forgetting", "removed", memory.forgetting);
  for (const row of memory.evidence ?? [])
    if (row.sourceStatus !== "deleted") add("memory", "evidence", row.id, row, row.createdAt);
  function readNotes(dir: string, category: "summary" | "wiki", depth = 0) {
    if (!fs.existsSync(dir) || depth > 4 || fs.lstatSync(dir).isSymbolicLink()) return;
    for (const file of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, file.name);
      if (file.isDirectory()) readNotes(full, category, depth + 1);
      else if (
        file.isFile() &&
        file.name.endsWith(".md") &&
        !["index.md", "schema.md", "log.md"].includes(file.name)
      ) {
        const stat = fs.statSync(full);
        if (stat.size > 8 * 1024 * 1024) throw Error("BACKUP_SIZE");
        add(
          "memory",
          category,
          fingerprint(path.relative(root, full).split(path.sep)),
          fs.readFileSync(full, "utf8"),
          Math.trunc(stat.mtimeMs)
        );
      }
    }
  }
  readNotes(path.join(root, "summary-memory", "sessions"), "summary");
  readNotes(path.join(root, "memory", "wiki", "pages"), "wiki");
  for (const work of desk.works) {
    if (work.withdrawn) {
      removed.push("personal-life/work/" + work.id);
      continue;
    }
    add("personal-life", "work", work.id, work, work.changedAt);
  }
  for (const row of desk.readings) add("personal-life", "reading", row.id, row, row.at);
  add("personal-life", "garden", "garden", desk.garden, desk.garden?.visits.at(-1)?.at);
  add("personal-life", "press", "press", desk.press, desk.press?.issues.at(-1)?.visits.at(-1)?.at);
  add("personal-life", "inquiry", "inquiry", desk.inquiry, desk.inquiry?.at);
  if (desk.attempts.length) add("personal-life", "attempts", "recent", desk.attempts, desk.attempts.at(-1)?.at);
  if (store.exists())
    dbRead(store.file, (db) => {
      if (has(db, "life_items"))
        for (const r of db.prepare("SELECT * FROM life_items").iterate()) {
          const row: Archived = {
            id: String(r.id),
            volume: String(r.volume),
            at: Number(r.at),
            title: String(r.title),
            item: JSON.parse(String(r.body)),
          };
          add("personal-life", "archive", row.id, row, row.at);
        }
      if (has(db, "life_removed"))
        for (const r of db.prepare("SELECT id FROM life_removed").all())
          removed.push("personal-life/work/" + r.id, "personal-life/archive/" + r.id);
      if (has(db, "transfer_receipts")) {
        for (const r of db.prepare("SELECT id FROM transfer_receipts").all()) receipts.add(String(r.id));
        for (const r of db.prepare("SELECT k,source,local FROM transfer_versions").all())
          seen.set(String(r.k), { source: String(r.source), local: String(r.local) });
        for (const r of db.prepare("SELECT id,body FROM transfer_review").all()) {
          const item = JSON.parse(String(r.body)) as Entry;
          pending.add(String(r.id));
          inspections.set(String(r.id), item);
        }
        if (has(db, "transfer_discarded"))
          for (const r of db.prepare("SELECT id FROM transfer_discarded").all()) discarded.add(String(r.id));
      }
    });
  for (const record of relationship.records)
    if (record.kind !== "permissions") add("relationship", "record", record.id, record, record.at);
  for (const kind of ["repairCases", "commitments", "speech", "dailySummaries"] as const) {
    for (const item of relationship[kind] ?? []) {
      const v = item as { id?: string; at?: number; updatedAt?: number; createdAt?: number };
      add(
        "relationship",
        kind.toLowerCase(),
        kind === "speech" ? fingerprint(item) : (v.id ?? fingerprint(item)),
        item,
        v.updatedAt ?? v.createdAt ?? v.at
      );
    }
  }
  if (relationship.bondProgress?.score)
    add("relationship", "bond", "progress", relationship.bondProgress, relationship.bondProgress.updatedAt);
  for (const kind of ["sharedGoals", "milestones"] as const) {
    const values = relationship.relationshipState?.[kind];
    if (values?.length) add("relationship", kind.toLowerCase(), "list", values);
  }
  const dead = new Set(removed);
  for (const [id, item] of inspections) {
    if (dead.has(key(item))) continue;
    // A second transfer must not promote an unverified record, or lose the second branch.
    add(item.domain, "copy", id, item, item.at);
  }
  const index = new Map(entries.map((row) => [key(row), fingerprint(row.value)]));
  return {
    desk,
    entries,
    removed,
    receipts,
    seen,
    pending,
    discarded,
    inspections,
    memory,
    relationship,
    index,
    verified: new Set<string>(),
    revision: fingerprint([desk.revision, relationship.revision, [...index], removed, [...pending]]),
  };
}
export type Snapshot = ReturnType<typeof snapshot>;
