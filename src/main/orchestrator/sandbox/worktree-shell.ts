import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { recoverWorktreePolicyDirectory, removeOwnedPolicy, writePolicyOwner, type PolicyRecoveryOptions } from "./worktree-policy-recovery";

export interface WorktreeShellInput {
  command: string;
  cwd: string;
  writeRoot: string;
  readPaths?: string[];
  /** Git Bash is currently unsupported by Windows PSEC; omission selects CMD. */
  binShell?: string;
}
export interface WorktreeShellPolicy {
  version: "1.0.0";
  containment: "processcontainer";
  lifecycle: { destroyOnExit: true; preservePolicy: false };
  process: { commandLine: string; cwd: string; timeout: number; env: string[] };
  filesystem: { readwritePaths: string[]; readonlyPaths: string[]; deniedPaths: string[] };
  processContainer: { filesystem: { enumeratePaths: string[] }; ui: {
    isolation: "container"; desktopSystemControl: false; systemSettings: "none"; ime: false;
  } };
  network: { egress: { default: "deny" }; ingress: { default: "deny"; hostLoopback: "deny" } };
  ui: { disable: false; clipboard: "none"; injection: false };
}
export interface WorktreeShellPolicyOptions { env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform }
export interface WorktreeShellPrepareOptions extends WorktreeShellPolicyOptions {
  helperPath?: string;
  /** Host-owned directory outside all explicitly readable/writable paths. */
  privateDirectory?: string;
  /** Read-only native capability probe seam for tests. Production uses --probe. */
  probe?: (helperPath: string, args: string[], env: NodeJS.ProcessEnv) => Promise<unknown>;
  maxInlineCommandLength?: number;
}
export interface PreparedWorktreeShell {
  argv: string[];
  env: NodeJS.ProcessEnv;
  policyPath?: string;
  /** Call after the CLI/process tree closes. Idempotent; no ACL restoration exists. */
  release(): void;
}
function unavailable(reason: string, message: string): Error & { code: string; reason: string } {
  // Never propagate raw command, probe stderr or user paths to a UI-facing error.
  return Object.assign(new Error(message), { code: "worktree_shell_unavailable", reason });
}
function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  return Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
}
function key(value: string): string { return path.resolve(value).toLowerCase(); }
function within(value: string, root: string): boolean {
  const relative = path.relative(key(root), key(value));
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}
function localAbsolute(value: string): boolean {
  return typeof value === "string" && Boolean(value) && path.isAbsolute(value)
    && !/^(?:\\\\|\/\/)/u.test(value) && !/[\0\r\n"]/u.test(value)
    && !(process.platform === "win32" && value.slice(2).includes(":"));
}
function canonical(value: string, directory: boolean, rejectAliases = false): string {
  if (!localAbsolute(value)) throw unavailable("invalid_path", "隔离路径必须是有效的本地绝对路径");
  try {
    const absolute = path.resolve(value);
    if (rejectAliases) {
      let current = absolute;
      for (;;) {
        if (fs.lstatSync(current).isSymbolicLink()) throw unavailable("invalid_path", "授权工作区及其祖先不能重定向到其他目录");
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    const resolved = fs.realpathSync.native(absolute), stat = fs.statSync(resolved);
    if (directory ? !stat.isDirectory() : !stat.isFile()) throw unavailable("invalid_path", "隔离路径类型不匹配");
    if (rejectAliases && key(resolved) !== key(absolute)) throw unavailable("invalid_path", "授权工作区路径不能重定向");
    return resolved;
  } catch (error) {
    if ((error as { code?: string }).code === "worktree_shell_unavailable") throw error;
    throw unavailable("invalid_path", "隔离路径不存在或无法核验");
  }
}
function broadRoots(env: NodeJS.ProcessEnv): string[] {
  return ["USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramData", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)"]
    .map(name => envValue(env, name)).filter((value): value is string => Boolean(value && localAbsolute(value)))
    .map(value => { try { return fs.realpathSync.native(value); } catch { return path.resolve(value); } });
}
/** Validate the trusted root and cwd without walking or rewriting their contents. */
export function validateWorktreeShellPaths(input: { writeRoot: string; cwd: string }, env = process.env): { writeRoot: string; cwd: string } {
  const writeRoot = canonical(input.writeRoot, true, true), cwd = canonical(input.cwd, true, true);
  if (!within(cwd, writeRoot)) throw unavailable("invalid_path", "命令工作目录必须位于授权工作区内");
  const windows = envValue(env, "SystemRoot");
  if (key(writeRoot) === key(path.parse(writeRoot).root) || broadRoots(env).some(root => within(root, writeRoot))
    || (windows && within(writeRoot, windows))) throw unavailable("invalid_path", "不能授权整个盘符、系统目录或用户配置目录写入");
  return { writeRoot, cwd };
}
/** CRT quoting for one Windows argv value, including quotes/trailing backslashes. */
function quoteArgument(value: string): string {
  return `"${value.replace(/(\\*)"/gu, "$1$1\\\"").replace(/(\\+)$/u, "$1$1")}"`;
}
function distinctRoots(values: string[]): string[] {
  const unique = [...new Map(values.map(value => [key(value), value])).values()];
  return unique.filter(value => !unique.some(parent => key(value) !== key(parent) && within(value, parent)))
    .sort((left, right) => key(left).localeCompare(key(right)));
}
function ancestors(value: string): string[] {
  const result: string[] = [];
  for (let current = path.dirname(value);;) {
    result.push(current);
    const parent = path.dirname(current);
    if (parent === current) return result;
    current = parent;
  }
}
/**
 * SDK 1.1.0 uses stable JSON contract 1.0.0 and native Windows PSEC only.
 * Explicit RW is limited to the trusted worktree. ALL_APPLICATION_PACKAGES ACLs
 * can independently supply access; this is not an absolute host-path deny list.
 * Denying a volume root also denies Node's lstat despite enumeratePaths. We do
 * not add that incompatible blanket denial or change any host ACL.
 * https://github.com/microsoft/mxc/blob/v1.1.0/docs/backends/process-container/filesystem.md
 */
export function buildWorktreeShellPolicy(input: WorktreeShellInput, options: WorktreeShellPolicyOptions = {}): WorktreeShellPolicy {
  if ((options.platform ?? process.platform) !== "win32") throw unavailable("unsupported_platform", "MXC 工作区隔离仅支持 Windows");
  // MSYS asks for a global BaseNamedObjects directory unavailable to PSEC.
  // https://github.com/microsoft/mxc/issues/1061 — never loosen IPC or run outside.
  if (input.binShell) throw unavailable("unsupported_shell", "本版本 Windows 容器不支持 Git Bash 所需的命名对象；请将命令改写为 CMD 或原生 Node 命令");
  if (typeof input.command !== "string" || !input.command.trim() || input.command.includes("\0")) throw unavailable("invalid_command", "隔离命令为空或包含无效字符");
  const env = options.env ?? process.env;
  const { writeRoot, cwd } = validateWorktreeShellPaths(input, env);
  const windowsValue = envValue(env, "SystemRoot");
  if (!windowsValue) throw unavailable("missing_system_root", "无法确认 Windows 系统目录");
  const windows = canonical(windowsValue, true);
  const shell = canonical(path.join(windows, "System32", "cmd.exe"), false);
  if ((input.readPaths?.length ?? 0) > 128) throw unavailable("invalid_path", "隔离运行时目录数量超出限制");
  const reads = (input.readPaths ?? []).map(value => {
    if (!localAbsolute(value)) throw unavailable("invalid_path", "运行时授权必须是本地绝对路径");
    let resolved: string;
    try { resolved = canonical(value, fs.statSync(value).isDirectory()); }
    catch { throw unavailable("invalid_path", "运行时目录不存在或无法核验"); }
    if (key(resolved) === key(path.parse(resolved).root) || broadRoots(env).some(root => within(root, resolved))) {
      if (key(resolved) !== key(windows)) throw unavailable("invalid_path", "不能将盘根或整个用户配置目录作为运行时授权");
    }
    return resolved;
  });
  const readonlyPaths = distinctRoots([...reads, windows].filter(value => !within(value, writeRoot)));
  const enumeratePaths = [...new Map([writeRoot, cwd, ...readonlyPaths].flatMap(ancestors)
    .filter(value => !within(value, writeRoot) && !readonlyPaths.some(root => within(value, root)))
    .map(value => [key(value), value])).values()].sort((left, right) => key(left).localeCompare(key(right)));
  const commandLine = `${quoteArgument(shell)} /d /s /c "${input.command}"`;
  if (commandLine.length + 1 > 32767) throw unavailable("command_too_long", "命令超过 Windows 进程命令行长度限制");
  // Caller-owned environment avoids leaking host API keys. PSEC may replace
  // LOCALAPPDATA with its own container-profile path after receiving this block.
  const childEnv = [
    `SYSTEMROOT=${windows}`, `WINDIR=${windows}`, `COMSPEC=${path.join(windows, "System32", "cmd.exe")}`,
    `SYSTEMDRIVE=${path.parse(windows).root.replace(/[\\/]+$/u, "")}`,
    `PATH=${envValue(env, "PATH") ?? ""}`, `PATHEXT=${envValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD"}`,
    `TEMP=${writeRoot}`, `TMP=${writeRoot}`, `HOME=${writeRoot}`, `USERPROFILE=${writeRoot}`,
    `APPDATA=${writeRoot}`, `LOCALAPPDATA=${writeRoot}`, `NPM_CONFIG_CACHE=${path.join(writeRoot, ".cyrene-cache", "npm")}`,
    `PIP_CACHE_DIR=${path.join(writeRoot, ".cyrene-cache", "pip")}`, `XDG_CACHE_HOME=${path.join(writeRoot, ".cyrene-cache")}`,
    // Linked-worktree git metadata is read-only; status must not refresh its index.
    "GIT_OPTIONAL_LOCKS=0",
  ];
  if (childEnv.some(value => value.includes("\0"))) throw unavailable("invalid_environment", "隔离命令环境包含无效字符");
  return {
    version: "1.0.0", containment: "processcontainer", lifecycle: { destroyOnExit: true, preservePolicy: false },
    process: { commandLine, cwd, timeout: 0, env: childEnv },
    filesystem: { readwritePaths: [writeRoot], readonlyPaths, deniedPaths: [] },
    processContainer: { filesystem: { enumeratePaths }, ui: {
      isolation: "container", desktopSystemControl: false, systemSettings: "none", ime: false,
    } },
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    ui: { disable: false, clipboard: "none", injection: false },
  };
}
// Lazy Electron access permits the production prepare path in standalone tests.
function electronApp(): typeof import("electron")["app"] {
  return (require("electron") as typeof import("electron")).app;
}
export function getWorktreeShellHelperPath(): string {
  const app = electronApp();
  return app.isPackaged
    ? path.join(process.resourcesPath, "bin", "mxc", "wxc-exec.exe")
    : path.join(app.getAppPath(), "resources", "bin", "mxc", "wxc-exec.exe");
}
/** Startup recovery also checks for an active CLI; dead host PID alone is insufficient. */
export function recoverWorktreeShellPolicies(privateDirectory?: string, options?: PolicyRecoveryOptions) {
  return recoverWorktreePolicyDirectory(privateDirectory ?? path.join(electronApp().getPath("userData"), "worktree-shell-policies"), options);
}
async function probeMxc(helper: string, args: string[], env: NodeJS.ProcessEnv): Promise<unknown> {
  return new Promise((resolve, reject) => execFile(helper, ["--probe", ...args],
    { env, windowsHide: true, timeout: 15_000, maxBuffer: 256 * 1024, encoding: "utf8" }, (error, stdout) => {
      if (error) return reject(unavailable("probe_failed", "MXC 原生能力探针未通过"));
      try { resolve(JSON.parse(stdout)); }
      catch { reject(unavailable("probe_failed", "MXC 原生能力探针返回了无效结果")); }
    }));
}
export function verifyWorktreeShellProbe(value: unknown): void {
  const result = value as { tier?: unknown; needsDaclAugmentation?: unknown; error?: unknown; probes?: {
    baseContainerApiPresent?: unknown; baseContainerSupportsEnumeratePaths?: unknown;
    uiCapabilities?: Record<string, unknown>;
  } } | null;
  if (!result || result.error || result.tier !== "base-container" || result.needsDaclAugmentation !== false
    || result.probes?.baseContainerApiPresent !== true || result.probes?.baseContainerSupportsEnumeratePaths !== true
    || ["canBlockClipboardRead", "canBlockClipboardWrite", "canBlockInputInjection", "canBlockInputMethodChanges",
      "canBlockExternalUiObjects", "canBlockGlobalUiNamespace", "canBlockDesktopSwitching", "canBlockLogoffOrShutdown",
      "canBlockSystemParameterChanges", "canBlockDisplaySettingsChanges"].some(name => result.probes?.uiCapabilities?.[name] !== true)) {
    throw unavailable("unsupported_policy", "当前 Windows 无法执行要求的 MXC 原生隔离策略");
  }
}
export async function prepareWorktreeShell(input: WorktreeShellInput, options: WorktreeShellPrepareOptions = {}): Promise<PreparedWorktreeShell> {
  const env = { ...(options.env ?? process.env) };
  const policy = buildWorktreeShellPolicy(input, { ...options, env });
  let helper: string;
  try { helper = canonical(options.helperPath ?? getWorktreeShellHelperPath(), false); }
  catch { throw unavailable("helper_unavailable", "MXC 工作区隔离程序未安装或不可读取"); }
  const json = JSON.stringify(policy), base64 = Buffer.from(json, "utf8").toString("base64");
  const inline = ["--config-base64", base64];
  const inlineLimit = Math.min(options.maxInlineCommandLength ?? 30_000, 30_000);
  if (!Number.isFinite(inlineLimit) || inlineLimit < 1) throw unavailable("invalid_options", "无效的隔离策略命令行限制");
  let args = inline, policyPath: string | undefined, policyDirectory: string | undefined, released = false;
  const release = () => {
    if (released) return;
    try {
      if (policyDirectory) removeOwnedPolicy(policyDirectory);
      released = true;
    } catch { throw unavailable("policy_cleanup_failed", "隔离策略临时文件未完整清理"); }
  };
  try {
    // Reserve space for argv[0], Windows quoting and the read-only --probe flag.
    if ([helper, "--probe", ...inline].map(quoteArgument).join(" ").length + 1 > inlineLimit) {
      const parent = options.privateDirectory ?? path.join(electronApp().getPath("userData"), "worktree-shell-policies");
      if (!localAbsolute(parent)) throw unavailable("invalid_policy_directory", "隔离策略需要宿主私有目录");
      fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
      const privateRoot = canonical(parent, true, true);
      if ([...policy.filesystem.readwritePaths, ...policy.filesystem.readonlyPaths].some(root => within(privateRoot, root))) {
        throw unavailable("invalid_policy_directory", "隔离策略文件不能位于工作负载可访问的目录");
      }
      policyDirectory = fs.mkdtempSync(path.join(privateRoot, "run-"));
      policyPath = path.join(policyDirectory, "policy.json");
      // A private parent may contain the worktree: the random policy directory
      // is its sibling, not part of the worktree grant. Check the final path too.
      if ([...policy.filesystem.readwritePaths, ...policy.filesystem.readonlyPaths].some(root => within(policyPath!, root))) {
        throw unavailable("invalid_policy_directory", "隔离策略文件不能位于工作负载可访问的目录");
      }
      fs.writeFileSync(policyPath, json, { flag: "wx", mode: 0o600 });
      writePolicyOwner(policyDirectory, json, helper);
      args = ["--config", policyPath];
      if ([helper, "--probe", ...args].map(quoteArgument).join(" ").length + 1 > 32767) throw unavailable("command_too_long", "隔离策略路径超过 Windows 命令行限制");
    }
    verifyWorktreeShellProbe(await (options.probe ?? probeMxc)(helper, args, env));
    return { argv: [helper, ...args], env, ...(policyPath ? { policyPath } : {}), release };
  } catch (error) {
    release();
    if ((error as { code?: string }).code === "worktree_shell_unavailable") throw error;
    throw unavailable("prepare_failed", "MXC 工作区隔离准备失败");
  }
}
