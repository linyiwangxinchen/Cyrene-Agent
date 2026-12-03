import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, expect, it } from "vitest";
import { prepareWorktreeDependencies, describeWorktreeDependencies } from "./worktree-dependencies";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-deps-")));
  roots.push(root);
  const repoRoot = path.join(root, "main");
  const worktreePath = path.join(root, "child");
  const pkg = { name: "fixture", dependencies: { arithmetic: "1.0.0" } };
  for (const dir of [repoRoot, worktreePath]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages: { "": pkg } }));
  }
  const dependency = path.join(repoRoot, "node_modules", "arithmetic");
  fs.mkdirSync(dependency, { recursive: true });
  fs.writeFileSync(path.join(dependency, "index.js"), "exports.add = (a,b) => a+b;\n");
  return { repoRoot, worktreePath, mainWorkspaceRoot: repoRoot, dependency };
}
it("copies independent local packages and executes a changed project against them", async () => {
  const input = fixture();
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "prepared", files: 2 }]);
  fs.writeFileSync(path.join(input.worktreePath, "test.cjs"), "const assert=require('node:assert/strict');assert.equal(require('arithmetic').add(2,3),5);console.log('passed')");
  expect(execFileSync(process.execPath, ["test.cjs"], { cwd: input.worktreePath, encoding: "utf8" })).toContain("passed");
  fs.writeFileSync(path.join(input.worktreePath, "node_modules", "arithmetic", "index.js"), "child-only");
  expect(fs.readFileSync(path.join(input.dependency, "index.js"), "utf8")).toContain("a+b");
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "present" }]);
  fs.writeFileSync(path.join(input.worktreePath, "package-lock.json"), "changed");
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "blocked", reason: "manifest_changed" }]);
});
it("reports missing dependencies before the task starts and does not install", async () => {
  const input = fixture();
  fs.rmSync(path.join(input.repoRoot, "node_modules"), { recursive: true });
  const status = await prepareWorktreeDependencies(input);
  expect(status).toMatchObject([{ state: "missing" }]);
  expect(describeWorktreeDependencies(status)).toContain("不要循环安装或联网重试");
  expect(fs.existsSync(path.join(input.worktreePath, "node_modules"))).toBe(false);
});
it("rebases pnpm internal directory links and keeps them inside the child", async () => {
  const input = fixture();
  fs.renameSync(input.dependency, path.join(input.repoRoot, "node_modules", ".physical"));
  fs.symlinkSync(path.join(input.repoRoot, "node_modules", ".physical"), input.dependency, process.platform === "win32" ? "junction" : "dir");
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "prepared" }]);
  expect(fs.realpathSync(path.join(input.worktreePath, "node_modules", "arithmetic"))).toBe(path.join(input.worktreePath, "node_modules", ".physical"));
  expect(execFileSync(process.execPath, ["-e", "console.log(require('arithmetic').add(1,2))"], { cwd: input.worktreePath, encoding: "utf8" }).trim()).toBe("3");
});
it("rejects dependency links outside node_modules without copying or changing their targets", async () => {
  const input = fixture();
  const external = path.join(input.repoRoot, "external");
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, "sentinel"), "original");
  fs.symlinkSync(external, path.join(input.repoRoot, "node_modules", "external"), process.platform === "win32" ? "junction" : "dir");
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "blocked", reason: "external_link" }]);
  expect(fs.existsSync(path.join(input.worktreePath, "node_modules"))).toBe(false);
  expect(fs.readFileSync(path.join(external, "sentinel"), "utf8")).toBe("original");
});
it("enforces copy budgets without leaving staging files", async () => {
  const input = fixture();
  expect(await prepareWorktreeDependencies({ ...input, maxBytes: 1 })).toMatchObject([{ state: "blocked", reason: "copy_limit" }]);
  expect(fs.readdirSync(input.worktreePath)).toEqual(["package-lock.json", "package.json"]);
});
it("rebases pnpm launcher NODE_PATH instead of pointing back at the main packages", async () => {
  const input = fixture();
  const bin = path.join(input.repoRoot, "node_modules", ".bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "arithmetic.cmd"), `@SET "NODE_PATH=${path.dirname(input.dependency)}"\r\n`);
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "prepared" }]);
  const copied = fs.readFileSync(path.join(input.worktreePath, "node_modules", ".bin", "arithmetic.cmd"), "utf8");
  expect(copied).not.toContain(input.repoRoot);
  expect(copied).toContain(path.join(input.worktreePath, "node_modules"));
  expect(fs.readFileSync(path.join(bin, "arithmetic.cmd"), "utf8")).toContain(input.repoRoot);
});
it("does not prepare packages from an invalid package manifest", async () => {
  const input = fixture();
  fs.writeFileSync(path.join(input.worktreePath, "package.json"), "not json");
  expect(await prepareWorktreeDependencies(input)).toMatchObject([{ state: "blocked", reason: "invalid_tree" }]);
  expect(fs.existsSync(path.join(input.worktreePath, "node_modules"))).toBe(false);
});
it("does not transplant Python environments that embed the main path", async () => {
  const input = fixture();
  fs.writeFileSync(path.join(input.worktreePath, "pyproject.toml"), "[project]\nname='example'");
  expect(await prepareWorktreeDependencies(input)).toEqual(expect.arrayContaining([expect.objectContaining({ ecosystem: "python", state: "missing", reason: "environment_not_portable" })]));
});
