import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CanonExperienceStore } from "./store";
import type { CanonReplayState } from "./types";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});
function temporary(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "canon-store-"));
  directories.push(directory);
  return directory;
}
function state(revision = 1): CanonReplayState {
  return {
    schema: 1, revision, manifestHash: "a".repeat(64), subjectId: "subject", branchSelections: { choice: "A" },
    entries: [{
      sceneId: "S1", order: 1, phase: "P1", memoryEpoch: "K1", evidenceIds: ["E1", "E2"],
      interpretation: { kind: "interpretation", impressions: [{ text: "这是独立实验中的理解", evidenceIds: ["E1"] }], openQuestions: [], tendencies: [] },
      createdAt: "2026-12-12T10:00:00.000Z",
    }],
  };
}
function paths(root: string): { directory: string; statePath: string; lockPath: string } {
  const directory = path.join(root, "canon-experience", "trial");
  return { directory, statePath: path.join(directory, "state.json"), lockPath: path.join(directory, "commit-lock.sqlite") };
}

describe("independent canon experience persistence", () => {
  it("persists across instances and does not touch existing relationship or memory files", () => {
    const root = temporary();
    const existing = path.join(root, "memory.json");
    fs.writeFileSync(existing, '{"relationship":"preserve"}');
    const first = new CanonExperienceStore(root, "trial");
    expect(first.load()).toBeUndefined();
    const next = state();
    first.commit(0, next);
    next.entries[0].interpretation.impressions[0].text = "caller changed it";
    const restarted = new CanonExperienceStore(root, "trial");
    expect(restarted.load()).toEqual(state());
    expect(fs.readFileSync(existing, "utf8")).toBe('{"relationship":"preserve"}');
    expect(fs.readdirSync(paths(root).directory).some(name => name.endsWith(".tmp"))).toBe(false);
  });

  it("uses the disk revision for CAS and preserves the winner", () => {
    const root = temporary();
    const first = new CanonExperienceStore(root, "trial");
    const second = new CanonExperienceStore(root, "trial");
    expect(first.load()).toBeUndefined();
    expect(second.load()).toBeUndefined();
    first.commit(0, state());
    expect(() => second.commit(0, state())).toThrowError("CANON_STORE_REVISION_CONFLICT");
    expect(second.load()).toEqual(state());
    second.commit(1, state(2));
    expect(first.load()?.revision).toBe(2);
  });

  it("rejects a real cross-process SQLite lock immediately and recovers after the owner exits", async () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    const { lockPath } = paths(root);
    const childOwner = spawn(process.execPath, ["-e", "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');process.stdout.write('ready');setTimeout(()=>{},15000)", lockPath], { stdio: ["ignore", "pipe", "ignore"] });
    const closed = new Promise<void>(resolve => childOwner.once("close", () => resolve()));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { childOwner.kill(); reject(new Error("child lock startup timed out")); }, 10_000);
      childOwner.once("error", error => { clearTimeout(timer); reject(error); });
      childOwner.stdout.once("data", () => { clearTimeout(timer); resolve(); });
    });
    const start = Date.now();
    try { expect(() => store.commit(0, state())).toThrowError("CANON_STORE_BUSY"); }
    finally { childOwner.kill(); await closed; }
    expect(Date.now() - start).toBeLessThan(1_000);
    const child = spawnSync(process.execPath, ["-e", "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');process.exit(0)", lockPath], { timeout: 10_000, encoding: "utf8" });
    expect(child.status).toBe(0);
    new CanonExperienceStore(root, "trial").commit(0, state());
    expect(store.load()).toEqual(state());
  });

  it("refuses corrupt or foreign-schema archives without overwriting them", () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    const { statePath } = paths(root);
    for (const archive of ["{unfinished", '{"schema":99}', JSON.stringify({ ...state(), relationship: "not allowed" })]) {
      fs.writeFileSync(statePath, archive);
      expect(() => store.load()).toThrowError("CANON_STATE_INVALID");
      expect(() => store.commit(0, state())).toThrowError("CANON_STATE_INVALID");
      expect(fs.readFileSync(statePath, "utf8")).toBe(archive);
    }
  });

  it("ignores an interrupted temporary write on restart and commits atomically", () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    store.commit(0, state());
    const { directory } = paths(root);
    fs.writeFileSync(path.join(directory, ".state-interrupted.tmp"), "{not complete");
    const restarted = new CanonExperienceStore(root, "trial");
    expect(restarted.load()).toEqual(state());
    restarted.commit(1, state(2));
    expect(store.load()).toEqual(state(2));
  });

  it("rejects invalid observations, duplicate scenes, rewritten history and changed identity", () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    const invalid = state();
    invalid.entries[0].interpretation.impressions[0].evidenceIds = ["not-in-entry"];
    expect(() => store.commit(0, invalid)).toThrowError("CANON_STATE_INVALID");
    invalid.entries[0].interpretation.impressions[0].evidenceIds = ["E1"];
    invalid.entries.push(structuredClone(invalid.entries[0]));
    expect(() => store.commit(0, invalid)).toThrowError("CANON_STATE_INVALID");
    store.commit(0, state());
    const rewritten = state(2);
    rewritten.entries[0].interpretation.impressions[0].text = "rewritten";
    expect(() => store.commit(1, rewritten)).toThrowError("CANON_STORE_HISTORY_CHANGED");
    const identity = state(2);
    identity.manifestHash = "b".repeat(64);
    expect(() => store.commit(1, identity)).toThrowError("CANON_STORE_IDENTITY_MISMATCH");
    const branch = state(2);
    branch.branchSelections.choice = "B";
    expect(() => store.commit(1, branch)).toThrowError("CANON_STORE_BRANCH_CHANGED");
    expect(store.load()).toEqual(state());
  });

  it.each(["../live", "a/b", "a\\b", "", "__proto__", "trial.", "NUL", "COM1.txt"])("rejects an unsafe profile ID: %s", profileId => {
    const root = temporary();
    expect(() => new CanonExperienceStore(root, profileId)).toThrowError("CANON_PROFILE_ID_INVALID");
  });

  it("rejects pre-existing and later-replaced profile directory symlinks", () => {
    const root = temporary();
    const external = temporary();
    const namespace = path.join(root, "canon-experience");
    fs.mkdirSync(namespace);
    fs.symlinkSync(external, path.join(namespace, "trial"), process.platform === "win32" ? "junction" : "dir");
    expect(() => new CanonExperienceStore(root, "trial")).toThrowError("CANON_STORE_PATH_INVALID");
    fs.unlinkSync(path.join(namespace, "trial"));
    const store = new CanonExperienceStore(root, "trial");
    fs.rmdirSync(paths(root).directory);
    fs.symlinkSync(external, paths(root).directory, process.platform === "win32" ? "junction" : "dir");
    expect(() => store.commit(0, state())).toThrowError("CANON_STORE_PATH_INVALID");
    expect(fs.readdirSync(external)).toEqual([]);
  });

  it("rejects a symlink root and a hard-linked archive without touching the linked files", () => {
    const parent = temporary();
    const external = temporary();
    const linkedRoot = path.join(parent, "linked-root");
    fs.symlinkSync(external, linkedRoot, process.platform === "win32" ? "junction" : "dir");
    expect(() => new CanonExperienceStore(linkedRoot, "trial")).toThrowError("CANON_STORE_PATH_INVALID");
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    const externalFile = path.join(external, "live-memory.json");
    fs.writeFileSync(externalFile, JSON.stringify(state()));
    fs.linkSync(externalFile, paths(root).statePath);
    expect(() => store.commit(0, state())).toThrowError("CANON_STORE_PATH_INVALID");
    expect(fs.readFileSync(externalFile, "utf8")).toBe(JSON.stringify(state()));
  });

  it("does not disclose raw paths or underlying error text", () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    fs.mkdirSync(paths(root).statePath);
    try { store.load(); expect.fail("should reject"); }
    catch (error) { expect((error as Error).message).toBe("CANON_STORE_PATH_INVALID"); }
    expect(() => store.commit(0, state())).toThrowError("CANON_STORE_PATH_INVALID");
    expect(fs.statSync(paths(root).statePath).isDirectory()).toBe(true);
  });

  it("does not overwrite an oversized existing archive", () => {
    const root = temporary();
    const store = new CanonExperienceStore(root, "trial");
    store.commit(0, state());
    const { statePath } = paths(root);
    const size = 32 * 1_024 * 1_024 + 1;
    fs.truncateSync(statePath, size);
    expect(() => store.load()).toThrowError("CANON_STATE_INVALID");
    expect(() => store.commit(0, state())).toThrowError("CANON_STATE_INVALID");
    expect(fs.statSync(statePath).size).toBe(size);
  });
});
