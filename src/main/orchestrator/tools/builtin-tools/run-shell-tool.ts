// ── 工具 2：run_shell ─────────────────────────────────────
// 在用户机器上跑一行命令，给 agent 装 MCP 时跑 git/npm/pip 等用
// 外层 spawn 使用 shell:false；命令字符串由已选择的解释器在执行计划限定的权限内解析。
//
// 原样迁自 built-in-tools.ts（纯搬移，逻辑未改——killTree/双计时器/kill 宽限期/
// windowsVerbatimArguments/GBK 解码等平台细节一律保持原状）。注册方式调整：
// 本模块导出 runShellTool 常量，由 built-in-tools.ts facade 在原注册位置统一
// toolRegistry.register，显式保证 registry 插入顺序（= 工具目录 prompt 生成顺序，
// 门禁见 built-in-tools.snapshot.test.ts）。

import { spawn } from "child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import type { ToolDefinition } from "../registry/tool-registry";
import type { ShellOutputUpdate } from "../registry/tool-context";
import { SHELL_VISIBLE_OUTPUT_LIMIT } from "../../../../shared/shell-output";
import type { SandboxDiagnosticCode, SandboxStatus } from "../../../../shared/sandbox-status";
import { wrapWithSandbox, type SandboxWrapOutcome } from "../../sandbox/sandbox-exec";
import { diagnoseShellOsError, type ShellExecutionDiagnostic } from "./run-shell-diagnostics";
import { getFileAccessLevel, resolveFileAccessPath } from "../file-access";
import { classifyShellEffect, isCatastrophicCommand, type ShellEffect } from "../../shell-execution-policy";
import { logger, LogTag } from "../../../logger";
import { getCurrentLevel } from "../../../permission";
import {
  buildDirectShellInvocation,
  getDefaultShellKind,
  resolveShellExecutable,
  type ResolvedShellExecutable,
  type ShellKind,
} from "../../shell-runtime";
import { killTree, startShellJob, type ShellSpawnSpec } from "./shell-job-manager";

const LOG_PREFIX = "[BuiltinTools]";

// ── 工具 2：run_shell ─────────────────────────────────────
// 在用户机器上跑一行命令，给 agent 装 MCP 时跑 git/npm/pip 等用
// 外层 spawn 使用 shell:false；受限档位仅启动沙箱包装后的进程。

// 双计时器：不看命令跑了多久，看它多久没动静。
// - idle：连续 2 分钟无任何 stdout/stderr → 判定卡死（serve/watch 类静默进程、网络死锁）。
//   npm install / git push / 打包这类"长但在动"的命令会持续输出，不会误杀。
// - total：30 分钟总上限，无论如何强制结束（兜底）。
// 调用方显式传 timeout_ms 时：total = timeout_ms（钳制 1s–30min），idle 检测直接禁用——
// "无输出=卡死"只是启发式，调用方给出明确执行上限后让位（rm -rf 大目录/链接器这类
// 无输出长任务不再被误杀）。
const SHELL_IDLE_TIMEOUT_MS = 2 * 60_000;
const SHELL_TOTAL_TIMEOUT_MS = 30 * 60_000;
// timeout_ms 钳制区间：下限 1s 防 0/负数瞬间自杀，上限与默认 total（30min）对齐
const SHELL_TIMEOUT_MS_MIN = 1_000;
const SHELL_TIMEOUT_MS_MAX = SHELL_TOTAL_TIMEOUT_MS;
// killTree 后等 close 的宽限期。taskkill /T 在进程链断开时会漏杀孙进程，
// 孙进程持有的 stdio 管道不关 → close 永不触发 → Promise 永不 resolve（655 分钟挂死的根因）。
// 宽限期一到无条件强制收尸，带上已收集的部分输出。
const SHELL_KILL_GRACE_MS = 2_000;
// 捕获上限按流独立计量（stdout ≤2MB、stderr ≤2MB）：不用合并预算，否则 stdout 洪流
// 会吃光预算、stderr 末尾的真正报错反而丢失。正常工程输出（npm test/build）远小于此，
// 不会过早截断；超限的 chunk 丢弃并标记 captureTruncated=true（数据真实丢失，
// 与 dispatcher 侧"数据完整、仅视图裁剪"的 truncatedForModel 是两个不同事实）。
const SHELL_CAPTURE_LIMIT_PER_STREAM = 2 * 1024 * 1024;
const SHELL_OUTPUT_FLUSH_MS = 100;

// ── Shell 输出解码 ─────────────────────────────────────
// 中文 Windows 的 cmd.exe 按系统 OEM 码页（GBK/CP936）输出（dir/echo/del 等内建命令），
// 直接 chunk.toString("utf8") 中文全是 U+FFFD 乱码。策略：Buffer 原样累积，
// 进程结束时先严格 UTF-8 解码（node/npm/git 等现代工具输出 UTF-8），
// 含非法序列时回落 GBK 解码（Electron 自带 full-icu，TextDecoder("gbk") 可用）。
const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true });
let gbkDecoder: typeof utf8StrictDecoder | null = null;
try {
  gbkDecoder = new TextDecoder("gbk");
} catch {
  // 非 full-ICU 环境无 GBK：最终兜底宽松 UTF-8（替换字符）
}

function decodeShellOutput(chunks: Buffer[]): string {
  if (chunks.length === 0) return "";
  const buf = Buffer.concat(chunks).subarray(0, SHELL_CAPTURE_LIMIT_PER_STREAM);
  try {
    return utf8StrictDecoder.decode(buf);
  } catch {
    if (gbkDecoder) {
      try {
        return gbkDecoder.decode(buf);
      } catch {
        // GBK 也解不动（如二进制输出）：落到宽松 UTF-8
      }
    }
    return buf.toString("utf8");
  }
}

type CapturedShellChunk = { stream: "stdout" | "stderr"; bytes: Buffer };

/** 最终预览按每条流分别判定编码，再按数据抵达顺序重建。 */
function decodeOrderedShellOutput(
  ordered: CapturedShellChunk[],
  stdoutChunks: Buffer[],
  stderrChunks: Buffer[],
): string {
  const encoding = (chunks: Buffer[]): string => {
    try {
      utf8StrictDecoder.decode(Buffer.concat(chunks));
      return "utf-8";
    } catch {
      return gbkDecoder ? "gbk" : "utf-8";
    }
  };
  const decoders = {
    stdout: new TextDecoder(encoding(stdoutChunks)),
    stderr: new TextDecoder(encoding(stderrChunks)),
  };
  let result = "";
  for (const entry of ordered) {
    result += decoders[entry.stream].decode(entry.bytes, { stream: true });
  }
  return result + decoders.stdout.decode() + decoders.stderr.decode();
}

function visibleOutputTail(value: string): string {
  if (value.length <= SHELL_VISIBLE_OUTPUT_LIMIT) return value;
  const tail = value.slice(-SHELL_VISIBLE_OUTPUT_LIMIT);
  // 不从 UTF-16 代理对的后半字符开始截取。
  return /^[\uDC00-\uDFFF]/u.test(tail) ? tail.slice(1) : tail;
}

// ── 超时策略 ─────────────────────────────────────────────
// timeout_ms 语义 = execution deadline（执行生命周期上限，超时杀进程），
// 不是 Codex yield_time_ms 那种"超时停靠转后台继续跑"。"等不到转后台"由二期的
// run_in_background/shell_job 承担，两者互补而非同一语义。
export interface ShellTimeoutPolicy {
  /** 无输出卡死检测时长；undefined = 禁用检测（调用方显式给了 deadline 时） */
  idleMs: number | undefined;
  /** 执行生命周期总上限（超时杀进程树） */
  totalMs: number;
  /** 是否调用方显式指定（影响超时原因与引导文案） */
  explicitDeadline: boolean;
}

/** 默认策略：idle 2 分钟 + total 30 分钟（未传 timeout_ms 时） */
const DEFAULT_TIMEOUT_POLICY: ShellTimeoutPolicy = {
  idleMs: SHELL_IDLE_TIMEOUT_MS,
  totalMs: SHELL_TOTAL_TIMEOUT_MS,
  explicitDeadline: false,
};

/**
 * 把调用方传入的 timeout_ms 解析为超时策略。
 * - 未传/null/空串/非数字 → 默认策略（idle 2min + total 30min）
 * - 数字（含字符串数字、0、负数、超大值）→ 钳制到 [1s, 30min] 作显式 deadline，
 *   并禁用 idle 检测（"无输出=卡死"启发式在明确 deadline 面前让位）
 */
export function resolveTimeoutPolicy(raw: unknown): ShellTimeoutPolicy {
  if (raw === undefined || raw === null || raw === "" || typeof raw === "boolean") {
    return DEFAULT_TIMEOUT_POLICY;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) return DEFAULT_TIMEOUT_POLICY;
  return {
    idleMs: undefined,
    totalMs: Math.min(Math.max(Math.round(value), SHELL_TIMEOUT_MS_MIN), SHELL_TIMEOUT_MS_MAX),
    explicitDeadline: true,
  };
}

/** 超时时长文案：不足 1 分钟按秒展示，否则按分钟展示 */
function formatTimeoutMs(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} 分钟` : `${Math.round(ms / 1000)} 秒`;
}

interface ShellResult {
  shell: ShellKind;
  shellExecutable?: string;
  errorCode?: "BASH_UNAVAILABLE";
  executionDiagnostic?: ShellExecutionDiagnostic;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** 捕获层截断：true = 该流超 2MB 后数据被丢弃，落盘内容也缺失（区别于 dispatcher 侧仅裁剪视图的 truncatedForModel） */
  captureTruncated: boolean;
  /** 遥测字段：是否经沙箱执行。仅用于日志/结果展示，不参与安全判定（判定在 spawn 前的 ExecutionPlan 完成） */
  ranViaSandbox: boolean;
  /** 因 idle/total 超时或外部取消而被强制终止 */
  timedOut: boolean;
}

// ── 执行计划：安全决策与副作用执行分离 ─────────────────────
// 不变量：非 full 档位下，任何命令在 ExecutionPlan 确定为可执行（sandboxed/direct）
// 之前不会触碰 spawn；wrap 失败一律 fail-closed，绝不"先跑完再事后拒绝"
// （旧实现曾在 wrap 抛错时静默直跑、执行完毕后才贴拒绝标签，构成 fail-open 漏洞）。
// rejected 计划在类型层面就进不了 executePlan（见 ExecutablePlan）。
type ExecutionPlan =
  | { kind: "sandboxed"; command: string; cwd?: string; requestedShell: ShellKind; argv: string[]; env: NodeJS.ProcessEnv; release?: () => void }
  | { kind: "direct"; command: string; cwd?: string; requestedShell: ShellKind }
  | { kind: "rejected"; command: string; cwd?: string; requestedShell: ShellKind; reason: string; diagnostic?: SandboxStatus };

/** 可执行计划：spawn 只接受这两种，rejected 在类型层面被挡在 executor 之外。 */
type ExecutablePlan = Exclude<ExecutionPlan, { kind: "rejected" }>;

function unsupportedSandboxReason(): string {
  const platform = process.platform === "linux" ? "Linux" : process.platform === "darwin" ? "macOS" : "当前平台";
  return `当前版本尚未接入 ${platform} 受限 Shell 沙箱，前后台所有命令（包括只读命令）均未执行。`
    + "请使用专用读取、搜索或文件工具；单次批准也不能绕过不可用的沙箱，安装 Windows 沙箱组件不能启用此功能。"
    + "完全访问属于扩大权限边界的选择，须由用户自行决定，不能自动切换。";
}

/**
 * spawn 前完成全部安全决策（唯一调用沙箱 wrap 的地方）。
 *
 * 受限权限下所有命令必须成功包装。命令效果只用于展示，直跑由显式完全授权决定。
 */
async function resolveExecutionPlan(
  command: string,
  cwd: string | undefined,
  requestedShell: ShellKind,
  resolvedShell: ResolvedShellExecutable,
  trustedWorkspaceRoot?: string,
  writeRoot?: string,
  gitReadPaths?: string[],
): Promise<ExecutionPlan> {
  const base = { command, cwd, requestedShell };
  let outcome: SandboxWrapOutcome;
  try {
    outcome = await wrapWithSandbox(
      command,
      cwd,
      requestedShell === "bash" ? resolvedShell.executable : undefined,
      trustedWorkspaceRoot,
      { holdSession: true, ...(writeRoot ? { isolation: { writeRoot, allowWrites: true, ...(gitReadPaths?.length ? { gitReadPaths } : {}) } } : {}) },
    );
  } catch {
    // 契约上 wrapWithSandbox 永不抛错；此处兜底防止 API 破约重新打开 fail-open 缺口
    logger.warn(LogTag.BuiltinTools, "[run_shell] wrapWithSandbox threw unexpectedly, fail-closed");
    return { ...base, kind: "rejected", reason: process.platform === "win32"
      ? "沙箱包装异常，该命令已终止（未执行）。请修复沙箱后重试；单次批准不能绕过沙箱。"
      : unsupportedSandboxReason() };
  }

  if (outcome.ok) {
    let released = false;
    return { ...base, kind: "sandboxed", argv: outcome.argv, env: outcome.env, release: () => {
      if (released) return;
      outcome.release?.();
      released = true;
    } };
  }

  // 非 Windows 当前未接入受限执行；即使收到旧版或异常诊断，也不能引导安装 Windows 组件。
  if (process.platform !== "win32") {
    return { ...base, kind: "rejected", reason: unsupportedSandboxReason(),
      diagnostic: { state: "unsupported", code: "unsupported_platform" } };
  }

  const REJECT_REASON: Record<"disabled" | "not_ready" | "wrap_failed", string> = {
    disabled: "沙箱未启用，受限权限下所有 Shell 命令（包括只读命令）都要求沙箱可用，本次未执行。请恢复沙箱；「每次审批」的单次批准也不能绕过已禁用的沙箱。",
    not_ready: "沙箱不可用（初始化失败），本次未执行。受限权限下包括只读命令在内的所有 Shell 命令都要求沙箱可用，请在设置中安装或修复沙箱后重试；单次批准不能绕过沙箱。",
    wrap_failed: "沙箱包装失败，该命令已终止（未执行）。受限权限下所有 Shell 命令都必须成功包装，请修复沙箱后重试；单次批准不能绕过沙箱。",
  };
  logger.warn(LogTag.BuiltinTools, `[run_shell] fail-closed before spawn: reason=${outcome.reason} code=${outcome.diagnostic?.code ?? "(none)"}`);
  const diagnostic = outcome.diagnostic;
  const specific = diagnostic?.code && SANDBOX_DIAGNOSTIC_MESSAGES[diagnostic.code];
  // 具体诊断补充故障原因，不能覆盖“单次批准仍不能绕过沙箱”的权限边界说明。
  if (outcome.reason === "disabled") {
    return { ...base, kind: "rejected", diagnostic,
      reason: REJECT_REASON.disabled + (specific ? ` ${specific}` : "") };
  }
  return { ...base, kind: "rejected", diagnostic,
    reason: specific ? `${specific} 本次未执行。${["unsupported_platform", "busy", "write_boundary_unverified", "worktree_read_only", "worktree_shell_unsupported"].includes(diagnostic?.code ?? "") ? "" : "请打开「设置 → 工具 → Windows Shell 沙箱」检查或修复后重试。"}`
      : REJECT_REASON[outcome.reason] };
}

const SANDBOX_DIAGNOSTIC_MESSAGES: Record<SandboxDiagnosticCode, string> = {
  module_unavailable: "沙箱运行库未能加载。",
  binary_missing: "沙箱可执行文件缺失或无法访问。",
  not_provisioned: "尚未安装 Windows Shell 沙箱。",
  credentials_missing: "沙箱账户凭据缺失，需要修复安装。",
  wfp_missing: "沙箱网络过滤组件尚未安装。",
  wfp_fence_inactive: "沙箱网络隔离规则未生效。",
  wfp_verify_inconclusive: "无法确认沙箱网络隔离规则是否有效。",
  port_unavailable: "沙箱代理端口不可用或已被占用。",
  acl_failed: "沙箱无法建立沙箱程序或工作目录所需的文件访问权限。",
  workspace_unavailable: "沙箱工作区不存在或无法访问。",
  install_failed: "Windows Shell 沙箱安装未完成。",
  initialization_failed: "沙箱初始化失败。",
  wrap_failed: "沙箱命令包装失败。",
  cancelled: "沙箱安装或修复已取消。",
  busy: "其他沙箱命令仍在运行，暂时无法切换工作区、权限或修复；请等待完成或停止后台 Shell 任务。",
  environment_disabled: "CYRENE_SRT 环境开关已禁用沙箱，请恢复该开关并重启应用。",
  unsupported_platform: "当前平台无法运行 Windows 沙箱组件。",
  write_boundary_unverified: "worktree 容器未能准备成功。请检查工作目录、随应用提供的执行组件与 Windows 原生容器支持；更新 Windows 或应用后重试。提升主任务权限不会绕过子任务的容器要求。",
  worktree_read_only: "当前只读权限不允许为 worktree 子任务启动可写 Shell，请使用只读文件工具。",
  worktree_shell_unsupported: "当前 Windows worktree 容器不支持 Git Bash 的 MSYS 命名对象。请将命令改写为 shell=cmd 或通过 cmd 调用原生 Node 程序；不会自动转换 Bash 语法或绕过容器执行。",
};

function describeSandboxRejection(plan: Extract<ExecutionPlan, { kind: "rejected" }>, effect: ShellEffect): string {
  const error = `[拒绝] ${plan.reason}`;
  return JSON.stringify({
    success: false, errorCode: "SANDBOX_UNAVAILABLE", category: "permission_denied", error,
    command: plan.command, cwd: plan.cwd, shell: plan.requestedShell,
    exitCode: -1, timedOut: false, captureTruncated: false, effect, sandboxed: false,
    ...(plan.diagnostic ? { sandboxDiagnostic: {
      state: plan.diagnostic.state, code: plan.diagnostic.code, stage: plan.diagnostic.stage,
      userProvisioned: plan.diagnostic.userProvisioned, credentialsPresent: plan.diagnostic.credentialsPresent,
      networkFilter: plan.diagnostic.networkFilter,
    } } : {}),
    stderr: error, stdout: "",
  });
}

/**
 * 从执行计划构造 spawn 规格：沙箱计划使用后端给出的 argv/env，直跑计划包装 shell 调用。
 * 前台 executePlan 与后台 startShellJob 共用，保证两条路径的进程构造完全一致。
 */
function buildSpawnSpec(plan: ExecutablePlan, resolvedShell: ResolvedShellExecutable): ShellSpawnSpec {
  if (plan.kind === "sandboxed") {
    return {
      command: plan.argv[0],
      args: plan.argv.slice(1),
      // 原样使用对应后端准备的环境；不能合并回宿主的任意变量。
      env: { ...plan.env },
      cwd: plan.cwd,
      windowsVerbatimArguments: false,
      ranViaSandbox: true,
    };
  }
  const directInvocation = buildDirectShellInvocation(resolvedShell, plan.command);
  return {
    command: directInvocation.command,
    args: directInvocation.args,
    env: { ...process.env },
    cwd: plan.cwd,
    // 直接 cmd.exe 路径必须 verbatim（引号语义交给 cmd），沙箱路径不加（见下方详细注释）
    windowsVerbatimArguments: directInvocation.windowsVerbatimArguments,
    ranViaSandbox: false,
  };
}

/**
 * 执行一个已通过安全决策的计划。
 *
 * spawn 只存在于本函数；`ranViaSandbox` 仅作遥测（日志/结果字段展示），
 * 不再承担任何安全判定职责（判定已在 resolveExecutionPlan 的 spawn 之前完成）。
 */
function executePlan(
  plan: ExecutablePlan,
  resolvedShell: ResolvedShellExecutable,
  signal?: AbortSignal,
  timeoutPolicy: ShellTimeoutPolicy = DEFAULT_TIMEOUT_POLICY,
  onOutput?: (update: ShellOutputUpdate) => void,
): Promise<ShellResult> {
  return new Promise((resolve) => {
    let spawnedChild: ReturnType<typeof spawn> | undefined;
    let termination: Promise<void> | undefined;
    let released = false;
    const releaseSession = () => {
      if (released) return;
      if (plan.kind === "sandboxed") plan.release?.();
      released = true;
    };
    const processClosed = () => {
      // 取消时父进程可能先退出；等待 taskkill 完成进程树清理才允许撤销 ACL。
      const cleanup = () => {
        try { releaseSession(); }
        catch { logger.warn(LogTag.BuiltinTools, "[run_shell] 已退出进程的沙箱策略清理等待重试"); }
      };
      if (termination) void termination.then(cleanup, () => {});
      else cleanup();
    };
    (async () => {
      const requestedShell = plan.requestedShell;
      const command = plan.command;
      const cwd = plan.cwd;
      const spec = buildSpawnSpec(plan, resolvedShell);
      const ranViaSandbox = spec.ranViaSandbox;

      const child = spawn(spec.command, spec.args, {
        cwd: spec.cwd || undefined,
        shell: false,
        windowsHide: true,
        env: spec.env,
        // 直接 cmd.exe 路径必须 verbatim：Node 默认对 argv 做 MSVCRT 转义（" → \"），
        // 而 cmd.exe 的 /s 规则只剥首尾引号、不认 \" 转义，字面引号会传给目标程序——
        // 带引号路径如 node "E:\video test\_check.js" 会变成非法模块名。
        // windowsVerbatimArguments 让 argv 原样空格拼接，引号语义完全交给 cmd。
        // 沙箱路径不加：srt-win 是 Rust 程序（MSVCRT 解析 argv），与 Node 自动转义配对正确。
        ...(spec.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        // stdin→/dev/null(NUL)：误启动交互式进程(python/node REPL)时让它读到 EOF 立即退出，
        // 不再卡在"等 stdin 输入"上耗满超时。stdout/stderr 仍 pipe 来收集输出。
        stdio: ["ignore", "pipe", "pipe"],
      });
      spawnedChild = child;
      child.once("close", processClosed);
      child.on("error", () => { if (child.pid == null) processClosed(); });
      // Buffer 原样累积（每流 2MB 上限），进程结束时按 UTF-8→GBK 顺序解码（见 decodeShellOutput）
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const orderedChunks: CapturedShellChunk[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let captureTruncated = false;
      const liveDecoders = {
        stdout: new TextDecoder("utf-8"),
        stderr: new TextDecoder("utf-8"),
      };
      let pendingOutput = "";
      let liveOutputTruncated = false;
      let outputTimer: NodeJS.Timeout | undefined;
      const publishOutput = (update: ShellOutputUpdate) => {
        try { onOutput?.(update); } catch { /* 界面观察者不得中断进程 */ }
      };
      const flushOutput = () => {
        outputTimer = undefined;
        if (!pendingOutput) return;
        publishOutput({
          action: "append",
          text: pendingOutput,
          ...(liveOutputTruncated ? { truncated: true } : {}),
        });
        pendingOutput = "";
        liveOutputTruncated = false;
      };
      const queueOutput = (stream: "stdout" | "stderr", bytes: Buffer) => {
        if (!onOutput || bytes.length === 0) return;
        pendingOutput += liveDecoders[stream].decode(bytes, { stream: true });
        if (pendingOutput.length > SHELL_VISIBLE_OUTPUT_LIMIT) {
          pendingOutput = visibleOutputTail(pendingOutput);
          liveOutputTruncated = true;
        }
        if (!outputTimer) outputTimer = setTimeout(flushOutput, SHELL_OUTPUT_FLUSH_MS);
      };

      // ── 双计时器 + 强制收尸 ──────────────────────────────
      // settled 保证只 resolve 一次；close/error/强制收尸任何一方先到都安全。
      let settled = false;
      let idleTimer: NodeJS.Timeout | undefined;
      let totalTimer: NodeJS.Timeout | undefined;
      let killGraceTimer: NodeJS.Timeout | undefined;
      const clearTimers = () => {
        clearTimeout(idleTimer);
        clearTimeout(totalTimer);
        clearTimeout(killGraceTimer);
      };
      const finish = (result: ShellResult) => {
        if (settled) return;
        settled = true;
        clearTimers();
        clearTimeout(outputTimer);
        if (onOutput) {
          const corrected = decodeOrderedShellOutput(orderedChunks, stdoutChunks, stderrChunks);
          publishOutput({
            action: "replace",
            text: visibleOutputTail(corrected),
            ...(captureTruncated || corrected.length > SHELL_VISIBLE_OUTPUT_LIMIT ? { truncated: true } : {}),
          });
        }
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve(result);
      };
      type StuckReason = "idle" | "total" | "cancelled";
      const reasonText: Record<StuckReason, string> = {
        idle: `命令连续 ${formatTimeoutMs(timeoutPolicy.idleMs ?? SHELL_IDLE_TIMEOUT_MS)} 无任何输出（疑似常驻进程或卡死）`,
        total: timeoutPolicy.explicitDeadline
          ? `命令超过 timeout_ms=${timeoutPolicy.totalMs} 毫秒执行上限`
          : `命令超过 ${formatTimeoutMs(timeoutPolicy.totalMs)} 总上限`,
        cancelled: "所在任务已被用户取消",
      };
      // 超时引导：帮模型自纠（idle 误杀 → 传 timeout_ms 豁免无输出检测；时长不够 →
      // 调大 timeout_ms 或转 run_in_background 后台执行并用 shell_job 管理）。
      const hintByReason: Record<StuckReason, string> = {
        idle: "若这是正常的长时无输出任务（删除大目录/编译链接等），可传 timeout_ms 显式指定执行上限，设置后不再做无输出检测；若是需要长时间运行的进程，可改用 run_in_background:true 后台执行。",
        total: timeoutPolicy.explicitDeadline
          ? "如需更长时间，可增大 timeout_ms（1000–1800000 毫秒）后重试，或改用 run_in_background:true 后台执行。"
          : "如命令需要更长时间，可传 timeout_ms 参数（1000–1800000 毫秒）显式指定执行上限，或改用 run_in_background:true 后台执行。",
        cancelled: "",
      };
      // 已发起强制终止的原因。kill 后 close 常在宽限计时器之前到达（taskkill /F 收尸很快），
      // 此时也必须如实上报 timedOut=true + 终止原因，而不是伪装成正常退出（exitCode=1、原因文案丢失）
      let stuckReason: StuckReason | null = null;
      let terminationFailure: string | undefined;
      let terminationConfirmed = false;
      // 统一结果构造：被强制终止时 exitCode 置 null、stderr 追加终止原因与引导
      const buildResult = (exitCode: number | null, spawnError?: Error): ShellResult => ({
        shell: requestedShell,
        shellExecutable: resolvedShell.executable,
        exitCode: stuckReason !== null ? null : exitCode,
        stderr: decodeShellOutput(stderrChunks)
          + (stuckReason !== null
            ? terminationFailure
              ? `\n[终止未确认] ${reasonText[stuckReason]}。${terminationFailure}${ranViaSandbox ? "；沙箱租约仍被保留" : ""}。`
              : `\n[${terminationConfirmed ? "已终止" : "正在终止"}] ${reasonText[stuckReason]}，${terminationConfirmed ? "进程树终止命令已成功完成" : "已请求终止进程树，尚未确认完成"}。${hintByReason[stuckReason]}`
            : "")
          + (spawnError ? "\n[spawn error] " + spawnError.message + (ranViaSandbox ? " [sandbox]" : "") : ""),
        ...(spawnError ? { executionDiagnostic: diagnoseShellOsError(spawnError, ranViaSandbox ? "sandbox_launcher" : "shell") } : {}),
        stdout: decodeShellOutput(stdoutChunks),
        captureTruncated,
        ranViaSandbox,
        timedOut: stuckReason !== null,
      });
      const onStuck = (reason: StuckReason) => {
        if (stuckReason !== null) return; // 已在终止流程中，忽略后续触发（idle 与 abort 竞态）
        stuckReason = reason;
        console.warn(LOG_PREFIX, `run_shell 终止(${reason})，kill 进程树:`, command);
        termination = killTree(child);
        void termination.then(() => { terminationConfirmed = true; }, error => {
          terminationFailure = error instanceof Error ? error.message : "PROCESS_TREE_TERMINATION_FAILED";
          logger.warn(LogTag.BuiltinTools, `[run_shell] ${terminationFailure}`);
          finish(buildResult(null));
        });
        // 宽限期后强制收尸：close 事件要求 stdio 管道全关，taskkill 漏杀孙进程时
        // 管道保持打开、close 永不触发。宽限期内 close 正常到达则由 close 路径带终止原因结算。
        killGraceTimer = setTimeout(() => {
          finish(buildResult(null));
        }, SHELL_KILL_GRACE_MS);
      };
      const resetIdle = () => {
        clearTimeout(idleTimer);
        // 显式 deadline 禁用 idle 检测：idleMs 为 undefined 时不再布防
        if (timeoutPolicy.idleMs === undefined) return;
        idleTimer = setTimeout(() => onStuck("idle"), timeoutPolicy.idleMs);
      };
      const onAbort = () => onStuck("cancelled");

      totalTimer = setTimeout(() => onStuck("total"), timeoutPolicy.totalMs);
      resetIdle();
      if (signal) {
        if (signal.aborted) onStuck("cancelled");
        else signal.addEventListener("abort", onAbort, { once: true });
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        if (settled) return;
        resetIdle();
        const remaining = SHELL_CAPTURE_LIMIT_PER_STREAM - stdoutBytes;
        if (remaining <= 0) {
          captureTruncated = true;
          return;
        }
        const accepted = chunk.subarray(0, remaining);
        stdoutChunks.push(accepted);
        orderedChunks.push({ stream: "stdout", bytes: accepted });
        stdoutBytes += accepted.length;
        if (accepted.length < chunk.length) captureTruncated = true;
        queueOutput("stdout", accepted);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (settled) return;
        resetIdle();
        const remaining = SHELL_CAPTURE_LIMIT_PER_STREAM - stderrBytes;
        if (remaining <= 0) {
          captureTruncated = true;
          return;
        }
        const accepted = chunk.subarray(0, remaining);
        stderrChunks.push(accepted);
        orderedChunks.push({ stream: "stderr", bytes: accepted });
        stderrBytes += accepted.length;
        if (accepted.length < chunk.length) captureTruncated = true;
        queueOutput("stderr", accepted);
      });
      child.on("error", (err) => {
        finish(buildResult(-1, err));
      });
      child.on("close", (code) => {
        // kill 发起后 close 先到：buildResult 内部按 stuckReason 合并终止原因，不再伪装正常退出
        if (termination) void termination.then(() => finish(buildResult(code)), () => finish(buildResult(code)));
        else finish(buildResult(code));
      });
    })().catch((err) => {
      // async wrapper 异常兜底（理论上不会走到，wrapWithSandbox 内部已 try/catch，
      // 且安全决策在 resolveExecutionPlan 已完成，此处只影响单次执行的错误上报）
      const msg = err instanceof Error ? err.message : String(err);
      if (!spawnedChild || spawnedChild.pid == null) processClosed();
      else {
        termination = killTree(spawnedChild);
        void termination.catch(error => logger.warn(LogTag.BuiltinTools, `[run_shell] 进程树终止未确认，保留沙箱租约: ${String(error)}`));
      }
      resolve({
        shell: plan.requestedShell,
        exitCode: -1,
        stderr: "[executePlan internal error] " + msg,
        executionDiagnostic: diagnoseShellOsError(err, plan.kind === "sandboxed" ? "sandbox_launcher" : "shell"),
        stdout: "",
        captureTruncated: false,
        ranViaSandbox: false,
        timedOut: false,
      });
    });
  });
}

async function executeRunShell(args: Record<string, unknown>, context?: import("../registry/tool-context").ToolContext): Promise<string> {
  const command = String(args.command || "").trim();
  let cwd = args.cwd
    ? path.resolve(context?.resolvedWorkspaceRoot ?? process.cwd(), String(args.cwd))
    : context?.resolvedWorkspaceRoot;
  // timeout_ms 显式 deadline：钳制 + 禁用 idle 检测（解析规则见 resolveTimeoutPolicy）
  const timeoutPolicy = resolveTimeoutPolicy(args.timeout_ms);
  if (timeoutPolicy.explicitDeadline) {
    logger.info(LogTag.BuiltinTools, `[run_shell] explicit deadline: raw=${String(args.timeout_ms)} → total=${timeoutPolicy.totalMs}ms, idle detection disabled`);
  }
  const requestedShell = args.shell === undefined
    ? getDefaultShellKind()
    : args.shell === "cmd"
      ? "cmd"
      : args.shell === "bash"
        ? "bash"
        : null;
  if (!command) return "[错误] command 不能为空";
  if (!requestedShell) {
    return JSON.stringify({
      command, cwd, shell: String(args.shell), errorCode: "SHELL_UNSUPPORTED",
      exitCode: -1, timedOut: false, captureTruncated: false, effect: "unknown", sandboxed: false,
      stderr: "[SHELL_UNSUPPORTED] shell 仅支持 cmd 或 bash", stdout: "",
    });
  }
  if (requestedShell === "cmd" && process.platform !== "win32") {
    return JSON.stringify({
      command, cwd, shell: requestedShell, errorCode: "SHELL_UNSUPPORTED",
      exitCode: -1, timedOut: false, captureTruncated: false, effect: "unknown", sandboxed: false,
      stderr: "[SHELL_UNSUPPORTED] 当前系统不支持 cmd，请使用 bash。", stdout: "",
    });
  }

  // 灾难命令守卫：无论档位都拒绝（format/shutdown/dd 等明显灾难操作）
  if (isCatastrophicCommand(command)) {
    logger.info(LogTag.BuiltinTools, `[run_shell] rejected: catastrophic command="${command}"`);
    return JSON.stringify({
      command, cwd, shell: requestedShell,
      exitCode: -1, timedOut: false, captureTruncated: false, effect: "unknown", sandboxed: false,
      stderr: "[拒绝] 该命令被系统禁止执行", stdout: "",
    });
  }

  const level = getFileAccessLevel(context);
  const effect: ShellEffect = classifyShellEffect(command);
  if (context?.readOnly || (context?.writeRoot && (getCurrentLevel() === "read-only" || getCurrentLevel() === "project-read-only"))) return JSON.stringify({ success: false, errorCode: "TASK_READ_ONLY", category: "permission_denied",
    command, cwd, exitCode: -1, sandboxed: false, stderr: "[拒绝] 只读子任务不执行 Shell 命令。", stdout: "" });
  if (level === "scoped" && !context?.resolvedWorkspaceRoot) {
    return JSON.stringify({
      success: false, errorCode: "WORKSPACE_REQUIRED", category: "permission_denied",
      command, cwd, shell: requestedShell, exitCode: -1, timedOut: false,
      captureTruncated: false, effect, sandboxed: false,
      stderr: "[拒绝] 工作区运行需要先绑定工作区；命令的 cwd 只决定执行位置，不能代替工作区授权。本次未执行。", stdout: "",
    });
  }
  if (cwd) {
    const access = resolveFileAccessPath(cwd, "read", context);
    if (!access.ok) {
      return JSON.stringify({
        success: false, errorCode: "PERMISSION_DENIED", category: "permission_denied",
        command, cwd, shell: requestedShell, exitCode: -1, timedOut: false,
        captureTruncated: false, effect, sandboxed: false, stderr: `[拒绝] ${access.message}`, stdout: "",
      });
    }
    cwd = access.path;
    try {
      if (!fs.statSync(cwd).isDirectory()) throw Object.assign(new Error("不是目录"), { code: "ENOTDIR" });
    } catch (error) {
      return JSON.stringify({ success: false, errorCode: "INVALID_CWD", category: "invalid_arguments",
        executionDiagnostic: diagnoseShellOsError(error, "working_directory"),
        error: `工作目录不存在或无法访问：${cwd}` });
    }
  }
  logger.info(LogTag.BuiltinTools, `[run_shell] entry: command="${command}" cwd=${cwd || "(undefined)"} effect=${effect} level=${level}`);

  // 解释器前置解析：直跑和沙箱包装都需要（bash 不可用在此提前返回，不进入执行计划）
  const resolvedShell = await resolveShellExecutable(requestedShell);
  if (!resolvedShell) {
    return JSON.stringify({
      command, cwd, shell: requestedShell, errorCode: "BASH_UNAVAILABLE",
      exitCode: -1, timedOut: false, captureTruncated: false, effect, sandboxed: false,
      stderr: process.platform === "win32"
        ? "[BASH_UNAVAILABLE] 未找到可用的 Bash。请安装 Git Bash，并确保 bash.exe 可执行。"
        : "[BASH_UNAVAILABLE] 未找到可用的 Bash。请安装 bash，并确保服务的 PATH 包含 Bash 所在目录。",
      stdout: "",
    });
  }

  // 后台执行：spawn 后立即返回 jobId，输出流式写日志文件（状态机与护栏见 shell-job-manager）。
  // 后台任务不做"无输出判卡死"检测，执行上限沿用 timeout_ms（未传则 30 分钟）；
  // 与本轮 agent 调用解耦——取消本轮不杀后台任务，由用户 stop / 执行上限 / 应用退出控制。
  if (args.run_in_background === true || args.run_in_background === "true") {
    const plan: ExecutionPlan = level === "full" && !context?.writeRoot
      ? { kind: "direct", command, cwd, requestedShell }
      : await resolveExecutionPlan(command, cwd, requestedShell, resolvedShell, context?.resolvedWorkspaceRoot, context?.writeRoot, context?.worktreeGitReadPaths);
    if (plan.kind === "rejected") return describeSandboxRejection(plan, effect);
    let spec: ShellSpawnSpec;
    let started: { jobId: string; logFile: string };
    try {
      spec = buildSpawnSpec(plan, resolvedShell);
      started = await startShellJob({
        spec, command, shell: requestedShell, totalMs: timeoutPolicy.totalMs, signal: context?.signal,
        onComplete: context?.onShellJobComplete,
        onProcessExit: plan.kind === "sandboxed" ? plan.release : undefined,
      });
    } catch (error) {
      // startShellJob 拒绝只发生于未启动的路径；成功交接后的租约由真实进程结束回调释放。
      if (plan.kind === "sandboxed") plan.release?.();
      // Database/log/cancellation failures also reject here. Only a native spawn
      // error identifies the launcher; preserve other errors and AbortError.
      const syscall = error && typeof error === "object" ? (error as NodeJS.ErrnoException).syscall : undefined;
      if (context?.signal?.aborted || typeof syscall !== "string" || !syscall.startsWith("spawn ")) throw error;
      return JSON.stringify({ command, cwd, shell: requestedShell, success: false, errorCode: "SHELL_START_FAILED",
        executionDiagnostic: diagnoseShellOsError(error, plan.kind === "sandboxed" ? "sandbox_launcher" : "shell"),
        exitCode: -1, sandboxed: plan.kind === "sandboxed", stderr: error instanceof Error ? error.message : String(error), stdout: "" });
    }
    const { jobId, logFile } = started;
    logger.info(LogTag.BuiltinTools, `[run_shell] background ${jobId} started: command="${command}" totalMs=${timeoutPolicy.totalMs}`);
    return JSON.stringify({
      command, cwd, shell: requestedShell,
      ranInBackground: true,
      jobId,
      logFile,
      status: "running",
      totalTimeoutMs: timeoutPolicy.totalMs,
      sandboxed: spec.ranViaSandbox,
      note: "命令已在后台启动，不阻塞本轮。" + (context?.onShellJobComplete
        ? "任务结束会向原会话投递结果并继续处理，无需反复查询；用户取消本轮或应用退出后不自动唤醒。" : "")
        + "用 shell_job (action=status, job_id) 查询状态，可传 wait_ms=0-60000 阻塞等待；action=stop 终止。日志持续写入 logFile（stdout+stderr 合计上限 64MB，超限自动终止）。",
    });
  }

  // full 档位：直接 spawn，不走沙箱（用户已选择完全信任）
  if (level === "full" && !context?.writeRoot) {
    logger.info(LogTag.BuiltinTools, `[run_shell] full level → direct ${requestedShell} (no sandbox)`);
    const result = await executePlan({ kind: "direct", command, cwd, requestedShell }, resolvedShell, context?.signal, timeoutPolicy, context?.onShellOutput);
    logger.info(LogTag.BuiltinTools, `[run_shell] [full] done: exitCode=${result.exitCode} timedOut=${result.timedOut} stdout.len=${result.stdout.length} stderr.len=${result.stderr.length}`);
    // 字段顺序契约：stdout 排最后（command/cwd 等短字段之后），保证下游截断的
    // 尾窗始终覆盖 stdout 末尾——测试/构建命令的汇总行（Test Files/Tests passed）就在那里。
    return JSON.stringify({
      command, cwd, shell: result.shell, shellExecutable: result.shellExecutable, errorCode: result.errorCode,
      executionDiagnostic: result.executionDiagnostic,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      captureTruncated: result.captureTruncated,
      effect,
      sandboxed: false,
      stderr: result.stderr,
      stdout: result.stdout,
    });
  }

  const plan = await resolveExecutionPlan(command, cwd, requestedShell, resolvedShell, context?.resolvedWorkspaceRoot, context?.writeRoot, context?.worktreeGitReadPaths);
  if (plan.kind === "rejected") return describeSandboxRejection(plan, effect);

  const result = await executePlan(plan, resolvedShell, context?.signal, timeoutPolicy, context?.onShellOutput);
  logger.info(LogTag.BuiltinTools, `[run_shell] [${level}] done: exitCode=${result.exitCode} timedOut=${result.timedOut} stdout.len=${result.stdout.length} stderr.len=${result.stderr.length} sandboxed=${result.ranViaSandbox}`);
  // 字段顺序契约同 full 档位：stdout 置尾，保证尾窗覆盖汇总行
  return JSON.stringify({
    command, cwd, shell: result.shell, shellExecutable: result.shellExecutable, errorCode: result.errorCode,
    executionDiagnostic: result.executionDiagnostic,
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    captureTruncated: result.captureTruncated,
    effect,
    sandboxed: result.ranViaSandbox,
    stderr: result.stderr,
    stdout: result.stdout,
  });
}

export const runShellTool: ToolDefinition = {
  id: "run_shell",
  needsContext: true,
  name: "执行命令",
  description:
    "在运行服务的机器上执行一条 Shell 命令字符串。Windows 默认 cmd，可选择 Git Bash；Linux/macOS 默认使用系统 Bash。返回 exitCode + stdout + stderr。\n\n" +
    "cmd 模式语义：\n" +
    "- 管道：git status | findstr TODO\n" +
    "- 重定向：npm run build > build.log 或 echo hello >> out.txt\n" +
    "- 命令串联：cd src && dir 或 git add . && git commit -m msg\n" +
    "- cmd 内建命令：dir / type / echo / del / copy / set 等可直接用\n" +
    "- 环境变量：%VAR% 会被展开\n\n" +
    "bash 模式语义：\n" +
    "- 设置 shell=\"bash\"，可使用 pwd / grep / sed / awk、$VAR、POSIX 管道及脚本语法\n" +
    "- 使用系统 Bash（Windows 使用 Git Bash）；不可用会明确返回 BASH_UNAVAILABLE，不会改用其他解释器\n\n" +
    "何时用：\n" +
    "- git clone / git status / git log 等版本控制操作\n" +
    "- npm install / npm run / pip install / node xxx.js 等开发操作\n" +
    "- node --version / python --version 等查环境\n" +
    "- 用户明确要求'跑一下这条命令'\n" +
    "- 需要管道/重定向组合的命令\n" +
    "- 建目录/建文件等文件工具做不到时的兜底（如 mkdir、echo 内容 > 文件、type nul > 新建空文件）\n\n" +
    "不要用于：\n" +
    "- 读文件 → Read（更安全）\n" +
    "- 查找文件名 → Glob\n" +
    "- 搜索文件内容 → Grep\n" +
    "- 下载网页 → fetch_url\n" +
    "- 启动常驻进程（dev server / npx serve / watch / tail -f）→ 前台模式会在 2 分钟无输出后被强制终止，" +
    "确需后台长驻时传 run_in_background:true，随后用 shell_job 工具查询状态/终止\n" +
    "- 能用专用工具完成的事\n\n" +
    "超时行为：默认 2 分钟无任何输出即判卡死终止，30 分钟总上限。" +
    "长时间无输出的任务（删除大目录/编译链接等）可传 timeout_ms（1000–1800000 毫秒）显式指定执行上限，" +
    "设置后不再做无输出检测，仅受该上限约束。\n\n" +
    "后台模式：传 run_in_background:true 后命令在后台启动，立即返回 jobId 与 logFile（输出流式写日志文件，" +
    "stdout+stderr 合计上限 64MB，超限自动终止），不阻塞本轮对话。执行上限沿用 timeout_ms（未传则 30 分钟）。" +
    "之后用 shell_job 工具查询状态（可带 wait_ms 阻塞等待）或终止任务。\n\n" +
    "权限说明：工作区运行允许在沙箱中执行工作区内的可执行文件、脚本及可访问的开发工具，项目改动限定在当前工作区。命令效果未知不等于禁止执行；程序仍受沙箱权限约束。" +
    "受限权限（完全只读、只读、工作区运行、每次审批）下，前后台所有命令（包括只读命令）都必须在沙箱可用且包装成功后执行。" +
    "沙箱被关闭或不可用时会拒绝执行；逐次批准不等于绕过已禁用的沙箱。Windows 可通过设置中的 Windows Shell 沙箱入口检查或修复。Linux/macOS 当前尚未接入受限 Shell 沙箱，安装依赖或单次审批不能启用；请使用专用读取、搜索或文件工具。完全访问属于扩大权限边界的选择，须由用户自行决定，不能自动切换。" +
    "灾难命令（format/shutdown/dd 等）一律拒绝。\n" +
    "参数：command (完整命令行字符串，如 \"git status\")，cwd (可选工作目录)，shell (Windows 默认 cmd，可选 bash；Linux/macOS 默认且仅支持 bash)，" +
    "timeout_ms (可选执行上限毫秒数，1000–1800000，设置后禁用无输出检测)，" +
    "run_in_background (可选 true，后台执行并用 shell_job 管理)。",
  enabled: true,
  risk: "shell",
  modes: ["learn", "code", "work"],
  effectKind: "unknown" as const,
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "完整命令行字符串，如 \"git status\"、\"npm install\"、\"dir | findstr TODO\"" },
      cwd: { type: "string", description: "工作目录绝对路径，可选" },
      shell: {
        type: "string",
        enum: process.platform === "win32" ? ["cmd", "bash"] : ["bash"],
        default: getDefaultShellKind(),
        description: "命令解释器：Windows 默认 cmd，可选择 Git Bash；Linux/macOS 默认且仅支持系统 bash",
      },
      timeout_ms: {
        type: "number",
        description: "执行上限毫秒数，可选（1000–1800000，超出范围自动钳制）。语义=执行生命周期上限，超时进程树被强制终止；设置后不再做\"2 分钟无输出判卡死\"检测，适合删除大目录/编译链接等长时间无输出任务。不传则默认：2 分钟无输出判卡死 + 30 分钟总上限",
      },
      run_in_background: {
        type: "boolean",
        description: "可选 true：后台执行命令，立即返回 jobId 与 logFile 不阻塞本轮。输出流式写日志文件（合计上限 64MB）。之后用 shell_job 工具查询状态（action=status，可带 wait_ms 阻塞等待 0–60000 毫秒）或终止（action=stop）。后台任务不受无输出检测，执行上限沿用 timeout_ms（未传则 30 分钟），取消本轮对话不杀后台任务",
      },
    },
    required: ["command"],
  },
  execute: executeRunShell,
};
