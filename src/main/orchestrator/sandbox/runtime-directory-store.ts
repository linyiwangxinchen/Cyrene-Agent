import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { SandboxRuntimeDirectories, SandboxRuntimeDirectoryError } from "../../../shared/sandbox-status";

interface Entry { id: string; path: string; createdAt: number }
function key(value: string): string { return path.resolve(value).toLowerCase(); }
function within(value: string, root: string): boolean {
  const relative = path.relative(key(root), key(value));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return Object.entries(env).find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())?.[1];
}

/** Explicit user selection may name an unfamiliar runtime, but never a drive,
 * profile/system root, network share, or a directory containing those roots. */
export function validateRuntimeDirectory(value: string, env = process.env): { path: string } | { code: "invalid_directory" | "broad_directory" } {
  if (!value || !path.isAbsolute(value) || /^(?:\\\\|\/\/)/u.test(value)) return { code: "invalid_directory" };
  let canonical: string;
  try {
    canonical = fs.realpathSync.native(value);
    if (!fs.statSync(canonical).isDirectory() || /^(?:\\\\|\/\/)/u.test(canonical)) return { code: "invalid_directory" };
  } catch { return { code: "invalid_directory" }; }
  const canonicalRoot = (root: string) => { try { return fs.realpathSync.native(root); } catch { return path.resolve(root); } };
  const broad = ["USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramData", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)"]
    .map(name => envValue(env, name)).filter((root): root is string => Boolean(root && path.isAbsolute(root))).map(canonicalRoot);
  const system = ["SystemRoot"]
    .map(name => envValue(env, name)).filter((root): root is string => Boolean(root && path.isAbsolute(root))).map(canonicalRoot);
  if (key(canonical) === key(path.parse(canonical).root) || broad.some(root => within(root, canonical))
    || system.some(root => within(canonical, root)) || /(?:^|[\\/])WindowsApps(?:[\\/]|$)/iu.test(canonical)) return { code: "broad_directory" };
  return { path: canonical };
}

/** A separate, atomic desktop setting. Loading never grants ACLs or starts SRT. */
export class RuntimeDirectoryStore {
  private entries: Entry[] = [];
  private revokedAutoPaths: string[] = [];
  private loadFailed = false;
  constructor(private readonly filename: string, private readonly env: NodeJS.ProcessEnv = process.env) {
    try {
      const data = JSON.parse(fs.readFileSync(filename, "utf8"));
      if (data.version !== 1 || !Array.isArray(data.directories)) throw new Error("Invalid runtime directory settings");
      if (data.revokedAutoPaths !== undefined && (!Array.isArray(data.revokedAutoPaths)
        || data.revokedAutoPaths.some((value: unknown) => typeof value !== "string" || !path.isAbsolute(value)))) {
        throw new Error("Invalid runtime revocations");
      }
      this.entries = data.directories.filter((entry: Entry) => entry && typeof entry.id === "string" && typeof entry.path === "string" && Number.isFinite(entry.createdAt));
      this.revokedAutoPaths = Array.isArray(data.revokedAutoPaths) ? data.revokedAutoPaths.filter((value: unknown): value is string => typeof value === "string" && path.isAbsolute(value)) : [];
    } catch (error) {
      this.loadFailed = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }
  private available(entry: Entry): boolean {
    const checked = validateRuntimeDirectory(entry.path, this.env);
    // A replaced junction must not silently redirect a previously approved path.
    return "path" in checked && key(checked.path) === key(entry.path);
  }
  list(): SandboxRuntimeDirectories {
    return { directories: this.entries.map(entry => ({ ...entry, available: this.available(entry) })),
      ...(this.loadFailed ? { loadError: "settings_unreadable" as const } : {}) };
  }
  readPaths(workspaceRoot: string): string[] {
    if (this.loadFailed) return [];
    return this.entries.filter(entry => this.available(entry) && !within(entry.path, workspaceRoot) && !within(workspaceRoot, entry.path))
      .map(entry => entry.path).sort((a, b) => key(a).localeCompare(key(b)));
  }
  filterDiscoveredPaths(discovered: string[]): string[] {
    // An unreadable revocation list is unknown authorization, not an empty list.
    if (this.loadFailed) return [];
    // Removing an explicit directory must not immediately re-grant it through
    // PATH auto-detection (including an ancestor installation's recursive RX).
    return discovered.filter(root => !this.revokedAutoPaths.some(revoked => within(root, revoked) || within(revoked, root)));
  }
  validate(value: string): ReturnType<typeof validateRuntimeDirectory> | { code: "overlapping_directory" } {
    const checked = validateRuntimeDirectory(value, this.env);
    if ("code" in checked) return checked;
    if (this.entries.some(entry => key(entry.path) !== key(checked.path)
      && (within(entry.path, checked.path) || within(checked.path, entry.path)))) return { code: "overlapping_directory" };
    return checked;
  }
  has(id: string): boolean { return this.entries.some(entry => entry.id === id); }
  private save(entries: Entry[], revokedAutoPaths = this.revokedAutoPaths): SandboxRuntimeDirectoryError | undefined {
    if (this.loadFailed) return "save_failed";
    const temporary = `${this.filename}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.filename), { recursive: true });
      fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, directories: entries, revokedAutoPaths }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, this.filename);
      this.entries = entries;
      this.revokedAutoPaths = revokedAutoPaths;
    } catch { return "save_failed"; }
    finally { try { fs.unlinkSync(temporary); } catch { /* already renamed, or never created */ } }
  }
  add(canonical: string): SandboxRuntimeDirectoryError | undefined {
    if (this.entries.some(entry => key(entry.path) === key(canonical))) return;
    const checked = this.validate(canonical);
    if ("code" in checked) return checked.code;
    return this.save([...this.entries, { id: randomUUID(), path: checked.path, createdAt: Date.now() }], this.revokedAutoPaths.filter(value => key(value) !== key(checked.path)));
  }
  remove(id: string): SandboxRuntimeDirectoryError | undefined {
    if (!this.has(id)) return "not_found";
    const removed = this.entries.find(entry => entry.id === id)!;
    return this.save(this.entries.filter(entry => entry.id !== id), [...new Set([...this.revokedAutoPaths, removed.path])]);
  }
}

let store: Promise<RuntimeDirectoryStore> | undefined;
export function getRuntimeDirectoryStore(): Promise<RuntimeDirectoryStore> {
  // Status rendering and shell preparation can both be the first caller. Share
  // construction as well as the loaded store so neither retains a stale copy.
  return store ??= import("electron").then(({ app }) =>
    new RuntimeDirectoryStore(path.join(app.getPath("userData"), "sandbox-runtime-directories.json")),
  ).catch(error => { store = undefined; throw error; });
}
