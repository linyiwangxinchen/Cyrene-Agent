import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ConversationDatabase, persisted, withoutStickerModelText, comparableRequestFacts } from "./conversation-database";
import { ConversationStoreError, diagnosticHash } from "./conversation-store-error";
import { reduceTranscriptProjection } from "../orchestrator/conversation-transcript-projection";
import type { CreateHarnessRunInput, HarnessRunSession, WorkDeliveryConfirmation } from "../orchestrator/harness/run-store";
import { retainWorkEvidence } from "../orchestrator/harness/check-history";
import { canConfirmWorkDelivery, WorkStateMachine, workEvidenceFingerprint } from "../orchestrator/harness/work-state-machine";
import { publicWorkStatus } from "../orchestrator/harness/work-status";

/** Only Work evidence used the unredacted retry key. Leave actual replay keys and all other run fields intact. */
function redactWorkEvidence(record: HarnessRunSession): boolean {
  if (record.schemaVersion !== 2 || !Array.isArray(record.workEvidence)) return false;
  let changed = false;
  for (const item of record.workEvidence) {
    if (!item || typeof item.fingerprint !== "string" || /^[a-f0-9]{64}$/.test(item.fingerprint)) continue;
    item.fingerprint = workEvidenceFingerprint(String(item.evidenceId));
    changed = true;
  }
  return changed;
}

export function importRuns(database: ConversationDatabase): void {
  if (!database.db.prepare("SELECT version FROM schema_migrations WHERE version=106").get()) {
    database.transaction(() => {
      const update = database.db.prepare("UPDATE runs SET record_json=? WHERE run_id=?");
      const rows = database.db.prepare("SELECT run_id,record_json FROM runs WHERE json_type(record_json,'$.workEvidence')='array'").all();
      for (const row of rows) {
        const record = JSON.parse(row.record_json as string) as HarnessRunSession;
        if (redactWorkEvidence(record)) update.run(JSON.stringify(record), row.run_id);
      }
      database.db.prepare("INSERT OR IGNORE INTO schema_migrations VALUES(106)").run();
    });
  }
  if (database.db.prepare("SELECT version FROM schema_migrations WHERE version=101").get())
    return;
  const directory = path.join(database.userDataRoot, "cyrene-runs", "sessions");
  let allValid = true;
  if (fs.existsSync(directory))
    for (const name of fs.readdirSync(directory)) {
      if (!name.endsWith(".json"))
        continue;
      try {
        let record: HarnessRunSession;
        try {
          record = JSON.parse(fs.readFileSync(path.join(directory, name), "utf8"));
        }
        catch {
          throw new ConversationStoreError("CONVERSATION_STORE_INTEGRITY_ERROR", { source: "legacy_run" });
        }
        if (![1, 2].includes(record.schemaVersion) || !record.conversationId || !record.runId || typeof record.createdAt !== "number"
          || !['running', 'interrupted', 'completed', 'cancelled', 'failed'].includes(record.status)) {
          throw new ConversationStoreError("CONVERSATION_STORE_INTEGRITY_ERROR", { source: "legacy_run" });
        }
        database.transaction(() => {
          if (database.db.prepare('SELECT deleted FROM conversations WHERE id=?').get(record.conversationId)?.deleted)
            return;
          database.ensure(record.conversationId);
          if (record.status === "running")
            record = { ...record, status: "interrupted", updatedAt: Date.now() };
          redactWorkEvidence(record);
          database.db.prepare("INSERT OR IGNORE INTO runs(run_id,conversation_id,status,record_json) VALUES(?,?,?,?)")
            .run(record.runId, record.conversationId, record.status, JSON.stringify(record));
        });
      }
      catch (error) {
        allValid = false;
        console.warn('[conversation-store] 保留无法导入的旧运行文件:', name, error);
      }
    }
  if (allValid)
    database.db.prepare("INSERT INTO schema_migrations VALUES(101)").run();
}
export interface DispatchReceipt {
  runId: string;
  status: string;
  duplicate: boolean;
  error?: string;
}
export function runCommand(database: ConversationDatabase, method: string, args: any[]): unknown {
  const db = database.db;
  if (method === "runs.bridgeInstructionExists") {
    return Boolean(db.prepare("SELECT 1 FROM conversation_requests WHERE conversation_id=? AND request_id=?").get(args[0], args[1])
      || db.prepare("SELECT 1 FROM transcript_entries WHERE conversation_id=? AND kind='user' AND turn_id=? LIMIT 1").get(args[0], args[1]));
  }
  if (method === "runs.bridgeHeads") {
    // One worker round trip for the authorized set. No replay of transcripts or
    // run payloads when looking for an active task behind pinned conversations.
    const select = db.prepare(`SELECT json_extract(c.record_json,'$.title') AS title,
      coalesce(json_extract(c.record_json,'$.mode'),'work') AS mode, c.id AS conversationId,
      coalesce(json_extract(r.record_json,'$.updatedAt'),json_extract(c.record_json,'$.updatedAt'),0) AS updatedAt,
      r.run_id AS runId, CASE WHEN r.status = 'running' AND json_extract(r.record_json,'$.workPhase.phase') = 'waiting_user'
        THEN 'waiting_user' ELSE coalesce(r.status,'idle') END AS status
      FROM conversations c LEFT JOIN runs r ON r.rowid = coalesce(
        (SELECT max(rowid) FROM runs WHERE conversation_id=c.id AND status IN ('prepared','running')),
        (SELECT max(rowid) FROM runs WHERE conversation_id=c.id))
      WHERE c.id=? AND c.record_json IS NOT NULL AND c.deleted=0`);
    return [...new Set<string>(args[0])].map(id => select.get(id)).filter(Boolean);
  }
  if (method === "runs.bridgeActive") {
    return Boolean(db.prepare("SELECT 1 FROM runs WHERE conversation_id=? AND run_id=? AND status IN ('prepared','running')").get(args[0], args[1]));
  }
  if(method==="runs.previousWork"){
    const row=db.prepare("SELECT record_json FROM runs WHERE conversation_id=? AND run_id<>? ORDER BY rowid DESC LIMIT 1").get(args[0],args[1]);
    if(!row)return;
    const prior=JSON.parse(row.record_json as string) as HarnessRunSession;
    if(prior.schemaVersion!==2 || !prior.workContract?.series || prior.status==="running")return;
    const {goal,constraints,series}=prior.workContract;
    // Never recover an edited/deleted user request from a stale run cache.
    const visible=reduceTranscriptProjection(database.entries(args[0],true)).messages
      .filter(message=>message.role==="user" && typeof message.content==="string").map(m=>m.content.trim());
    if(!visible.includes(goal.trim()) || (series.request && !visible.some(s=>s.startsWith(series.request!))) ||
       constraints.some(c=>c.source==="user" && !visible.some(s=>s.includes(c.text.replace(/^…|…$/gu,"")))))return;
    return prior;
  }
  if (method === "runs.bridgeLatest") {
    // Use the conversation index; never materialize every historical run for a status poll.
    const row = args[1]
      ? db.prepare("SELECT record_json FROM runs WHERE conversation_id=? AND run_id=?").get(args[0], args[1])
      : db.prepare(`SELECT record_json FROM runs WHERE rowid = coalesce(
          (SELECT max(rowid) FROM runs WHERE conversation_id=? AND status IN ('prepared','running')),
          (SELECT max(rowid) FROM runs WHERE conversation_id=?))`).get(args[0], args[0]);
    if (!row) return null;
    const run = JSON.parse(row.record_json as string);
    const entries = database.entries(args[0], true);
    const projection = reduceTranscriptProjection(entries);
    const ids = new Set(entries.filter(entry => entry.kind === "assistant" && entry.runId === run.runId).map(entry => entry.id));
    const ownedIds = new Set(entries.filter(entry => entry.kind === "assistant" && entry.runId).map(entry => entry.id));
    const messageIds = new Set(projection.state?.nodes.filter(node => node.kind === "assistant" && ids.has(node.entryId)).map(node => node.messageId));
    const canonicalIds = new Set(projection.state?.nodes.filter(node => node.kind === "assistant" && ownedIds.has(node.entryId)).map(node => node.messageId));
    const visible = [...projection.messages].reverse().find(message => message.role === "model"
      && (messageIds.has(message.id) || (!canonicalIds.has(message.id) && message.runSnapshot?.runId === run.runId)));
    return { runId: run.runId, status: run.status, updatedAt: run.updatedAt, work: publicWorkStatus(run),
      summary: (visible?.content || visible?.processMessages?.at(-1)?.content || "").slice(0, 1600),
      waitingUser: visible?.runSnapshot?.status === "waiting_user" };
  }
  if (method === "runs.cancelUnstartedRequest") {
    return database.transaction(() => {
      const request = db.prepare("SELECT run_id FROM conversation_requests WHERE conversation_id=? AND request_id=? AND dispatch_json IS NULL AND status='admitted'").get(args[0], args[1]);
      if (!request?.run_id) return false;
      runCommand(database, "runs.terminal", [request.run_id, "cancelled"]);
      return true;
    });
  }
  if (method === 'runs.failRequest')
    return database.transaction(() => {
      const request = db.prepare('SELECT * FROM conversation_requests WHERE conversation_id=? AND request_id=?').get(args[0], args[1]);
      if (request?.run_id && !request.dispatch_json && request.status === 'admitted')
        return runCommand(database, 'runs.terminal', [request.run_id, 'failed', Date.now(), args[2]]);
    });
  if (method === "runs.terminalSnapshots") {
    const [conversationId, refs] = args as [string, Array<{ messageId: string; runId?: string }>];
    // 页面退出后收到插话时，新回复可能从未写过展示快照。按会话和轮次索引
    // 查询实际的 assistant 记录，不从可见文本或消息编号猜测 runId。
    const byTurn = db.prepare(`SELECT json_extract(entry_json, '$.runId') AS run_id
      FROM transcript_entries WHERE conversation_id=? AND kind='assistant' AND turn_id=?
      ORDER BY seq DESC LIMIT 1`);
    const query = db.prepare("SELECT status,record_json FROM runs WHERE conversation_id=? AND run_id=?");
    const results = [];
    for (const ref of refs) {
      const runId = ref.runId ?? byTurn.get(conversationId, ref.messageId)?.run_id;
      if (typeof runId !== "string" || !runId) continue;
      const row = query.get(conversationId, runId);
      if (!row || !["completed", "failed", "cancelled"].includes(row.status as string)) continue;
      const record = JSON.parse(row.record_json as string) as HarnessRunSession;
      results.push({ messageId: ref.messageId, runId, updatedAt: record.completedAt ?? record.updatedAt,
        terminalStatus: row.status === "completed" ? "success" : row.status === "cancelled" ? "cancelled" : "runtime_error" });
    }
    return results;
  }
  if (method === "runs.all")
    return db.prepare("SELECT record_json FROM runs").all().map(row => JSON.parse(row.record_json as string));
  if (method === "runs.lookup" || method === "runs.admit") {
    const [conversationId, requestId, rawFacts, candidateRunId, drafts = []] = args;
    const facts = persisted(rawFacts);
    return database.transaction(() => {
      database.ensure(conversationId);
      const request = db.prepare("SELECT * FROM conversation_requests WHERE conversation_id=? AND request_id=?").get(conversationId, requestId);
      if (request?.status === 'rejected')
        throw new ConversationStoreError('REQUEST_IDEMPOTENCY_CONFLICT');
      if (request && !request.dispatch_json && facts.currentUser) {
        const saved = JSON.parse(request.payload_json as string);
        // 贴纸消息的模型文本会随版本演进：判等时剥离，最多是展示差异，绝不阻塞 run。
        if (!isDeepStrictEqual(withoutStickerModelText(saved.currentUser ?? saved), withoutStickerModelText(facts.currentUser)))
          throw new ConversationStoreError('REQUEST_IDEMPOTENCY_CONFLICT', { requestIdHash: diagnosticHash(requestId), inputHash: diagnosticHash(withoutStickerModelText(facts.currentUser)), existingHash: diagnosticHash(withoutStickerModelText(saved.currentUser ?? saved)) });
      }
      if (request?.dispatch_json && !isDeepStrictEqual(comparableRequestFacts(JSON.parse(request.dispatch_json as string)), comparableRequestFacts(facts))) {
        throw new ConversationStoreError("REQUEST_IDEMPOTENCY_CONFLICT", { requestIdHash: diagnosticHash(requestId), inputHash: diagnosticHash(comparableRequestFacts(facts)), existingHash: diagnosticHash(comparableRequestFacts(JSON.parse(request.dispatch_json as string))) });
      }
      if (request?.run_id && (request.dispatch_json || request.status !== 'admitted')) {
        return { runId: request.run_id, status: request.status, duplicate: true, ...(request.error_code ? { error: request.error_code } : {}) };
      }
      if (method === "runs.lookup")
        return null;
      const runId = request?.run_id as string | undefined ?? candidateRunId;
      const active = db.prepare("SELECT run_id FROM runs WHERE conversation_id=? AND status IN ('prepared','running')").get(conversationId);
      if (active && active.run_id !== runId)
        throw new ConversationStoreError("SESSION_RUN_ACTIVE", { runId: active.run_id });
      for (const draft of drafts)
        database.append(conversationId, draft);
      const now = Date.now();
      const record = { schemaVersion: 2, conversationId, runId, status: "prepared", createdAt: now, updatedAt: now };
      db.prepare("INSERT INTO runs(run_id,conversation_id,status,record_json,request_id) VALUES(?,?,'prepared',?,?) ON CONFLICT(run_id) DO UPDATE SET request_id=excluded.request_id")
        .run(runId, conversationId, JSON.stringify(record), requestId);
      db.prepare(`INSERT INTO conversation_requests(conversation_id,request_id,payload_json,dispatch_json,status,run_id)
    VALUES(?,?,?,?,'prepared',?) ON CONFLICT(conversation_id,request_id) DO UPDATE SET dispatch_json=excluded.dispatch_json,status='prepared',run_id=excluded.run_id,error_code=NULL`)
        .run(conversationId, requestId, JSON.stringify(facts), JSON.stringify(facts), runId);
      return { runId, status: "prepared", duplicate: false };
    });
  }
  if (method === "runs.create")
    return database.transaction(() => {
      const input = args[0] as CreateHarnessRunInput;
      if (!input.conversationId || !input.runId || input.runId.includes("\0"))
        throw new ConversationStoreError("HARNESS_RUN_INVALID_ID");
      database.ensure(input.conversationId);
      const existing = db.prepare("SELECT * FROM runs WHERE run_id=?").get(input.runId);
      if (existing && (existing.conversation_id !== input.conversationId || existing.status !== "prepared"))
        throw new ConversationStoreError("HARNESS_RUN_EXISTS");
      const now = args[1] ?? Date.now();
      const record = existing ? JSON.parse(existing.record_json as string) : {
        schemaVersion: 2,
        conversationId: input.conversationId,
        runId: input.runId,
        createdAt: now,
        ...(input.workContract ? { workContract: input.workContract } : {}),
        ...(input.workPhase ? { workPhase: input.workPhase } : {}),
      };
      if (input.workContract && !record.workContract) record.workContract = persisted(input.workContract);
      if (input.workPhase && !record.workPhase) record.workPhase = persisted(input.workPhase);
      record.status = "running";
      record.updatedAt = now;
      db.prepare(`INSERT INTO runs(run_id,conversation_id,status,record_json) VALUES(?,?,'running',?)
   ON CONFLICT(run_id) DO UPDATE SET status='running',record_json=excluded.record_json`).run(input.runId, input.conversationId, JSON.stringify(record));
      db.prepare("UPDATE conversation_requests SET status='running' WHERE run_id=?").run(input.runId);
      return record;
    });
  if (method === "runs.terminal")
    return database.transaction(() => {
      const [runId, status, at = Date.now(), error] = args;
      if (!['completed', 'cancelled', 'failed', 'interrupted'].includes(status))
        throw new ConversationStoreError('HARNESS_RUN_INVALID_STATUS');
      const row = db.prepare("SELECT * FROM runs WHERE run_id=?").get(runId);
      if (!row)
        throw new ConversationStoreError("HARNESS_RUN_NOT_FOUND");
      const record = JSON.parse(row.record_json as string);
      if (record.schemaVersion === 1)
        throw new ConversationStoreError('HARNESS_RUN_LEGACY_READ_ONLY');
      if (!["prepared", "running"].includes(row.status as string))
        return record;
      record.status = status;
      record.updatedAt = at;
      record.completedAt = at;
      db.prepare("UPDATE runs SET status=?,record_json=? WHERE run_id=?").run(status, JSON.stringify(record), runId);
      db.prepare("UPDATE conversation_requests SET status=?,error_code=? WHERE run_id=?").run(status, error ?? null, runId);
      return record;
    });
  if (method === "runs.confirmDelivery") {
    return database.transaction(() => {
      const [input, at] = args as [WorkDeliveryConfirmation, number];
      const row = db.prepare("SELECT record_json FROM runs WHERE run_id=? AND conversation_id=? AND status='completed'")
        .get(input.runId, input.conversationId);
      if (!row) throw new ConversationStoreError("WORK_DELIVERY_NOT_AVAILABLE");
      const record = JSON.parse(row.record_json as string) as HarnessRunSession;
      if (!canConfirmWorkDelivery(record) || record.runId !== input.runId || record.conversationId !== input.conversationId
        || record.workContract.contractId !== input.contractId || record.workContract.revision !== input.expectedRevision)
        throw new ConversationStoreError("WORK_DELIVERY_NOT_AVAILABLE");
      const machine = new WorkStateMachine(record.workContract, record.workPhase, record.workEvidence);
      const evidenceId = `${input.runId}:delivery:${input.expectedRevision}`;
      const evidence = machine.recordEvidence({
        evidenceId, runId: input.runId, kind: "user_confirmation", status: "passed", occurredAt: at,
        summary: "用户已确认本次交付", fingerprint: workEvidenceFingerprint(evidenceId),
        criterionIds: record.workContract.successCriteria.filter(item => item.required && item.kind === "user_confirmed" && item.status !== "passed").map(item => item.id),
      });
      record.workContract = machine.getContract();
      // The one host receipt is additional to the bounded tool history, so it cannot evict the proof just checked.
      record.workEvidence = [...(record.workEvidence ?? []), evidence];
      record.workPhase = machine.transition({
        target: "completed", source: "user", reason: "user_confirmed_delivery",
        expectedRevision: record.workPhase.revision, evidenceIds: [evidenceId], at,
      });
      record.updatedAt = at;
      db.prepare("UPDATE runs SET record_json=? WHERE run_id=?").run(JSON.stringify(record), record.runId);
      return record;
    });
  }
  if (method === "runs.workPhase") {
    return database.transaction(() => {
      const [runId, phase, at = Date.now()] = args;
      const row = db.prepare("SELECT record_json,status FROM runs WHERE run_id=?").get(runId);
      if (!row) throw new ConversationStoreError("HARNESS_RUN_NOT_FOUND");
      const record = JSON.parse(row.record_json as string);
      if (record.schemaVersion === 1) throw new ConversationStoreError("HARNESS_RUN_LEGACY_READ_ONLY");
      if (row.status !== "running" || record.workPhase?.revision >= phase.revision) return record;
      record.workPhase = persisted(phase);
      record.updatedAt = at;
      db.prepare("UPDATE runs SET record_json=? WHERE run_id=?").run(JSON.stringify(record), runId);
      return record;
    });
  }
  if (method === "runs.workEvidence") {
    return database.transaction(() => {
      const [runId, evidence, at = Date.now()] = args;
      const row = db.prepare("SELECT record_json FROM runs WHERE run_id=?").get(runId);
      if (!row) throw new ConversationStoreError("HARNESS_RUN_NOT_FOUND");
      const record = JSON.parse(row.record_json as string);
      if (record.schemaVersion === 1) throw new ConversationStoreError("HARNESS_RUN_LEGACY_READ_ONLY");
      if (record.status !== "running") return record;
      if (evidence.runId !== runId || typeof evidence.evidenceId !== "string")
        throw new ConversationStoreError("WORK_EVIDENCE_RUN_MISMATCH");
      const previous = Array.isArray(record.workEvidence) ? record.workEvidence : [];
      if (!previous.some((item: any) => item?.evidenceId === evidence?.evidenceId)) {
        const retained=retainWorkEvidence([...previous, { ...persisted(evidence), fingerprint: workEvidenceFingerprint(evidence.evidenceId) }]);
        record.workEvidence=retained.rows;
        if(retained.incomplete)record.workEvidenceIncomplete=true;
      }
      record.updatedAt = at;
      db.prepare("UPDATE runs SET record_json=? WHERE run_id=?").run(JSON.stringify(record), runId);
      return record;
    });
  }
  if (method === "runs.workContract") {
    return database.transaction(() => {
      const [runId, contract, at = Date.now()] = args;
      const row = db.prepare("SELECT record_json FROM runs WHERE run_id=?").get(runId);
      if (!row) throw new ConversationStoreError("HARNESS_RUN_NOT_FOUND");
      const record = JSON.parse(row.record_json as string);
      if (record.schemaVersion === 1) throw new ConversationStoreError("HARNESS_RUN_LEGACY_READ_ONLY");
      if (record.status !== "running" || record.workContract?.revision >= contract.revision) return record;
      if (contract.runId !== runId || contract.conversationId !== record.conversationId)
        throw new ConversationStoreError("WORK_CONTRACT_RUN_MISMATCH");
      record.workContract = persisted(contract);
      record.updatedAt = at;
      db.prepare("UPDATE runs SET record_json=? WHERE run_id=?").run(JSON.stringify(record), runId);
      return record;
    });
  }
  if (method === "runs.delete") {
    db.prepare("DELETE FROM runs WHERE conversation_id=?").run(args[0]);
    return;
  }
  throw new ConversationStoreError("CONVERSATION_DATABASE_UNKNOWN_COMMAND");
}
