import type { ConversationDatabase } from "./conversation-database";
import { reduceTranscriptProjection } from "../orchestrator/conversation-transcript-projection";
import type { MemoryPendingStore, PendingMemoryBatch, PendingMemoryTurn } from "../memory/memory-pending-types";
import type { MemorySourceLocator } from "../../shared/memory-governance";
import type { SocialExtractionInput } from "../social-context/types";
import type { SummaryMemoryTurnLookup } from "../memory/summary-memory-sources";
import { historyDependentMemoryEntries } from "../memory/memory-source-policy";
import { sameCompanionLine, type CompanionPairRef, type CompanionSourceRef, type CompanionSourceState, type LifeSourceRef } from "../../shared/companion-sources";
import { sameLifePair } from "../personal-life/source";

type ActiveSource = {
  userTurnId: string; userEntryId: string; assistantEntryId: string; historyDependent: boolean;
  userRevision?: number; userText?: string; assistantText?: string; position?: number;
};

/** Immutable transcript entry IDs are the source version; presentation patches are not evidence. */
function activeSources(database: ConversationDatabase, id: string, key: "user-turn" | "owner-assistant" | "companion-pair" = "user-turn") {
  const sources = new Map<string, ActiveSource>();
  if (database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(id)?.deleted) return sources;
  const entries = database.entries(id, true);
  const nodes = reduceTranscriptProjection(entries).state?.nodes ?? [];
  const historyDependent = historyDependentMemoryEntries(entries);
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const localTurnIds = key === "owner-assistant"
    ? new Set(entries.flatMap(entry => entry.kind === 'user' && entry.id.startsWith('user:v1:') ? [entry.turnId] : []))
    : undefined;
  const users = new Map(nodes.filter(node => node.kind === 'user' && node.turnId).map(node => [node.turnId!, node]));
  const runUsers = new Map<string, string>();
  for (const row of database.db.prepare('SELECT run_id,dispatch_json,payload_json FROM conversation_requests WHERE conversation_id=? AND run_id IS NOT NULL').all(id)) {
    const facts = JSON.parse((row.dispatch_json ?? row.payload_json) as string);
    const turnId = facts.currentUser?.turnId ?? facts.turnId;
    if (turnId) runUsers.set(row.run_id as string, turnId);
  }
  let user: (typeof nodes)[number] | undefined;
  const positions = key === "companion-pair" ? new Map<string, number>() : undefined;
  for (const node of nodes) {
    if (node.kind === 'user') {
      user = node;
      positions?.set(node.entryId, positions.size);
    }
    else if (node.kind === 'assistant') {
      // 插话也是 user 条目，但回复仍属于发起该 run 的用户；旧轨迹没有请求回执时沿用相邻关系。
      const origin = runUsers.get(byId.get(node.entryId)?.runId ?? '');
      const source = origin ? users.get(origin) : user;
      if (!source?.turnId) continue;
      let pair: Partial<ActiveSource> | undefined;
      if (key === "companion-pair") {
        const question = byId.get(source.entryId);
        const userText = question?.kind === "user" ? question.payload.text
          : question?.kind === "turn_rewind" ? question.payload.replacementUser?.text : undefined;
        const assistant = byId.get(node.entryId);
        if (!userText || assistant?.kind !== "assistant" || assistant.roundId === "proactive" || assistant.runId?.startsWith("proactive-intent-")
          || assistant.payload.visibility === "internal" || assistant.payload.internal
          || assistant.payload.toolCalls?.length || typeof assistant.payload.content !== "string" || !assistant.payload.content.trim()
          || historyDependent.has(node.entryId)) continue;
        pair = { userRevision: question?.revision ?? 1, userText, assistantText: assistant.payload.content,
          position: positions?.get(source.entryId) };
      }
      if (localTurnIds && !source.entryId.startsWith('user:v1:') &&
        !(byId.get(source.entryId)?.kind === 'turn_rewind' && localTurnIds.has(source.turnId))) continue;
      sources.set(key === "owner-assistant" ? node.entryId : source.turnId, {
        userTurnId: source.turnId, userEntryId: source.entryId, assistantEntryId: node.entryId,
        historyDependent: historyDependent.has(node.entryId),
        ...pair,
      });
    }
  }
  return sources;
}

/** Called in the same transaction as rewind/tombstone so counted, cached sources agree. */
export function reconcileMemoryTurns(database: ConversationDatabase, id: string): void {
  const rows = database.db.prepare('SELECT user_turn_id,user_entry_id,assistant_entry_id FROM memory_pending_turns WHERE conversation_id=? AND active=1').all(id);
  const socialJobs = database.db.prepare("SELECT job_id,user_entry_id,payload_json FROM memory_social_jobs WHERE conversation_id=? AND status='pending'").all(id);
  if (!rows.length && !socialJobs.length) return;
  const sources = activeSources(database, id);
  const invalidateSocial = database.db.prepare("UPDATE memory_social_jobs SET status='obsolete', payload_json=NULL WHERE job_id=?");
  for (const row of socialJobs) {
    const input = JSON.parse(row.payload_json as string) as SocialExtractionInput;
    const current = input.source && sources.get(input.source.userTurnId);
    if (!current || current.userEntryId !== row.user_entry_id || current.assistantEntryId !== input.source?.assistantEntryId) {
      invalidateSocial.run(row.job_id!);
    }
  }
  const invalidate = database.db.prepare('UPDATE memory_pending_turns SET active=0,payload_json=NULL WHERE conversation_id=? AND user_turn_id=?');
  for (const row of rows) {
    const source = sources.get(row.user_turn_id as string);
    if (!source || source.userEntryId !== row.user_entry_id || source.assistantEntryId !== row.assistant_entry_id) {
      invalidate.run(id, row.user_turn_id!);
    }
  }
}

function roundCount(database: ConversationDatabase): number {
  return Number(database.db.prepare('SELECT legacy_count FROM memory_scheduler_state WHERE id=1').get()?.legacy_count ?? 0)
    + Number(database.db.prepare('SELECT COUNT(*) AS n FROM memory_pending_turns WHERE active=1').get()!.n);
}

function current(database: ConversationDatabase, turns: PendingMemoryTurn[]): boolean {
  for (const id of new Set(turns.map(turn => turn.conversationId))) reconcileMemoryTurns(database, id);
  return turns.every(turn => {
    const row = database.db.prepare('SELECT * FROM memory_pending_turns WHERE conversation_id=? AND user_turn_id=? AND active=1')
      .get(turn.conversationId, turn.userTurnId);
    return row?.seq === turn.seq && row.user_entry_id === turn.userEntryId && row.assistant_entry_id === turn.assistantEntryId;
  });
}

export function runMemoryCommand(database: ConversationDatabase, method: string, args: any[]): unknown {
  if (method === 'memory.companionPairs' || method === 'memory.lifeSources') {
    const refs = args[0] as (CompanionPairRef | LifeSourceRef)[];
    if (!Array.isArray(refs) || refs.length > 500 || refs.some(ref => !ref || !Number.isSafeInteger(ref.userRevision)
      || ref.userRevision < 1 || [ref.conversationId, ref.userTurnId, ref.userEntryId, ref.assistantEntryId].some(
        id => typeof id !== "string" || !id || id.length > 256))) throw new Error("COMPANION_PAIR_LOOKUP_INVALID");
    const views = new Map<string, ReturnType<typeof activeSources>>();
    return refs.map(ref => {
      if (!views.has(ref.conversationId)) views.set(ref.conversationId, activeSources(database, ref.conversationId, "companion-pair"));
      const pair = views.get(ref.conversationId)?.get(ref.userTurnId);
      if(!pair || pair.userEntryId !== ref.userEntryId || pair.userRevision !== ref.userRevision ||
        pair.position === undefined || pair.assistantEntryId !== ref.assistantEntryId)return false;
      if(method==="memory.lifeSources"){
        return "key" in ref && Number.isSafeInteger(ref.at) && /^[a-f0-9]{64}$/u.test(ref.key) &&
          (ref.channel==="desktop" || ref.channel==="web") && sameLifePair(ref,pair.userText,pair.assistantText);
      }
      return "userText" in ref && !ref.webRunId && sameCompanionLine(pair.userText, ref.userText) &&
        sameCompanionLine(pair.assistantText, ref.assistantText) && { position: pair.position };
    });
  }
  if (method === 'memory.companionSources') {
    const lookups = args[0] as CompanionSourceRef[];
    if (!Array.isArray(lookups) || lookups.length > 20000 || lookups.some(source => !source
      || [source.conversationId, source.userTurnId].some(id => typeof id !== 'string' || !id || id.length > 256)
      || (source.userEntryId !== undefined && (typeof source.userEntryId !== 'string' || !source.userEntryId || source.userEntryId.length > 256))
      || (source.userRevision !== undefined && (!Number.isSafeInteger(source.userRevision) || source.userRevision < 1)))) {
      throw new Error('COMPANION_SOURCE_LOOKUP_INVALID');
    }
    const conversations = new Map<string, { deleted: boolean; exists: boolean; entries: ReturnType<ConversationDatabase['entries']>;
      nodes: NonNullable<ReturnType<typeof reduceTranscriptProjection>['state']>['nodes'] }>();
    return lookups.map((source): CompanionSourceState => {
      let view = conversations.get(source.conversationId);
      if (!view) {
        const row = database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(source.conversationId);
        const entries = row && !row.deleted ? database.entries(source.conversationId, true) : [];
        view = { deleted: !!row?.deleted, exists: !!row, entries, nodes: reduceTranscriptProjection(entries).state?.nodes ?? [] };
        conversations.set(source.conversationId, view);
      }
      if (view.deleted) return { state: 'retracted' };
      if (!view.exists) return { state: 'unknown' };
      const node = view.nodes.find(item => item.kind === 'user' && item.turnId === source.userTurnId);
      const entry = node && view.entries.find(item => item.id === node.entryId);
      const known = view.entries.some(item => item.id === source.userEntryId || item.turnId === source.userTurnId
        || (item.kind === 'turn_rewind' && item.payload.anchorUserTurnId === source.userTurnId));
      if (!entry) return { state: known ? 'retracted' : 'unknown' };
      const revision = entry.revision ?? 1;
      if (source.userEntryId && source.userEntryId !== entry.id || source.userRevision !== undefined && source.userRevision !== revision) return { state: 'retracted' };
      // Old records without an entry ID remain usable only for an untouched original user turn.
      // Never attach an old preference to a replacement message merely because its turn ID is reused.
      if (!source.userEntryId && entry.kind !== 'user') return { state: 'retracted' };
      return { state: 'active', userEntryId: entry.id, userRevision: revision };
    });
  }
  if (method === 'memory.activeSourceFacts') {
    const lookups = args[0] as readonly MemorySourceLocator[];
    const factsByConversation = new Map<string, Map<string, { at: number; text: string; role: "user" | "assistant" }>>();
    return lookups.map(({ conversationId, messageId }) => {
      let facts = factsByConversation.get(conversationId);
      if (!facts) {
        facts = new Map();
        const deleted = database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(conversationId)?.deleted;
        if (!deleted) {
          const entries = database.entries(conversationId, true);
          const active = new Set(reduceTranscriptProjection(entries).state?.nodes.map(node => node.entryId));
          const historyDependent = historyDependentMemoryEntries(entries);
          for (const entry of entries) {
            if (!active.has(entry.id) || historyDependent.has(entry.id)) continue;
            const text = entry.kind === 'user' ? entry.payload.text
              : entry.kind === 'turn_rewind' ? entry.payload.replacementUser?.text
              : entry.kind === 'assistant' && entry.payload.visibility !== 'internal' && typeof entry.payload.content === 'string' ? entry.payload.content
              : undefined;
            if (text !== undefined) facts.set(entry.id, { at: entry.at, text: text.slice(0, 4_000), role: entry.kind === "assistant" ? "assistant" : "user" });
          }
        }
        factsByConversation.set(conversationId, facts);
      }
      return facts.get(messageId);
    });
  }
  if (method === 'memory.socialRecord') {
    const input = args[0] as SocialExtractionInput;
    if (!input.source || !input.memoryScope) return undefined;
    const source = activeSources(database, input.conversationId).get(input.source.userTurnId);
    if (!source || source.assistantEntryId !== input.source.assistantEntryId) return undefined;
    const id = JSON.stringify([input.conversationId, input.memoryScope, source.userEntryId, source.assistantEntryId]);
    database.db.prepare("INSERT OR IGNORE INTO memory_social_jobs VALUES(?,?,?,?,'pending')")
      .run(id, input.conversationId, source.userEntryId, JSON.stringify({ ...input, retrievedAtoms: [] }));
    return database.db.prepare("SELECT status FROM memory_social_jobs WHERE job_id=?").get(id)?.status === 'pending' ? id : undefined;
  }
  if (method === 'memory.socialPending') {
    const ids = database.db.prepare("SELECT DISTINCT conversation_id FROM memory_social_jobs WHERE status='pending'").all();
    for (const row of ids) reconcileMemoryTurns(database, row.conversation_id as string);
    return database.db.prepare("SELECT job_id,payload_json FROM memory_social_jobs WHERE status='pending' ORDER BY rowid").all()
      .map(row => ({ id: row.job_id as string, input: JSON.parse(row.payload_json as string) as SocialExtractionInput }));
  }
  if (method === 'memory.socialComplete') {
    database.db.prepare("UPDATE memory_social_jobs SET status='completed', payload_json=NULL WHERE job_id=? AND status='pending'").run(args[0]);
    return;
  }
  if (method === 'memory.socialDiscardPending') {
    database.db.prepare("UPDATE memory_social_jobs SET status='obsolete', payload_json=NULL WHERE status='pending'").run();
    return;
  }
  if (method === 'memory.activeUserEntry') {
    const [conversationId, userTurnId] = args as [string, string];
    if (database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(conversationId)?.deleted) return undefined;
    return reduceTranscriptProjection(database.entries(conversationId, true)).state?.nodes
      .find(node => node.kind === 'user' && node.turnId === userTurnId)?.entryId;
  }
  if (method === 'memory.activeSourcePair') {
    const [conversationId, userTurnId, assistantEntryId] = args as [string, string, string];
    const source = activeSources(database, conversationId).get(userTurnId);
    return source?.assistantEntryId === assistantEntryId ? source?.userEntryId : undefined;
  }
  if (method === 'memory.summarySources') {
    const lookups = args[0] as SummaryMemoryTurnLookup[];
    const byConversation = new Map<string, ReturnType<typeof activeSources>>();
    return lookups.map(({ conversationId, userTurnId, assistantEntryId }) => {
      if (!byConversation.has(conversationId)) byConversation.set(conversationId, activeSources(database, conversationId, "owner-assistant"));
      const source = byConversation.get(conversationId)?.get(assistantEntryId);
      return source?.userTurnId === userTurnId && !source.historyDependent ? source.userEntryId : undefined;
    });
  }
  if (method === 'memory.activeSources') {
    const lookups = args[0] as MemorySourceLocator[];
    const ownerOnly = args[1] === true;
    const activeByConversation = new Map<string, Set<string>>();
    const globalChannelSources = new Map<string, Set<string>>();
    return lookups.filter(({ conversationId, messageId }) => {
      if (ownerOnly && !messageId.startsWith('user:v1:')) {
        if (!messageId.startsWith('channel:')) return false;
        if (!globalChannelSources.has(conversationId)) {
          // 全局三层写入账本保留已获准的来源；不能仅凭 channel 前缀接受任意渠道历史。
          reconcileMemoryTurns(database, conversationId);
          const rows = database.db.prepare('SELECT user_entry_id FROM memory_pending_turns WHERE conversation_id=? AND active=1').all(conversationId);
          globalChannelSources.set(conversationId, new Set(rows.map(row => row.user_entry_id as string)));
        }
        if (!globalChannelSources.get(conversationId)!.has(messageId)) return false;
      }
      if (!activeByConversation.has(conversationId)) {
        const deleted = database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(conversationId)?.deleted;
        const nodes = deleted ? [] : reduceTranscriptProjection(database.entries(conversationId, true)).state?.nodes ?? [];
        activeByConversation.set(conversationId, new Set(nodes.filter(node => node.kind === 'user').map(node => node.entryId)));
      }
      return activeByConversation.get(conversationId)!.has(messageId);
    });
  }
  if (method === 'memory.record') {
    const [turn, legacyCount] = args as [Parameters<MemoryPendingStore['record']>[0], number];
    database.db.prepare('INSERT OR IGNORE INTO memory_scheduler_state(id,legacy_count) VALUES(1,?)').run(Math.max(0, legacyCount));
    reconcileMemoryTurns(database, turn.conversationId);
    const source = activeSources(database, turn.conversationId).get(turn.userTurnId);
    // A delayed completion after a rewind/delete must not resurrect its old reply.
    if (!source || source.assistantEntryId !== turn.assistantEntryId) return { roundCount: roundCount(database), added: false };
    const old = database.db.prepare('SELECT * FROM memory_pending_turns WHERE conversation_id=? AND user_turn_id=?').get(turn.conversationId, turn.userTurnId);
    if (old?.active && old.user_entry_id === source.userEntryId && old.assistant_entry_id === source.assistantEntryId) {
      return { roundCount: roundCount(database), added: false, seq: Number(old.seq) };
    }
    database.db.prepare(`INSERT INTO memory_pending_turns(conversation_id,user_turn_id,user_entry_id,assistant_entry_id,payload_json,active,processed)
      VALUES(?,?,?,?,?,1,0) ON CONFLICT(conversation_id,user_turn_id) DO UPDATE SET
      user_entry_id=excluded.user_entry_id,assistant_entry_id=excluded.assistant_entry_id,payload_json=excluded.payload_json,active=1,processed=0`)
      .run(turn.conversationId, turn.userTurnId, source.userEntryId, turn.assistantEntryId,
        JSON.stringify({ userInput: turn.userInput, assistantReply: source.historyDependent ? "" : turn.assistantReply }));
    const row = database.db.prepare('SELECT seq FROM memory_pending_turns WHERE conversation_id=? AND user_turn_id=?').get(turn.conversationId, turn.userTurnId)!;
    return { roundCount: roundCount(database), added: !old, seq: Number(row.seq) };
  }
  if (method === 'memory.listReady') {
    const options = (args[0] ?? {}) as { includePartial?: boolean; limit?: number; excludeConversationIds?: string[] };
    const excluded = Array.isArray(options.excludeConversationIds) ? options.excludeConversationIds.filter(id => typeof id === 'string').slice(0, 1000) : [];
    const limit = Number.isInteger(options.limit) ? Math.max(1, Math.min(100, options.limit!)) : 100;
    const ids = database.db.prepare('SELECT DISTINCT conversation_id FROM memory_pending_turns WHERE active=1 AND processed=0').all();
    for (const row of ids) reconcileMemoryTurns(database, row.conversation_id as string);
    return database.db.prepare(`SELECT conversation_id,MAX(seq) AS through_seq FROM memory_pending_turns
      WHERE active=1 AND processed=0 ${excluded.length ? `AND conversation_id NOT IN (${excluded.map(() => '?').join(',')})` : ''}
      GROUP BY conversation_id HAVING COUNT(*)>=? ORDER BY MIN(seq) LIMIT ?`).all(...excluded, options.includePartial === true ? 1 : 6, limit)
      .map(row => ({ conversationId: row.conversation_id as string, throughSeq: Number(row.through_seq) }));
  }
  if (method === 'memory.batch') {
    const id = args[0] as string;
    reconcileMemoryTurns(database, id);
    const rows = database.db.prepare('SELECT * FROM memory_pending_turns WHERE conversation_id=? AND active=1 AND processed=0 AND seq<=? ORDER BY seq LIMIT 6').all(id, args[1] ?? Number.MAX_SAFE_INTEGER);
    if (rows.length < (args[2]?.includePartial === true ? 1 : 6)) return null;
    const prior = database.db.prepare('SELECT * FROM memory_pending_turns WHERE conversation_id=? AND active=1 AND processed=1 AND payload_json IS NOT NULL AND seq<? ORDER BY seq DESC LIMIT 2').all(id, rows[0].seq!);
    const decode = (row: (typeof rows)[number]): PendingMemoryTurn => ({
      ...JSON.parse(row.payload_json as string), seq: Number(row.seq), conversationId: id,
      userTurnId: row.user_turn_id as string, userEntryId: row.user_entry_id as string, assistantEntryId: row.assistant_entry_id as string,
    });
    return { turns: [...prior.reverse(), ...rows].map(decode), pending: rows.map(decode) } satisfies PendingMemoryBatch;
  }
  if (method === 'memory.current') return current(database, args[0]);
  if (method === 'memory.consume') {
    const batch = args[0] as PendingMemoryBatch;
    if (!current(database, batch.turns)) return false;
    for (const turn of batch.pending) database.db.prepare('UPDATE memory_pending_turns SET processed=1 WHERE seq=?').run(turn.seq);
    const id = batch.pending[0].conversationId;
    // Keep two processed turns for overlap. The small identity ledger remains for round counting.
    database.db.prepare(`UPDATE memory_pending_turns SET payload_json=NULL WHERE conversation_id=? AND processed=1
      AND seq NOT IN (SELECT seq FROM memory_pending_turns WHERE conversation_id=? AND active=1 AND processed=1 ORDER BY seq DESC LIMIT 2)`).run(id, id);
    return true;
  }
  if (method === 'memory.count') return roundCount(database);
  throw new Error('CONVERSATION_DATABASE_UNKNOWN_COMMAND');
}
