import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../registry/tool-context";

const mocks = vi.hoisted(() => ({
  wrap: vi.fn(), spawn: vi.fn(), start: vi.fn(), release: vi.fn(),
  level: "scoped" as "scoped" | "full" | "read-only" | "project-read-only",
}));
vi.mock("../../sandbox/sandbox-exec", () => ({ wrapWithSandbox: mocks.wrap }));
vi.mock("../../../permission", async () => ({
  ...await import("../../../permission-policy"),
  getCurrentLevel: () => mocks.level,
  ACCESS_LEVEL_LABEL: { scoped: "工作区内读写" },
}));
vi.mock("../../../logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() }, LogTag: {} }));
vi.mock("../../shell-runtime", () => ({
  getDefaultShellKind: () => "cmd",
  resolveShellExecutable: async () => ({ kind: "cmd", executable: "cmd.exe" }),
  buildDirectShellInvocation: (_shell: unknown, command: string) => ({ command: "cmd.exe", args: ["/c", command] }),
}));
vi.mock("child_process", () => ({ spawn: mocks.spawn }));
vi.mock("./shell-job-manager", () => ({ killTree: vi.fn(), startShellJob: mocks.start }));

import { classifyShellEffect } from "../../shell-execution-policy";
import { runShellTool } from "./run-shell-tool";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const sandboxEnv = { CYRENE_SCOPED_FIXTURE: "sandbox-only" };
const executableCommands = [
  { name: "工作区 exe", command: '.\\workspace.exe --output "result.json"', effect: "unknown" },
  { name: "带空格 exe 路径", command: '".\\tools with spaces\\workspace.exe" --input "data file.txt"', effect: "unknown" },
  { name: "Python 脚本", command: 'python "scripts\\local task.py"', effect: "unknown" },
  { name: "Node 脚本", command: 'node "scripts\\local task.js"', effect: "unknown" },
  { name: "npm 脚本别名", command: "npm test -- --runInBand", effect: "unknown" },
  { name: "npm run 写操作分类", command: "npm run local-task -- --fixture", effect: "write" },
];
let fixtureRoot: string;
let workspaceRoot: string;
let context: ToolContext;
let child: EventEmitter & { pid: number; stdout: EventEmitter; stderr: EventEmitter };

async function flush() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

function wrapped(command: string) {
  return { ok: true, argv: ["fixture-srt.exe", "--fixture-command", command], env: sandboxEnv, release: mocks.release };
}

function run(command: string, background: boolean, cwd?: string) {
  return runShellTool.execute({ command, shell: "cmd", run_in_background: background, ...(cwd ? { cwd } : {}) }, context)
    .then((raw) => JSON.parse(raw));
}

function expectSandboxDispatch(command: string, cwd: string, background: boolean) {
  if (background) {
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(mocks.start.mock.calls[0][0]).toMatchObject({
      command,
      spec: { command: "fixture-srt.exe", args: ["--fixture-command", command], cwd,
        env: sandboxEnv, windowsVerbatimArguments: false, ranViaSandbox: true },
    });
  } else {
    expect(mocks.start).not.toHaveBeenCalled();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).toHaveBeenCalledWith("fixture-srt.exe", ["--fixture-command", command], {
      cwd, shell: false, windowsHide: true, env: sandboxEnv, stdio: ["ignore", "pipe", "pipe"],
    });
  }
}

beforeEach(() => {
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  vi.clearAllMocks();
  mocks.level = "scoped";
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-scoped-executables-"));
  workspaceRoot = fs.realpathSync.native(fixtureRoot);
  fs.mkdirSync(path.join(workspaceRoot, "src", "nested"), { recursive: true });
  context = { userQuery: "运行工作区程序", resolvedWorkspaceRoot: workspaceRoot, permissionMode: "normal" };
  child = Object.assign(new EventEmitter(), { pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter() });
  mocks.wrap.mockReset().mockImplementation(async (command: string) => wrapped(command));
  mocks.spawn.mockReset().mockReturnValue(child);
  mocks.start.mockReset().mockResolvedValue({ jobId: "scoped-fixture", logFile: "fixture.log" });
});

describe.each([false, true])("子任务 worktree 隔离（后台=%s）", background => {
  it.each(["read-only", "project-read-only"] as const)("%s 全局只读不会被 allow_all 子任务变成可写容器", async level => {
    mocks.level = level;
    context = { ...context, permissionMode: "allow_all", writeRoot: workspaceRoot };
    expect(await run("node work.js", background)).toMatchObject({ errorCode: "TASK_READ_ONLY" });
    expect(mocks.wrap).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it("传递宿主捕获的只读Git元数据目录", async () => {
    const metadata = path.join(fixtureRoot, "host-git");
    context = { ...context, writeRoot: workspaceRoot, worktreeGitReadPaths: [metadata] };
    const pending = run("git status", background);
    await flush();
    if (!background) child.emit("close", 0);
    await pending;
    expect(mocks.wrap).toHaveBeenCalledWith("git status", workspaceRoot, undefined, workspaceRoot,
      { holdSession: true, isolation: { writeRoot: workspaceRoot, allowWrites: true, gitReadPaths: [metadata] } });
  });
  it("解释Bash容器不兼容而不提示重新安装沙箱", async () => {
    context = { ...context, writeRoot: workspaceRoot };
    mocks.wrap.mockResolvedValue({ ok: false, reason: "not_ready", diagnostic: { code: "worktree_shell_unsupported" } });
    const result = JSON.parse(await runShellTool.execute({ command: "pwd", shell: "bash", run_in_background: background }, context));
    expect(result.error).toContain("MSYS 命名对象");
    expect(result.error).not.toContain("检查或修复");
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it.each(["normal", "allow_all"] as const)("%s 子任务即使full也走严格包装且保留命令原文", async permissionMode => {
    mocks.level = permissionMode === "normal" ? "full" : "scoped";
    context = { ...context, permissionMode, writeRoot: workspaceRoot };
    const command = 'node script.js --output "C:\\outside\\result.txt"';
    const pending = run(command, background, workspaceRoot);
    await flush();
    if (!background) child.emit("close", 0);
    expect(await pending).toMatchObject({ command, sandboxed: true });
    expect(mocks.wrap).toHaveBeenCalledWith(command, workspaceRoot, undefined, workspaceRoot,
      { holdSession: true, isolation: { writeRoot: workspaceRoot, allowWrites: true } });
    expectSandboxDispatch(command, workspaceRoot, background);
  });
  it("严格包装不可用时full也不降级直跑", async () => {
    mocks.level = "full";
    context = { ...context, writeRoot: workspaceRoot };
    mocks.wrap.mockResolvedValue({ ok: false, reason: "not_ready", diagnostic: { code: "write_boundary_unverified" } });
    expect(await run("node work.js", background)).toMatchObject({ errorCode: "SANDBOX_UNAVAILABLE", sandboxed: false });
    expect(mocks.wrap).toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it("普通 full 主任务继续直接执行", async () => {
    mocks.level = "full";
    const pending = run("node work.js", background);
    await flush();
    expect(mocks.wrap).not.toHaveBeenCalled();
    if (!background) child.emit("close", 0);
    expect((await pending).sandboxed).toBe(false);
  });
  it("readOnly 的上层工具过滤即使被绕过也不执行 Shell", async () => {
    context = { ...context, permissionMode: "allow_all", readOnly: true };
    expect(await run("node work.js", background)).toMatchObject({ errorCode: "TASK_READ_ONLY" });
    expect(mocks.wrap).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });
});

describe("已知启动故障诊断", () => {
  it("后台保留确定的 spawn 故障并释放尚未启动的会话", async () => {
    mocks.start.mockRejectedValue(Object.assign(new Error("fixture missing"), { code: "ENOENT", syscall: "spawn fixture-srt.exe" }));
    expect(await run("python task.py", true)).toMatchObject({ errorCode: "SHELL_START_FAILED",
      executionDiagnostic: { code: "executable_not_found", target: "sandbox_launcher", osCode: "ENOENT" } });
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it.each(["ENOENT", "EACCES", "EPERM"])("保留 OS %s 与实际失败的沙箱启动器", async code => {
    const pending = run("python task.py", false);
    await flush();
    child.emit("error", Object.assign(new Error("fixture launch failure"), { code }));
    const result = await pending;
    expect(result.executionDiagnostic).toEqual({ code: code === "ENOENT" ? "executable_not_found" : "launch_access_denied", target: "sandbox_launcher", osCode: code });
  });
  it("内层程序普通非零退出不猜测为缺失程序或权限故障", async () => {
    const pending = run("python task.py", false);
    await flush();
    child.stderr.emit("data", Buffer.from("Access denied: program not found"));
    child.emit("close", 9009);
    const result = await pending;
    expect(result.exitCode).toBe(9009);
    expect(result.executionDiagnostic).toBeUndefined();
    expect(result.stderr).toContain("Access denied");
  });
});

afterEach(() => {
  // 即使断言失败也关闭假进程，避免留下前台计时器；此文件从不启动真实进程或修改 ACL。
  child.emit("close", 0);
  Object.defineProperty(process, "platform", platform);
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});

describe.each([false, true])("scoped 可执行程序路由（后台=%s）", (background) => {
  it.each(executableCommands)("$name 不因效果分类被误拦截，原命令只交给沙箱", async ({ command, effect }) => {
    expect(classifyShellEffect(command)).toBe(effect);
    const pending = run(command, background);
    await flush();
    expect(mocks.wrap).toHaveBeenCalledExactlyOnceWith(command, workspaceRoot, undefined, workspaceRoot, { holdSession: true });
    expectSandboxDispatch(command, workspaceRoot, background);
    if (!background) child.emit("close", 0);
    const result = await pending;
    expect(result).toMatchObject({ command, cwd: workspaceRoot, sandboxed: true });
    if (background) expect(result).toMatchObject({ ranInBackground: true, jobId: "scoped-fixture" });
    else expect(result).toMatchObject({ exitCode: 0, effect });
  });

  it("模型指定子目录只改变执行 cwd，不改变可信授权根", async () => {
    const command = '.\\workspace.exe --output "result.json"';
    const cwd = fs.realpathSync.native(path.join(workspaceRoot, "src", "nested"));
    const pending = run(command, background, path.join("src", "nested"));
    await flush();
    expect(mocks.wrap).toHaveBeenCalledExactlyOnceWith(command, cwd, undefined, workspaceRoot, { holdSession: true });
    expectSandboxDispatch(command, cwd, background);
    if (!background) child.emit("close", 0);
    expect((await pending).sandboxed).toBe(true);
  });

  it("未绑定工作区时，模型提供外部 cwd 也不能建立沙箱授权", async () => {
    const externalCwd = fs.realpathSync.native(path.dirname(workspaceRoot));
    context = { ...context, resolvedWorkspaceRoot: undefined };
    const pending = run('".\\workspace.exe" --output "result.json"', background, externalCwd);
    await flush();
    expect(mocks.wrap).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(await pending).toMatchObject({
      success: false, errorCode: "WORKSPACE_REQUIRED", category: "permission_denied",
      cwd: externalCwd, exitCode: -1, sandboxed: false,
    });
  });

  it("沙箱包装完成前不启动进程或交接后台任务", async () => {
    const command = "node scripts/local-task.js";
    let approveWrap!: (outcome: ReturnType<typeof wrapped>) => void;
    mocks.wrap.mockImplementationOnce(() => new Promise(resolve => { approveWrap = resolve; }));
    const pending = run(command, background);
    await flush();
    expect(mocks.wrap).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    approveWrap(wrapped(command));
    await flush();
    expectSandboxDispatch(command, workspaceRoot, background);
    if (!background) child.emit("close", 0);
    expect((await pending).sandboxed).toBe(true);
  });

  it.each(["disabled", "not_ready", "wrap_failed", "throws"])("包装失败 %s 时未知 exe 零进程启动，且不降级直跑", async (reason) => {
    if (reason === "throws") mocks.wrap.mockRejectedValueOnce(new Error("fixture wrap failure"));
    else mocks.wrap.mockResolvedValueOnce({ ok: false, reason });
    const result = await run('".\\tools with spaces\\workspace.exe" --fixture', background);
    expect(mocks.wrap).toHaveBeenCalledTimes(1);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
    expect(result).toMatchObject({ errorCode: "SANDBOX_UNAVAILABLE", exitCode: -1, sandboxed: false });
    expect(result.jobId).toBeUndefined();
  });
});
