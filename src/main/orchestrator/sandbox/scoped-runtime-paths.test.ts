import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { discoverScopedRuntimeReadPaths } from "./scoped-runtime-paths";

describe("scoped Windows runtime discovery", () => {
  let root: string;
  let workspace: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-runtime-paths-"));
    workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function file(relative: string): string {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "fixture, never executed");
    return target;
  }
  function node(relative: string): string {
    file(path.join(relative, "node.exe"));
    file(path.join(relative, "node_modules", "npm", "package.json"));
    return fs.realpathSync.native(path.join(root, relative));
  }
  function python(relative: string): string {
    file(path.join(relative, "python.exe"));
    file(path.join(relative, "Lib", "encodings", "__init__.py"));
    return fs.realpathSync.native(path.join(root, relative));
  }
  function git(relative: string): string {
    file(path.join(relative, "cmd", "git.exe"));
    file(path.join(relative, "mingw64", "bin", "git.exe"));
    file(path.join(relative, "bin", "bash.exe"));
    return fs.realpathSync.native(path.join(root, relative));
  }
  const discover = (directories: string[], env: NodeJS.ProcessEnv = {}, binShell?: string) => discoverScopedRuntimeReadPaths({
    workspaceRoot: workspace, binShell, env: { ...env, PATH: directories.join(path.delimiter) },
  });

  it("grants complete private runtime installations, including dependencies outside their executable directory", () => {
    const nodeRoot = node("profile/node");
    const pythonRoot = python("profile/anaconda3");
    const gitRoot = git("profile/AppData/Local/Programs/Git");
    const result = discover([nodeRoot, pythonRoot, path.join(gitRoot, "cmd")], {
      USERPROFILE: path.join(root, "profile"), LOCALAPPDATA: path.join(root, "profile", "AppData", "Local"),
    });
    expect(new Set(result)).toEqual(new Set([nodeRoot, pythonRoot, gitRoot]));
    expect(result).not.toContain(path.join(root, "profile"));
  });

  it("resolves duplicate PATH entries and junctions to one installation", () => {
    const installed = node("node");
    const alias = path.join(root, "node-alias");
    fs.symlinkSync(installed, alias, "junction");
    expect(discover([installed, `"${installed}"`, alias])).toEqual([installed]);
  });

  it("discovers the chosen Bash without executing it or requiring it on PATH", () => {
    const gitRoot = git("private-git");
    expect(discover([], {}, path.join(gitRoot, "bin", "bash.exe"))).toEqual([gitRoot]);
    const msysBash = file("msys/usr/bin/bash.exe");
    file("msys/etc/profile");
    file("msys/usr/lib/runtime.dll");
    expect(discover([], {}, msysBash)).toEqual([fs.realpathSync.native(path.join(root, "msys"))]);
  });

  it("does not grant unknown executable directories, missing installs or relative PATH entries", () => {
    file("unknown/node.exe");
    file("unknown/python.exe");
    file("unknown/git.exe");
    file("unknown/bash.exe");
    expect(discover([path.join(root, "unknown"), path.join(root, "absent"), "."])).toEqual([]);
  });

  it("rejects user roots, AppData roots and their ancestors even when runtime markers exist there", () => {
    const profile = node("profile");
    const appData = python("profile/AppData");
    const local = node("profile/AppData/Local");
    expect(discover([profile, appData, local], {
      USERPROFILE: profile, LOCALAPPDATA: local, APPDATA: path.join(appData, "Roaming"),
    })).toEqual([]);
  });

  it("leaves machine-wide tools and Store aliases alone instead of editing protected DACLs", () => {
    const system = path.join(root, "Windows");
    const programs = path.join(root, "Program Files");
    const systemNode = node("Windows/toolchain");
    const systemGit = git("Program Files/Git");
    const storeAlias = python("profile/AppData/Local/Microsoft/WindowsApps");
    expect(discover([systemNode, path.join(systemGit, "cmd"), storeAlias], {
      SystemRoot: system, ProgramFiles: programs,
    })).toEqual([]);
  });

  it("never adds a read-only installation stamp over or inside the writable workspace", () => {
    const inside = node("workspace/tools/node");
    expect(discover([inside])).toEqual([]);
    const outer = node("outer-node");
    workspace = path.join(outer, "project");
    fs.mkdirSync(workspace);
    expect(discover([outer])).toEqual([]);
  });
  it("includes exact protected installations for policy-only containers without granting Program Files", () => {
    const installed = node("Program Files/nodejs"), programs = path.join(root, "Program Files");
    expect(discoverScopedRuntimeReadPaths({ workspaceRoot: workspace, includeSystemInstallations: true,
      env: { PATH: installed, ProgramFiles: programs } })).toEqual([installed]);
    expect(discover([installed], { ProgramFiles: programs })).toEqual([]);
  });
});
