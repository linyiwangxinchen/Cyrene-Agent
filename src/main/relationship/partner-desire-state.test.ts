import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RelationshipLogStore } from "./relationship-log-core";
import { ConversationDatabase } from "../storage/conversation-database";
import { runMemoryCommand } from "../storage/conversation-memory-repository";
import type { CompanionCommand, DesireSample } from "../../shared/companion";
import type { CompanionSourceAuthority, CompanionSourceState } from "../../shared/companion-sources";
import { addDesireSample } from "./partner-desire";
import { createDesireState, desireStateValue } from "./partner-desire-state";
import { createDefaultRelationshipState } from "../persona/persona-spec";

const HOUR = 3600000;
const START = 1900000000000;
const enabled = { relationshipMode: "partner" as const, affection: true, desireEnabled: true, desireInitiative: true };
type CommandInput<T = CompanionCommand> = T extends unknown ? Omit<T, "expectedRevision"> : never;

describe("owner desire clock, manual lock and source-backed contributions", () => {
  let root: string, file: string, store: RelationshipLogStore, database: ConversationDatabase | undefined;
  beforeEach(async () => {
    vi.useFakeTimers(); vi.setSystemTime(START);
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-desire-state-")); file = path.join(root, "relationship-log.json");
    store = new RelationshipLogStore(file); await store.updatePreferences(enabled);
  });
  afterEach(() => { database?.close(); database = undefined; vi.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }); });
  const value = async () => (await store.snapshot()).desireState!;
  const command = async (input: CommandInput) => store.command({ ...input, expectedRevision: (await store.snapshot()).revision } as CompanionCommand);
  const turn = (id: string, text: string, extra = {}) => store.recordTurn({ conversationId: "chat", companionTurnId: id,
    sourceEventId: id, runId: id, userText: text, assistantText: "合成回应", channel: "desktop", cyreneFeeling: "平静", speechScope: "owner", ...extra });
  function useSources() {
    database = new ConversationDatabase(root);
    const authority: CompanionSourceAuthority = { checkMany: async refs => runMemoryCommand(database!, "memory.companionSources", [refs]) as CompanionSourceState[] };
    store = new RelationshipLogStore(file, { sourceAuthority: authority });
    return authority;
  }
  function source(id: string, text: string, conversationId = "chat") {
    database!.append(conversationId, { id: `user-${id}`, kind: "user", turnId: id, revision: 1, at: Date.now(), payload: { text } });
  }

  it("uses actual elapsed time once, survives restarts and reaches the configured ceiling", async () => {
    expect((await value()).value).toBe(18);
    vi.setSystemTime(START + 2.5 * HOUR);
    for (let i = 0; i < 8; i++) expect((await value()).value).toBe(23);
    store = new RelationshipLogStore(file); expect((await value()).value).toBe(23);
    vi.setSystemTime(START + 100 * HOUR); expect((await value()).value).toBe(60);
  });

  it("locks zero through interactions, elapsed time, settings and restart, then resumes only from unlock", async () => {
    await command({ type: "desire_set_value", value: 0 });
    await turn("warm", "想亲你"); await turn("stop", "别再亲我");
    vi.setSystemTime(START + 48 * HOUR); store = new RelationshipLogStore(file);
    expect(await value()).toMatchObject({ mode: "locked", value: 0 });
    await command({ type: "desire_configure", growthPerHour: 3, ceiling: 70 });
    expect(await value()).toMatchObject({ mode: "locked", value: 0 });
    await command({ type: "desire_unlock" }); expect((await value()).value).toBe(0);
    vi.setSystemTime(START + 49 * HOUR); expect((await value()).value).toBe(3);
  });

  it("a high manual value is not consent and does not drop on unlock above the ceiling", async () => {
    await command({ type: "desire_set_value", value: 100 });
    expect(await store.buildContext("chat", true, "别亲我", false, false)).toContain("明确说停");
    await turn("stop", "别亲我"); expect((await value()).value).toBe(100);
    expect(await store.buildContext("chat", true, "你好", false, false)).toContain("此前明确说停");
    vi.setSystemTime(START + 24 * HOUR);
    expect(await store.buildContext("chat", true, "你好", false, false)).toContain("此前明确说停");
    expect(await store.buildContext("chat", true, "你好", false, false)).not.toContain("今天有些性致");
    await command({ type: "desire_unlock" }); vi.setSystemTime(START + 48 * HOUR);
    expect((await value()).value).toBe(100);
  });

  it.each([{ desireEnabled: false }, { paused: true }, { affection: false }, { relationshipMode: "companion" as const }])("freezes while unavailable without offline catch-up: %j", async patch => {
    vi.setSystemTime(START + HOUR); await store.updatePreferences(patch);
    expect(await value()).toMatchObject({ value: 20, frozen: true });
    vi.setSystemTime(START + 40 * HOUR); store = new RelationshipLogStore(file);
    expect((await value()).value).toBe(20);
    await store.updatePreferences({ ...enabled, paused: false }); expect((await value()).value).toBe(20);
    vi.setSystemTime(START + 41 * HOUR); expect((await value()).value).toBe(22);
  });

  it("clearing history and switching off preserve the manual lock; only reset relationship resets it", async () => {
    await command({ type: "desire_set_value", value: 37 }); await turn("warm", "想亲你");
    await store.updatePreferences({ desireEnabled: false, recordHistory: false }); await command({ type: "clear_history" });
    store = new RelationshipLogStore(file); expect(await value()).toMatchObject({ mode: "locked", value: 37 });
    await store.updatePreferences({ ...enabled, recordHistory: true }); expect((await value()).value).toBe(37);
    await command({ type: "reset_relationship" }); expect(await value()).toMatchObject({ mode: "auto", value: 18, frozen: true });
  });

  it("shares the owner value across private sessions but hugs, rest, Work and public turns add nothing", async () => {
    for (let i = 0; i < 4; i++) await turn(`hug-${i}`, "想你抱抱");
    for (const mode of ["work", "code", "learn"] as const) await turn(mode, "想亲你", { mode });
    await turn("public", "想亲你", { privateContext: false }); await turn("peer", "想亲你", { speechScope: "peer:other" });
    await turn("rest", "我很累"); expect((await value()).value).toBe(18);
    await turn("warm", "想亲你"); expect((await value()).value).toBe(51);
    expect(await store.buildContext("another-private-chat", true, "你好", false, false)).toContain("今天有些性致");
    expect(await store.buildContext("chat", false, "你好", false, false)).toBe("");
    expect(await store.buildContext("chat", true, "你好", false, true)).not.toContain("今天有些性致");
  });

  it("deleting an earlier warm turn cannot leave its score in a later hug across restart", async () => {
    const first = await turn("warm", "想亲你"); await turn("hug", "想你了");
    expect((await value()).value).toBe(51);
    await command({ type: "delete_record", id: first!.id }); store = new RelationshipLogStore(file);
    expect((await value()).value).toBe(18);
    expect((await store.snapshot()).desireHistory?.[0].value).toBe(18);
    expect(await store.buildContext("chat", true, "你好", false, false)).not.toContain("今天有些性致");
  });

  it("retracts a CTA source without folding it into a time/configuration checkpoint", async () => {
    const authority = useSources(); source("warm", "想亲你"); source("hug", "想你了", "independent-chat");
    await turn("warm", "想亲你"); await turn("hug", "想你了", { conversationId: "independent-chat" });
    vi.setSystemTime(START + HOUR); await command({ type: "desire_configure", growthPerHour: 2, ceiling: 60 });
    database!.append("chat", { id: "withdraw", kind: "turn_tombstone", at: Date.now(), payload: { targetUserTurnId: "warm", reason: "pending_withdrawn" } });
    store = new RelationshipLogStore(file, { sourceAuthority: authority });
    expect((await value()).value).toBe(20);
    expect((await store.snapshot()).desireHistory?.map(s => s.turnId)).toEqual(["hug"]);
  });

  it("persists exact edited source provenance and replaces a later revision rather than deduplicating it", async () => {
    const authority = useSources(); source("edited", "你好");
    const edit = (revision: number, text: string) => database!.append("chat", { id: `edit-${revision}`, kind: "turn_rewind", turnId: "edited", revision,
      at: Date.now(), payload: { anchorUserTurnId: "edited", disposition: "replace_user", reason: "edit", replacementUser: { text } } });
    edit(2, "想亲你");
    const feedback = (revision: number, text: string) => ({ userTurnId: "edited", text, revision: store.getControls().learningRevision,
      source: { userEntryId: `edit-${revision}`, userRevision: revision } });
    await turn("edited", "想亲你", { sourceEventId: "edited-2", runId: "run-2", companionFeedback: feedback(2, "想亲你") });
    store = new RelationshipLogStore(file, { sourceAuthority: authority });
    expect((await value()).value).toBe(51);
    expect((await store.snapshot()).desireHistory?.[0]).toMatchObject({ userEntryId: "edit-2", userRevision: 2 });
    edit(3, "想你抱抱"); await turn("edited", "想你抱抱", { sourceEventId: "edited-3", runId: "run-3", companionFeedback: feedback(3, "想你抱抱") });
    expect((await value()).value).toBe(18);
    expect((await store.snapshot()).desireHistory).toHaveLength(1);
    expect((await store.snapshot()).desireHistory?.[0]).toMatchObject({ userEntryId: "edit-3", reason: "interest" });
  });

  it("unknown sources cannot affect numeric state or get checkpointed into its baseline", async () => {
    await turn("warm", "想亲你");
    store = new RelationshipLogStore(file, { sourceAuthority: { checkMany: async refs => refs.map(() => ({ state: "unknown" })) } });
    expect((await value()).value).toBe(18);
    await command({ type: "desire_configure", growthPerHour: 2, ceiling: 80 });
    expect((await value()).value).toBe(18);
    await command({ type: "desire_set_value", value: 42 }); expect((await value()).value).toBe(42);
  });

  it("migrates once without trusting old accumulated absolute scores", async () => {
    const legacy = path.join(root, "legacy.json");
    fs.writeFileSync(legacy, JSON.stringify({ relationshipState: enabled, desireHistory: [
      { conversationId: "chat", turnId: "surviving-hug", reason: "interest", value: 99, at: START - HOUR },
      { conversationId: "chat", turnId: "year-old-warm", reason: "warm", value: 100, at: START - 365 * 24 * HOUR },
    ] }));
    store = new RelationshipLogStore(legacy); expect((await value()).value).toBe(18);
    expect((await store.snapshot()).desireHistory?.map(sample => sample.value)).toEqual([99, 100]);
    vi.setSystemTime(START + 3 * HOUR); store = new RelationshipLogStore(legacy); expect((await value()).value).toBe(24);
    expect((await store.snapshot()).desireHistory?.map(sample => sample.value)).toEqual([99, 100]);
  });

  it("a backwards system clock cannot checkpoint a past anchor and count the same elapsed hours twice", async () => {
    vi.setSystemTime(START + 10 * HOUR); await store.updatePreferences({ style: "gentle" });
    expect((await value()).value).toBe(38);
    vi.setSystemTime(START + 5 * HOUR); await store.updatePreferences({ style: "natural" });
    vi.setSystemTime(START + 10 * HOUR); store = new RelationshipLogStore(file); expect((await value()).value).toBe(38);
    vi.setSystemTime(START + 11 * HOUR); expect((await value()).value).toBe(40);
  });

  it("bounded history removes trimmed contributions instead of cementing them into a baseline", () => {
    const state = createDesireState({ ...createDefaultRelationshipState(START), ...enabled }, START); const samples: DesireSample[] = [];
    addDesireSample(samples, "chat", "warm", "想亲你", START, { state });
    for (let i = 0; i < 500; i++) addDesireSample(samples, "chat", `hug-${i}`, "想你抱抱", START, { state });
    expect(samples).toHaveLength(500); expect(desireStateValue(state, samples, START)).toBe(18);
  });

  it("rejects stale commands and invalid imported/manual values without overwriting saved data", async () => {
    const before = await store.snapshot(); await command({ type: "desire_set_value", value: 50 });
    await expect(store.command({ type: "desire_unlock", expectedRevision: before.revision })).rejects.toThrow("重新加载");
    for (const invalid of [-1, 101, 0.5, NaN]) await expect(command({ type: "desire_set_value", value: invalid })).rejects.toThrow();
    expect(await value()).toMatchObject({ mode: "locked", value: 50 });
    const bad = path.join(root, "bad.json"), text = JSON.stringify({ desireModel: { version: 1, anchorValue: 999 } }); fs.writeFileSync(bad, text);
    await expect(new RelationshipLogStore(bad).snapshot()).rejects.toThrow(); expect(fs.readFileSync(bad, "utf8")).toBe(text);
  });
});
