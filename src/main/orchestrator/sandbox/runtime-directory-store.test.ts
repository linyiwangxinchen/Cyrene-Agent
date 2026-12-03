import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RuntimeDirectoryStore, validateRuntimeDirectory } from "./runtime-directory-store";

let root: string;
let runtime: string;
let filename: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-runtime-store-")));
  runtime = path.join(root, "profile", "tools", "unfamiliar-runtime");
  fs.mkdirSync(runtime, { recursive: true });
  filename = path.join(root, "settings", "runtime.json");
  env = { USERPROFILE: path.join(root, "profile"), LOCALAPPDATA: path.join(root, "profile", "AppData", "Local") };
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("explicit runtime directory settings", () => {
  it("persists one unfamiliar installation across restart and revocation", () => {
    const first = new RuntimeDirectoryStore(filename, env);
    expect(first.validate(runtime)).toEqual({ path: runtime });
    expect(first.add(runtime)).toBeUndefined();
    const second = new RuntimeDirectoryStore(filename, env);
    const entry = second.list().directories[0];
    expect(entry).toMatchObject({ path: runtime, available: true });
    expect(second.readPaths(path.join(root, "workspace"))).toEqual([runtime]);
    second.add(runtime.toUpperCase());
    expect(second.list().directories).toHaveLength(1);
    expect(second.remove(entry.id)).toBeUndefined();
    expect(new RuntimeDirectoryStore(filename, env).list().directories).toEqual([]);
  });
  it("rejects roots, profile ancestors, missing and network directories", () => {
    for (const candidate of [root, path.join(root, "profile"), path.parse(root).root]) {
      expect(validateRuntimeDirectory(candidate, env)).toEqual({ code: "broad_directory" });
    }
    for (const candidate of ["relative", "\\\\server\\runtime", path.join(root, "missing")]) {
      expect(validateRuntimeDirectory(candidate, env)).toEqual({ code: "invalid_directory" });
    }
  });
  it("does not place denyWrite over a workspace or its parent", () => {
    const store = new RuntimeDirectoryStore(filename, env);
    store.add(runtime);
    expect(store.readPaths(runtime)).toEqual([]);
    expect(store.readPaths(path.dirname(runtime))).toEqual([]);
    expect(store.readPaths(path.join(runtime, "workspace"))).toEqual([]);
  });
  it("allows a concrete Program Files runtime but not system/profile or drive roots", () => {
    const programFiles = path.join(root, "Program Files");
    const custom = path.join(programFiles, "Custom SDK");
    const windows = path.join(root, "Windows");
    const systemChild = path.join(windows, "System32");
    fs.mkdirSync(custom, { recursive: true });
    fs.mkdirSync(systemChild, { recursive: true });
    const installationEnv = { ...env, ProgramFiles: programFiles, SystemRoot: windows };
    expect(validateRuntimeDirectory(custom, installationEnv)).toEqual({ path: custom });
    for (const candidate of [programFiles, windows, systemChild]) {
      expect(validateRuntimeDirectory(candidate, installationEnv)).toEqual({ code: "broad_directory" });
    }
  });
  it("marks moved or removed directories unavailable, retaining the removable entry", () => {
    const store = new RuntimeDirectoryStore(filename, env);
    store.add(runtime);
    fs.rmdirSync(runtime);
    expect(new RuntimeDirectoryStore(filename, env).list().directories[0].available).toBe(false);
    expect(store.readPaths(path.join(root, "workspace"))).toEqual([]);
  });
  it("does not overwrite malformed existing settings", () => {
    fs.mkdirSync(path.dirname(filename));
    fs.writeFileSync(filename, "not-json");
    const store = new RuntimeDirectoryStore(filename, env);
    expect(store.add(runtime)).toBe("save_failed");
    expect(fs.readFileSync(filename, "utf8")).toBe("not-json");
    expect(store.list()).toMatchObject({ loadError: "settings_unreadable" });
    expect(store.filterDiscoveredPaths([runtime])).toEqual([]);
  });
  it("does not restore an automatically discovered runtime when saved revocations cannot be read", () => {
    const store = new RuntimeDirectoryStore(filename, env);
    store.add(runtime); store.remove(store.list().directories[0].id);
    const saved = fs.readFileSync(filename, "utf8");
    fs.writeFileSync(filename, saved.slice(0, -5));
    const broken = new RuntimeDirectoryStore(filename, env);
    expect(broken.readPaths(path.join(root, "workspace"))).toEqual([]);
    expect(broken.filterDiscoveredPaths([runtime, path.dirname(runtime)])).toEqual([]);
    expect(broken.list().loadError).toBe("settings_unreadable");
    expect(broken.add(runtime)).toBe("save_failed");
    expect(fs.readFileSync(filename, "utf8")).toBe(saved.slice(0, -5));
    fs.writeFileSync(filename, saved);
    const restored = new RuntimeDirectoryStore(filename, env);
    expect(restored.list().loadError).toBeUndefined();
    expect(restored.filterDiscoveredPaths([runtime])).toEqual([]);
  });
  it("revocation survives restart and cannot be undone by auto-detection of an ancestor", () => {
    const first = new RuntimeDirectoryStore(filename, env);
    first.add(runtime);
    first.remove(first.list().directories[0].id);
    const second = new RuntimeDirectoryStore(filename, env);
    const other = path.join(root, "other-runtime");
    expect(second.filterDiscoveredPaths([runtime, path.dirname(runtime), other])).toEqual([other]);
    second.add(runtime);
    expect(new RuntimeDirectoryStore(filename, env).filterDiscoveredPaths([runtime, other])).toEqual([runtime, other]);
  });
  it("rejects overlapping explicit grants so another entry cannot undo a single-directory revocation", () => {
    const child = path.join(runtime, "bin");
    fs.mkdirSync(child);
    const store = new RuntimeDirectoryStore(filename, env);
    store.add(runtime);
    expect(store.add(child)).toBe("overlapping_directory");
    expect(store.add(path.dirname(runtime))).toBe("overlapping_directory");
    expect(store.list().directories).toHaveLength(1);
    expect(store.remove(store.list().directories[0].id)).toBeUndefined();
    expect(store.add(child)).toBeUndefined();
    expect(new RuntimeDirectoryStore(filename, env).list().directories[0].path).toBe(child);
  });
});
