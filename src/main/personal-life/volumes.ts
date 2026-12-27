import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import type { DeskData } from "./store";
import type { VolumeItem, VolumePage, VolumeRequest } from "../../shared/personal-life";
import { digest } from "./source";

export const MiB = 1024 * 1024;
export const schema = `
  CREATE TABLE IF NOT EXISTS life_items(
    id TEXT PRIMARY KEY, volume TEXT NOT NULL, domain TEXT NOT NULL,
    at INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL,
    bytes INTEGER NOT NULL, origin TEXT
  );
  CREATE INDEX IF NOT EXISTS life_items_volume ON life_items(volume,at DESC);
  CREATE TABLE IF NOT EXISTS life_removed(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
`;
export type Archived = { id: string; at: number; volume: string; title: string; item: VolumeItem };
export function identify(d: DeskData) {
  for (const issue of d.press?.issues ?? []) {
    issue.issueId ??= randomUUID();
    if (issue.edition)
      issue.editionId ??= digest(
        issue.issueId,
        JSON.stringify(issue.edition),
        ...issue.edition.printed.map((n) => issue.visits[n]?.text ?? "")
      );
  }
}
export function volumeAt(at: number, timeZone: string) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric", month: "numeric" }).formatToParts(at);
  return (
    p.find((x) => x.type === "year")!.value +
    " · 第 " +
    Math.ceil(Number(p.find((x) => x.type === "month")!.value) / 3) +
    " 季度"
  );
}
export function archive(db: DatabaseSync, row: Archived) {
  const { item, id, at, title, volume } = row;
  const body = JSON.stringify(item);
  const origin = item.kind === "work" ? item.work.editions.find((e) => e.originRef)?.originRef?.kind : undefined;
  db.prepare(
    "INSERT OR IGNORE INTO life_items (id,volume,domain,at,title,kind,body,bytes,origin) VALUES (?,?,?,?,?,?,?,?,?)"
  ).run(
    id,
    volume,
    item.kind === "reflection" ? item.domain : item.kind,
    at,
    title,
    item.kind,
    body,
    Buffer.byteLength(body),
    origin ?? null
  );
  const stored = db.prepare("SELECT body FROM life_items WHERE id=?").get(id);
  if (stored?.body !== body) throw Error("LIFE_VOLUME_CONFLICT");
}
export function discarded(db: DatabaseSync, id: string) {
  db.prepare("INSERT OR REPLACE INTO life_removed(id,at) VALUES (?,?)").run(id, Date.now());
}
/** A print can contain unrelated pages. Remove only the originating piece
 * and its continuations when a garden is cleared. Keep the other pages. */
function redactGarden(issue: NonNullable<DeskData["press"]>["issues"][number], lost: Set<string>) {
  const slots = new Set(issue.visits.flatMap((v, i) => (v.originRef?.kind === "garden" ? [v.start ?? i] : [])));
  if (!slots.size) return false;
  issue.visits = issue.visits.map((v, i) => {
    if (!slots.has(v.start ?? i)) return v;
    lost.add(issue.issueId + "/" + i);
    return { at: v.at, choice: null, offered: [] };
  });
  if (issue.edition)
    issue.edition.printed = issue.edition.printed.filter((i) => !lost.has(issue.issueId + "/" + i));
  delete issue.review;
  if (issue.edition && !issue.edition.printed.length)
    issue.review = { at: issue.visits.at(-1)!.at, verdict: "pass" };
  return true;
}
function forgetGarden(db: DatabaseSync, d: DeskData) {
  const lost = new Set<string>(),
    issues = new Set<number>();
  for (const i of d.press?.issues ?? []) if (redactGarden(i, lost)) issues.add(i.number);
  if (d.press && issues.size) {
    d.press.insights = d.press.insights.filter((i) => !i.sources.some((n) => issues.has(n)));
    d.press.valuations = d.press.valuations?.filter((i) => !i.sources.some((n) => issues.has(n)));
  }
  const update = db.prepare("UPDATE life_items SET body=?,bytes=? WHERE id=?");
  for (const row of db
    .prepare("SELECT id,body FROM life_items WHERE kind='press' AND instr(body,'originRef')>0")
    .all()) {
    const item = JSON.parse(String(row.body)) as VolumeItem;
    if (item.kind === "press" && redactGarden(item.issue, lost)) {
      const body = JSON.stringify(item);
      update.run(body, Buffer.byteLength(body), row.id);
    }
  }
  d.works = d.works.filter(
    (w) =>
      !w.editions.some((e) => e.originRef?.kind === "press" && lost.has(e.originRef.id + "/" + e.originRef.slot))
  );
}

export function maintain(
  db: DatabaseSync,
  before: Pick<DeskData, "garden" | "press" | "works">,
  d: DeskData,
  zone: string,
  clear?: string
) {
  const save = (id: string, at: number, title: string, item: VolumeItem) =>
    archive(db, { id, at, title, item, volume: volumeAt(at, zone) });
  identify(d);
  const removed = new Set<string>();
  for (const domain of ["press", "garden", "work"] as const) {
    if (clear !== "clear" && clear !== "clear_" + domain) continue;
    for (const row of db.prepare("SELECT id FROM life_items WHERE domain=? OR origin=?").all(domain, domain))
      removed.add(String(row.id));
    db.prepare("DELETE FROM life_items WHERE domain=? OR origin=?").run(domain, domain);
    d.works = d.works.filter((w) => !w.editions.some((e) => e.originRef?.kind === domain));
    if (domain === "garden") forgetGarden(db, d);
  }
  const live = new Set(d.works.map((w) => w.id));
  const privateChange =
    clear === "withdraw" ||
    clear === "remove" ||
    clear?.startsWith("clear") ||
    before.works.some((w) => !live.has(w.id));
  if (privateChange) {
    db.exec("DROP TABLE IF EXISTS life_v1_recovery");
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='transfer_review'").get()) {
      const ids = new Set(d.works.filter((w) => w.withdrawn).map((w) => w.id));
      for (const w of before.works) if (!live.has(w.id)) ids.add(w.id);
      const forget = db.prepare("DELETE FROM transfer_review WHERE id=?");
      for (const row of db
        .prepare("SELECT id,category,body FROM transfer_review WHERE category LIKE 'personal-life/%'")
        .all()) {
        const item = JSON.parse(String(row.body));
        if (
          clear === "clear" ||
          clear === "clear_" + item.kind ||
          ids.has(item.id) ||
          (clear === "clear_garden" && String(row.body).includes('"kind":"garden"')) ||
          (clear === "clear_press" && String(row.body).includes('"kind":"press"'))
        ) {
          forget.run(row.id);
          db.exec("CREATE TABLE IF NOT EXISTS transfer_discarded(id TEXT PRIMARY KEY)");
          db.prepare("INSERT OR IGNORE INTO transfer_discarded VALUES (?)").run(row.id);
        }
      }
    }
  }
  for (const w of before.works) if (!live.has(w.id)) removed.add(w.id);
  for (const v of before.garden?.visits ?? []) {
    if (!d.garden) removed.add(v.id);
    else if (!d.garden.visits.some((n) => n.id === v.id))
      save(v.id, v.at, "花圃 · " + (v.number ? "第 " + v.number + " 次" : "停留"), { kind: "garden", visit: v });
  }
  for (const p of before.press?.issues ?? []) {
    if (!d.press) removed.add(p.issueId!);
    else if (!d.press.issues.some((n) => n.issueId === p.issueId))
      save(p.issueId!, p.visits[0].at, "三日小刊 · 第 " + p.number + " 期", { kind: "press", issue: p });
  }
  for (const id of removed) discarded(db, id);
  function history(domain: "press" | "garden", old: { at: number }[] = [], next: { at: number }[] = []) {
    if (!d[domain] || (domain === "press" && clear === "clear_garden")) return;
    for (const row of old)
      if (!next.some((n) => n.at === row.at))
        save(digest(domain, JSON.stringify(row)), row.at, domain === "press" ? "小刊回看" : "花圃回看", {
          kind: "reflection",
          domain,
          record: row,
        });
  }
  history("press", before.press?.insights, d.press?.insights);
  history("press", before.press?.valuations, d.press?.valuations);
  history("garden", before.garden?.outlooks, d.garden?.outlooks);
  history("garden", before.garden?.dispositions, d.garden?.dispositions);
  if (d.inFlight) return;
  let bytes = Buffer.byteLength(JSON.stringify(d));
  if (d.works.length < 480 && bytes < 14 * MiB) return;
  const keep = new Set(d.inquiry?.from.map((x) => x.workId));
  const editions = new Set<string>();
  for (const work of d.works) {
    if (work.responseTo) keep.add(work.responseTo.workId);
    work.sources.forEach((s) => keep.add(s));
    for (const e of work.editions) {
      if (e.originRef) keep.add(e.originRef.id);
      for (const ref of [e.trial?.from, e.influence?.from, e.studySource]) if (ref) editions.add(ref);
    }
  }
  // Keep every conversation-dependent work in the live source-revocation index.
  const eligible = d.works
    .filter(
      (w) =>
        w.state === "finished" &&
        !w.withdrawn &&
        w.origin === "self" &&
        !w.room &&
        !w.sources.length &&
        !keep.has(w.id) &&
        !w.editions.some(
          (e) =>
            editions.has(e.id) ||
            e.revisitLater ||
            (e.setAsideUntil && e.setAsideUntil > Date.now()) ||
            e.reach !== "private" ||
            e.originRef
        )
    )
    .sort((a, b) => a.changedAt - b.changedAt);
  for (const w of eligible) {
    if (d.works.length <= 448 && bytes <= 12 * MiB) break;
    save(w.id, w.changedAt, w.title, { kind: "work", work: w });
    d.works.splice(d.works.indexOf(w), 1);
    bytes -= Buffer.byteLength(JSON.stringify(w));
  }
}
export function storage(db: DatabaseSync, bytes: number) {
  const row = db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(bytes),0) AS size FROM life_items").get()!;
  return { bytes, archived: Number(row.n), archivedBytes: Number(row.size) };
}
export function volumes(db: DatabaseSync, q: VolumeRequest): VolumePage {
  const offset = q.offset ?? 0;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof (q.query ?? "") !== "string" ||
    (q.query?.length ?? 0) > 100 ||
    typeof (q.volume ?? "") !== "string" ||
    (q.volume?.length ?? 0) > 60 ||
    typeof (q.id ?? "") !== "string"
  )
    throw Error("INVALID_VOLUME_QUERY");
  const volumes = db
    .prepare("SELECT volume,COUNT(*) AS count FROM life_items GROUP BY volume ORDER BY volume DESC")
    .all() as VolumePage["volumes"];
  const items = db
    .prepare(
      "SELECT id,volume,at,kind,title FROM life_items WHERE (?='' OR volume=?) AND instr(lower(title||body),lower(?))>0 ORDER BY at DESC,id LIMIT 21 OFFSET ?"
    )
    .all(q.volume ?? "", q.volume ?? "", q.query?.trim() ?? "", offset) as VolumePage["items"];
  const item = q.id ? db.prepare("SELECT body FROM life_items WHERE id=?").get(q.id) : undefined;
  return {
    volumes,
    items: items.slice(0, 20),
    more: items.length > 20,
    ...(item ? { item: JSON.parse(String(item.body)) } : {}),
  };
}
