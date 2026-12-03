import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWorktreeShellPolicy, prepareWorktreeShell, validateWorktreeShellPaths, recoverWorktreeShellPolicies,
  type WorktreeShellPrepareOptions, type WorktreeShellInput } from "./worktree-shell";

const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks(); mocks.execFile.mockReset();
  for (const folder of temporary.splice(0)) fs.rmSync(folder, { recursive: true, force: true });
});
const supported = () => ({ tier: "base-container", needsDaclAugmentation: false, warnings: [], probes: {
  baseContainerApiPresent: true, baseContainerSupportsEnumeratePaths: true,
  uiCapabilities: { canBlockClipboardRead: true, canBlockClipboardWrite: true, canBlockInputInjection: true,
    canBlockInputMethodChanges: true, canBlockExternalUiObjects: true, canBlockGlobalUiNamespace: true,
    canBlockDesktopSwitching: true, canBlockLogoffOrShutdown: true, canBlockSystemParameterChanges: true,
    canBlockDisplaySettingsChanges: true },
} });
function fixture() {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-mxc-unit-")));
  temporary.push(base);
  const workspace = path.join(base, "workspace 雪"), cwd = path.join(workspace, "nested"), runtime = path.join(base, "runtime tools");
  const windows = path.join(base, "Windows"), privateDirectory = path.join(base, "private");
  for (const folder of [cwd, path.join(runtime, "lib"), path.join(windows, "System32"), privateDirectory]) fs.mkdirSync(folder, { recursive: true });
  const helperPath = path.join(base, "wxc-exec.exe"), bash = path.join(runtime, "bash.exe");
  for (const file of [helperPath, bash, path.join(windows, "System32", "cmd.exe")]) fs.writeFileSync(file, "fixture only");
  const input: WorktreeShellInput = { command: 'echo "雪 & hello"', cwd, writeRoot: workspace, readPaths: [runtime] };
  const env = { SystemRoot: windows, Path: `${runtime}${path.delimiter}${path.join(windows, "System32")}`, SECRET_API_KEY: "not-child-env" };
  const probe = vi.fn(async () => supported());
  const options: WorktreeShellPrepareOptions = { platform: "win32", helperPath, privateDirectory, env, probe };
  return { base, workspace, cwd, runtime, windows, privateDirectory, helperPath, bash, input, options, probe };
}
function inlinePolicy(argv: string[]) { return JSON.parse(Buffer.from(argv[2], "base64").toString("utf8")); }

describe("MXC policy from trusted worktree context", () => {
  it("keeps only the worktree writable, deduplicates runtime roots and preserves nested cwd", () => {
    const f = fixture();
    const policy = buildWorktreeShellPolicy({ ...f.input, readPaths: [f.runtime, path.join(f.runtime, "lib"), f.runtime, f.cwd] }, f.options);
    expect(policy.filesystem.readwritePaths).toEqual([f.workspace]);
    expect(new Set(policy.filesystem.readonlyPaths)).toEqual(new Set([f.runtime, f.windows]));
    expect(policy.process.cwd).toBe(f.cwd);
    expect(policy.processContainer.filesystem.enumeratePaths).toContain(f.base);
    expect(policy.processContainer.filesystem.enumeratePaths).toContain(path.parse(f.base).root);
    expect(policy.filesystem.deniedPaths).toEqual([]); // Denying that root breaks Node realpath.
    expect(policy.version).toBe("1.0.0"); expect(policy.containment).toBe("processcontainer");
    expect(policy.network).toEqual({ egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } });
    expect(policy.ui).toEqual({ disable: false, clipboard: "none", injection: false });
    expect(policy.processContainer.ui).toEqual({ isolation: "container", desktopSystemControl: false, systemSettings: "none", ime: false });
  });
  it("gives the workload a bounded environment while retaining command PATH and writable caches", () => {
    const f = fixture(), policy = buildWorktreeShellPolicy(f.input, f.options);
    const env = Object.fromEntries(policy.process.env.map(entry => { const at = entry.indexOf("="); return [entry.slice(0, at), entry.slice(at + 1)]; }));
    expect(env.SECRET_API_KEY).toBeUndefined(); expect(env.PATH).toBe(f.options.env!.Path);
    expect(env.TEMP).toBe(f.workspace); expect(env.USERPROFILE).toBe(f.workspace);
    expect(env.NPM_CONFIG_CACHE.startsWith(f.workspace + path.sep)).toBe(true);
    expect(env.SYSTEMROOT).toBe(f.windows);
    expect(env.GIT_OPTIONAL_LOCKS).toBe("0");
  });
  it("preserves a quoted CMD program and metacharacters inside the single /c command", () => {
    const f = fixture(), command = '"C:\\tool space\\node.exe" -e "console.log(\'雪 & %PATH%\')" & echo done';
    const policy = buildWorktreeShellPolicy({ ...f.input, command }, f.options);
    const payload = policy.process.commandLine.split(" /d /s /c ")[1];
    expect(payload.slice(1, -1)).toBe(command);
    expect(policy.process.commandLine.startsWith(`"${path.join(f.windows, "System32", "cmd.exe")}"`)).toBe(true);
  });
  it("rejects Git Bash before probing instead of silently converting or executing it outside", async () => {
    const f = fixture();
    await expect(prepareWorktreeShell({ ...f.input, command: "printf hello", binShell: f.bash }, f.options))
      .rejects.toMatchObject({ code: "worktree_shell_unavailable", reason: "unsupported_shell", message: expect.stringContaining("CMD 或原生 Node") });
    expect(f.probe).not.toHaveBeenCalled(); expect(mocks.execFile).not.toHaveBeenCalled();
  });
  it("rejects sibling cwd, absent runtime and broad profile/root grants", () => {
    const f = fixture();
    expect(() => validateWorktreeShellPaths({ writeRoot: f.workspace, cwd: f.runtime }, f.options.env)).toThrow("工作目录");
    expect(() => buildWorktreeShellPolicy({ ...f.input, readPaths: [path.join(f.base, "absent")] }, f.options)).toThrow("运行时");
    expect(() => buildWorktreeShellPolicy({ ...f.input, readPaths: [path.parse(f.base).root] }, f.options)).toThrow("盘根");
    expect(() => buildWorktreeShellPolicy(f.input, { ...f.options, env: { ...f.options.env, USERPROFILE: f.workspace } })).toThrow("用户配置");
    expect(() => buildWorktreeShellPolicy({ ...f.input, readPaths: [f.base] }, { ...f.options, env: { ...f.options.env, USERPROFILE: f.base } })).toThrow("用户配置");
  });
  it.each(["relative", "\\\\server\\share", "bad\0path"])("refuses invalid root %s", value => {
    const f = fixture();
    expect(() => buildWorktreeShellPolicy({ ...f.input, writeRoot: value }, f.options)).toThrow("绝对路径");
  });
  it("rejects unsupported platforms and oversized child command lines before probing", async () => {
    const f = fixture();
    await expect(prepareWorktreeShell(f.input, { ...f.options, platform: "linux" })).rejects.toMatchObject({ code: "worktree_shell_unavailable", reason: "unsupported_platform" });
    await expect(prepareWorktreeShell({ ...f.input, command: "x".repeat(32767) }, f.options)).rejects.toMatchObject({ reason: "command_too_long" });
    expect(f.probe).not.toHaveBeenCalled();
  });
  it("rejects a NUL environment rather than passing a truncated native block", () => {
    const f = fixture();
    expect(() => buildWorktreeShellPolicy(f.input, { ...f.options, env: { ...f.options.env, Path: "unsafe\0PATH" } }))
      .toThrow("环境包含无效字符");
  });
});

describe("MXC CLI preparation and release, without launching workloads", () => {
  it("probes the exact base64 policy and returns an independent argv/environment", async () => {
    const f = fixture(), result = await prepareWorktreeShell(f.input, f.options);
    expect(result.argv[0]).toBe(f.helperPath); expect(result.argv[1]).toBe("--config-base64");
    expect(inlinePolicy(result.argv)).toEqual(buildWorktreeShellPolicy(f.input, f.options));
    expect(f.probe).toHaveBeenCalledWith(f.helperPath, result.argv.slice(1), result.env);
    expect(result.env).not.toBe(f.options.env);
    expect(fs.readdirSync(f.privateDirectory)).toEqual([]);
    result.release(); result.release();
  });
  it("uses --probe without executing a command and rejects malformed native output", async () => {
    const f = fixture();
    mocks.execFile.mockImplementation((_exe, args, options, callback) => {
      expect(args[0]).toBe("--probe"); expect(options.windowsHide).toBe(true); expect(options.timeout).toBeGreaterThan(0);
      callback(null, "invalid native JSON", "private diagnostic");
    });
    await expect(prepareWorktreeShell(f.input, { ...f.options, probe: undefined })).rejects.toMatchObject({ code: "worktree_shell_unavailable", reason: "probe_failed" });
  });
  it.each(["legacy", "acl", "enumeration", "clipboard", "ui_objects", "namespace", "missing", "error"])("fails closed when probe reports %s", async mode => {
    const f = fixture(), value = supported();
    const answer = mode === "missing" ? null : mode === "error" ? { ...value, error: "unavailable" } : value;
    if (mode === "legacy") value.tier = "appcontainer-dacl";
    if (mode === "acl") value.needsDaclAugmentation = true;
    if (mode === "enumeration") value.probes.baseContainerSupportsEnumeratePaths = false;
    if (mode === "clipboard") value.probes.uiCapabilities.canBlockClipboardWrite = false;
    if (mode === "ui_objects") value.probes.uiCapabilities.canBlockExternalUiObjects = false;
    if (mode === "namespace") value.probes.uiCapabilities.canBlockGlobalUiNamespace = false;
    await expect(prepareWorktreeShell(f.input, { ...f.options, probe: async () => answer })).rejects.toMatchObject({ reason: "unsupported_policy" });
  });
  it("rejects a missing helper without probing or creating a policy", async () => {
    const f = fixture(); fs.unlinkSync(f.helperPath);
    await expect(prepareWorktreeShell(f.input, f.options)).rejects.toMatchObject({ reason: "helper_unavailable" });
    expect(f.probe).not.toHaveBeenCalled(); expect(fs.readdirSync(f.privateDirectory)).toEqual([]);
  });
  it("moves a large encoded policy to an exclusive private file and cleans only that run", async () => {
    const f = fixture(), command = `echo ${"雪".repeat(9000)}`;
    const result = await prepareWorktreeShell({ ...f.input, command }, f.options);
    expect(result.argv[1]).toBe("--config"); expect(result.policyPath).toBe(result.argv[2]);
    const policy = JSON.parse(fs.readFileSync(result.policyPath!, "utf8"));
    expect(policy.process.commandLine).toContain(command);
    expect(f.probe).toHaveBeenCalledWith(f.helperPath, ["--config", result.policyPath], result.env);
    const other = path.join(f.privateDirectory, "unrelated.json"); fs.writeFileSync(other, "keep");
    result.release(); result.release();
    expect(fs.existsSync(result.policyPath!)).toBe(false);
    expect(fs.readdirSync(f.privateDirectory)).toEqual(["unrelated.json"]);
  });
  it("keeps concurrent config ownership independent", async () => {
    const f = fixture(), options = { ...f.options, maxInlineCommandLength: 1 };
    const [a, b] = await Promise.all([prepareWorktreeShell(f.input, options), prepareWorktreeShell(f.input, options)]);
    expect(a.policyPath).not.toBe(b.policyPath); a.release();
    expect(fs.existsSync(b.policyPath!)).toBe(true); b.release();
    expect(fs.readdirSync(f.privateDirectory)).toEqual([]);
  });
  it("allows a private parent of the workspace without granting access to its policy sibling", async () => {
    const f = fixture();
    const result = await prepareWorktreeShell(f.input, { ...f.options, privateDirectory: f.base, maxInlineCommandLength: 1 });
    expect(path.dirname(path.dirname(result.policyPath!))).toBe(f.base);
    expect(result.policyPath!.startsWith(f.workspace + path.sep)).toBe(false);
    const policy = JSON.parse(fs.readFileSync(result.policyPath!, "utf8"));
    expect(policy.filesystem.readwritePaths).toEqual([f.workspace]);
    expect(policy.filesystem.readonlyPaths).not.toContain(f.base);
    result.release(); expect(fs.existsSync(f.workspace)).toBe(true); expect(fs.existsSync(f.runtime)).toBe(true);
  });
  it("uses fresh runtime grants for later commands without modifying an already prepared command", async () => {
    const f = fixture();
    const before = await prepareWorktreeShell(f.input, f.options);
    const after = await prepareWorktreeShell({ ...f.input, readPaths: [] }, f.options);
    expect(inlinePolicy(before.argv).filesystem.readonlyPaths).toContain(f.runtime);
    expect(inlinePolicy(after.argv).filesystem.readonlyPaths).not.toContain(f.runtime);
    expect(f.probe).toHaveBeenCalledTimes(2);
    before.release(); after.release();
  });
  it("removes the private policy when a probe rejects and hides raw diagnostic paths", async () => {
    const f = fixture();
    let error: unknown;
    try { await prepareWorktreeShell(f.input, { ...f.options, maxInlineCommandLength: 1, probe: async () => { throw new Error(`private ${f.base}`); } }); }
    catch (cause) { error = cause; }
    expect(error).toMatchObject({ code: "worktree_shell_unavailable", reason: "prepare_failed" });
    expect(String(error)).not.toContain(f.base); expect(fs.readdirSync(f.privateDirectory)).toEqual([]);
  });
  it("refuses policy files inside the workload's writable or readable paths", async () => {
    const f = fixture();
    for (const privateDirectory of [f.workspace, f.runtime]) {
      await expect(prepareWorktreeShell(f.input, { ...f.options, privateDirectory, maxInlineCommandLength: 1 }))
        .rejects.toMatchObject({ reason: "invalid_policy_directory" });
    }
    expect(f.probe).not.toHaveBeenCalled();
  });
  it("surfaces cleanup failures and permits an exact retry without deleting other content", async () => {
    const f = fixture(), result = await prepareWorktreeShell(f.input, { ...f.options, maxInlineCommandLength: 1 });
    const directory = path.dirname(result.policyPath!), unrelated = path.join(directory, "unrelated");
    fs.writeFileSync(unrelated, "preserve");
    expect(() => result.release()).toThrow("未完整清理"); expect(fs.readFileSync(unrelated, "utf8")).toBe("preserve");
    fs.unlinkSync(unrelated); result.release(); expect(fs.existsSync(directory)).toBe(false);
  });
  it("recovers a dead owner's exact policy only after checking its CLI is also absent", async () => {
    const f = fixture(), options = { ...f.options, maxInlineCommandLength: 1 };
    const dead = await prepareWorktreeShell(f.input, options);
    const active = await prepareWorktreeShell(f.input, options);
    const unrelated = path.join(f.privateDirectory, "run-ABC123"); fs.mkdirSync(unrelated); fs.writeFileSync(path.join(unrelated, "keep"), "unowned");
    const check = vi.fn(async (policy: string) => policy === active.policyPath);
    const result = await recoverWorktreeShellPolicies(f.privateDirectory, { ownerAlive: () => false, policyInUse: check });
    expect(result.removed).toBe(1); expect(fs.existsSync(dead.policyPath!)).toBe(false);
    expect(fs.existsSync(active.policyPath!)).toBe(true); expect(fs.readFileSync(path.join(unrelated, "keep"), "utf8")).toBe("unowned");
    expect(check).toHaveBeenCalledWith(dead.policyPath, "wxc-exec.exe");
    active.release(); dead.release();
  });
  it("preserves active owners, altered policies and uncertain process inspection across recovery", async () => {
    const f = fixture(), result = await prepareWorktreeShell(f.input, { ...f.options, maxInlineCommandLength: 1 });
    const check = vi.fn(async () => false);
    expect((await recoverWorktreeShellPolicies(f.privateDirectory, { ownerAlive: () => true, policyInUse: check })).removed).toBe(0);
    expect(check).not.toHaveBeenCalled();
    expect((await recoverWorktreeShellPolicies(f.privateDirectory, { ownerAlive: () => false, policyInUse: async () => { throw new Error("inspection unavailable"); } })).failed).toBe(1);
    fs.appendFileSync(result.policyPath!, " ");
    expect((await recoverWorktreeShellPolicies(f.privateDirectory, { ownerAlive: () => false, policyInUse: check })).removed).toBe(0);
    expect(check).not.toHaveBeenCalled(); expect(fs.existsSync(result.policyPath!)).toBe(true);
    result.release();
  });
});
