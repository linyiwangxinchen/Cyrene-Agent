import { createHash } from "node:crypto";
import type { ConversationDatabase } from "./conversation-database";
import { reduceTranscriptProjection } from "../orchestrator/conversation-transcript-projection";
import type { TranscriptEntry } from "../orchestrator/conversation-transcript-types";
import type { MemoryMentionFact, MemoryMentionTurn, PreparedMemoryMentionFact } from "../memory/memory-mention-types";

const MAX_FACTS = 24;
const MAX_SOURCES = 64;
const RECENT_TURNS = 4;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/gu, " ").trim();
const scopeValid = (scope: unknown): scope is string => scope === "owner" || typeof scope === "string" && /^peer:[a-f0-9]{64}$/u.test(scope);

// A disposable derivative in the existing CTA database, with no historical backfill.
function ensureSchema(database: ConversationDatabase): void {
  database.db.exec(`CREATE TABLE IF NOT EXISTS memory_mention_turns(
    conversation_id TEXT NOT NULL, assistant_entry_id TEXT NOT NULL, recipient_scope TEXT NOT NULL,
    staged_facts_json TEXT NOT NULL, confirmed_facts_json TEXT, body_hash TEXT,
    confirmed_order INTEGER, PRIMARY KEY(conversation_id,assistant_entry_id,recipient_scope));
    CREATE INDEX IF NOT EXISTS memory_mention_scope_order ON memory_mention_turns(recipient_scope,confirmed_order DESC);`);
}

export function purgeMemoryMentions(database: ConversationDatabase, conversationId: string, removed = true): void {
  ensureSchema(database);
  if (removed) database.db.prepare("DELETE FROM memory_mention_turns WHERE conversation_id=?").run(conversationId);
  else {
    const replyRows = database.db.prepare("SELECT assistant_entry_id FROM memory_mention_turns WHERE conversation_id=?").all(conversationId);
    const remove = database.db.prepare("DELETE FROM memory_mention_turns WHERE conversation_id=? AND assistant_entry_id=?");
    const views = new Map<string, ReturnType<typeof view>>();
    for (const row of replyRows) if (!finalReply(database, conversationId, row.assistant_entry_id as string, views)) remove.run(conversationId, row.assistant_entry_id);
  }
  const rows = database.db.prepare(`SELECT rowid,staged_facts_json,confirmed_facts_json FROM memory_mention_turns WHERE EXISTS (
    SELECT 1 FROM json_each(staged_facts_json) AS f, json_each(json_extract(f.value,'$.sources')) AS s
    WHERE json_extract(s.value,'$.conversationId')=?)`).all(conversationId);
  const update = database.db.prepare("UPDATE memory_mention_turns SET staged_facts_json=?,confirmed_facts_json=? WHERE rowid=?");
  const retain = (json: string) => JSON.stringify((JSON.parse(json) as PreparedMemoryMentionFact[])
    .filter(fact => !fact.sources.some(source => source.conversationId === conversationId)));
  for (const row of rows) update.run(retain(row.staged_facts_json as string),
    row.confirmed_facts_json === null ? null : retain(row.confirmed_facts_json as string), row.rowid);
}

function view(database: ConversationDatabase, conversationId: string) {
  const deleted = database.db.prepare("SELECT deleted FROM conversations WHERE id=?").get(conversationId)?.deleted;
  const entries = deleted ? [] : database.entries(conversationId, true);
  const projection = reduceTranscriptProjection(entries);
  return { entries, projection };
}

function sourceResolver(database: ConversationDatabase, cache = new Map<string, ReturnType<typeof view>>()) {
  return (source: { conversationId: string; messageId: string }): string | undefined => {
    let current = cache.get(source.conversationId);
    if (!current) { current = view(database, source.conversationId); cache.set(source.conversationId, current); }
    if (!current.projection.state?.nodes.some(node => node.entryId === source.messageId)) return;
    const entry = current.entries.find(item => item.id === source.messageId);
    // Factual recall provenance must ultimately include user evidence, never tool output or internal notes.
    const text = entry?.kind === "user" ? entry.payload.text
      : entry?.kind === "turn_rewind" ? entry.payload.replacementUser?.text : undefined;
    return typeof text === "string" ? hash(JSON.stringify([entry!.id, entry!.revision ?? 0, text])) : undefined;
  };
}

function finalReply(database: ConversationDatabase, conversationId: string, assistantEntryId: string, cache?: Map<string, ReturnType<typeof view>>) {
  const current = cache?.get(conversationId) ?? view(database, conversationId);
  cache?.set(conversationId, current);
  const { entries, projection } = current;
  const node = projection.state?.nodes.find(item => item.entryId === assistantEntryId && item.kind === "assistant");
  const entry = entries.find(item => item.id === assistantEntryId);
  if (!node || entry?.kind !== "assistant" || entry.payload.visibility === "internal" || entry.payload.toolCalls?.length) return;
  const run = entry.runId && database.db.prepare("SELECT status FROM runs WHERE run_id=?").get(entry.runId);
  if (run && ["cancelled", "failed", "interrupted"].includes(run.status as string)) return;
  const sameTurn = projection.state!.nodes.filter(item => item.kind === "assistant" && item.messageId === node.messageId);
  if (sameTurn.at(-1)?.entryId !== assistantEntryId) return;
  const message = projection.messages.find(item => item.id === node.messageId);
  if (!message?.content.trim()) return;
  const receipt = entries.filter((item): item is Extract<TranscriptEntry, { kind: "delivery_receipt" }> =>
    item.kind === "delivery_receipt" && item.payload.assistantTurnId === entry.turnId)
    .sort((a, b) => (b.payload.revision ?? b.revision ?? 0) - (a.payload.revision ?? a.revision ?? 0) || b.seq - a.seq)[0];
  const interrupted = entries.some(item => item.kind === "interruption" && item.runId && item.runId === entry.runId);
  if (interrupted) return;
  return { entry, text: message.content, channel: message.channelSource, receipt };
}

function sourceCurrent(fact: PreparedMemoryMentionFact, resolve: ReturnType<typeof sourceResolver>): boolean {
  return fact.sources.length > 0 && fact.sources.length <= MAX_SOURCES
    && fact.sources.every(source => resolve(source) === source.fingerprint);
}

function confirm(database: ConversationDatabase, conversationId: string, assistantEntryId: string, desktop: boolean): void {
  const rows = database.db.prepare("SELECT * FROM memory_mention_turns WHERE conversation_id=? AND assistant_entry_id=?").all(conversationId, assistantEntryId);
  if (!rows.length) return;
  const reply = finalReply(database, conversationId, assistantEntryId);
  if (!reply) return;
  const resolve = sourceResolver(database);
  for (const row of rows) {
    const scope = row.recipient_scope as string;
    if (desktop ? scope !== "owner" || reply.channel || reply.receipt
      : !reply.channel || reply.channel.recipientScope !== scope || reply.channel.chatType === "group"
        || reply.receipt?.payload.status !== "delivered" || reply.receipt.payload.errorCode || reply.receipt.payload.channel !== reply.channel.channel) continue;
    const body = normalize(reply.text);
    const facts = (JSON.parse(row.staged_facts_json as string) as PreparedMemoryMentionFact[])
      .filter(fact => sourceCurrent(fact, resolve) && body.includes(normalize(fact.text)));
    // First successful visibility wins. Retries must not refresh the cooldown window.
    const order = row.confirmed_order ?? Number(database.db.prepare("SELECT COALESCE(MAX(confirmed_order),0)+1 AS n FROM memory_mention_turns").get()!.n);
    database.db.prepare("UPDATE memory_mention_turns SET confirmed_facts_json=?,body_hash=?,confirmed_order=? WHERE conversation_id=? AND assistant_entry_id=? AND recipient_scope=?")
      .run(JSON.stringify(facts), hash(reply.text), order, conversationId, assistantEntryId, scope);
  }
}

/** Called only after a durable CTA receipt append, including recovery delivery. */
export function observeMemoryMentionReceipt(database: ConversationDatabase, conversationId: string, receipt: TranscriptEntry): void {
  if (receipt.kind !== "delivery_receipt") return;
  ensureSchema(database);
  const entries = database.entries(conversationId, true, ["assistant"]);
  const last = entries.filter(entry => entry.turnId === receipt.payload.assistantTurnId).at(-1);
  if (last) confirm(database, conversationId, last.id, false);
}

export function runMemoryMentionCommand(database: ConversationDatabase, method: string, args: any[]): unknown {
  ensureSchema(database);
  if (method === "memoryMentions.prepare") {
    const input = args[0] as { recipientScope: string; facts: MemoryMentionFact[]; requested?: boolean };
    if (!scopeValid(input.recipientScope)) return [];
    const views = new Map<string, ReturnType<typeof view>>();
    const resolve = sourceResolver(database, views);
    const recent = database.db.prepare("SELECT * FROM memory_mention_turns WHERE recipient_scope=? AND confirmed_order IS NOT NULL ORDER BY confirmed_order DESC LIMIT ?")
      .all(input.recipientScope, RECENT_TURNS);
    const spoken = new Set<string>();
    for (const row of recent) {
      const reply = finalReply(database, row.conversation_id as string, row.assistant_entry_id as string, views);
      const valid = reply && hash(reply.text) === row.body_hash && (input.recipientScope === "owner" ? !reply.channel && !reply.receipt
        : reply.channel?.recipientScope === input.recipientScope && reply.receipt?.payload.status === "delivered" && !reply.receipt.payload.errorCode);
      if (!valid) continue;
      for (const fact of JSON.parse(row.confirmed_facts_json as string) as PreparedMemoryMentionFact[]) {
        if (sourceCurrent(fact, resolve)) spoken.add(fact.key);
      }
    }
    const result: PreparedMemoryMentionFact[] = [];
    // A typed fact is indivisible: a following sentence may limit or retract its first sentence.
    const units = (input.facts ?? []).slice(0, MAX_FACTS).map(fact => ({ ...fact,
      text: fact.text.replace(/^\s*[-*·]\s*/u, "").trim().replace(/^（简短线索）/u, ""),
    }));
    for (const fact of units) {
      const text = normalize(fact.text);
      if (fact.kind !== "fact" || text.length < 12 || text.length > 2000 || !fact.sources?.length || fact.sources.length > MAX_SOURCES) continue;
      const sources = [...new Map(fact.sources.map(source => [JSON.stringify([source.conversationId, source.messageId]), source])).values()]
        .map(source => ({ ...source, fingerprint: resolve(source) })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
      if (sources.some(source => !source.fingerprint)) continue;
      const key = hash(JSON.stringify([text, sources]));
      if (result.some(item => item.key === key)) continue;
      result.push({ key, text: fact.text, sources: sources as PreparedMemoryMentionFact["sources"],
        disposition: input.requested ? "requested" : spoken.has(key) ? "background" : "allowed" });
    }
    return result;
  }
  if (method === "memoryMentions.stage") {
    const turn = args[0] as MemoryMentionTurn;
    if (!scopeValid(turn.recipientScope) || !turn.conversationId || !turn.assistantEntryId) return;
    const resolve = sourceResolver(database);
    const facts = turn.facts.slice(0, MAX_FACTS).filter(fact => sourceCurrent(fact, resolve));
    database.db.prepare("INSERT OR IGNORE INTO memory_mention_turns(conversation_id,assistant_entry_id,recipient_scope,staged_facts_json) VALUES(?,?,?,?)")
      .run(turn.conversationId, turn.assistantEntryId, turn.recipientScope, JSON.stringify(facts));
    // Bounded derivative; dropping stale pending provenance simply leaves it unknown/allowed.
    database.db.prepare("DELETE FROM memory_mention_turns WHERE recipient_scope=? AND rowid NOT IN (SELECT rowid FROM memory_mention_turns WHERE recipient_scope=? ORDER BY rowid DESC LIMIT 128)").run(turn.recipientScope, turn.recipientScope);
    database.db.exec("DELETE FROM memory_mention_turns WHERE rowid NOT IN (SELECT rowid FROM memory_mention_turns ORDER BY rowid DESC LIMIT 4096)");
    return;
  }
  if (method === "memoryMentions.confirmDesktop") {
    confirm(database, args[0].conversationId, args[0].assistantEntryId, true);
    return;
  }
  throw new Error("MEMORY_MENTION_UNKNOWN_COMMAND");
}
