import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TextDecoder } from "node:util";
import { CanonExperienceError } from "./types";
import type { CanonReplayState } from "./types";
import {
  canonArray, canonBranches, canonFail, canonHash, canonIdentifier, canonIdentifiers,
  canonInteger, canonJson, canonRecord, isCanonRecord, validateCanonBehaviors, validateCanonObservation,
} from "./validation";

const INVALID = "CANON_STATE_INVALID";
const MAX_STATE_BYTES = 32 * 1_024 * 1_024;

function text(value: unknown, max: number): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > max
    || value.includes("\u0000")) canonFail(INVALID);
}

function validateState(value: unknown): asserts value is CanonReplayState {
  const state = canonRecord(value, ["schema", "revision", "manifestHash", "subjectId", "branchSelections", "entries"], INVALID);
  if (state.schema !== 1) canonFail(INVALID);
  canonInteger(state.revision, INVALID);
  canonHash(state.manifestHash, INVALID);
  canonIdentifier(state.subjectId, INVALID);
  canonBranches(state.branchSelections, INVALID);
  canonArray(state.entries, INVALID, 20_000);
  const sceneIds = new Set<string>();
  let previousOrder = -1;
  for (const value of state.entries) {
    const entry = canonRecord(value, ["sceneId", "order", "phase", "memoryEpoch", "evidenceIds", "interpretation", "createdAt",
      ...(isCanonRecord(value) && Object.hasOwn(value, "firstResponse") ? ["firstResponse"] : [])], INVALID);
    canonIdentifier(entry.sceneId, INVALID);
    canonIdentifier(entry.phase, INVALID);
    canonIdentifier(entry.memoryEpoch, INVALID);
    canonInteger(entry.order, INVALID);
    canonIdentifiers(entry.evidenceIds, INVALID);
    const entryEvidenceIds = entry.evidenceIds;
    if (sceneIds.has(entry.sceneId) || entry.order <= previousOrder) canonFail(INVALID);
    if (typeof entry.createdAt !== "string" || entry.createdAt.length > 32
      || !Number.isFinite(Date.parse(entry.createdAt))
      || new Date(entry.createdAt).toISOString() !== entry.createdAt) canonFail(INVALID);
    const ids = new Set(entryEvidenceIds);
    if (Object.hasOwn(entry, "firstResponse")) validateCanonObservation(entry.firstResponse, ids, INVALID);
    const interpretation = canonRecord(entry.interpretation, ["kind", "impressions", "openQuestions", "tendencies",
      ...(isCanonRecord(entry.interpretation) && Object.hasOwn(entry.interpretation, "behaviors") ? ["behaviors"] : [])], INVALID);
    if (Object.hasOwn(interpretation, "behaviors")) validateCanonBehaviors(interpretation.behaviors, ids, INVALID);
    if (interpretation.kind !== "interpretation") canonFail(INVALID);
    canonArray(interpretation.openQuestions, INVALID, 64);
    for (const question of interpretation.openQuestions) text(question, 4_096);
    for (const key of ["impressions", "tendencies"] as const) {
      canonArray(interpretation[key], INVALID, 64);
      for (const value of interpretation[key]) {
        const observation = canonRecord(value, ["text", "evidenceIds"], INVALID);
        text(observation.text, 8_192);
        canonIdentifiers(observation.evidenceIds, INVALID);
        if (observation.evidenceIds.some(id => !entryEvidenceIds.includes(id))) canonFail(INVALID);
      }
    }
    sceneIds.add(entry.sceneId);
    previousOrder = entry.order;
  }
  if (state.revision === 0 && state.entries.length !== 0) canonFail(INVALID);
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** This namespace has no dependency on the live user, relationship, or memory stores. */
export class CanonExperienceStore {
  private readonly root: string;
  private readonly directory: string;
  private readonly statePath: string;
  private readonly lockPath: string;

  constructor(root: string, profileId: string) {
    try {
      canonIdentifier(profileId, "CANON_PROFILE_ID_INVALID");
      if (profileId.endsWith(".") || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(profileId)) {
        canonFail("CANON_PROFILE_ID_INVALID");
      }
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      if (fs.lstatSync(root).isSymbolicLink()) canonFail("CANON_STORE_PATH_INVALID");
      this.root = fs.realpathSync(root);
      if (!fs.statSync(this.root).isDirectory()) canonFail("CANON_STORE_PATH_INVALID");
      const namespace = path.join(this.root, "canon-experience");
      this.ensureDirectory(namespace);
      this.directory = path.join(namespace, profileId);
      this.ensureDirectory(this.directory);
      this.statePath = path.join(this.directory, "state.json");
      this.lockPath = path.join(this.directory, "commit-lock.sqlite");
      this.checkPaths();
    } catch (error) {
      if (error instanceof CanonExperienceError) throw error;
      throw new CanonExperienceError("CANON_STORE_IO_FAILED");
    }
  }

  private ensureDirectory(directory: string): void {
    try { fs.mkdirSync(directory, { mode: 0o700 }); }
    catch (error) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) throw error;
    }
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) canonFail("CANON_STORE_PATH_INVALID");
    const relative = path.relative(this.root, fs.realpathSync(directory));
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      canonFail("CANON_STORE_PATH_INVALID");
    }
  }

  private checkFile(file: string): void {
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) canonFail("CANON_STORE_PATH_INVALID");
    } catch (error) { if (!isMissing(error)) throw error; }
  }

  private checkPaths(): void {
    // Recheck on every access: an existing profile directory can be replaced after construction.
    this.ensureDirectory(path.dirname(this.directory));
    this.ensureDirectory(this.directory);
    for (const file of [this.statePath, this.lockPath, `${this.lockPath}-journal`, `${this.lockPath}-wal`, `${this.lockPath}-shm`]) {
      this.checkFile(file);
    }
  }

  load(): CanonReplayState | undefined {
    try {
      this.checkPaths();
      let descriptor: number;
      try { descriptor = fs.openSync(this.statePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)); }
      catch (error) { if (isMissing(error)) return undefined; throw error; }
      let bytes: Buffer;
      try {
        const stat = fs.fstatSync(descriptor);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_STATE_BYTES) canonFail(INVALID);
        bytes = fs.readFileSync(descriptor);
      } finally { fs.closeSync(descriptor); }
      let value: unknown;
      try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { canonFail(INVALID); }
      validateState(value);
      return value;
    } catch (error) {
      if (error instanceof CanonExperienceError) throw error;
      throw new CanonExperienceError("CANON_STORE_IO_FAILED");
    }
  }

  commit(expectedRevision: number, next: CanonReplayState): void {
    let database: DatabaseSync | undefined;
    let locked = false;
    let temporary: string | undefined;
    try {
      canonInteger(expectedRevision, INVALID);
      validateState(next);
      if (next.revision !== expectedRevision + 1) canonFail("CANON_STORE_REVISION_CONFLICT");
      const serialized = `${canonJson(next)}\n`;
      if (Buffer.byteLength(serialized, "utf8") > MAX_STATE_BYTES) canonFail(INVALID);
      this.checkPaths();
      database = new DatabaseSync(this.lockPath);
      database.exec("PRAGMA busy_timeout = 0");
      try { database.exec("BEGIN IMMEDIATE"); locked = true; }
      catch { canonFail("CANON_STORE_BUSY"); }
      // Read after acquiring the disk lock, never CAS against an instance-local cache.
      const previous = this.load();
      if ((previous?.revision ?? 0) !== expectedRevision) canonFail("CANON_STORE_REVISION_CONFLICT");
      if (previous) {
        if (previous.manifestHash !== next.manifestHash || previous.subjectId !== next.subjectId) canonFail("CANON_STORE_IDENTITY_MISMATCH");
        if (Object.entries(previous.branchSelections).some(([key, selection]) => next.branchSelections[key] !== selection)) {
          canonFail("CANON_STORE_BRANCH_CHANGED");
        }
        if (next.entries.length < previous.entries.length || previous.entries.some((entry, index) => canonJson(entry) !== canonJson(next.entries[index]))) {
          canonFail("CANON_STORE_HISTORY_CHANGED");
        }
      }
      temporary = path.join(this.directory, `.state-${randomUUID()}.tmp`);
      const descriptor = fs.openSync(temporary, "wx", 0o600);
      try { fs.writeFileSync(descriptor, serialized, "utf8"); fs.fsyncSync(descriptor); }
      finally { fs.closeSync(descriptor); }
      this.checkPaths();
      fs.renameSync(temporary, this.statePath);
      temporary = undefined;
      if (process.platform !== "win32") {
        const directoryDescriptor = fs.openSync(this.directory, "r");
        try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
      }
      database.exec("COMMIT");
      locked = false;
    } catch (error) {
      if (error instanceof CanonExperienceError) throw error;
      throw new CanonExperienceError("CANON_STORE_IO_FAILED");
    } finally {
      if (locked) { try { database?.exec("ROLLBACK"); } catch { /* Closing also releases the OS lock. */ } }
      try { database?.close(); } catch { /* Do not replace the stable public error. */ }
      if (temporary) { try { fs.unlinkSync(temporary); } catch { /* A failed write never replaces state.json. */ } }
    }
  }
}
