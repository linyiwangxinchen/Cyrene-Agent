import { randomUUID } from "node:crypto";
import { app } from "electron";
import type { BackupReply, BackupRequest } from "../../shared/owner-backup";
import type { RelationshipLogStore } from "../relationship/relationship-log-core";
import { activeOwnerSourceKeys, activeMemorySourceFacts } from "../memory/memory-owner-recall";
import { candidateSources, memorySourceKey } from "../memory/memory-source-policy";
import type { L2Memory } from "../memory/memory-types";
import { memoryStore } from "../memory/memory-store";
import { baseline, reviews, saveBaseline, snapshot, tables, type Relationship } from "./snapshot";
import { buildBundle, decryptBackup, encryptBackup, limit, type BackupIndex, type Bundle } from "./format";
import { applyMerge, planMerge } from "./merge";

/** Verify against the active, local owner transcript, never against evidence in the package. */
async function verifiedEvents(bundle: Bundle) {
  const verified = new Set<string>();
  const items = bundle.entries.flatMap((row) => {
    if (row.domain !== "memory" || row.kind !== "event") return [];
    const event = row.value as L2Memory;
    if (
      event.basis?.attribution !== "user_explicit" ||
      event.basis.certainty !== "explicit" ||
      event.mentionKind !== "fact" ||
      !event.sourceQuote ||
      event.sourceQuote !== event.content ||
      typeof event.content !== "string" ||
      event.content.length > 8000
    )
      return [];
    const sources = candidateSources(event);
    return sources.length === 1 ? [{ id: event.id, source: sources[0], event }] : [];
  });
  for (let i = 0; i < items.length; i += 128) {
    const batch = items.slice(i, i + 128),
      refs = batch.map((v) => v.source);
    const [active, facts] = await Promise.all([activeOwnerSourceKeys(refs), activeMemorySourceFacts(refs)]);
    for (const [j, { source, event, id }] of batch.entries()) {
      const fact = facts[j];
      if (
        active.has(memorySourceKey(source)) &&
        fact?.role === "user" &&
        fact.text.includes(event.content) &&
        fact.text.includes(event.triggerText)
      )
        verified.add(id);
    }
  }
  return verified;
}

type Session = {
  owner: string;
  deadline: number;
  buffer?: Buffer;
  chunks?: Buffer[];
  length: number;
  index?: BackupIndex;
  bundle?: Bundle;
  digest?: string;
};
const chunk = 256 * 1024;
export function ownerTransfer(store: RelationshipLogStore) {
  const sessions = new Map<string, Session>();
  const create = (owner: string, props: Partial<Session>) => {
    for (const [id, s] of sessions) if (s.owner === owner || s.deadline < Date.now()) sessions.delete(id);
    if (sessions.size >= 3) throw Error("BACKUP_BUSY");
    const id = randomUUID();
    const session = { ...props, owner, deadline: Date.now() + 600000, length: 0 };
    sessions.set(id, session);
    setTimeout(() => sessions.delete(id), 600000).unref();
    return id;
  };
  return async (owner: string, input: BackupRequest): Promise<BackupReply> => {
    const root = app.getPath("userData"),
      life = store.lifeStore;
    const read = async (bundle?: Bundle) => {
      const verified = bundle ? await verifiedEvents(bundle) : new Set<string>();
      const [memory, raw] = await Promise.all([memoryStore.load(), store.exportData()]);
      const { format, exportedAt, ...data } = JSON.parse(raw);
      return { ...snapshot(root, life, memory, data as Relationship), verified };
    };
    if (input.op === "status") {
      const index = baseline(root),
        status = life.status(),
        storage = status?.storage;
      return {
        revision: status?.revision,
        workCount: status?.workCount,
        baseline: index?.id,
        exportedAt: index?.at,
        storage,
        pending: reviews(life).pending,
      };
    }
    if (input.op === "pending" && Number.isSafeInteger(input.offset) && input.offset >= 0)
      return reviews(life, undefined, input.offset);
    if (input.op === "inspect" && typeof input.id === "string") {
      const result = reviews(life, input.id);
      if (result.category?.startsWith("personal-life/") && !store.lifeAllowed()) throw Error("BACKUP_PRIVATE");
      return result;
    }
    if (input.op === "discard" && typeof input.id === "string") {
      const id = input.id;
      const done = life.update((d) => !d.inFlight, {
        commit: (db) => {
          db.exec(tables);
          db.prepare("INSERT OR IGNORE INTO transfer_discarded SELECT id FROM transfer_review WHERE id=?").run(id);
          db.prepare("DELETE FROM transfer_review WHERE id=?").run(id);
        },
      });
      if (!done) throw Error("BACKUP_BUSY");
      return { pending: reviews(life).pending };
    }
    if (input.op === "export") {
      const state = await read();
      const base = input.incremental ? baseline(root) : undefined;
      if (input.incremental && !base) throw Error("BACKUP_BASE");
      const { bundle, index } = buildBundle(state.entries, base, state.removed);
      const buffer = await encryptBackup(bundle, input.password);
      return { token: create(owner, { buffer, index }), bytes: buffer.length };
    }
    const id =
      input.op === "upload" && !input.token
        ? create(owner, { chunks: [] })
        : "token" in input
          ? input.token
          : undefined;
    const s = id ? sessions.get(id) : undefined;
    if (!id || !s || s.owner !== owner || s.deadline < Date.now()) throw Error("BACKUP_EXPIRED");
    if (input.op === "cancel") {
      sessions.delete(id);
      return {};
    }
    if (input.op === "read" && s.buffer && input.offset === s.length) {
      const bytes = s.buffer.subarray(input.offset, input.offset + chunk);
      s.length += bytes.length;
      return { data: bytes.toString("base64"), bytes: s.length };
    }
    if (input.op === "saved" && s.index && s.buffer && s.length === s.buffer.length) {
      saveBaseline(root, s.index);
      sessions.delete(id);
      return { exportedAt: s.index.at };
    }
    if (
      input.op === "upload" &&
      s.chunks &&
      input.offset === s.length &&
      typeof input.data === "string" &&
      input.data.length < 360000
    ) {
      const bytes = Buffer.from(input.data, "base64");
      if (!bytes.length || bytes.length > chunk || s.length + bytes.length > limit) throw Error("BACKUP_SIZE");
      s.chunks.push(bytes);
      s.length += bytes.length;
      return { token: id, bytes: s.length };
    }
    if (input.op === "preview" && s.chunks) {
      const bundle = await decryptBackup(Buffer.concat(s.chunks), input.password);
      const plan = planMerge(await read(bundle), bundle);
      s.chunks = undefined;
      s.bundle = bundle;
      s.digest = plan.digest;
      return { digest: plan.digest, summary: plan.summary, token: id };
    }
    if (input.op === "apply" && s.bundle && s.digest === input.digest && typeof input.keepCopies === "boolean") {
      sessions.delete(id);
      const state = await read(s.bundle);
      if (state.memory !== (await memoryStore.load())) throw Error("BACKUP_STALE");
      return {
        summary: applyMerge(
          root,
          life,
          (next) => (next === state.memory ? memoryStore.rollbackImport(next) : memoryStore.writeNow(next, true)),
          state,
          s.bundle,
          input.digest,
          input.keepCopies
        ),
      };
    }
    throw Error("BACKUP_INVALID");
  };
}
