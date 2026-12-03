import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ wrap: vi.fn(), spawn: vi.fn(), kill: vi.fn(), start: vi.fn(), release: vi.fn() }));
vi.mock("../../sandbox/sandbox-exec", () => ({ wrapWithSandbox: mocks.wrap }));
vi.mock("../../../permission", () => ({ getCurrentLevel: () => "read-only" }));
vi.mock("../../../logger", () => ({ logger: { info: vi.fn(), warn: vi.fn() }, LogTag: {} }));
vi.mock("../../shell-runtime", () => ({ getDefaultShellKind: () => "cmd", resolveShellExecutable: async () => ({ kind: "cmd", executable: "cmd.exe" }) }));
vi.mock("child_process", () => ({ spawn: mocks.spawn }));
vi.mock("./shell-job-manager", () => ({ killTree: mocks.kill, startShellJob: mocks.start }));
import { runShellTool } from "./run-shell-tool";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let child: EventEmitter & { pid?: number; stdout: EventEmitter; stderr: EventEmitter };
const run = (args: Record<string, unknown> = {}, context?: any) => runShellTool.execute({ command: "echo fixture", ...args }, context).then(JSON.parse);
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
beforeEach(() => {
  Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
  vi.clearAllMocks();
  child = Object.assign(new EventEmitter(), { pid: 123, stdout: new EventEmitter(), stderr: new EventEmitter() });
  mocks.wrap.mockResolvedValue({ ok: true, argv: ["sandbox-fixture.exe"], env: {}, release: mocks.release });
  mocks.spawn.mockReset().mockReturnValue(child);
  mocks.kill.mockReset().mockResolvedValue(undefined);
  mocks.release.mockReset();
  mocks.start.mockReset().mockResolvedValue({ jobId: "fixture", logFile: "fixture.log" });
});
afterEach(() => { Object.defineProperty(process, "platform", platform); vi.useRealTimers(); });

describe("Shell 沙箱租约与诊断", () => {
  it("does not turn foreground policy cleanup failure into an uncaught exception", async () => {
    mocks.release.mockImplementationOnce(() => { throw Error("policy busy"); });
    const pending = run(); await flush();
    expect(() => child.emit("close", 0)).not.toThrow();
    expect((await pending).exitCode).toBe(0);
    // The sandbox layer retains its exact cleanup callback; repeated OS close
    // events are not a retry mechanism and must not change the completed result.
    child.emit("close", 0); expect(mocks.release).toHaveBeenCalledTimes(1);
  });
  it("keeps the background release callback retryable when underlying cleanup fails once", async () => {
    mocks.release.mockImplementationOnce(() => { throw Error("policy busy"); });
    await run({ run_in_background: true });
    const release = mocks.start.mock.calls[0][0].onProcessExit;
    expect(() => release()).toThrow("policy busy");
    release(); release(); expect(mocks.release).toHaveBeenCalledTimes(2);
  });
  it("前台命令真实关闭后才释放，调用包装时明确持有会话", async () => {
    const pending = run();
    await flush();
    expect(mocks.spawn).toHaveBeenCalledTimes(1);
    expect(mocks.wrap).toHaveBeenCalledWith("echo fixture", undefined, undefined, undefined, { holdSession: true });
    expect(mocks.release).not.toHaveBeenCalled();
    child.emit("close", 0);
    expect((await pending).exitCode).toBe(0);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it.each(["sync", "event"])("%s 启动失败仍只释放一次", async failure => {
    if (failure === "sync") mocks.spawn.mockImplementationOnce(() => { throw new Error("spawn failed"); });
    const pending = run();
    await flush();
    if (failure === "event") { child.pid = undefined; child.emit("error", new Error("spawn failed")); }
    expect((await pending).exitCode).toBe(-1);
    child.emit("close", -1);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("取消时等待进程树清理完成，不因父进程提前关闭就撤销 ACL", async () => {
    let completeKill!: () => void;
    mocks.kill.mockReturnValue(new Promise<void>(resolve => { completeKill = resolve; }));
    const controller = new AbortController();
    const pending = run({}, { signal: controller.signal });
    await flush();
    controller.abort();
    child.emit("close", 1);
    expect(mocks.release).not.toHaveBeenCalled();
    completeKill();
    expect((await pending).timedOut).toBe(true);
    await flush();
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it.each(["exit=5", "ENOENT"])("父进程已关闭但 taskkill %s 时保留租约并返回实际终止诊断", async cause => {
    let failKill!: (error: Error) => void;
    mocks.kill.mockReturnValue(new Promise<void>((_resolve, reject) => { failKill = reject; }));
    const controller = new AbortController();
    const pending = run({}, { signal: controller.signal });
    await flush(); controller.abort(); child.emit("close", 1);
    expect(mocks.release).not.toHaveBeenCalled();
    failKill(new Error(`PROCESS_TREE_TERMINATION_FAILED: taskkill ${cause}`));
    const result = await pending;
    expect(result.timedOut).toBe(true);
    expect(result.stderr).toContain(cause);
    expect(result.stderr).toContain("终止未确认");
    expect(result.stderr).not.toContain("已被强制终止");
    child.emit("close", 1); await flush();
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("强制返回部分输出不代表进程关闭，租约继续持有直到 close", async () => {
    vi.useFakeTimers();
    const pending = run({ timeout_ms: 1000 });
    await flush();
    await vi.advanceTimersByTimeAsync(3000);
    expect((await pending).timedOut).toBe(true);
    expect(mocks.release).not.toHaveBeenCalled();
    child.emit("close", 1);
    await flush();
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("后台交接不释放；完成通知与进程清理回调独立", async () => {
    const onShellJobComplete = vi.fn();
    expect((await run({ run_in_background: true }, { onShellJobComplete })).jobId).toBe("fixture");
    const opts = mocks.start.mock.calls[0][0];
    expect(opts.onComplete).toBe(onShellJobComplete);
    opts.onComplete({ status: "timed_out" });
    expect(mocks.release).not.toHaveBeenCalled();
    opts.onProcessExit();
    opts.onProcessExit();
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it.each(["startup", "cancel"])("后台 %s 失败释放已取得的租约", async failure => {
    mocks.start.mockImplementation(async opts => {
      if (failure === "startup") opts.onProcessExit();
      throw new Error(failure);
    });
    await expect(run({ run_in_background: true })).rejects.toThrow(failure);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("诊断不含原始异常，前后台拒绝均零 spawn（background=%s）", async background => {
    mocks.wrap.mockResolvedValue({ ok: false, reason: "not_ready", detail: "private-path sk-private",
      diagnostic: { state: "repair_required", code: "credentials_missing", stage: "status" } });
    const result = await run({ run_in_background: background });
    expect(result.sandboxDiagnostic).toEqual({ state: "repair_required", code: "credentials_missing", stage: "status" });
    expect(result.stderr).toContain("沙箱账户凭据缺失");
    expect(result.stderr).toContain("设置 → 工具 → Windows Shell 沙箱");
    expect(JSON.stringify(result)).not.toMatch(/private-path|sk-private/);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it.each(["win32", "linux"])("%s 具体禁用诊断保留只读和逐次审批边界", async currentPlatform => {
    Object.defineProperty(process, "platform", { configurable: true, value: currentPlatform });
    const windows = currentPlatform === "win32";
    const code = windows ? "environment_disabled" : "unsupported_platform";
    mocks.wrap.mockResolvedValue({ ok: false, reason: "disabled",
      diagnostic: { state: windows ? "disabled" : "unsupported", code } });
    for (const background of [false, true]) {
      const result = await run({ shell: windows ? "cmd" : "bash", run_in_background: background });
      expect(result.stderr).toContain("包括只读命令");
      expect(result.stderr).toContain("单次批准也不能绕过");
      expect(result.stderr).toContain(windows ? "请恢复沙箱" : "尚未接入");
      expect(result.sandboxDiagnostic.code).toBe(code);
    }
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it("ACL 故障同时提示沙箱程序与工作目录，仍在执行前拒绝", async () => {
    mocks.wrap.mockResolvedValue({ ok: false, reason: "not_ready",
      diagnostic: { state: "failed", code: "acl_failed", stage: "initialize" } });
    const result = await run();
    expect(result.stderr).toContain("沙箱程序或工作目录");
    expect(result.sandboxDiagnostic.code).toBe("acl_failed");
    expect(mocks.spawn).not.toHaveBeenCalled();
  });
});
