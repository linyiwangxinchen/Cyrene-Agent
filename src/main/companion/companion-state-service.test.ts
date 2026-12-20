import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeConversationDatabases, getConversationDatabase } from "../storage/conversation-database-client";
import { createCompanionStateService, createInMemoryCompanionStateService } from "./companion-state-service";
import { createInitialCompanionState } from "./companion-state-reducer";
import { RelationshipLogStore } from "../relationship/relationship-log-core";
import { createCompanionLifeStore } from "../proactive/companion-life";

const roots: string[] = [];

async function temporaryRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-projection-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await closeConversationDatabases();
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })));
});

describe("companion state service", () => {
  it("reduces interactions and keeps prompt context bounded", async () => {
    const service = createInMemoryCompanionStateService();
    const before = await service.getSnapshot();
    const after = await service.recordInteraction({ conversationId: "conv", runId: "run", outcome: "success", correlationId: "run" });
    expect(after.revision).toBe(before.revision + 1);
    expect(after.life.boredom).toBeLessThan(before.life.boredom);
    expect((await service.getPromptContext()).length).toBeLessThanOrEqual(4096);
  });

  it("persists a snapshot and event in the shared SQLite database", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-companion-"));
    roots.push(root);
    const first = createCompanionStateService(root, "Asia/Shanghai");
    const saved = await first.recordInteraction({ conversationId: "conv", runId: "run", outcome: "success", correlationId: "run" });
    expect(saved.revision).toBe(1);
    const second = createCompanionStateService(root, "Asia/Shanghai");
    expect((await second.getSnapshot()).revision).toBe(1);
    expect((await second.getSnapshot()).life.lastInteractionAt).not.toBeNull();
  });

  it("replays the complete cold-start state from events without a snapshot or the original timezone", async () => {
    const root = await temporaryRoot();
    const first = createCompanionStateService(root, "Europe/Berlin");
    const saved = await first.recordWorld({ sourceRevision: 7, correlationId: "world:7" });
    await closeConversationDatabases();
    const db = new DatabaseSync(path.join(root, "cyrene.sqlite"));
    try { db.exec("DELETE FROM companion_state_snapshots"); } finally { db.close(); }
    const afterRestart = createCompanionStateService(root, "Asia/Shanghai");
    expect(await afterRestart.rebuild()).toStrictEqual(saved);
  });

  it("coordinates conversation episodes, desires, attention, world and work facts", async () => {
    const service = createInMemoryCompanionStateService();
    await service.recordConversationTurn({ conversationId: "conv", runId: "run-1", outcome: "success", mode: "chat", summary: "用户说今天完成了整理，昔涟回应了鼓励。" });
    await service.recordDesire({ id: "desire:connection", kind: "connection", summary: "想继续陪用户聊一会儿", strength: 0.7, correlationId: "desire:1" });
    await service.recordThread({ thread: { id: "followup:1", kind: "followup", summary: "明天继续问问整理进展", status: "active", lastTouchedAt: Date.now(), source: "relationship" }, correlationId: "thread:1" });
    await service.recordCommitment({ commitment: { id: "commitment:1", summary: "整理后复盘", status: "open" }, correlationId: "commitment:1" });
    await service.recordWorld({ sourceRevision: 9, currentActivity: "在静海庭整理便签", timeBlock: "afternoon", activeIdeaIds: ["idea:1"], correlationId: "world:9" });
    await service.recordWorkOutcome({ runId: "work-1", goal: "完成项目实现", status: "completed", summary: "测试通过并完成交付", criterionIds: ["tests"], correlationId: "work:1" });
    const state = await service.getSnapshot();
    expect(state.episodes.some(item => item.id === "conversation:run-1")).toBe(true);
    expect(state.episodes.some(item => item.id === "work:work-1")).toBe(true);
    expect(state.desires[0]).toMatchObject({ id: "desire:connection", status: "active" });
    expect(state.attention.unresolvedThreads).toHaveLength(1);
    expect(state.attention.pendingCommitments).toHaveLength(1);
    expect(state.world).toMatchObject({ currentActivity: "在静海庭整理便签", activeIdeaIds: ["idea:1"] });
    expect(await service.getPromptContext()).toBe("");
    expect(JSON.stringify(state)).not.toContain("用户说今天完成了整理");
    expect(await service.rebuild()).toStrictEqual(state);
  });

  it("serializes concurrent subsystem events without revision conflicts", async () => {
    const service = createInMemoryCompanionStateService();
    await Promise.all([
      service.recordMoment({ momentId: "moment:1", status: "pending", correlationId: "moment:1" }),
      service.recordWorld({ sourceRevision: 1, currentActivity: "整理档案", correlationId: "world:1" }),
      service.recordEpisode({ id: "episode:1", kind: "world", summary: "记录一段生活", correlationId: "episode:1" }),
    ]);
    const state = await service.getSnapshot();
    expect(state.revision).toBe(3);
    expect(state.initiative.pendingMomentIds).toContain("moment:1");
    expect(state.world.currentActivity).toBe("整理档案");
  });

  it("advances life over elapsed time and marks overdue commitments", async () => {
    const service = createInMemoryCompanionStateService();
    const initial = await service.getSnapshot();
    await service.recordCommitment({
      commitment: { id: "commitment:due", summary: "检查验收结果", status: "open", dueAt: initial.generatedAt + 30 * 60_000 },
      correlationId: "commitment:due",
    });
    const before = await service.getSnapshot();
    const advanced = await service.advance({ now: before.generatedAt + 2 * 3_600_000, reason: "test_clock", correlationId: "clock:test" });
    expect(advanced.life.energy).toBeLessThan(before.life.energy);
    expect(advanced.life.boredom).toBeGreaterThan(before.life.boredom);
    expect(advanced.attention.pendingCommitments[0]).toMatchObject({ id: "commitment:due", status: "overdue" });
    const activityChanged = await service.advance({
      now: advanced.generatedAt + 10 * 60_000,
      currentActivity: "整理验收记录",
      correlationId: "clock:test",
    });
    expect(activityChanged.life.activity).toBe("整理验收记录");
    expect(activityChanged.life.activitySince).toBe(activityChanged.generatedAt);
  });

  it("projects Work phases and evidence into unresolved attention and life episodes", async () => {
    const service = createInMemoryCompanionStateService();
    await service.recordWorkPhase({
      runId: "work-phase-1",
      phase: "waiting_user",
      revision: 3,
      reason: "需要用户确认部署窗口",
      nextAction: "等待用户确认",
      blockerCount: 1,
      correlationId: "work-phase-1:phase:3",
    });
    await service.recordWorkEvidence({
      runId: "work-phase-1",
      evidenceId: "evidence:tests",
      status: "passed",
      summary: "自动化测试全部通过",
      criterionIds: ["tests-pass"],
      correlationId: "work-phase-1:evidence:tests",
    });
    let state = await service.getSnapshot();
    expect(state.attention.unresolvedThreads).toContainEqual(expect.objectContaining({ id: "work:work-phase-1", status: "waiting_user" }));
    expect(state.episodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "work:work-phase-1", status: "open" }),
      expect.objectContaining({ id: "work:work-phase-1:evidence:evidence:tests", status: "resolved" }),
    ]));

    await service.recordWorkPhase({
      runId: "work-phase-1",
      phase: "completed",
      revision: 4,
      reason: "用户确认后完成部署",
      blockerCount: 0,
      correlationId: "work-phase-1:phase:4",
    });
    state = await service.getSnapshot();
    expect(state.attention.unresolvedThreads).not.toContainEqual(expect.objectContaining({ id: "work:work-phase-1" }));
    expect(state.episodes).toContainEqual(expect.objectContaining({ id: "work:work-phase-1", status: "resolved" }));
  });

  it("keeps Work desires when relationship projections are refreshed", async () => {
    const service = createInMemoryCompanionStateService();
    await service.recordWorkOutcome({ runId: "work-retained", goal: "保留完成愿望", status: "waiting_user", summary: "等待确认", correlationId: "work-retained" });
    await service.recordWorkPhase({ runId: "work-retained", phase: "waiting_user", revision: 3 });
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-companion-retain-"));
    roots.push(root);
    const relationship = new RelationshipLogStore(path.join(root, "relationship.json"));
    let snapshot = await relationship.snapshot();
    snapshot = await relationship.command({ type: "followup_save", expectedRevision: snapshot.revision, topic: "跟进保留测试", conversationId: "conv", nextEligibleAt: Date.now() + 60_000 });
    await service.reconcileRelationshipSnapshot(snapshot, `relationship:${snapshot.revision}`);
    const state = await service.getSnapshot();
    expect(state.desires).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "work:work-retained", source: "work-contract" }),
      expect.objectContaining({ id: `followup:${snapshot.followups?.[0]?.id}` }),
    ]));
    expect(state.attention.unresolvedThreads).toContainEqual(expect.objectContaining({ id: "work:work-retained", status: "waiting_user" }));
    const cleared = await service.reconcileRelationshipSnapshot({ ...snapshot, revision: snapshot.revision + 1, followups: [] });
    expect(cleared.attention.unresolvedThreads.map(item => item.id)).toEqual(["work:work-retained"]);
    const late = await service.reconcileRelationshipSnapshot(snapshot, "late");
    expect(late.attention.unresolvedThreads).toEqual(cleared.attention.unresolvedThreads);
    expect(await service.rebuild()).toStrictEqual(late);
  });

  it("ignores a late Work phase callback with an older revision", async () => {
    const service = createInMemoryCompanionStateService();
    await service.recordWorkPhase({ runId: "work-order", phase: "completed", revision: 4, reason: "完成", correlationId: "work-order:phase:4" });
    await service.recordWorkPhase({ runId: "work-order", phase: "executing", revision: 2, reason: "迟到的旧回调", correlationId: "work-order:phase:2" });
    const state = await service.getSnapshot();
    expect(state.episodes).toContainEqual(expect.objectContaining({ id: "work:work-order", status: "resolved", summary: "完成" }));
    expect(state.attention.unresolvedThreads).not.toContainEqual(expect.objectContaining({ id: "work:work-order" }));
    expect(state.workPhaseRevisions?.["work-order"]).toBe(4);
  });

  it("reconciles relationship followups and commitments as a replaceable projection", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-companion-relation-"));
    roots.push(root);
    const relationship = new RelationshipLogStore(path.join(root, "relationship.json"));
    let snapshot = await relationship.snapshot();
    snapshot = await relationship.command({ type: "followup_save", expectedRevision: snapshot.revision, topic: "跟进睡眠", conversationId: "conv", nextEligibleAt: Date.now() + 60_000 });
    snapshot = await relationship.command({ type: "commitment_save", expectedRevision: snapshot.revision, promise: "补上测试证据", conversationId: "conv" });
    const service = createInMemoryCompanionStateService();
    await service.reconcileRelationshipSnapshot(snapshot, `relationship:${snapshot.revision}`);
    let state = await service.getSnapshot();
    expect(state.attention.unresolvedThreads.map(item => item.summary)).toContain("跟进");
    expect(state.attention.pendingCommitments.map(item => item.summary)).toContain("承诺");
    expect(JSON.stringify(state)).not.toMatch(/跟进睡眠|补上测试证据/);
    const followupId = snapshot.followups?.[0]?.id;
    const commitmentId = snapshot.commitments?.[0]?.id;
    snapshot = await relationship.command({ type: "followup_status", expectedRevision: snapshot.revision, id: followupId!, conversationId: "conv", status: "completed" });
    const cleared = await relationship.command({ type: "commitment_status", expectedRevision: snapshot.revision, id: commitmentId!, status: "cancelled" });
    await service.reconcileRelationshipSnapshot(cleared, `relationship:${cleared.revision}`);
    state = await service.getSnapshot();
    expect(state.attention.unresolvedThreads).toEqual([]);
    expect(state.attention.pendingCommitments).toEqual([]);
  });

  it("keeps raw conversation, Work and initiative text out of both stored projections and public context", async () => {
    const root = await temporaryRoot();
    const service = createCompanionStateService(root);
    const marker = "UNVERIFIED_TEXT";
    const relationship = { ...(await service.getSnapshot()).relationship, innerLifeEnabled: true, userLabel: marker,
      sharedGoals: [marker], boundaries: [marker], tasteNotes: [marker], milestones: [marker] };
    await service.recordRelationship({ relationship, sourceRevision: 1, correlationId: "rel:1" });
    await service.recordAffect({ affect: { ...(await service.getSnapshot()).affect, lastEventIds: [marker] }, sourceRevision: 1, correlationId: "affect:1" });
    await service.recordCommitment({ commitment: { id: "promise", status: "open", summary: marker }, correlationId: "promise" });
    await service.recordThread({ thread: { id: "thread", kind: "followup", status: "active", summary: marker, lastTouchedAt: 10, source: "relationship" }, correlationId: "followup" });
    await service.recordConversationTurn({ conversationId: "private-a", runId: "r1", outcome: "success", summary: marker });
    await service.recordEpisode({ kind: "conversation", id: "private-a", summary: marker, correlationId: "old:conversation" });
    await service.recordWorkPhase({ runId: "run", phase: "executing", reason: marker, nextAction: marker, revision: 1 });
    await service.recordWorkEvidence({ runId: "run", status: "failed", evidenceId: "test", summary: marker });
    await service.recordWorkOutcome({ runId: "run", status: "waiting_user", goal: marker, summary: marker });
    await service.recordInitiativeDecision({ opportunityId: "opp", decision: "allow", reason: marker, correlationId: "opp" });
    await service.recordDesire({ id: "initiative:opp", kind: "care", summary: marker, correlationId: "opp" });
    const snapshot = await service.getSnapshot();
    expect(snapshot.initiative.pendingMomentIds).toEqual([]);
    const database = getConversationDatabase(root);
    const events = await database.call("companion.events", "local-user");
    expect(JSON.stringify([snapshot, events])).not.toContain(marker);
    expect(await service.rebuild()).toStrictEqual(snapshot);
    await service.recordEpisode({ kind: "world", id: "world", summary: "PRIVATE_WORLD", correlationId: "world:activity" });
    expect(JSON.stringify(await service.rebuild())).not.toContain("PRIVATE_WORLD");
    const prompt = await service.getPromptContext();
    expect(prompt.length).toBeGreaterThan(0);
    expect(prompt).not.toMatch(/revision|\d|PRIVATE_WORLD|private-a|UNVERIFIED_TEXT/);
    expect(await service.getPromptContext("peer")).toBe("");
    expect(Object.keys(await service.getPublicSnapshot()).sort()).toEqual(["life", "revision"]);
    for (const [index, patch] of [{ paused: true }, { recordHistory: false }, { conversationContinuity: "off" as const }, { innerLifeEnabled: false }].entries()) {
      const current = await service.recordRelationship({ relationship: { ...relationship, ...patch }, sourceRevision: index + 2, correlationId: "blocked:" + index });
      expect(await service.getPublicSnapshot()).toEqual({ revision: current.revision });
      expect(await service.getPromptContext()).toBe("");
    }
  });

  it("migrates v14 snapshots and logs together without changing the canonical conversation", async () => {
    const root = await temporaryRoot();
    const sqlite = path.join(root, "cyrene.sqlite");
    const before = new DatabaseSync(sqlite);
    try {
      before.exec(`
        CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
        INSERT INTO schema_migrations VALUES(14);
        CREATE TABLE companion_state_snapshots(scope_id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL,
          revision INTEGER NOT NULL, snapshot_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
        CREATE TABLE companion_state_events(event_id TEXT PRIMARY KEY, scope_id TEXT NOT NULL, revision INTEGER NOT NULL,
          kind TEXT NOT NULL, source TEXT NOT NULL, correlation_id TEXT NOT NULL, conversation_id TEXT,
          occurred_at INTEGER NOT NULL, payload_json TEXT NOT NULL, UNIQUE(scope_id, revision));
        CREATE TABLE conversations(id TEXT PRIMARY KEY, record_json TEXT, max_seq INTEGER NOT NULL DEFAULT 0,
          archived_through INTEGER NOT NULL DEFAULT 0, projection_json TEXT, transcript_imported INTEGER NOT NULL DEFAULT 0);
        INSERT INTO conversations(id,record_json) VALUES('original','{"id":"original","title":"LEGACY_MARKER","mode":"chat","schemaVersion":2,"messageCount":0}');
      `);
      const old = createInitialCompanionState("local-user", 1000, "Pacific/Auckland");
      const raw = [
        { kind: "interaction", runId: "x", outcome: "success", summary: "LEGACY_MARKER", conversationId: "original" },
        { kind: "work_completed", runId: "w", goal: "LEGACY_MARKER", status: "waiting_user", summary: "LEGACY_MARKER" },
        { kind: "initiative_evaluated", decision: "allow", opportunityId: "op", reason: "LEGACY_MARKER" },
        { kind: "relationship_changed", sourceRevision: 1, relationship: { ...old.relationship, userLabel: "LEGACY_MARKER", tasteNotes: ["LEGACY_MARKER"] } },
        { kind: "affect_changed", sourceRevision: 1, affect: { ...old.affect, lastEventIds: ["LEGACY_MARKER"] } },
        { kind: "desires_reconciled", desires: [{ id: "followup:f", source: "relationship-followup", summary: "LEGACY_MARKER" }] },
        { kind: "attention_reconciled", unresolvedThreads: [{ id: "f", kind: "followup", source: "relationship", summary: "LEGACY_MARKER" }],
          pendingCommitments: [{ id: "c", status: "open", summary: "LEGACY_MARKER" }] },
      ];
      for (const [i, payload] of raw.entries()) {
        const event = { eventId: "e" + i, source: "test", correlationId: "c" + i, occurredAt: 1000 + i, scopeId: old.scopeId, ...payload };
        before.prepare("INSERT INTO companion_state_events VALUES(?,?,?,?,?,?,?,?,?)").run(event.eventId, old.scopeId, i + 1, payload.kind,
          event.source, event.correlationId, payload.conversationId ?? null, event.occurredAt, JSON.stringify(event));
      }
      const legacy = { ...old, revision: raw.length, episodes: [{ kind: "conversation", summary: "LEGACY_MARKER" }] };
      before.prepare("INSERT INTO companion_state_snapshots VALUES(?,?,?,?,?)").run(old.scopeId, 1, raw.length, JSON.stringify(legacy), 1000);
    } finally { before.close(); }
    const service = createCompanionStateService(root);
    const state = await service.getSnapshot();
    expect(state).toMatchObject({ revision: 7, timezone: "Pacific/Auckland" });
    expect(state.attention.pendingCommitments).toContainEqual(expect.objectContaining({ id: "c", summary: "承诺" }));
    expect(await service.rebuild()).toStrictEqual(state);
    await closeConversationDatabases();
    const after = new DatabaseSync(sqlite);
    try {
      for (const table of ["companion_state_events", "companion_state_snapshots"])
        expect(JSON.stringify(after.prepare("SELECT * FROM " + table).all())).not.toContain("LEGACY_MARKER");
      expect(after.prepare("SELECT record_json FROM conversations WHERE id='original'").get()?.record_json).toContain("LEGACY_MARKER");
      // A broken log must not force parsing in the ordinary snapshot path.
      after.exec("UPDATE companion_state_events SET payload_json='bad-json' WHERE revision=1");
    } finally { after.close(); }
    expect(await service.getSnapshot()).toStrictEqual(state);
  });

  it("retries a real cross-instance revision race and isolates duplicate keys per scope", async () => {
    const root = await temporaryRoot();
    const first = createCompanionStateService(root);
    const second = createCompanionStateService(root);
    const event = { momentId: "m", status: "pending" as const, correlationId: "same" };
    await Promise.all([
      first.recordMoment(event),
      second.recordInteraction({ conversationId: "owner", runId: "turn", outcome: "success" }),
    ]);
    const saved = await first.recordMoment(event);
    expect(saved.revision).toBe(2);
    expect(saved.initiative.pendingMomentIds).toEqual(["m"]);
    expect(await second.rebuild()).toStrictEqual(saved);
    const isolated = await first.recordMoment({ ...event, scopeId: "second" });
    expect(isolated).toMatchObject({ scopeId: "second", revision: 1 });
    expect(isolated.episodes).toEqual([]);
    expect(await second.getSnapshot()).toStrictEqual(saved);
  });

  it("rolls back a damaged v14 log without exposing the old snapshot or blocking the transcript store", async () => {
    const root = await temporaryRoot();
    const client = getConversationDatabase(root);
    await client.call("transcript.append", "original", {
      id: "user:u1:r1", kind: "user", turnId: "u1", revision: 1, at: 1, payload: { text: "CANONICAL_CONTENT" },
    });
    const original = await client.call("transcript.audit", "original");
    await closeConversationDatabases();
    const sqlite = path.join(root, "cyrene.sqlite");
    const before = new DatabaseSync(sqlite);
    try {
      before.exec(`
        DELETE FROM schema_migrations WHERE version=15;
        INSERT INTO companion_state_snapshots VALUES('local-user',1,1,'{"legacy":"PRIVATE_MARKER"}',1);
        INSERT INTO companion_state_events VALUES('key','local-user',1,'interaction','test','id','original',1,'{broken');
      `);
    } finally { before.close(); }
    const service = createCompanionStateService(root);
    await expect(service.getSnapshot()).rejects.toMatchObject({ code: "COMPANION_STATE_MIGRATION_FAILED" });
    await expect(service.rebuild()).rejects.toMatchObject({ code: "COMPANION_STATE_MIGRATION_FAILED" });
    await expect(service.reset()).rejects.toMatchObject({ code: "COMPANION_STATE_MIGRATION_FAILED" });
    expect(await client.call("transcript.audit", "original")).toStrictEqual(original);
    await closeConversationDatabases();
    const after = new DatabaseSync(sqlite, { readOnly: true });
    try {
      expect(after.prepare("SELECT 1 FROM schema_migrations WHERE version=15").get()).toBeUndefined();
      expect(after.prepare("SELECT payload_json FROM companion_state_events").get()?.payload_json).toBe("{broken");
      expect(after.prepare("SELECT snapshot_json FROM companion_state_snapshots").get()?.snapshot_json).toContain("PRIVATE_MARKER");
    } finally { after.close(); }
  });

  it("advances from the clock cursor exactly once despite other writes and simultaneous ticks", async () => {
    const service = createInMemoryCompanionStateService();
    const start = Date.now() - 3_600_000;
    const initial = await service.advance({ now: start, correlationId: "start" });
    await service.recordWorld({ sourceRevision: 4, currentActivity: "A", correlationId: "world4" });
    await service.recordEpisode({ kind: "world", id: "episode", summary: "世界片段", correlationId: "episode" });
    await service.recordWorld({ sourceRevision: 3, currentActivity: "B", correlationId: "world3" });
    await Promise.all(["a", "b"].map(correlationId => service.advance({ now: start + 3_600_000, correlationId })));
    const state = await service.getSnapshot();
    expect(state.world.currentActivity).toBe("A");
    expect(state.life.energy).toBeCloseTo(initial.life.energy - 0.012);
    expect(state.life.curiosity).toBeCloseTo(initial.life.curiosity + 0.006);
    expect(await service.rebuild()).toStrictEqual(state);
  });

  it("projects the real life store without adding a second trend on interaction, Work, restart or replay", async () => {
    const root = await temporaryRoot();
    const file = path.join(root, "companion-life.json");
    const lifeStore = createCompanionLifeStore(file);
    const service = createCompanionStateService(root);
    const start = Date.now() - 100;
    const initial = lifeStore.refreshState({ now: start, activity: "study", energy: 44 });
    await service.recordWorld({ sourceRevision: 1, correlationId: "world" });
    const projected = await service.advance({ now: start, life: initial });
    expect(projected.life).toMatchObject({ energy: 0.44, curiosity: 0.5, boredom: 0.2 });
    const now = start + 60_000;
    const observed = lifeStore.observeInteraction({ now, kind: "user_message" });
    const current = await service.advance({ now, life: observed });
    expect(current.life).toMatchObject({ energy: 0.44, curiosity: observed.curiosity / 100, boredom: observed.boredom / 100 });
    expect(await service.advance({ now, life: observed })).toStrictEqual(current);
    await service.recordInteraction({ conversationId: "owner", runId: "c", outcome: "success" });
    await service.recordWorkOutcome({ runId: "w", status: "completed" });
    const settled = await service.advance({ now: now + 3_600_000 });
    expect(settled.life).toMatchObject({ energy: 0.44, curiosity: observed.curiosity / 100, boredom: observed.boredom / 100 });
    await closeConversationDatabases();
    const restarted = createCompanionStateService(root);
    expect(await restarted.getSnapshot()).toStrictEqual(settled);
    expect(await restarted.rebuild()).toStrictEqual(settled);
    expect(await restarted.advance({ now: now + 4_000_000, life: initial })).toStrictEqual(settled);
    const later = createCompanionLifeStore(file).refreshState({ now: now + 4_000_000, energy: 89 });
    const updated = await restarted.advance({ now: later.lastAdvancedAt, life: later });
    expect(updated.life).toMatchObject({ energy: 0.89, curiosity: later.curiosity / 100, boredom: later.boredom / 100 });
    expect(await restarted.rebuild()).toStrictEqual(updated);
  });
});
