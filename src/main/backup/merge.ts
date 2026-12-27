import type { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { normalizeBondProgress } from "../../shared/companion-progress";
import { validSketch } from "../../shared/life-sketch";
import type { BackupCounts, BackupSummary } from "../../shared/owner-backup";
import type { DeskData, LifeStore, StoredWork } from "../personal-life/store";
import { archive, type Archived } from "../personal-life/volumes";
import { candidateSources, isForgottenFact, isForgottenSource } from "../memory/memory-source-policy";
import type { MemoryStore, L2Memory } from "../memory/memory-types";
import { beginJournal, tables, type Snapshot, type Relationship } from "./snapshot";
import { fingerprint, key, type Bundle, type Entry } from "./format";

function zero(): BackupCounts {
  return { added: 0, merged: 0, conflicts: 0, pending: 0, removed: 0, skipped: 0 };
}
function invalid(): never {
  throw Error("BACKUP_FORMAT");
}
const short = (x: unknown, n = 5000): x is string => typeof x === "string" && x.length <= n;
const time = (x: unknown) => Number.isSafeInteger(x) && Number(x) >= 0;
function validWork(w: StoredWork, id: string) {
  if (
    w.id !== id ||
    !short(w.title, 300) ||
    !time(w.createdAt) ||
    !time(w.changedAt) ||
    !Array.isArray(w.sources) ||
    !Array.isArray(w.editions) ||
    !w.editions.length ||
    w.editions.length > 120 ||
    !["open", "finished", "resting"].includes(w.state)
  )
    invalid();
  for (const e of w.editions) {
    if (!short(e.id, 128) || !short(e.note) || !time(e.at)) invalid();
    const c = e.creation;
    if (!c) continue;
    if (!["sketch", "score", "pattern", "text", "reading", "draw"].includes(c.type)) invalid();
    if (c.type === "reading" && (!short(c.title) || !short(c.excerpt))) invalid();
    if (
      c.type === "draw" &&
      (!Array.isArray(c.cards) || !Array.isArray(c.picks) || !c.cards.every((t) => short(t, 100)))
    )
      invalid();
    if (c.type === "sketch" && !validSketch(c.paper, c.marks)) invalid();
    if (
      c.type === "score" &&
      (!/^[0-7-]{3,64}$/.test(c.melody) ||
        c.beats !== c.melody.length ||
        !Number.isFinite(c.bpm) ||
        c.bpm < 40 ||
        c.bpm > 210)
    )
      invalid();
    if (c.type === "text" && !short(c.text, 10000)) invalid();
    if (
      c.type === "pattern" &&
      (!short(c.seed, 256) ||
        !Array.isArray(c.rows) ||
        !Array.isArray(c.palette) ||
        !Array.isArray(c.counts) ||
        !c.rows.every((r) => short(r, 256)))
    )
      invalid();
  }
  return (
    w.origin === "self" && !w.room && !w.withdrawn && !w.sources.length && w.editions.every((e) => e.by === "her")
  );
}
function validGarden(g: NonNullable<DeskData["garden"]>) {
  if (!Array.isArray(g.visits) || !Array.isArray(g.outlooks) || g.visits.length > 365) invalid();
  for (const v of g.visits)
    if (
      !short(v.id, 160) ||
      !time(v.at) ||
      !short(v.aim) ||
      !short(v.intention) ||
      !Array.isArray(v.pond) ||
      v.pond.length !== 9 ||
      !v.pond.every(
        (b) => !b || (["杏", "蓝", "白"].includes(b.color) && Number.isInteger(b.age) && b.age >= 0 && b.age <= 5)
      )
    )
      invalid();
  for (const o of g.outlooks) if (!time(o.at) || !Array.isArray(o.from) || !short(o.reading)) invalid();
}
function validPress(p: NonNullable<DeskData["press"]>) {
  if (!Array.isArray(p.issues) || p.issues.length > 48 || !Array.isArray(p.insights)) invalid();
  for (const i of p.issues) {
    if (
      !Number.isSafeInteger(i.number) ||
      !Array.isArray(i.visits) ||
      i.visits.length < 1 ||
      i.visits.length > 3 ||
      !i.visits.every(
        (v, j) =>
          time(v.at) &&
          (v.start == null ||
            (Number.isInteger(v.start) && v.start >= 0 && v.start <= j && i.visits[v.start]?.choice != null)) &&
          Array.isArray(v.offered) &&
          v.offered.every((t) => short(t.title) && short(t.seed) && [1, 2, 3].includes(t.cost)) &&
          (v.choice === null || (typeof v.choice === "number" && !!v.offered[v.choice] && short(v.text)))
      )
    )
      invalid();
    if (
      i.edition &&
      (!["loose", "thread", "all"].includes(i.edition.binding) ||
        !Array.isArray(i.edition.printed) ||
        !i.edition.printed.every((n) => Number.isInteger(n) && !!i.visits[n]?.text))
    )
      invalid();
  }
}
function privateBook(d: DeskData) {
  for (const v of d.garden?.visits ?? []) if (v.response) v.response.reach = "private";
  for (const q of [...(d.garden?.outlooks ?? []), ...(d.garden?.dispositions ?? [])]) delete q.forChat;
  for (const i of d.press?.issues ?? []) if (i.review) delete i.review.telling;
  for (const i of [...(d.press?.insights ?? []), ...(d.press?.valuations ?? [])])
    if ("forChat" in i) delete i.forChat;
}
export function planMerge(current: Snapshot, b: Bundle, keepCopies = true) {
  if (b.base && !current.receipts.has(b.base)) throw Error("BACKUP_BASE");
  const summary: BackupSummary = { memory: zero(), "personal-life": zero(), relationship: zero() };
  const memory = structuredClone(current.memory),
    desk = structuredClone(current.desk),
    relationship = structuredClone(current.relationship);
  const pending: Entry[] = [],
    archives: Archived[] = [],
    versions: Array<[string, string, string]> = [],
    remove: string[] = [];
  const excluded = new Set(current.removed),
    deleted = new Set(b.removed),
    discard = new Set<string>();
  const branches = new Map<string, Array<[string, Entry]>>();
  for (const [reviewId, review] of current.inspections) {
    const k = key(review);
    const list = branches.get(k) ?? [];
    list.push([reviewId, review]);
    branches.set(k, list);
  }
  const ignoreReview = new Set([...current.pending, ...current.discarded]);
  const forgotten = new Set(memory.forgetting?.memoryIds ?? []);
  for (const id of b.removed) {
    const was = current.seen.get(id);
    const base = b.previous?.[id];
    for (const [reviewId, review] of branches.get(id) ?? []) {
      if (!base || fingerprint(review.value) === base) {
        discard.add(reviewId);
        summary[review.domain].removed++;
      }
    }
    if (id.includes("/copy/") && current.pending.has(id.split("/")[2])) discard.add(id.split("/")[2]);
    if (!was || (base && base !== was.source)) continue;
    if (id.startsWith("personal-life/archive/") && was.local === current.index.get(id)) {
      remove.push(id);
      summary["personal-life"].removed++;
    }
    if (
      (id === "personal-life/garden/garden" || id === "personal-life/press/press") &&
      was.local === current.index.get(id)
    ) {
      if (id.includes("/garden/")) delete desk.garden;
      else delete desk.press;
      remove.push(id);
      summary["personal-life"].removed++;
    }
    if (id.startsWith("personal-life/work/") && was.local === current.index.get(id)) {
      const work = id.slice("personal-life/work/".length);
      desk.works = desk.works.filter((w) => w.id !== work);
      remove.push(id);
      summary["personal-life"].removed++;
    }
    if (id.startsWith("personal-life/reading/") && was.local === current.index.get(id)) {
      const target = id.slice("personal-life/reading/".length);
      desk.readings = desk.readings.filter((r) => r.id !== target);
      remove.push(id);
      summary["personal-life"].removed++;
    }
    if (id.startsWith("memory/event/") && was.local === current.index.get(id)) {
      forgotten.add(id.slice("memory/event/".length));
      remove.push(id);
      summary.memory.removed++;
    }
  }
  if (forgotten.size) {
    memory.l2 = memory.l2.filter((m) => !forgotten.has(m.id));
    memory.evidence = memory.evidence?.filter((e) => !forgotten.has(e.memoryId));
    (memory.forgetting ??= { memoryIds: [], sourceKeys: [], wikiClaimKeys: [] }).memoryIds = [...forgotten];
  }
  for (const input of b.entries) {
    let row = input;
    if (row.kind === "copy") {
      const inner = row.value as Entry;
      if (
        inner.domain !== row.domain ||
        typeof inner.id !== "string" ||
        inner.id.length > 512 ||
        !/^[a-z0-9-]{1,32}$/.test(inner.kind) ||
        inner.kind === "copy" ||
        !time(inner.at) ||
        !inner.value ||
        fingerprint([key(inner), fingerprint(inner.value)]) !== row.id
      )
        invalid();
      row = inner;
    }
    const k = key(row),
      sum = summary[row.domain],
      prior = current.index.get(k),
      v = current.seen.get(k);
    const hash = fingerprint(row.value);
    if (
      excluded.has(k) ||
      deleted.has(k) ||
      current.receipts.has(b.id) ||
      prior === hash ||
      v?.source === hash ||
      ignoreReview.has(fingerprint([k, hash])) ||
      (row.domain === "memory" && row.kind === "event" && forgotten.has(row.id))
    ) {
      sum.skipped++;
      continue;
    }
    if (b.base && row.parent)
      for (const [id, review] of branches.get(k) ?? []) {
        if (fingerprint(review.value) === row.parent) discard.add(id);
      }
    const preserve = (conflict = false) => {
      if (conflict) sum.conflicts++;
      else sum.pending++;
      if (!conflict || keepCopies) {
        pending.push(row);
        ignoreReview.add(fingerprint([k, hash]));
      }
    };
    // A locally edited branch cannot be replaced by a newer wall clock.
    if (input.kind === "copy") {
      preserve(!!prior);
      continue;
    }
    const follow = !!prior && !!b.base && v?.local === prior && row.parent === v.source;
    if (prior && !follow && row.kind !== "bond" && row.kind !== "attempts") {
      preserve(true);
      continue;
    }
    let normalized: unknown = row.value;
    if (row.domain === "personal-life") {
      if (row.kind === "work") {
        const work = structuredClone(row.value) as StoredWork;
        if (!validWork(work, row.id)) {
          preserve();
          continue;
        }
        for (const page of work.editions) page.reach = "private";
        if (desk.works.length >= 512 && !follow) {
          preserve();
          continue;
        }
        desk.works = desk.works.filter((w) => w.id !== row.id).concat(work);
        normalized = work;
      } else if (row.kind === "archive") {
        const old = row.value as Archived;
        if (old.id !== row.id || !short(old.title) || !short(old.volume, 80) || !time(old.at) || !old.item)
          invalid();
        if (
          old.item.kind === "work" &&
          !validWork(
            { ...old.item.work, sources: "sources" in old.item.work ? (old.item.work.sources as string[]) : [] },
            row.id
          )
        ) {
          preserve();
          continue;
        }
        if (old.item.kind === "garden") validGarden({ visits: [old.item.visit], outlooks: [] });
        if (old.item.kind === "press") validPress({ issues: [old.item.issue], insights: [] });
        if (!["reflection", "press", "garden", "work"].includes(old.item.kind)) invalid();
        archives.push(old);
      } else if (row.kind === "garden" || row.kind === "press") {
        const isolated = structuredClone({ [row.kind]: row.value }) as unknown as DeskData;
        if (isolated.garden) {
          validGarden(isolated.garden);
          if (isolated.garden.visits.some((v) => excluded.has("personal-life/archive/" + v.id))) {
            sum.skipped++;
            continue;
          }
        }
        if (isolated.press) {
          validPress(isolated.press);
          if (isolated.press.issues.some((i) => excluded.has("personal-life/archive/" + i.issueId))) {
            sum.skipped++;
            continue;
          }
        }
        privateBook(isolated);
        Object.assign(desk, { [row.kind]: isolated[row.kind] });
        normalized = isolated[row.kind];
      } else if (row.kind === "attempts") {
        const attempts = row.value as DeskData["attempts"];
        if (
          !Array.isArray(attempts) ||
          attempts.length > 96 ||
          attempts.some((a) => !time(a.at) || !short(a.day, 12))
        )
          invalid();
        desk.attempts = [...new Map([...desk.attempts, ...attempts].map((a) => [a.at, a])).values()]
          .sort((x, y) => x.at - y.at)
          .slice(-96);
        normalized = desk.attempts;
      } else if (row.kind === "reading") {
        const reading = row.value as DeskData["readings"][number];
        if (reading.id !== row.id || !time(reading.at) || !short(reading.text, 1800) || !short(reading.title, 48))
          invalid();
        if (desk.readings.length >= 24) {
          preserve();
          continue;
        }
        desk.readings = desk.readings.filter((r) => r.id !== row.id).concat(reading);
      } else {
        preserve();
        continue;
      }
    } else if (row.domain === "memory") {
      if (row.kind === "l0" || row.kind === "l1") {
        const field = row.id,
          profile = memory[row.kind],
          record = row.value as { manual?: boolean; value: string };
        if (
          !Object.hasOwn(profile, field) ||
          typeof Reflect.get(profile, field) !== "string" ||
          !short(record.value, 8000)
        )
          invalid();
        const id = row.kind.toUpperCase() + "." + field;
        if (memory.forgetting?.profileRecords?.some((r) => r.key === id)) {
          sum.skipped++;
          continue;
        }
        if (!record.manual) {
          preserve();
          continue;
        }
        Reflect.set(profile, field, record.value);
        const source = { ownerManaged: true as const, content: record.value, sources: [] };
        (memory.profileSources ??= {})[id] = source;
        normalized = { value: record.value, manual: true, source };
      } else if (row.kind === "event") {
        const m = row.value as L2Memory;
        if (m.id !== row.id || !time(m.createdAt) || !short(m.content, 8000) || !short(m.triggerText, 10000))
          invalid();
        const sources = candidateSources(m);
        if (sources.some((s) => isForgottenSource(memory, s) || isForgottenFact(memory, s, m.content))) {
          sum.skipped++;
          continue;
        }
        // A package never supplies vector IDs or fabricates a local source. The
        // explicit owner statement must still exist on this device.
        if (
          !current.verified.has(m.id) ||
          !sources.length ||
          m.isSummary ||
          m.conflictWith?.length ||
          !["active", "aging", "archived"].includes(m.status) ||
          !Number.isFinite(m.weight) ||
          typeof m.isPinned !== "boolean" ||
          !Array.isArray(m.keywords) ||
          !m.keywords.every((k) => short(k, 128))
        ) {
          preserve();
          continue;
        }
        const local: L2Memory = {
          id: m.id,
          content: m.content,
          sourceConversationId: sources[0].conversationId,
          sourceLocators: sources,
          triggerText: m.triggerText,
          sourceQuote: m.sourceQuote,
          createdAt: m.createdAt,
          lastAccessedAt: 0,
          accessCount: 0,
          isPinned: m.isPinned,
          weight: Math.max(0, Math.min(100, m.weight)),
          keywords: m.keywords,
          status: m.status,
          basis: m.basis,
          mentionKind: "fact",
          syncStatus: "pending_sync",
        };
        if (m.recall?.visibility === "faded")
          local.recall = { visibility: "faded", observedSince: m.createdAt, cues: [] };
        memory.l2 = memory.l2.filter((x) => x.id !== local.id).concat(local);
        const { syncStatus, lastAccessedAt, accessCount, ...saved } = local;
        normalized = saved;
      } else {
        preserve();
        continue;
      }
    } else if (row.kind === "record") {
      const r = row.value as Relationship["records"][number];
      if (r.id !== row.id || !short(r.text) || !time(r.at)) invalid();
      if (
        r.conversationId ||
        !["diary", "preferences", "bond"].includes(r.kind) ||
        relationship.records.length >= 500
      ) {
        preserve();
        continue;
      }
      const local = { id: r.id, kind: r.kind, at: r.at, text: r.text };
      relationship.records = relationship.records
        .filter((x) => x.id !== r.id)
        .concat(local)
        .sort((a, b) => a.at - b.at);
      normalized = local;
    } else if (row.kind === "bond") {
      const bond = normalizeBondProgress(row.value);
      if (relationship.bondProgress.score > 0 && !follow) {
        preserve(true);
        continue;
      }
      if (bond.score < relationship.bondProgress.score) {
        sum.skipped++;
        continue;
      }
      relationship.bondProgress = bond;
      normalized = bond;
    } else {
      preserve();
      continue;
    }
    versions.push([k, hash, fingerprint(normalized)]);
    if (prior) sum.merged++;
    else sum.added++;
  }
  // Only accept an explicitly linked attachment if its original edition and
  // slot actually exist in this branch or in one of its retained volumes.
  const activePress = desk.press?.issues ?? [],
    activeGarden = desk.garden?.visits ?? [];
  const originals = Array.from(
    current.entries.filter((e) => e.kind === "archive" && e.domain === "personal-life" && !deleted.has(key(e))),
    (e) => e.value as Archived
  ).concat(archives);
  const articles = new Map(activePress.map((i) => [i.issueId, i]));
  const visits = new Map(activeGarden.map((v) => [v.id, v]));
  for (const old of originals) {
    if (old.item.kind === "garden") visits.set(old.id, old.item.visit);
    if (old.item.kind === "press") articles.set(old.id, old.item.issue);
  }
  for (const row of b.entries) {
    if (row.domain !== "personal-life" || row.kind !== "work" || !versions.some(([k]) => k === key(row))) continue;
    const w = desk.works.find((x) => x.id === row.id)!;
    const ok = w.editions.every((e) => {
      const ref = e.originRef;
      if (!ref) return true;
      if (ref.kind === "garden") {
        const v = visits.get(ref.id);
        return !!v?.result && !!v.move && v.at < e.at;
      }
      if (ref.kind !== "press") return false;
      const issue = articles.get(ref.id);
      return (
        issue?.editionId === ref.editionId &&
        issue?.edition?.printed.includes(ref.slot) &&
        issue.visits[2]?.at < e.at
      );
    });
    if (ok) continue;
    const i = versions.findIndex(([k]) => k === key(row));
    versions.splice(i, 1);
    const old = current.desk.works.find((x) => x.id === row.id);
    desk.works = desk.works.filter((x) => x.id !== row.id);
    if (old) desk.works.push(old);
    const sum = summary["personal-life"];
    if (old) sum.merged--;
    else sum.added--;
    sum.pending++;
    pending.push(row);
  }
  const digest = fingerprint([b.id, current.revision, summary, [...current.verified], b.entries.map(key)]);
  return { memory, relationship, desk, pending, archives, versions, remove, discard, summary, digest };
}

export function applyMerge(
  root: string,
  store: LifeStore,
  write: (m: MemoryStore) => void,
  current: Snapshot,
  b: Bundle,
  digest: string,
  keep: boolean
) {
  const plan = planMerge(current, b, keep);
  if (plan.digest !== digest) throw Error("BACKUP_STALE");
  if (current.receipts.has(b.id)) return plan.summary;
  if (current.desk.inFlight) throw Error("BACKUP_BUSY");
  const memoryChange = fingerprint(current.memory) !== fingerprint(plan.memory);
  const relChange = fingerprint(current.relationship) !== fingerprint(plan.relationship);
  const finish = memoryChange ? beginJournal(root, b.id, current.memory) : undefined;
  let written = false;
  function commit(db: DatabaseSync) {
    db.exec(tables);
    for (const id of plan.discard) {
      db.prepare("INSERT OR IGNORE INTO transfer_discarded VALUES (?)").run(id);
      db.prepare("DELETE FROM transfer_review WHERE id=?").run(id);
    }
    for (const id of plan.remove)
      if (id.startsWith("personal-life/archive/")) {
        const archiveId = id.slice("personal-life/archive/".length);
        db.prepare("DELETE FROM life_items WHERE id=?").run(archiveId);
        db.prepare("INSERT OR IGNORE INTO life_removed VALUES (?,?)").run(archiveId, Date.now());
      }
    for (const r of plan.archives) {
      archive(db, r);
      if (plan.remove.includes("personal-life/work/" + r.id))
        db.prepare("DELETE FROM life_removed WHERE id=?").run(r.id);
    }
    for (const k of plan.remove) db.prepare("DELETE FROM transfer_versions WHERE k=?").run(k);
    for (const [k, source, local] of plan.versions)
      db.prepare("INSERT OR REPLACE INTO transfer_versions(k,source,local) VALUES (?,?,?)").run(k, source, local);
    for (const r of plan.pending)
      db.prepare("INSERT OR IGNORE INTO transfer_review(id,category,at,body) VALUES (?,?,?,?)").run(
        fingerprint([key(r), fingerprint(r.value)]),
        r.domain + "/" + r.kind,
        r.at,
        JSON.stringify(r)
      );
    if (relChange) {
      const v = db
        .prepare("UPDATE companion.companion_state SET body=? WHERE id=1 AND json_extract(body,'$.revision')=?")
        .run(
          JSON.stringify({ ...plan.relationship, revision: plan.relationship.revision + 1 }),
          current.relationship.revision
        );
      if (!v.changes) throw Error("BACKUP_STALE");
    }
    if (memoryChange) {
      write(plan.memory);
      written = true;
    }
    db.prepare("INSERT INTO transfer_receipts(id,at) VALUES (?,?)").run(b.id, Date.now());
  }
  try {
    const result = store.update(
      (d) => {
        if (d.revision !== current.desk.revision || d.inFlight) return false;
        Object.assign(d, plan.desk);
        return true;
      },
      { commit, attach: relChange ? path.join(root, "relationship-log.sqlite") : undefined }
    );
    if (!result) throw Error("BACKUP_STALE");
  } catch (e) {
    if (written) write(current.memory);
    finish?.();
    throw e;
  }
  finish?.();
  return plan.summary;
}
