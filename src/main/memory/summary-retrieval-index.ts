import fs from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { getConversationDatabase } from "../storage/conversation-database-client";
import type {
  SummaryIndexDocument, SummaryIndexMetadata, SummaryIndexScope, SummaryIndexSearchInput,
  SummaryIndexSearchResult, SummaryIndexState,
} from "../storage/conversation-summary-index-types";
import { readSummaryFile } from "./summary-memory-store";
import { readSummaryChapter } from "./summary-memory-chapters";
import { subscribeSummaryIndexEvents, type SummaryIndexFileEvent } from "./summary-index-events";

export type { SummaryIndexScope, SummaryIndexSearchInput, SummaryIndexSearchResult } from "../storage/conversation-summary-index-types";

const HASH = "[a-f0-9]{64}";
const BATCH = 64;
const RECHECK_MS = 10 * 60_000;
const samePath = (a: string, b: string) => path.relative(a, b) === "";
const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const relativeName = (scope: SummaryIndexScope, file: string) => path.relative(scope.rootPath, file).split(path.sep).join("/");

interface FileIdentity { summaryPath: string; kind: "summary" | "chapter"; chapterId?: string }
function identify(scope: SummaryIndexScope, file: string): FileIdentity | undefined {
  if (!inside(scope.rootPath, file)) return;
  const name = relativeName(scope, file);
  const session = scope.kind === "workspace" ? "sessions/" : "";
  if (new RegExp(`^${session}${HASH}\\.md$`, "u").test(name)
    || scope.kind === "workspace" && name === "workspace.md") return { summaryPath: file, kind: "summary" };
  const chapter = new RegExp(`^(${session})\\.chapters/(${HASH})/(${HASH})\\.md$`, "u").exec(name);
  if (chapter) return { summaryPath: path.join(scope.rootPath, chapter[1], `${chapter[2]}.md`), kind: "chapter", chapterId: chapter[3] };
  const workspace = scope.kind === "workspace" && new RegExp(`^\\.chapters/workspace/(${HASH})\\.md$`, "u").exec(name);
  if (workspace) return { summaryPath: path.join(scope.rootPath, "workspace.md"), kind: "chapter", chapterId: workspace[1] };
}

function directoryAllowed(scope: SummaryIndexScope, directory: string): boolean {
  const name = relativeName(scope, directory);
  if (!name) return true;
  if (scope.kind === "owner-chat") return /^\.chapters$/u.test(name) || new RegExp(`^\\.chapters/${HASH}$`, "u").test(name);
  return ["sessions", ".chapters", ".chapters/workspace", "sessions/.chapters"].includes(name)
    || new RegExp(`^sessions/\\.chapters/${HASH}$`, "u").test(name);
}

/** Validate every existing parent, including the trusted root itself. */
async function safeDirectory(scope: SummaryIndexScope, directory: string): Promise<boolean> {
  if (!inside(scope.allowedRoot, directory)) throw new Error("SUMMARY_INDEX_PATH_OUTSIDE_ROOT");
  let current = scope.allowedRoot;
  for (const part of ["", ...path.relative(current, directory).split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("SUMMARY_INDEX_UNSAFE_DIRECTORY");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  return true;
}

/** Yield every directory entry, not just matching files, so ignored files cannot
 * turn one background batch into an unbounded traversal. Never follow links. */
async function* walk(scope: SummaryIndexScope, directory = scope.rootPath): AsyncGenerator<string | undefined> {
  if (!await safeDirectory(scope, directory)) return;
  const handle = await fs.opendir(directory, { bufferSize: BATCH });
  try {
    for (;;) {
      const entry = await handle.read();
      if (!entry) break;
      const file = path.join(directory, entry.name);
      yield entry.isFile() && identify(scope, file) ? file : undefined;
      if (entry.isDirectory() && !entry.isSymbolicLink() && directoryAllowed(scope, file)) yield* walk(scope, file);
    }
  } finally { await handle.close(); }
}

interface ScopeRuntime {
  scope: SummaryIndexScope;
  state?: SummaryIndexState;
  initialized?: Promise<void>;
  pausing?: Promise<void>;
  iterator?: AsyncGenerator<string | undefined>;
  pending?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  watcher?: FSWatcher;
  dirty: Set<string>;
  rescan: boolean;
  failed: boolean;
  released?: boolean;
  epochRecoveries: number;
  visited: number;
}

export interface SummaryRetrievalIndexOptions {
  database?: { call<T>(method: string, ...args: unknown[]): Promise<T> };
  /** Null disables OS notifications; periodic reconciliation still works. */
  watch?: typeof watch | null;
  reconcileMs?: number;
  batchDelayMs?: number;
  onError?: (error: unknown) => void;
}

/** A disposable view of files in the existing conversation database. No source
 * validity decisions or model requests belong in this service. */
export class SummaryRetrievalIndex {
  private readonly scopes = new Map<string, ScopeRuntime>();
  private readonly releases = new Map<string, Promise<void>>();
  private readonly database;
  private readonly unsubscribe: () => void;
  private enabled = true;
  private disposed = false;
  private generation = 0;
  private recheck?: ReturnType<typeof setTimeout>;

  constructor(readonly userDataRoot: string, private readonly options: SummaryRetrievalIndexOptions = {}) {
    this.userDataRoot = path.resolve(userDataRoot);
    this.database = options.database ?? getConversationDatabase(this.userDataRoot);
    this.unsubscribe = subscribeSummaryIndexEvents(event => this.onFileEvent(event));
  }

  private active(generation: number): boolean { return this.enabled && !this.disposed && this.generation === generation; }
  private current(runtime: ScopeRuntime, generation: number): boolean {
    return this.active(generation) && !runtime.released && this.scopes.get(runtime.scope.key) === runtime;
  }
  private report(error: unknown): void { try { this.options.onError?.(error); } catch { /* Diagnostics cannot break file commits. */ } }
  private call<T>(name: string, input: unknown): Promise<T> { return this.database.call<T>(`summaryIndex.${name}`, input); }

  private register(input: SummaryIndexScope): ScopeRuntime {
    if (!input.key || !path.isAbsolute(input.rootPath) || !path.isAbsolute(input.allowedRoot)) throw new Error("SUMMARY_INDEX_INVALID_SCOPE");
    const scope = { ...input, rootPath: path.resolve(input.rootPath), allowedRoot: path.resolve(input.allowedRoot) };
    const expected = scope.kind === "owner-chat" ? path.join(this.userDataRoot, "summary-memory", "sessions")
      : path.join(scope.allowedRoot, ".cyrene", "memory");
    if (!samePath(scope.rootPath, expected) || scope.kind === "owner-chat" && !samePath(scope.allowedRoot, this.userDataRoot)) {
      throw new Error("SUMMARY_INDEX_INVALID_SCOPE");
    }
    const previous = this.scopes.get(scope.key);
    if (previous) {
      if (!samePath(previous.scope.rootPath, scope.rootPath) || !samePath(previous.scope.allowedRoot, scope.allowedRoot)
        || previous.scope.kind !== scope.kind) throw new Error("SUMMARY_INDEX_SCOPE_CHANGED");
      return previous;
    }
    const runtime: ScopeRuntime = { scope, dirty: new Set(), rescan: false, failed: false, visited: 0, epochRecoveries: 0 };
    this.scopes.set(scope.key, runtime);
    return runtime;
  }

  async start(scopes: readonly SummaryIndexScope[] = []): Promise<void> {
    if (!this.enabled || this.disposed) return;
    for (const scope of scopes) await this.initialize(this.register(scope));
    this.armRecheck();
  }

  private async initialize(runtime: ScopeRuntime): Promise<void> {
    await this.releases.get(runtime.scope.key);
    await runtime.pausing;
    if (!this.enabled || this.disposed || runtime.released) return;
    if (runtime.initialized) return runtime.initialized;
    const generation = this.generation;
    runtime.initialized = (async () => {
      try {
        const state = await this.call<SummaryIndexState>("state", { scope: runtime.scope });
        if (!this.current(runtime, generation)) return;
        runtime.state = state;
        // On restart, metadata is reusable immediately. Enumerators are reopened
        // from the beginning: OS directory offsets are not durable cursors.
        runtime.rescan = true;
        await this.step(runtime);
        if (this.current(runtime, generation)) await this.attachWatcher(runtime);
      } catch (error) { runtime.failed = true; this.report(error); }
    })();
    await runtime.initialized;
    this.schedule(runtime);
    this.armRecheck();
  }

  async query(input: SummaryIndexSearchInput): Promise<SummaryIndexSearchResult> {
    if (!this.enabled || this.disposed) return { candidates: [], coverage: "partial" };
    const generation = this.generation;
    const runtime = this.register(input.scope);
    await this.initialize(runtime);
    if (!this.current(runtime, generation)) return { candidates: [], coverage: "partial" };
    try {
      const result = await this.call<SummaryIndexSearchResult>("search", { ...input, scope: runtime.scope });
      if (!this.current(runtime, generation)) return { candidates: [], coverage: "partial" };
      if (result.coverage !== "complete" && !runtime.iterator && !runtime.rescan && !runtime.failed) {
        // Search may be partial solely because the candidate budget was reached.
        // Rebuilding a complete catalog cannot improve that query's coverage.
        const state = await this.call<SummaryIndexState>("state", { scope: runtime.scope });
        if (!this.current(runtime, generation)) return { candidates: [], coverage: "partial" };
        runtime.state = state;
        if (state.coverage !== "complete") { runtime.rescan = true; this.schedule(runtime); }
      }
      return { ...result, coverage: runtime.failed ? "degraded" : runtime.rescan || runtime.dirty.size ? "partial" : result.coverage };
    } catch (error) { runtime.failed = true; this.report(error); return { candidates: [], coverage: "degraded" }; }
  }

  private schedule(runtime: ScopeRuntime): void {
    if (!this.enabled || this.disposed || runtime.released || runtime.timer || runtime.failed || !(runtime.rescan || runtime.iterator || runtime.dirty.size)) return;
    runtime.timer = setTimeout(() => {
      runtime.timer = undefined;
      void this.step(runtime).finally(() => this.schedule(runtime));
    }, this.options.batchDelayMs ?? 10);
    runtime.timer.unref?.();
  }

  private async step(runtime: ScopeRuntime): Promise<void> {
    if (runtime.pending) return runtime.pending;
    if (!this.enabled || this.disposed || runtime.released) return;
    const generation = this.generation;
    runtime.pending = this.runBatch(runtime, generation).catch(error => {
      if (!this.current(runtime, generation)) return;
      const stale = error instanceof Error && error.message === "SUMMARY_INDEX_STALE_EPOCH";
      runtime.failed = !(stale && runtime.epochRecoveries++ < 1);
      runtime.rescan = true;
      this.report(error);
    }).finally(() => { runtime.pending = undefined; });
    return runtime.pending;
  }

  private async runBatch(runtime: ScopeRuntime, generation: number): Promise<void> {
    const scope = runtime.scope;
    if (runtime.rescan) {
      // Events arriving during beginScan must request a subsequent pass rather
      // than being overwritten when this asynchronous call completes.
      runtime.rescan = false;
      await runtime.iterator?.return(undefined);
      runtime.iterator = undefined;
      const state = await this.call<SummaryIndexState>("beginScan", { scope, restart: true });
      if (!this.current(runtime, generation)) return;
      runtime.state = state;
      runtime.iterator = walk(scope);
      runtime.visited = 0;
    }
    const forced = [...runtime.dirty].slice(0, BATCH);
    forced.forEach(file => runtime.dirty.delete(file));
    const files = [...forced];
    let complete = false;
    for (let count = files.length; count < BATCH && runtime.iterator; count++) {
      const next = await runtime.iterator.next();
      if (!this.current(runtime, generation)) return;
      if (next.done) { runtime.iterator = undefined; complete = true; break; }
      runtime.visited++;
      if (next.value) files.push(next.value);
    }
    const unique = [...new Set(files)];
    const metadata = unique.length ? await this.call<SummaryIndexMetadata[]>("lookupBatch", { scope, filePaths: unique }) : [];
    if (!this.current(runtime, generation)) return;
    const known = new Map(metadata.map(item => [item.filePath, item]));
    const documents: SummaryIndexDocument[] = [];
    const seenPaths: string[] = [];
    const removed: string[] = [];
    for (const file of unique) {
      if (!this.current(runtime, generation)) return;
      const identity = identify(scope, file);
      if (!identity) continue;
      if (!await safeDirectory(scope, path.dirname(file))) { removed.push(file); continue; }
      const before = await fs.lstat(file).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (!before?.isFile() || before.isSymbolicLink()) { removed.push(file); continue; }
      const old = known.get(file);
      if (!forced.includes(file) && old && old.mtimeMs === before.mtimeMs && old.ctimeMs === before.ctimeMs && old.size === before.size) {
        seenPaths.push(file); continue;
      }
      const body = identity.kind === "chapter"
        ? await readSummaryChapter({ id: identity.chapterId!, filePath: file, summaryPath: identity.summaryPath, content: "", createdAt: 0 }, scope.allowedRoot)
        : await readSummaryFile(file, path.basename(file) === "workspace.md" ? 1200 : 800, scope.allowedRoot);
      if (!body?.sources?.length || body.truncated || !body.content.trim()) { removed.push(file); continue; }
      const after = await fs.lstat(file).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (!after) { removed.push(file); continue; }
      if (after.isSymbolicLink() || !after.isFile() || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.size !== after.size) {
        runtime.dirty.add(file); continue;
      }
      const owner = body.sources[0].conversationId;
      const owned = body.sources.every(source => source.conversationId === owner)
        && path.basename(identity.summaryPath) === `${hash(owner)}.md`;
      if (scope.kind === "owner-chat" && !owned) { removed.push(file); continue; }
      documents.push({ filePath: file, ...identity, ...(owned ? { conversationId: owner } : {}), content: body.content,
        contentHash: hash(JSON.stringify([body.content, body.sources])), size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs });
    }
    if (!this.current(runtime, generation)) return;
    if (removed.length) await this.call("remove", { scope, filePaths: removed });
    if (!this.current(runtime, generation)) return;
    runtime.state = await this.call<SummaryIndexState>("upsertBatch", { scope,
      ...(runtime.state?.scanning ? { epoch: runtime.state.epoch } : {}), documents, seenPaths,
      ...(runtime.state?.scanning ? { cursor: JSON.stringify({ visited: runtime.visited, lastPath: unique.at(-1) ?? null }) } : {}) });
    if (!this.current(runtime, generation)) return;
    if (complete && runtime.state.scanning) {
      runtime.state = await this.call<SummaryIndexState>("finishScan", { scope, epoch: runtime.state.epoch });
      runtime.epochRecoveries = 0;
    }
    runtime.failed = false;
    if (this.current(runtime, generation)) await this.attachWatcher(runtime);
  }

  private onFileEvent(event: SummaryIndexFileEvent): void {
    if (!this.enabled || this.disposed) return;
    const file = path.resolve(event.filePath);
    for (const runtime of this.scopes.values()) {
      if (!samePath(path.resolve(event.allowedRoot), runtime.scope.allowedRoot) || !identify(runtime.scope, file)) continue;
      runtime.dirty.add(file);
      // One actual new commit can wake a failed index; errors never spin.
      runtime.failed = false;
      this.schedule(runtime);
    }
  }

  private async attachWatcher(runtime: ScopeRuntime): Promise<void> {
    if (runtime.watcher || this.options.watch === null || !this.enabled || this.disposed) return;
    const generation = this.generation;
    try {
      if (!await safeDirectory(runtime.scope, runtime.scope.rootPath) || !this.current(runtime, generation) || runtime.watcher) return;
      runtime.watcher = (this.options.watch ?? watch)(runtime.scope.rootPath, { recursive: true, persistent: false }, (_event, filename) => {
        if (!this.enabled || this.disposed) return;
        const file = filename ? path.resolve(runtime.scope.rootPath, filename.toString()) : undefined;
        if (file && identify(runtime.scope, file)) runtime.dirty.add(file);
        else if (!file || inside(runtime.scope.rootPath, file) && directoryAllowed(runtime.scope, file)) runtime.rescan = true;
        else return;
        runtime.failed = false;
        this.schedule(runtime);
      });
      runtime.watcher.on("error", error => {
        runtime.watcher?.close(); runtime.watcher = undefined;
        runtime.rescan = true;
        this.report(error);
      });
    } catch (error) {
      // A not-yet-created memory directory is normal; periodic reconciliation
      // discovers it without watching arbitrary user-data/workspace trees.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.report(error);
    }
  }

  private armRecheck(): void {
    if (this.recheck || !this.enabled || this.disposed) return;
    this.recheck = setTimeout(() => {
      this.recheck = undefined;
      this.reconcile();
      this.armRecheck();
    }, Math.max(1, this.options.reconcileMs ?? RECHECK_MS));
    this.recheck.unref?.();
  }

  /** Reconcile only registered scopes, with the same bounded background queue. */
  reconcile(): void {
    if (!this.enabled || this.disposed) return;
    for (const runtime of this.scopes.values()) {
      runtime.rescan = true;
      runtime.failed = false;
      runtime.epochRecoveries = 0;
      runtime.watcher?.close(); runtime.watcher = undefined;
      void this.attachWatcher(runtime);
      this.schedule(runtime);
    }
  }

  /** Tests/maintenance only. Production queries never wait for the full corpus. */
  async settle(): Promise<void> {
    for (const runtime of this.scopes.values()) {
      await runtime.pausing;
      if (this.enabled && !this.disposed && !runtime.initialized) await this.initialize(runtime);
      await runtime.initialized;
      while (this.enabled && !this.disposed && !runtime.released && !runtime.failed && (runtime.pending || runtime.rescan || runtime.iterator || runtime.dirty.size)) {
        if (runtime.timer) clearTimeout(runtime.timer);
        runtime.timer = undefined;
        await this.step(runtime);
      }
    }
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled || this.disposed) return;
    this.enabled = enabled;
    this.generation++;
    if (this.recheck) clearTimeout(this.recheck);
    this.recheck = undefined;
    for (const runtime of this.scopes.values()) {
      if (runtime.timer) clearTimeout(runtime.timer);
      runtime.timer = undefined;
      runtime.watcher?.close(); runtime.watcher = undefined;
      if (enabled) {
        // Changes while disabled are reconciled before claiming full coverage.
        runtime.rescan = true; runtime.failed = false; runtime.epochRecoveries = 0;
        void this.initialize(runtime);
      } else {
        const stop = Promise.all([runtime.pending, runtime.initialized]).then(async () => {
          await runtime.iterator?.return(undefined);
          runtime.iterator = undefined;
          runtime.initialized = undefined;
        }).catch(error => this.report(error));
        runtime.pausing = stop;
        void stop.finally(() => { if (runtime.pausing === stop) runtime.pausing = undefined; });
      }
    }
  }

  /** Stop observing a no-longer-bound workspace. A concurrent registration of
   * the same key waits for this runtime's outstanding I/O to finish first. */
  releaseScope(key: string): Promise<void> {
    const runtime = this.scopes.get(key);
    if (!runtime) return this.releases.get(key) ?? Promise.resolve();
    runtime.released = true;
    this.scopes.delete(key);
    if (runtime.timer) clearTimeout(runtime.timer);
    runtime.timer = undefined;
    runtime.watcher?.close(); runtime.watcher = undefined;
    const release = Promise.all([runtime.pausing, runtime.pending, runtime.initialized]).then(async () => {
      await runtime.iterator?.return(undefined);
      runtime.iterator = undefined;
      runtime.dirty.clear();
    }).catch(error => this.report(error));
    this.releases.set(key, release);
    void release.finally(() => { if (this.releases.get(key) === release) this.releases.delete(key); });
    return release;
  }

  async dispose(): Promise<void> {
    this.setEnabled(false);
    this.disposed = true;
    this.unsubscribe();
    await Promise.all([...this.scopes.values()].map(async runtime => {
      await runtime.pausing;
      await runtime.pending;
      await runtime.initialized;
      await runtime.iterator?.return(undefined);
      runtime.iterator = undefined;
    }));
    await Promise.all(this.releases.values());
    if (services.get(this.userDataRoot) === this) services.delete(this.userDataRoot);
  }
}

const services = new Map<string, SummaryRetrievalIndex>();
export function getSummaryRetrievalIndex(userDataRoot: string): SummaryRetrievalIndex {
  const root = path.resolve(userDataRoot);
  let service = services.get(root);
  if (!service) { service = new SummaryRetrievalIndex(root); services.set(root, service); }
  return service;
}
