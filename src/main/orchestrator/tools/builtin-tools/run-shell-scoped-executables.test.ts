import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../registry/tool-context";

const mocks = vi.hoisted(() => ({
  wrap: vi.fn(), spawn: vi.fn(), start: vi.fn(), release: vi.fn(),
}));
vi.mock("../../sandbox/sandbox-exec", () => ({ wrapWithSandbox: mocks.wrap }));
vi.mock("../../../permission", async () => ({
  ...await import("../../../permission-policy"),
  getCurrentLevel: () => "scoped",
  ACCESS_LEVEL_LABEL: { scoped: "工作区内读写" },
}));
vi.mock("../../../logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() }, LogTag: {} }));
vi.mock("../../shell-runtime", () => ({
  getDefaultShellKind: () => "cmd",
  resolveShellExecutable: async () => ({ kind: "cmd", executable: "cmd.exe" }),
  buildDirectShellInvocation: () => { throw new Error("scoped commands must not use the host shell"); },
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
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-scoped-executables-"));
  workspaceRoot = fs.realpathSync.native(fixtureRoot);
  fs.mkdirSync(path.join(workspaceRoot, "src", "nested"), { recursive: true });
  context = { userQuery: "运行工作区程序", resolvedWorkspaceRoot: workspaceRoot, permissionMode: "normal" };
  child = Object.assign(new EventEmitter(), { pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter() });
  mocks.wrap.mockReset().mockImplementation(async (command: string) => wrapped(command));
  mocks.spawn.mockReset().mockReturnValue(child);
  mocks.start.mockReset().mockResolvedValue({ jobId: "scoped-fixture", logFile: "fixture.log" });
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
