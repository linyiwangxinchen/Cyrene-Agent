// Sandbox Runtime (SRT) 接入层 — Windows 命令执行沙箱
//
// 设计：
// - 启动只读检测安装状态；实际工作区授权延迟到第一次 Shell，设置页可显式修复。
// - wrapWithSandbox(command, cwd) 把命令字符串包成 SandboxWrapOutcome 返回：
//   { ok: true, argv, env } 或 { ok: false, reason }（disabled / not_ready / wrap_failed）。
//   本层只归一化结果、不做 fallback 决策；拒绝还是降级由 run_shell 的 ExecutionPlan 路由
//   （不可因 wrap 失败而 fail-open：需要沙箱的命令在 wrap 成功前不允许 spawn）。
// - CYRENE_SRT=0 环境变量可强制禁用（reason: "disabled"）。
//
// SRT API 要点（已 PoC 验证）：
// - namespace import（无 default export）：`await import('@anthropic-ai/sandbox-runtime')`
// - resolveSrtWin({ path: VENDORED_SRT_WIN_EXE }) → { exe, prependArgs: ['--srt-win'] }
// - checkWindowsSandboxStatusAsync({ srtWin }) → { user: { provisioned, credPresent, sid }, wfp: { state } }
//   cannot-read 不表示 WFP 缺失；实际 initialize 还要验证 WFP 隔离生效
// - installWindowsSandboxAsync({ srtWin }) → { user, wfp, cancelled? }
//   cancelled:true 表示用户没点 UAC（不报错）
// - SandboxManager.initialize(config) 一次性初始化
// - SandboxManager.wrapWithSandboxArgv(cmdStr, binShell?, customConfig?, abortSignal?, cwd?, options?)
//   → { argv, env }，调用方自己 spawn({ shell: false })
// - command 参数是字符串（SRT 内部用 cmd.exe /c 跑，inner shell 在沙箱里所以安全）
// - allowWrite 目录必须先 mkdirSync 存在，否则 ACL grant 被丢弃

import * as fs from "fs";
import * as path from "path";
import { logger, LogTag } from "../../logger";
import { getCurrentLevel } from "../../permission";
import type { AgentFileAccessLevel } from "../../permission-policy";
import type { SandboxDiagnosticCode, SandboxStatus, SandboxRuntimeDirectories, SandboxRuntimeDirectoryResult } from "../../../shared/sandbox-status";
import { discoverScopedRuntimeReadPaths } from "./scoped-runtime-paths";
import { getRuntimeDirectoryStore } from "./runtime-directory-store";
import { prepareWorktreeShell, recoverWorktreeShellPolicies } from "./worktree-shell";

// ── 模块级单例 ──────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SrtModule = any;

let srtModule: SrtModule | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let srtWin: any = null;
/** 实际可执行的 srt-win.exe 路径（打包后指向 app.asar.unpacked 里的真实文件） */
let srtWinExePath: string | null = null;
let sandboxReady = false;
let sandboxDisabled = false;
let activeWorktreeLeases = 0;
const pendingWorktreeReleases = new Set<() => void>();
let policyRecovery: Promise<void> | undefined;
function retryWorktreeReleases(): boolean {
  for (const release of [...pendingWorktreeReleases]) {
    try { release(); } catch { /* Retain the exact callback and its lease for retry. */ }
  }
  return pendingWorktreeReleases.size === 0;
}
function holdWorktreePolicy(prepared: Awaited<ReturnType<typeof prepareWorktreeShell>>): () => void {
  activeWorktreeLeases++;
  let released = false;
  const release = () => {
    if (released) return;
    try { prepared.release(); }
    catch (error) {
      pendingWorktreeReleases.add(release);
      logger.warn(LogTag.Runtime, "[Sandbox] Worktree request file cleanup pending retry");
      throw error;
    }
    released = true;
    pendingWorktreeReleases.delete(release);
    activeWorktreeLeases--;
  };
  return release;
}
async function recoverOldWorktreePolicies(): Promise<void> {
  await (policyRecovery ??= recoverWorktreeShellPolicies().then(result => {
    if (result.failed) logger.warn(LogTag.Runtime, "[Sandbox] Some old worktree request files remain for recovery");
  }).catch(() => {
    policyRecovery = undefined;
    logger.warn(LogTag.Runtime, "[Sandbox] Worktree request file recovery could not complete");
  }));
}
let initAttempted = false;
/** 请求集合也包含未能应用的可选授权，避免每条命令重复尝试同一组 ACL。 */
let sandboxSessionKey: string | null = null;
/** 实际生效的授权；活动租约只能复用其子集，不能据请求集合推断已授权。 */
let sandboxSession: { level: AgentFileAccessLevel; workspaceRoot: string; runtimeReadPaths: string[] } | null = null;

/** 连续失败后停止重复尝试；更换工作区/档位或显式修复可恢复。 */
const ENSURE_MAX_FAILURES = 3;
let ensureFailCount = 0;
let lastFailedSessionKey: string | null = null;
let lastStatus: SandboxStatus = { state: "failed", code: "module_unavailable", stage: "load" };
let managerTouched = false;
/** 启动 helper 的读取执行授权；与整个 SDK 会话共用 holder，不能单独提前撤销。 */
let bootstrapGrant: { sandboxUserSid: string; holderPid: number; srtWin: SrtModule } | null = null;
let activeLeases = 0;
let operationTail: Promise<unknown> = Promise.resolve();

/** SRT 是全局单例：整个 ensure + wrap、状态探测及修复必须排队。 */
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationTail.then(operation, operation);
  operationTail = result.catch(() => {});
  return result;
}

// ── 环境开关 ────────────────────────────────────────────

function isSrtDisabledByEnv(): boolean {
  return process.env.CYRENE_SRT === "0" || process.env.CYRENE_SRT === "false";
}

function isWindows(): boolean {
  return process.platform === "win32";
}

/**
 * 打包后 vendor/srt-win 由 electron-builder 的 asarUnpack 解到 app.asar.unpacked，
 * 但包内 VENDORED_SRT_WIN_EXE 常量仍指向 app.asar 虚拟路径 ——
 * spawn 无法执行 asar 虚拟路径里的 exe（ENOENT），需重写到真实磁盘路径。
 */
function toUnpackedSrtWinPath(p: string): string {
  const asarSep = `${path.sep}app.asar${path.sep}`;
  return p.includes(asarSep)
    ? p.replace(asarSep, `${path.sep}app.asar.unpacked${path.sep}`)
    : p;
}

// ── 项目根检测 ──────────────────────────────────────────

/**
 * 从 cwd 向上查找项目根（.git / package.json / tsconfig.json）。
 * 找不到则回退到 cwd 本身。
 */
function detectProjectRoot(cwd: string): string {
  const start = path.resolve(cwd);
  let dir = start;
  for (let i = 0; i < 20; i++) {
    const hasGit = fs.existsSync(path.join(dir, ".git"));
    const hasPkg = fs.existsSync(path.join(dir, "package.json"));
    const hasTs = fs.existsSync(path.join(dir, "tsconfig.json"));
    if (hasGit || hasPkg || hasTs) {
      const markers = [hasGit && ".git", hasPkg && "package.json", hasTs && "tsconfig.json"].filter(Boolean).join(",");
      logger.info(LogTag.Runtime, `[Sandbox] detectProjectRoot: ${start} → ${dir} (found ${markers})`);
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break; // 到达磁盘根
    dir = parent;
  }
  logger.info(LogTag.Runtime, `[Sandbox] detectProjectRoot: no project marker found from ${start}, fallback to cwd`);
  return path.resolve(cwd);
}

// ── 按档位构建 per-call filesystem 配置 ──────────────────

/**
 * Windows 的 allowRead/allowWrite 只能在 SandboxManager.initialize 时授权。
 * 每次命令只传 deny 规则，避免 SRT 拒绝 per-exec grant。
 * - full: 返回 null（不走沙箱，调用方直接 spawn）
 *
 * allowWrite 目录会先 mkdirSync 确保存在（ACL grant 依赖）。
 */
function buildFilesystemConfigForLevel(
  cwd: string,
  level: AgentFileAccessLevel,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): { filesystem: any } | null {
  logger.info(LogTag.Runtime, `[Sandbox] buildFilesystemConfigForLevel: level=${level} cwd=${cwd}`);

  switch (level) {
    case "project-read-only":
    case "read-only":
    case "scoped":
      logger.info(LogTag.Runtime, `[Sandbox] fs config [${level}]: per-exec denies only; grants were applied at session initialization`);
      return {
        filesystem: {
          denyRead: [],
          denyWrite: [],
        },
      };
    case "per-action":
      logger.info(LogTag.Runtime, `[Sandbox] fs config [per-action]: filesystem.disabled=true (user approved, fs unrestricted)`);
      return {
        filesystem: {
          disabled: true,
        },
      };
    case "full":
      logger.info(LogTag.Runtime, `[Sandbox] fs config [full]: null (no sandbox, direct spawn)`);
      return null;
  }
}

// ── SandboxManager 初始化 ──────────────────────────────

/**
 * 构建 SandboxManager.initialize 接受的 config。
 * allowWrite 目录必须先存在，否则 ACL grant 被丢弃。
 */
export function resolveSandboxSessionFilesystem(level: AgentFileAccessLevel, workspaceRoot: string): { allowRead?: string[]; allowWrite: string[]; denyRead: string[]; denyWrite: string[]; disabled?: boolean } {
  switch (level) {
    case "project-read-only":
      return { allowRead: [workspaceRoot], allowWrite: [], denyRead: [], denyWrite: [] };
    case "read-only":
      return { allowWrite: [], denyRead: [], denyWrite: [] };
    case "scoped":
      return { allowWrite: [workspaceRoot], denyRead: [], denyWrite: [] };
    case "per-action":
      // 用户已审批本次操作，但 Windows 仍须在会话初始化时授予该工作区访问权。
      return { allowWrite: [workspaceRoot], denyRead: [], denyWrite: [] };
    case "full":
      return { allowWrite: [], denyRead: [], denyWrite: [], disabled: true };
  }
}

function buildSandboxConfig(level: AgentFileAccessLevel, workspaceRoot: string, runtimeReadPaths: string[]): SrtModule["SandboxRuntimeConfig"] {
  // 确保 allowWrite 目录存在（ACL grant 依赖）
  const filesystem = resolveSandboxSessionFilesystem(level, workspaceRoot);
  // initialize 的 WFP 验证早于 SDK 自己的文件授权，因此先 bootstrap，成功后
  // 再让 SDK 同 PID 幂等持有该单文件授权，纳入其正常 reset/进程退出清理。
  filesystem.allowRead = [...(filesystem.allowRead ?? []), ...runtimeReadPaths, srtWinExePath!];
  filesystem.denyWrite = [...filesystem.denyWrite, ...runtimeReadPaths];
  for (const writableRoot of filesystem.allowWrite) {
    try {
      fs.mkdirSync(writableRoot, { recursive: true });
    } catch (err) {
      logger.warn(LogTag.Runtime, `[Sandbox] mkdir workspace root failed: ${writableRoot}`, err);
    }
  }
  return {
    network: {
      allowedDomains: [],
      deniedDomains: [],
    },
    filesystem,
    windows: {
      srtWin: { path: srtWinExePath ?? srtModule.VENDORED_SRT_WIN_EXE },
    },
  };
}

/**
 * 初始化 SandboxManager（装好之后调用）。
 * 不做安装，不做状态检查 — 调用方确保已 provisioned。
 */
async function initSandboxManager(level: AgentFileAccessLevel, cwd: string, runtimeReadPaths: string[]): Promise<void> {
  if (!srtModule) throw new Error("SRT module not loaded");
  // ensureSandboxReady 已确定可信根目录；这里不能再向上推断项目扩大范围。
  const workspaceRoot = path.resolve(cwd);
  const config = buildSandboxConfig(level, workspaceRoot, runtimeReadPaths);
  logger.info(LogTag.Runtime, `[Sandbox] initSandboxManager: cwd=${cwd} allowWrite=${config.filesystem.allowWrite.join(",")} srtWin=${config.windows.srtWin.path}`);
  await srtModule.SandboxManager.initialize(config);
  logger.info(LogTag.Runtime, "[Sandbox] SandboxManager.initialize completed");
}

// ── 状态与诊断 ───────────────────────────────────────────

function environmentStatus(): SandboxStatus | undefined {
  if (!isWindows()) return { state: "unsupported", code: "unsupported_platform" };
  sandboxDisabled = isSrtDisabledByEnv();
  if (sandboxDisabled) return { state: "disabled", code: "environment_disabled" };
  return undefined;
}

function failed(error: unknown, stage: NonNullable<SandboxStatus["stage"]>): SandboxStatus {
  const raw = error && typeof error === "object" ? error as { code?: unknown; syscall?: unknown } : undefined;
  const code = typeof raw?.code === "string" ? raw.code : "";
  let diagnostic: SandboxDiagnosticCode = stage === "load" ? "module_unavailable"
    : stage === "install" ? "install_failed" : stage === "wrap" ? "wrap_failed" : "initialization_failed";
  if (code === "srt_win_not_found" || (stage === "load" && code === "ENOENT")) diagnostic = "binary_missing";
  else if (code === "not_provisioned") diagnostic = "not_provisioned";
  else if (code === "wfp_fence_inactive") diagnostic = "wfp_fence_inactive";
  else if (code === "wfp_verify_inconclusive" || code === "wfp_verify_unparseable") diagnostic = "wfp_verify_inconclusive";
  else if (code === "EADDRINUSE" || (code === "EACCES" && raw?.syscall === "listen") || code === "wfp_verify_bind_failed") diagnostic = "port_unavailable";
  else if (code === "acl_grant_failed" || code === "acl_stamp_failed" || code === "acl_revoke_failed") diagnostic = "acl_failed";
  else if (code.startsWith("install_")) diagnostic = "install_failed";
  // 固定诊断不带 SDK message、命令、路径、环境变量或凭据。
  return { state: "failed", code: diagnostic, stage };
}

function remember(status: SandboxStatus): SandboxStatus {
  lastStatus = status;
  logger.info(LogTag.Runtime, `[Sandbox] ${JSON.stringify(status)}`);
  return { ...status };
}

function installationStatus(raw: any): SandboxStatus {
  const userProvisioned = raw?.user?.provisioned === true;
  const credentialsPresent = raw?.user?.credPresent === true;
  const networkFilter = ["installed", "absent", "cannot-read"].includes(raw?.wfp?.state)
    ? raw.wfp.state as SandboxStatus["networkFilter"] : undefined;
  const fields = { userProvisioned, credentialsPresent, ...(networkFilter ? { networkFilter } : {}), stage: "status" as const };
  if (!userProvisioned) return { ...fields, state: "not_installed", code: "not_provisioned" };
  if (!credentialsPresent) return { ...fields, state: "repair_required", code: "credentials_missing" };
  if (networkFilter === "absent") return { ...fields, state: "repair_required", code: "wfp_missing" };
  if (!networkFilter) return { ...fields, state: "failed", code: "initialization_failed" };
  // cannot-read 是非管理员无法枚举 WFP；真正就绪由 initialize 的行为验证决定。
  return { ...fields, state: "available" };
}

interface InstallationProbe {
  status: SandboxStatus;
  sandboxUserSid?: string;
}

function installationProbe(raw: any): InstallationProbe {
  const sid = raw?.user?.sid;
  return {
    status: installationStatus(raw),
    ...(typeof sid === "string" && /^S-1-\d+(?:-\d+)+$/.test(sid) ? { sandboxUserSid: sid } : {}),
  };
}

async function loadRuntime(): Promise<boolean> {
  if (srtModule && srtWin) return true;
  initAttempted = true;
  try {
    srtModule ??= await import("@anthropic-ai/sandbox-runtime");
    srtWinExePath = toUnpackedSrtWinPath(srtModule.VENDORED_SRT_WIN_EXE as string);
    srtWin = srtModule.resolveSrtWin({ path: srtWinExePath });
    return true;
  } catch (error) {
    srtWin = null;
    remember(failed(error, "load"));
    return false;
  }
}

async function probeInstallation(): Promise<InstallationProbe> {
  try {
    return installationProbe(await srtModule.checkWindowsSandboxStatusAsync({ srtWin }));
  } catch (error) { return { status: failed(error, "status") }; }
}

/** 启动只读探测，不安装、不授权工作区；失败后可显式重新检测或修复。 */
export function initSandbox(): Promise<void> {
  return serialized(async () => {
    const environment = environmentStatus();
    if (environment) { remember(environment); return; }
    if (initAttempted && srtModule && srtWin) return;
    if (await loadRuntime()) remember((await probeInstallation()).status);
  });
}

/** 仅表示已加载，可尝试 wrap；不代表工作区初始化完成。 */
export function isSandboxReady(): boolean {
  return !!srtModule && !sandboxDisabled && !isSrtDisabledByEnv() && isWindows();
}

/** 设置页只读检测：绝不触发 UAC、初始化或 ACL 修改。 */
export function getSandboxStatus(): Promise<SandboxStatus> {
  return serialized(async () => {
    const environment = environmentStatus();
    if (environment) return remember(environment);
    if (!await loadRuntime()) return { ...lastStatus };
    const { status } = await probeInstallation();
    if (status.state !== "available") sandboxReady = false;
    if (status.state === "available") {
      // 状态探测已实际恢复，解除旧 status 故障的重试锁；不修改 ACL 或启动命令。
      if (lastStatus.stage === "status") restoreRetryBudget();
      if (sandboxReady) return remember({ ...status, state: "ready" });
      // 已安装并不能否定实际工作区发生过的初始化错误。
      if (lastStatus.state === "failed" && ["initialize", "wrap"].includes(lastStatus.stage ?? "") && lastStatus.code !== "busy") {
        return remember({ ...status, state: "failed", code: lastStatus.code, stage: lastStatus.stage });
      }
    }
    return remember(status);
  });
}

function busyStatus(): SandboxStatus { return { state: "failed", code: "busy", stage: "initialize" }; }

async function grantBootstrapRuntime(sandboxUserSid: string | undefined): Promise<void> {
  if (!sandboxUserSid || !srtWinExePath || !srtWin) throw new Error("Sandbox runtime identity unavailable");
  // SDK 的 ACL 命令由当前用户执行，可在另一账户尚无法启动 helper 时授予它 RX。
  // 先记录：SDK 抛错也可能已写入部分 ACL，必须进入同一清理路径。
  bootstrapGrant = { sandboxUserSid, holderPid: process.pid, srtWin };
  try {
    await srtModule.grantWindowsAcl({ ...bootstrapGrant, read: [srtWinExePath], write: [] });
  } catch {
    throw Object.assign(new Error("Sandbox runtime access grant failed"), { code: "acl_grant_failed" });
  }
}

async function revokeBootstrapRuntime(): Promise<void> {
  if (!bootstrapGrant) return;
  try {
    // revoke 按 holder 撤销全部 grants，无单路径选项；只在无活动租约、整个
    // SDK 会话停止后调用。使用授权时捕获的身份，不受后续状态探测/重装影响。
    const outcomes = await srtModule.revokeWindowsAcl(bootstrapGrant);
    const restored = await srtModule.restoreWindowsAcl(bootstrapGrant);
    const success = new Set(["revoked", "stillHeld", "restored", "alreadyOriginal"]);
    if (!Array.isArray(outcomes) || !Array.isArray(restored) || [...outcomes, ...restored].some(entry => !success.has(entry?.status))) {
      throw new Error("Sandbox runtime access cleanup incomplete");
    }
    bootstrapGrant = null;
  } catch {
    // 保留记录，下次 reset/repair 必须重试清理，不能带着未知权限状态继续执行。
    throw Object.assign(new Error("Sandbox runtime access cleanup failed"), { code: "acl_revoke_failed" });
  }
}

async function resetManager(): Promise<boolean> {
  try {
    if (srtModule && managerTouched) await srtModule.SandboxManager.reset();
    managerTouched = false;
    await revokeBootstrapRuntime();
    return true;
  } catch (error) {
    remember(failed(error, "initialize"));
    return false;
  } finally {
    sandboxReady = false;
    sandboxSessionKey = null;
    sandboxSession = null;
  }
}

function restoreRetryBudget(): void { ensureFailCount = 0; lastFailedSessionKey = null; }

async function installSandbox(): Promise<InstallationProbe> {
  try {
    const result = await srtModule.installWindowsSandboxAsync({ srtWin });
    if (result?.cancelled) return { status: { state: "cancelled", code: "cancelled", stage: "install" } };
    // 安装 API 自身返回安装后的真实 status。半安装仍不可宣告可用。
    return installationProbe(result);
  } catch (error) { return { status: failed(error, "install") }; }
}

/** 仅由用户点击安装/修复触发；安装后显示 available，工作区仍需实际初始化。 */
export function repairSandbox(): Promise<SandboxStatus> {
  return serialized(async () => {
    retryWorktreeReleases();
    const environment = environmentStatus();
    if (environment) return remember(environment);
    if (activeLeases > 0) return busyStatus();
    const previousCode = lastStatus.code;
    restoreRetryBudget();
    if (!await loadRuntime()) return { ...lastStatus };
    if (!await resetManager()) return { ...lastStatus };
    const { status: installation } = await probeInstallation();
    if (installation.state === "available" && ["port_unavailable", "workspace_unavailable", "acl_failed"].includes(previousCode ?? "")) {
      // 安装完整，工作区/端口故障只重置会话与重试预算，避免无益地轮换账户密码。
      return remember(installation);
    }
    return remember((await installSandbox()).status);
  });
}

async function ensureReady(cwd: string, trustedWorkspaceRoot: string | undefined, level: AgentFileAccessLevel, binShell?: string): Promise<boolean> {
  const environment = environmentStatus();
  if (environment) { remember(environment); return false; }
  if (level === "full") return false;
  let workspaceRoot: string;
  try {
    workspaceRoot = trustedWorkspaceRoot ? fs.realpathSync.native(trustedWorkspaceRoot)
      : level === "project-read-only" ? detectProjectRoot(cwd) : path.resolve(cwd);
  } catch {
    remember({ state: "failed", code: "workspace_unavailable", stage: "initialize" });
    return false;
  }
  const runtimeStore = level === "scoped" ? await getRuntimeDirectoryStore() : undefined;
  const explicitRuntimeReadPaths = runtimeStore?.readPaths(workspaceRoot) ?? [];
  const runtimeReadPaths = runtimeStore ? [...new Set([
    ...runtimeStore.filterDiscoveredPaths(discoverScopedRuntimeReadPaths({ workspaceRoot, binShell })),
    ...explicitRuntimeReadPaths,
  ])].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())) : [];
  const desiredSessionKey = JSON.stringify({ level, workspaceRoot, runtimeReadPaths });
  if (sandboxReady && sandboxSessionKey === desiredSessionKey) return true;
  // 后台 Bash 可能需要 PATH 之外的 Git；同根 CMD 需求更少时，不能撤销它的
  // 活动授权，也不必报 busy。租约结束后仍按精确 key 重建会话以收窄权限。
  if (activeLeases > 0 && sandboxReady && sandboxSession?.level === level
    && sandboxSession.workspaceRoot.toLowerCase() === workspaceRoot.toLowerCase()
    && runtimeReadPaths.every(runtime => sandboxSession!.runtimeReadPaths.some(
      granted => granted.toLowerCase() === runtime.toLowerCase(),
    ))) return true;
  if (activeLeases > 0) { remember(busyStatus()); return false; }
  if (lastFailedSessionKey !== null && lastFailedSessionKey !== desiredSessionKey) restoreRetryBudget();
  if (ensureFailCount >= ENSURE_MAX_FAILURES) return false;
  // 没有启动过时保持旧入口契约；启动加载失败则允许恢复。
  if (!initAttempted && !srtModule) return false;
  if (!await loadRuntime()) return false;
  const rejectAttempt = (status: SandboxStatus): false => {
    remember(status);
    if (status.state !== "cancelled") { ensureFailCount++; lastFailedSessionKey = desiredSessionKey; }
    return false;
  };
  let installation = await probeInstallation();
  // 撤销旧会话及启动授权在任何重装之前完成，避免账户/SID 变更后遗失清理身份。
  if (!await resetManager()) return rejectAttempt(lastStatus);
  if (installation.status.state === "not_installed" || installation.status.state === "repair_required") {
    installation = await installSandbox();
  }
  const { status } = installation;
  if (status.state !== "available") return rejectAttempt(status);
  let appliedRuntimeReadPaths = runtimeReadPaths;
  try {
    await grantBootstrapRuntime(installation.sandboxUserSid);
    managerTouched = true;
    try {
      await initSandboxManager(level, workspaceRoot, runtimeReadPaths);
    } catch (error) {
      const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
      // 已安装的工具可能可执行但不可修改 DACL。仅此可选授权失败可重试基础
      // 沙箱；SDK 先 grant 再 stamp，仅 grant 失败能确定尚未写入 deny ACE。
      // stamp/bootstrap/WFP 等错误仍关闭执行，基础工作区 ACL 也必须真实成功。
      // Explicit user grants must either apply or produce an actionable failure;
      // silently dropping them would make saved settings claim unavailable access.
      if (runtimeReadPaths.length === 0 || explicitRuntimeReadPaths.length > 0 || code !== "acl_grant_failed") throw error;
      if (!await resetManager()) return rejectAttempt(lastStatus);
      appliedRuntimeReadPaths = [];
      await grantBootstrapRuntime(installation.sandboxUserSid);
      managerTouched = true;
      await initSandboxManager(level, workspaceRoot, appliedRuntimeReadPaths);
      logger.warn(LogTag.Runtime, "[Sandbox] Optional runtime read/execute grants were not applied; using the base workspace sandbox");
    }
    if (getCurrentLevel() !== level) {
      if (!await resetManager()) return rejectAttempt(lastStatus);
      return rejectAttempt(busyStatus());
    }
    sandboxReady = true;
    sandboxSessionKey = desiredSessionKey;
    sandboxSession = { level, workspaceRoot, runtimeReadPaths: appliedRuntimeReadPaths };
    restoreRetryBudget();
    remember({ ...status, state: "ready", stage: "initialize" });
    return true;
  } catch (error) {
    const diagnostic = failed(error, "initialize");
    return rejectAttempt(await resetManager() ? diagnostic : lastStatus);
  }
}

export function ensureSandboxReady(cwd: string = process.cwd(), trustedWorkspaceRoot?: string): Promise<boolean> {
  const level = getCurrentLevel();
  return serialized(() => ensureReady(cwd, trustedWorkspaceRoot, level));
}

export type SandboxWrapOutcome =
  | { ok: true; argv: string[]; env: NodeJS.ProcessEnv; release?: () => void }
  | { ok: false; reason: "disabled" | "not_ready" | "wrap_failed"; detail?: string; diagnostic?: SandboxStatus };

/** Trusted tool context only; never sourced from model command arguments. */
export interface SandboxIsolation { writeRoot: string; allowWrites: boolean; gitReadPaths?: string[] }

/** 租约保留到子进程真正结束，防止运行中的会话被 repair/reset 或另一工作区撤销。 */
export function wrapWithSandbox(
  command: string,
  cwd?: string,
  binShell?: string,
  trustedWorkspaceRoot?: string,
  options?: { holdSession?: boolean; isolation?: SandboxIsolation },
): Promise<SandboxWrapOutcome> {
  const level = getCurrentLevel();
  return serialized(async () => {
    if (getCurrentLevel() !== level) return { ok: false, reason: "not_ready", diagnostic: busyStatus() };
    const worktreeCleanupReady = retryWorktreeReleases();
    // A subtask has its own container policy even when its parent has full access.
    // MXC does not share the SRT account, installation, ACLs, or global session.
    if (options?.isolation) {
      if (!isWindows()) return { ok: false, reason: "disabled", diagnostic: { state: "unsupported", code: "unsupported_platform" } };
      if (!worktreeCleanupReady) return { ok: false, reason: "not_ready", diagnostic: busyStatus() };
      await recoverOldWorktreePolicies();
      if (!options.isolation.allowWrites || level === "read-only" || level === "project-read-only") {
        return { ok: false, reason: "not_ready", diagnostic: { state: "failed", code: "worktree_read_only" } };
      }
      let prepared: Awaited<ReturnType<typeof prepareWorktreeShell>> | undefined;
      let releasePrepared: (() => void) | undefined;
      try {
        const writeRoot = fs.realpathSync.native(options.isolation.writeRoot);
        const runtimeStore = await getRuntimeDirectoryStore();
        const readPaths = [...new Set([
          ...runtimeStore.filterDiscoveredPaths(discoverScopedRuntimeReadPaths({ workspaceRoot: writeRoot, binShell, includeSystemInstallations: true })),
          ...runtimeStore.readPaths(writeRoot),
          ...(options.isolation.gitReadPaths ?? []),
        ])];
        prepared = await prepareWorktreeShell({ command, cwd: cwd || writeRoot, writeRoot, readPaths, binShell });
        releasePrepared = holdWorktreePolicy(prepared);
        if (getCurrentLevel() !== level) {
          releasePrepared();
          return { ok: false, reason: "not_ready", diagnostic: busyStatus() };
        }
        return { ok: true, argv: prepared.argv, env: prepared.env, release: releasePrepared };
      } catch (error) {
        try { releasePrepared?.(); } catch { /* The exact policy and lease remain in the retry queue. */ }
        const unsupportedShell = (error as { code?: string; reason?: string })?.code === "worktree_shell_unavailable"
          && (error as { reason?: string }).reason === "unsupported_shell";
        return { ok: false, reason: "not_ready", diagnostic: { state: "failed", code: unsupportedShell ? "worktree_shell_unsupported" : "write_boundary_unverified", stage: "initialize" } };
      }
    }
    const environment = environmentStatus();
    if (environment) return { ok: false, reason: "disabled", diagnostic: remember(environment) };
    if (level === "full") return { ok: false, reason: "disabled", detail: "full level" };
    const resolvedCwd = cwd || process.cwd();
    if (!await ensureReady(resolvedCwd, trustedWorkspaceRoot, level, binShell)) {
      return { ok: false, reason: "not_ready", diagnostic: { ...lastStatus } };
    }
    if (getCurrentLevel() !== level) return { ok: false, reason: "not_ready", diagnostic: busyStatus() };
    try {
      const customConfig = buildFilesystemConfigForLevel(resolvedCwd, level);
      if (!customConfig) return { ok: false, reason: "not_ready", diagnostic: busyStatus() };
      const wrapped = await srtModule.SandboxManager.wrapWithSandboxArgv(command, binShell, customConfig, undefined, resolvedCwd, undefined);
      if (!wrapped || !Array.isArray(wrapped.argv) || wrapped.argv.length === 0 || !wrapped.argv.every((arg: unknown) => typeof arg === "string")) {
        throw new Error("Invalid sandbox argv");
      }
      if (getCurrentLevel() !== level) throw new Error("Permission changed during sandbox preparation");
      let release: (() => void) | undefined;
      if (options?.holdSession) {
        activeLeases++;
        let released = false;
        release = () => { if (!released) { released = true; activeLeases--; } };
      }
      return { ok: true, argv: wrapped.argv, env: wrapped.env, ...(release ? { release } : {}) };
    } catch (error) {
      return { ok: false, reason: "wrap_failed", diagnostic: remember(failed(error, "wrap")) };
    }
  });
}

export function resetSandbox(): Promise<SandboxStatus> {
  return serialized(async () => {
    retryWorktreeReleases();
    if (activeLeases > 0) return busyStatus();
    restoreRetryBudget();
    if (!await resetManager()) return { ...lastStatus };
    initAttempted = false;
    const environment = environmentStatus();
    if (environment) return remember(environment);
    return remember(srtModule && srtWin ? (await probeInstallation()).status
      : { state: "failed", code: "module_unavailable", stage: "load" });
  });
}

export async function listSandboxRuntimeDirectories(): Promise<SandboxRuntimeDirectories> {
  return (await getRuntimeDirectoryStore()).list();
}

/** Settings-only host operation. Never offered as a tool or accepted from model arguments.
 * Reset and verify cleanup before changing the durable grant set; running processes keep
 * their current session and make edits fail busy instead of falsely reporting revocation. */
export function changeSandboxRuntimeDirectory(change: { add: string } | { remove: string }): Promise<SandboxRuntimeDirectoryResult> {
  return serialized(async () => {
    retryWorktreeReleases();
    const store = await getRuntimeDirectoryStore();
    const reject = (code: Exclude<SandboxRuntimeDirectoryResult, { ok: true }>["code"]): SandboxRuntimeDirectoryResult => ({ ok: false, code, ...store.list() });
    if (!isWindows()) return reject("unsupported_platform");
    if (activeLeases > 0 || activeWorktreeLeases > 0) return reject("busy");
    let canonical: string | undefined;
    if ("add" in change) {
      const checked = store.validate(change.add);
      if ("code" in checked) return reject(checked.code);
      canonical = checked.path;
    } else if (!store.has(change.remove)) return reject("not_found");
    if (!await resetManager()) return reject("cleanup_failed");
    const failure = "add" in change ? store.add(canonical!) : store.remove(change.remove);
    if (failure) return reject(failure);
    restoreRetryBudget();
    return { ok: true, ...store.list() };
  });
}
