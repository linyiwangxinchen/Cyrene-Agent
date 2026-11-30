// sandbox-exec 单元测试。
//
// 模块内部持有单例状态（SRT 模块句柄、就绪标记、会话缓存），因此每个用例前
// vi.resetModules() + 动态 import 重新加载一份干净的实例；
// SRT 依赖通过 vi.mock("@anthropic-ai/sandbox-runtime") 替身控制。
// 注意：vitest 会把 mock 工厂结果缓存整个文件（vi.resetModules 不会重跑工厂），
// 因此工厂必须永不抛错；mock 函数放在 vi.hoisted 里共享，
// init 阶段的故障路径用 checkStatus 抛错来覆盖同一个 catch 分支。

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { resolveSandboxSessionFilesystem } from "./sandbox-exec";

// ── 可控的 mock 状态（vi.hoisted：vi.mock 工厂里可引用） ──

const mocks = vi.hoisted(() => ({
  resolveSrtWin: vi.fn(),
  checkStatus: vi.fn(),
  install: vi.fn(),
  grant: vi.fn(),
  revoke: vi.fn(),
  initialize: vi.fn(),
  reset: vi.fn(),
  wrapArgv: vi.fn(),
}));

const permState = vi.hoisted(() => ({
  level: "read-only" as "project-read-only" | "read-only" | "scoped" | "per-action" | "full",
}));

// SRT 替身的 VENDORED_SRT_WIN_EXE 路径。工厂里不能引用顶层 import（如 path），
// 所以用 getter 在运行期读取；路径在模块体里用真实 path.sep 拼好注入，
// 保证 toUnpackedSrtWinPath 的 asar 重写在不同平台上都成立。
const srtState = vi.hoisted(() => ({ vendoredExe: "" }));

vi.mock("../../logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  LogTag: { Runtime: "Runtime" },
}));

vi.mock("../../permission", () => ({
  getCurrentLevel: () => permState.level,
}));

vi.mock("@anthropic-ai/sandbox-runtime", () => ({
  get VENDORED_SRT_WIN_EXE() {
    return srtState.vendoredExe;
  },
  resolveSrtWin: mocks.resolveSrtWin,
  checkWindowsSandboxStatusAsync: mocks.checkStatus,
  installWindowsSandboxAsync: mocks.install,
  grantWindowsAcl: mocks.grant,
  revokeWindowsAcl: mocks.revoke,
  SandboxManager: {
    initialize: mocks.initialize,
    reset: mocks.reset,
    wrapWithSandboxArgv: mocks.wrapArgv,
  },
}));

srtState.vendoredExe = ["C:", "cyrene", "app.asar", "vendor", "srt-win.exe"].join(path.sep);

// ── 测试基础设施 ──

type SandboxModule = typeof import("./sandbox-exec");
let sb: SandboxModule;

const unpackedExe = ["C:", "cyrene", "app.asar.unpacked", "vendor", "srt-win.exe"].join(path.sep);
const origPlatform = Object.getOwnPropertyDescriptor(process, "platform");
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-sandbox-test-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(async () => {
  // 沙箱模块有模块级单例，每个用例重新加载
  vi.resetModules();
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });

  permState.level = "read-only";

  mocks.resolveSrtWin
    .mockReset()
    .mockImplementation(({ path: p }: { path: string }) => ({ exe: p, prependArgs: ["--srt-win"] }));
  mocks.checkStatus
    .mockReset()
    .mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
  mocks.install
    .mockReset()
    .mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
  mocks.grant.mockReset().mockReturnValue(undefined);
  mocks.revoke.mockReset().mockReturnValue([]);
  mocks.initialize.mockReset().mockResolvedValue(undefined);
  mocks.reset.mockReset().mockResolvedValue(undefined);
  mocks.wrapArgv.mockReset().mockResolvedValue({
    argv: ["srt-win.exe", "--srt-win", "--", "cmd.exe", "/c", "echo hi"],
    env: { CYRENE_SANDBOX: "1" },
  });

  sb = await import("./sandbox-exec");
});

afterEach(() => {
  if (origPlatform) Object.defineProperty(process, "platform", origPlatform);
  delete process.env.CYRENE_SRT;
});

afterAll(() => {
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响测试结果
    }
  }
});

// ── 纯函数：会话级 fs 授权 ──────────────────────────────

describe("resolveSandboxSessionFilesystem", () => {
  it("limits scoped Windows grants to the active workspace instead of the app or home directory", () => {
    expect(resolveSandboxSessionFilesystem("scoped", "E:\\user-workspace")).toEqual({
      allowWrite: ["E:\\user-workspace"],
      denyRead: [],
      denyWrite: [],
    });
  });

  it("keeps project-read-only session access read-only at the project root", () => {
    expect(resolveSandboxSessionFilesystem("project-read-only", "E:\\user-workspace")).toEqual({
      allowRead: ["E:\\user-workspace"],
      allowWrite: [],
      denyRead: [],
      denyWrite: [],
    });
  });

  it("grants an approved action only to its active workspace", () => {
    expect(resolveSandboxSessionFilesystem("per-action", "E:\\user-workspace")).toEqual({
      allowWrite: ["E:\\user-workspace"],
      denyRead: [],
      denyWrite: [],
    });
  });

  it("read-only 档：不授予任何读写授权", () => {
    expect(resolveSandboxSessionFilesystem("read-only", "E:\\user-workspace")).toEqual({
      allowWrite: [],
      denyRead: [],
      denyWrite: [],
    });
  });

  it("full 档：整个文件系统配置停用", () => {
    expect(resolveSandboxSessionFilesystem("full", "E:\\user-workspace")).toEqual({
      allowWrite: [],
      denyRead: [],
      denyWrite: [],
      disabled: true,
    });
  });
});

// ── initSandbox：启动检测 ────────────────────────────────

describe("initSandbox", () => {
  it("非 Windows 平台 → 跳过初始化，wrap 返回 disabled", async () => {
    Object.defineProperty(process, "platform", { value: "linux", configurable: true });

    await sb.initSandbox();

    expect(sb.isSandboxReady()).toBe(false);
    expect(mocks.resolveSrtWin).not.toHaveBeenCalled();
    await expect(sb.wrapWithSandbox("ls")).resolves.toMatchObject({ ok: false, reason: "disabled" });
  });

  it.each(["0", "false"])("CYRENE_SRT=%s → 沙箱被禁用，不加载 SRT", async (value) => {
    process.env.CYRENE_SRT = value;

    await sb.initSandbox();

    expect(sb.isSandboxReady()).toBe(false);
    expect(mocks.resolveSrtWin).not.toHaveBeenCalled();
    await expect(sb.wrapWithSandbox("echo hi", makeTempDir())).resolves.toMatchObject({
      ok: false,
      reason: "disabled",
    });
  });

  it("init 阶段出错（SRT 加载/状态检测失败）→ 不伪装成显式禁用，wrap 保持 not_ready（fail-closed）", async () => {
    mocks.checkStatus.mockRejectedValue(new Error("srt load failed"));

    await sb.initSandbox();

    // 模块已加载、未被禁用：isSandboxReady 仍允许尝试执行
    expect(sb.isSandboxReady()).toBe(true);
    await expect(sb.wrapWithSandbox("echo hi", makeTempDir())).resolves.toMatchObject({
      ok: false,
      reason: "not_ready",
    });
  });

  it("未 provisioned → 启动时不安装（避免 UAC 弹窗），但模块已就绪等待 lazy install", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false }, wfp: { state: "absent" } });

    await sb.initSandbox();

    expect(mocks.install).not.toHaveBeenCalled();
    expect(sb.isSandboxReady()).toBe(true);
  });

  it("重复调用 initSandbox 幂等（状态只探测一次）", async () => {
    await sb.initSandbox();
    await sb.initSandbox();

    expect(mocks.checkStatus).toHaveBeenCalledTimes(1);
  });

  it("打包后 srt-win 路径从 app.asar 重写到 app.asar.unpacked", async () => {
    await sb.initSandbox();

    expect(mocks.resolveSrtWin).toHaveBeenCalledWith({
      path: ["C:", "cyrene", "app.asar.unpacked", "vendor", "srt-win.exe"].join(path.sep),
    });
  });
});

// ── wrapWithSandbox：档位路由与会话管理 ──────────────────

describe("wrapWithSandbox 档位路由", () => {
  it("read-only 档成功 wrap：会话授权为空、per-call 只带 deny 骨架", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();

    const r = await sb.wrapWithSandbox("git status", cwd);

    expect(r).toEqual({
      ok: true,
      argv: ["srt-win.exe", "--srt-win", "--", "cmd.exe", "/c", "echo hi"],
      env: { CYRENE_SANDBOX: "1" },
    });
    // 会话初始化：read-only 不授予任何写权限
    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        filesystem: { allowRead: [unpackedExe], allowWrite: [], denyRead: [], denyWrite: [] },
        windows: { srtWin: { path: expect.stringContaining("app.asar.unpacked") } },
      }),
    );
    // per-call 配置：不追加授权，仅 deny 骨架
    expect(mocks.wrapArgv).toHaveBeenCalledWith(
      "git status",
      undefined,
      { filesystem: { denyRead: [], denyWrite: [] } },
      undefined,
      cwd,
      undefined,
    );
    expect(sb.isSandboxReady()).toBe(true);
  });

  it("scoped 档：会话 allowWrite 限定工作区，per-call 不追加写授权", async () => {
    permState.level = "scoped";
    await sb.initSandbox();
    const cwd = makeTempDir();

    const r = await sb.wrapWithSandbox("npm test", cwd);

    expect(r.ok).toBe(true);
    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        filesystem: { allowRead: [unpackedExe], allowWrite: [cwd], denyRead: [], denyWrite: [] },
      }),
    );
    expect(mocks.wrapArgv).toHaveBeenCalledWith(
      "npm test",
      undefined,
      { filesystem: { denyRead: [], denyWrite: [] } },
      undefined,
      cwd,
      undefined,
    );
  });

  it("per-action 档：会话仍授权工作区写入，per-call fs 放行（用户已审批）", async () => {
    permState.level = "per-action";
    await sb.initSandbox();
    const cwd = makeTempDir();

    const r = await sb.wrapWithSandbox("rmdir dist", cwd);

    expect(r.ok).toBe(true);
    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        filesystem: { allowRead: [unpackedExe], allowWrite: [cwd], denyRead: [], denyWrite: [] },
      }),
    );
    expect(mocks.wrapArgv).toHaveBeenCalledWith(
      "rmdir dist",
      undefined,
      { filesystem: { disabled: true } },
      undefined,
      cwd,
      undefined,
    );
  });

  it("project-read-only 档：从子目录向上探测项目根，allowRead 限定在项目根", async () => {
    permState.level = "project-read-only";
    await sb.initSandbox();
    const root = makeTempDir();
    const nested = path.join(root, "pkg", "sub");
    fs.mkdirSync(nested, { recursive: true });
    fs.mkdirSync(path.join(root, ".git"));

    const r = await sb.wrapWithSandbox("git log", nested);

    expect(r.ok).toBe(true);
    expect(mocks.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        filesystem: { allowRead: [root, unpackedExe], allowWrite: [], denyRead: [], denyWrite: [] },
      }),
    );
  });

  it("full 档 → 不走沙箱，直接返回 disabled 且不触碰 SRT", async () => {
    permState.level = "full";
    await sb.initSandbox();

    const r = await sb.wrapWithSandbox("del /s *", makeTempDir());

    expect(r).toEqual({ ok: false, reason: "disabled", detail: "full level" });
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it("binShell 参数透传给 SRT（Bash 模式）", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    const bash = "C:\\Program Files\\Git\\bin\\bash.exe";

    const r = await sb.wrapWithSandbox("ls -la", cwd, bash);

    expect(r.ok).toBe(true);
    expect(mocks.wrapArgv).toHaveBeenCalledWith("ls -la", bash, expect.anything(), undefined, cwd, undefined);
  });
});

describe("wrapWithSandbox 会话管理", () => {
  it("同一 cwd + 档位重复 wrap → 命中会话缓存，不重复初始化", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();

    await sb.wrapWithSandbox("echo 1", cwd);
    await sb.wrapWithSandbox("echo 2", cwd);

    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    // init 探测 1 次 + 首次 ensure 探测 1 次；第二次 wrap 命中会话 fast path 不再探测
    expect(mocks.checkStatus).toHaveBeenCalledTimes(2);
    expect(mocks.wrapArgv).toHaveBeenCalledTimes(2);
  });

  it("cwd 变化 → 会话失效，reset 后按新工作区重新初始化", async () => {
    await sb.initSandbox();
    const cwdA = makeTempDir();
    const cwdB = makeTempDir();

    await sb.wrapWithSandbox("echo a", cwdA);
    await sb.wrapWithSandbox("echo b", cwdB);

    expect(mocks.reset).toHaveBeenCalledTimes(1);
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
  });

  it("档位变化 → 会话失效，按新档位重新授权", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();

    await sb.wrapWithSandbox("echo a", cwd);
    permState.level = "scoped";
    await sb.wrapWithSandbox("echo b", cwd);

    expect(mocks.initialize).toHaveBeenCalledTimes(2);
    expect(mocks.reset).toHaveBeenCalledTimes(1);
    expect(mocks.initialize).toHaveBeenLastCalledWith(
      expect.objectContaining({
        filesystem: { allowRead: [unpackedExe], allowWrite: [cwd], denyRead: [], denyWrite: [] },
      }),
    );
  });
});

// ── wrapWithSandbox：失败路径 ────────────────────────────

describe("wrapWithSandbox 失败路径", () => {
  it("SRT 未加载（未 init）→ not_ready", async () => {
    const r = await sb.wrapWithSandbox("echo hi", makeTempDir());

    expect(r).toMatchObject({ ok: false, reason: "not_ready" });
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it("SRT wrap 抛错 → 仅返回固定诊断而不暴露错误原文", async () => {
    await sb.initSandbox();
    mocks.wrapArgv.mockRejectedValueOnce(new Error("sandbox exploded"));

    const r = await sb.wrapWithSandbox("boom", makeTempDir());

    expect(r).toEqual({ ok: false, reason: "wrap_failed", diagnostic: { state: "failed", code: "wrap_failed", stage: "wrap" } });
    expect(JSON.stringify(r)).not.toContain("sandbox exploded");
  });

  it("SRT wrap 返回空 argv → wrap_failed", async () => {
    await sb.initSandbox();
    mocks.wrapArgv.mockResolvedValueOnce({ argv: [], env: {} });

    const r = await sb.wrapWithSandbox("empty", makeTempDir());

    expect(r).toMatchObject({ ok: false, reason: "wrap_failed", diagnostic: { code: "wrap_failed" } });
  });

  it("就绪检查持续抛错 → 一直 not_ready（fail-closed），连续失败达到上限后停止重试", async () => {
    await sb.initSandbox();
    mocks.checkStatus.mockRejectedValue(new Error("wfp query failed"));
    const cwd = makeTempDir();

    // 前 3 次每次都会重试就绪检查
    for (let i = 0; i < 3; i++) {
      const r = await sb.wrapWithSandbox(`echo ${i}`, cwd);
      expect(r).toMatchObject({ ok: false, reason: "not_ready" });
    }
    // init 探测 1 次 + 3 次 ensure 重试
    expect(mocks.checkStatus).toHaveBeenCalledTimes(4);

    // 第 4 次：达到失败上限，不再重试（checkStatus 不再被调用），但仍返回 not_ready
    const r4 = await sb.wrapWithSandbox("echo 4", cwd);
    expect(r4).toMatchObject({ ok: false, reason: "not_ready" });
    expect(mocks.checkStatus).toHaveBeenCalledTimes(4);
    // 故障不等于显式禁用：沙箱仍处于"可尝试"状态，不会降级成 disabled
    expect(sb.isSandboxReady()).toBe(true);
  });

  it("连续失败达到上限后，更换工作区会恢复重试预算", async () => {
    await sb.initSandbox();
    mocks.checkStatus.mockRejectedValue(new Error("wfp query failed"));
    const cwdA = makeTempDir();

    for (let i = 0; i < 3; i++) {
      await sb.wrapWithSandbox(`echo ${i}`, cwdA);
    }
    // 预算耗尽后再试一次：不会发起 checkStatus
    await sb.wrapWithSandbox("echo again", cwdA);
    expect(mocks.checkStatus).toHaveBeenCalledTimes(4);

    // 换工作区 → 预算恢复，恢复正常执行
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
    const cwdB = makeTempDir();
    const r = await sb.wrapWithSandbox("echo b", cwdB);
    expect(r.ok).toBe(true);
    expect(mocks.checkStatus).toHaveBeenCalledTimes(5);
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
  });

  it("UAC 取消不计入失败退避：连续取消多次后仍会重试安装", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false }, wfp: { state: "absent" } });
    await sb.initSandbox();
    const cwd = makeTempDir();

    // 连续取消 3 次（达到失败上限次数，但取消不算失败）
    for (let i = 0; i < 3; i++) {
      mocks.install.mockResolvedValueOnce({ cancelled: true });
      const r = await sb.wrapWithSandbox(`echo ${i}`, cwd);
      expect(r).toMatchObject({ ok: false, reason: "not_ready" });
    }

    // 第 4 次安装成功 → 正常入沙箱执行
    mocks.install.mockResolvedValueOnce({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
    const r = await sb.wrapWithSandbox("echo ok", cwd);
    expect(r.ok).toBe(true);
    expect(mocks.install).toHaveBeenCalledTimes(4);
  });

  it("未 provisioned 且用户取消 UAC → not_ready 但不永久禁用，下次重试安装", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false }, wfp: { state: "absent" } });
    await sb.initSandbox();
    const cwd = makeTempDir();

    mocks.install.mockResolvedValueOnce({ cancelled: true });
    const r1 = await sb.wrapWithSandbox("echo 1", cwd);
    expect(r1).toMatchObject({ ok: false, reason: "not_ready" });
    expect(mocks.install).toHaveBeenCalledTimes(1);

    // 取消不算错误：下一次执行会重新尝试安装并成功
    mocks.install.mockResolvedValueOnce({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
    const r2 = await sb.wrapWithSandbox("echo 2", cwd);
    expect(r2.ok).toBe(true);
    expect(mocks.install).toHaveBeenCalledTimes(2);
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
  });
});

// ── resetSandbox：退出兜底 ────────────────────────────────

describe("resetSandbox", () => {
  it("未就绪时是 no-op，不触碰 SRT", async () => {
    await sb.resetSandbox();

    expect(mocks.reset).not.toHaveBeenCalled();
  });

  it("就绪后调用 SandboxManager.reset 释放会话", async () => {
    await sb.initSandbox();
    await sb.wrapWithSandbox("echo hi", makeTempDir());

    await sb.resetSandbox();

    expect(mocks.reset).toHaveBeenCalledTimes(1);
  });

  it("吞掉 SRT reset 异常（退出兜底不抛错）", async () => {
    await sb.initSandbox();
    await sb.wrapWithSandbox("echo hi", makeTempDir());
    mocks.reset.mockRejectedValueOnce(new Error("reset failed"));

    await expect(sb.resetSandbox()).resolves.toMatchObject({ state: "failed", code: "initialization_failed" });
  });
});


describe("Windows 沙箱状态与修复", () => {
  it.each([
    [{ user: { provisioned: false, credPresent: false }, wfp: { state: "absent" } }, "not_installed", "not_provisioned"],
    [{ user: { provisioned: true, credPresent: false }, wfp: { state: "installed" } }, "repair_required", "credentials_missing"],
    [{ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "absent" } }, "repair_required", "wfp_missing"],
  ])("只读状态发现不完整安装且不修改系统", async (raw, state, code) => {
    mocks.checkStatus.mockResolvedValue(raw);
    await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state, code });
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.reset).not.toHaveBeenCalled();
  });

  it("cannot-read 只表示非管理员无法枚举，真实初始化失败仍保留WFP诊断", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "cannot-read" } });
    await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state: "available", networkFilter: "cannot-read" });
    mocks.initialize.mockRejectedValueOnce(Object.assign(new Error("private body"), { code: "wfp_fence_inactive" }));
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ reason: "not_ready", diagnostic: { code: "wfp_fence_inactive" } });
    const status = await sb.getSandboxStatus();
    expect(status).toMatchObject({ state: "failed", code: "wfp_fence_inactive" });
    expect(JSON.stringify(status)).not.toContain("private body");
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it.each([
    { user: { provisioned: true, credPresent: false }, wfp: { state: "installed" } },
    { user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "absent" } },
  ])("首次Shell可修复半安装，安装后仍验证实际工作区", async raw => {
    mocks.checkStatus.mockResolvedValue(raw);
    await sb.initSandbox();
    const cwd = makeTempDir();
    expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(true);
    expect(mocks.install).toHaveBeenCalledTimes(1);
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
  });

  it("明确修复清除三次失败锁定，安装成功只标可用，下一条Shell才初始化", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    mocks.initialize.mockRejectedValue(new Error("private init failure"));
    for (let i = 0; i < 4; i++) expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(false);
    expect(mocks.initialize).toHaveBeenCalledTimes(3);
    mocks.initialize.mockResolvedValue(undefined);
    await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.initialize).toHaveBeenCalledTimes(3);
    expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(true);
    expect(mocks.initialize).toHaveBeenCalledTimes(4);
    await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state: "ready" });
  });

  it("启动二进制加载失败后，重新检测和修复可恢复且不需重启", async () => {
    mocks.resolveSrtWin.mockImplementationOnce(() => { throw Object.assign(new Error("private install path"), { code: "srt_win_not_found" }); });
    await sb.initSandbox();
    expect(mocks.checkStatus).not.toHaveBeenCalled();
    await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state: "available" });
    await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.install).toHaveBeenCalledTimes(1);
  });

  it("安装返回半安装状态不能报告成功或包装命令", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false }, wfp: { state: "absent" } });
    mocks.install.mockResolvedValue({ user: { provisioned: true, credPresent: false }, wfp: { state: "installed" } });
    await sb.initSandbox();
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ ok: false, diagnostic: { code: "credentials_missing" } });
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it("UAC取消和安装失败均带固定诊断且不执行命令", async () => {
    mocks.install.mockResolvedValueOnce({ cancelled: true });
    await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "cancelled", code: "cancelled" });
    mocks.install.mockRejectedValueOnce(Object.assign(new Error("private secret"), { code: "install_wfp_failed" }));
    const failed = await sb.repairSandbox();
    expect(failed).toMatchObject({ state: "failed", code: "install_failed", stage: "install" });
    expect(JSON.stringify(failed)).not.toContain("private secret");
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it.each([["acl_grant_failed", "acl_failed"], ["EADDRINUSE", "port_unavailable"], ["EACCES", "port_unavailable"]])(
    "初始化 %s 产生可操作的固定诊断", async (code, expected) => {
      await sb.initSandbox();
      mocks.initialize.mockRejectedValueOnce(Object.assign(new Error("raw credential"), { code, ...(code === "EACCES" ? { syscall: "listen" } : {}) }));
      const result = await sb.wrapWithSandbox("echo", makeTempDir());
      expect(result).toMatchObject({ ok: false, diagnostic: { code: expected, stage: "initialize" } });
      expect(JSON.stringify(result)).not.toContain("raw credential");
    });

  it("不存在的可信工作区返回诊断，不把realpath异常泄露给调用方", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    await expect(sb.wrapWithSandbox("echo", cwd, undefined, path.join(cwd, "absent"))).resolves.toMatchObject({ diagnostic: { code: "workspace_unavailable" } });
    expect(mocks.initialize).not.toHaveBeenCalled();
  });

  it.each(["linux", "disabled"])("%s 状态/修复不会触发安装", async kind => {
    if (kind === "linux") Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    else process.env.CYRENE_SRT = "0";
    expect((await sb.getSandboxStatus()).state).toBe(kind === "linux" ? "unsupported" : "disabled");
    expect((await sb.repairSandbox()).state).toBe(kind === "linux" ? "unsupported" : "disabled");
    expect(mocks.checkStatus).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
  });
});

describe("沙箱全局会话串行与运行租约", () => {
  it("并发首次Shell只初始化一次，状态读取排在初始化之后", async () => {
    await sb.initSandbox();
    let finish!: () => void;
    mocks.initialize.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const cwd = makeTempDir();
    const first = sb.wrapWithSandbox("echo 1", cwd);
    const second = sb.wrapWithSandbox("echo 2", cwd);
    const status = sb.getSandboxStatus();
    await vi.waitFor(() => expect(mocks.initialize).toHaveBeenCalledTimes(1));
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
    finish();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect((await status).state).toBe("ready");
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
  });

  it("活动租约阻止修复/重置/跨工作区，释放幂等且同根可并发", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    const first = await sb.wrapWithSandbox("echo 1", cwd, undefined, cwd, { holdSession: true });
    const second = await sb.wrapWithSandbox("echo 2", cwd, undefined, cwd, { holdSession: true });
    if (!first.ok || !second.ok) throw new Error("expected wrapped commands");
    await expect(sb.repairSandbox()).resolves.toMatchObject({ code: "busy" });
    await expect(sb.resetSandbox()).resolves.toMatchObject({ code: "busy" });
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ ok: false, diagnostic: { code: "busy" } });
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
    first.release!(); first.release!();
    await expect(sb.repairSandbox()).resolves.toMatchObject({ code: "busy" });
    second.release!();
    await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.install).toHaveBeenCalledTimes(1);
    expect(mocks.reset).toHaveBeenCalledTimes(1);
  });

  it("活动租约阻止跨档位初始化", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    const first = await sb.wrapWithSandbox("echo", cwd, undefined, cwd, { holdSession: true });
    if (!first.ok) throw new Error("expected wrapped command");
    permState.level = "scoped";
    await expect(sb.wrapWithSandbox("echo", cwd, undefined, cwd)).resolves.toMatchObject({ diagnostic: { code: "busy" } });
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    first.release!();
    expect((await sb.wrapWithSandbox("echo", cwd, undefined, cwd)).ok).toBe(true);
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
  });

  it("wrap完成前到来的修复在租约生成后拒绝，不能把待执行argv变成失效会话", async () => {
    await sb.initSandbox();
    let finish!: (value: unknown) => void;
    mocks.wrapArgv.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = sb.wrapWithSandbox("echo", makeTempDir(), undefined, undefined, { holdSession: true });
    const repair = sb.repairSandbox();
    await vi.waitFor(() => expect(mocks.wrapArgv).toHaveBeenCalledTimes(1));
    finish({ argv: ["fixture.exe"], env: {} });
    const result = await first;
    await expect(repair).resolves.toMatchObject({ code: "busy" });
    if (result.ok) result.release!();
    expect(mocks.install).not.toHaveBeenCalled();
  });

  it("reset清除本地就绪缓存，下一条命令重新初始化", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    await sb.wrapWithSandbox("echo", cwd);
    await sb.resetSandbox();
    await sb.wrapWithSandbox("echo", cwd);
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
  });
});


it("重置失败后不能跳过清理直接套用另一工作区的配置", async () => {
  await sb.initSandbox();
  await sb.wrapWithSandbox("echo", makeTempDir());
  const next = makeTempDir();
  mocks.reset.mockRejectedValueOnce(new Error("reset failed"));
  expect((await sb.wrapWithSandbox("echo", next)).ok).toBe(false);
  expect(mocks.initialize).toHaveBeenCalledTimes(1);
  expect((await sb.wrapWithSandbox("echo", next)).ok).toBe(true);
  expect(mocks.reset).toHaveBeenCalledTimes(2);
  expect(mocks.initialize).toHaveBeenCalledTimes(2);
});


it("文件操作EACCES不会误报代理端口冲突", async () => {
  await sb.initSandbox();
  mocks.initialize.mockRejectedValueOnce(Object.assign(new Error("private path"), { code: "EACCES", syscall: "open" }));
  await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ diagnostic: { code: "initialization_failed" } });
});

it.each(["acl_grant_failed", "EADDRINUSE"])("安装完整时 %s 修复只清理会话，不重装账户", async code => {
  await sb.initSandbox();
  const cwd = makeTempDir();
  mocks.initialize.mockRejectedValueOnce(Object.assign(new Error("fixture"), { code }));
  await sb.wrapWithSandbox("echo", cwd);
  await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "available" });
  expect(mocks.install).not.toHaveBeenCalled();
  expect(mocks.reset).toHaveBeenCalledTimes(1);
  expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(true);
});

it("工作区不可访问但安装完整时修复不重装账户", async () => {
  await sb.initSandbox();
  const cwd = makeTempDir();
  await sb.wrapWithSandbox("echo", cwd, undefined, path.join(cwd, "absent"));
  await expect(sb.repairSandbox()).resolves.toMatchObject({ state: "available" });
  expect(mocks.install).not.toHaveBeenCalled();
});

it("状态查询恢复后解除status失败的三次熔断而不安装或修改ACL", async () => {
  await sb.initSandbox();
  const cwd = makeTempDir();
  mocks.checkStatus.mockRejectedValue(new Error("temporary status error"));
  for (let i = 0; i < 4; i++) expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(false);
  expect(mocks.checkStatus).toHaveBeenCalledTimes(4);
  mocks.checkStatus.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21" }, wfp: { state: "installed" } });
  await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state: "available" });
  expect(mocks.initialize).not.toHaveBeenCalled();
  expect(mocks.install).not.toHaveBeenCalled();
  expect((await sb.wrapWithSandbox("echo", cwd)).ok).toBe(true);
});

describe("Windows helper 启动授权", () => {
  it("启动、状态读取和仅安装修复不会授予 helper 访问权", async () => {
    await sb.initSandbox();
    await sb.getSandboxStatus();
    await sb.repairSandbox();
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
  });

  it("只为确切 helper 文件授 RX，再初始化，并将授权保持到整个会话重置", async () => {
    await sb.initSandbox();
    let helperReadable = false;
    mocks.grant.mockImplementation(() => { helperReadable = true; });
    mocks.initialize.mockImplementation(async config => {
      if (!helperReadable) throw new Error("CreateProcessWithLogonW access denied");
      expect(config.filesystem).toEqual({ allowRead: [unpackedExe], allowWrite: [], denyRead: [], denyWrite: [] });
    });
    mocks.revoke.mockImplementation(() => {
      helperReadable = false;
      return [{ path: unpackedExe, status: "revoked" }];
    });
    const cwd = makeTempDir();
    expect((await sb.wrapWithSandbox("echo first", cwd)).ok).toBe(true);
    expect((await sb.wrapWithSandbox("echo next", cwd)).ok).toBe(true);
    expect(mocks.grant).toHaveBeenCalledExactlyOnceWith({
      sandboxUserSid: "S-1-5-21", holderPid: process.pid,
      srtWin: { exe: unpackedExe, prependArgs: ["--srt-win"] },
      read: [unpackedExe], write: [],
    });
    expect(helperReadable).toBe(true);
    expect(mocks.revoke).not.toHaveBeenCalled();
    await sb.resetSandbox();
    expect(helperReadable).toBe(false);
    expect(mocks.reset.mock.invocationCallOrder[0]).toBeLessThan(mocks.revoke.mock.invocationCallOrder[0]);
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
  });

  it("首次安装使用安装后的 SID，后续状态变化不替换待撤销授权的身份", async () => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false, sid: "S-1-5-21-100" }, wfp: { state: "absent" } });
    mocks.install.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21-200" }, wfp: { state: "installed" } });
    await sb.initSandbox();
    expect((await sb.wrapWithSandbox("echo", makeTempDir())).ok).toBe(true);
    expect(mocks.grant).toHaveBeenCalledWith(expect.objectContaining({ sandboxUserSid: "S-1-5-21-200" }));
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid: "S-1-5-21-300" }, wfp: { state: "installed" } });
    await sb.getSandboxStatus();
    await sb.resetSandbox();
    expect(mocks.revoke).toHaveBeenCalledWith({
      sandboxUserSid: "S-1-5-21-200", holderPid: process.pid,
      srtWin: { exe: unpackedExe, prependArgs: ["--srt-win"] },
    });
  });

  it.each([undefined, "", "not-a-sid"])("安装状态缺少有效 SID (%s) 时不尝试授权或初始化", async sid => {
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: true, credPresent: true, sid }, wfp: { state: "installed" } });
    await sb.initSandbox();
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ ok: false, diagnostic: { code: "initialization_failed" } });
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it("grant 部分成功后抛错立即回收，不能继续初始化或执行", async () => {
    await sb.initSandbox();
    let partialGrant = false;
    mocks.grant.mockImplementationOnce(() => {
      partialGrant = true;
      throw new Error("private helper path");
    });
    mocks.revoke.mockImplementationOnce(() => {
      partialGrant = false;
      return [{ path: unpackedExe, status: "revoked" }];
    });
    const outcome = await sb.wrapWithSandbox("echo", makeTempDir());
    expect(outcome).toMatchObject({ ok: false, diagnostic: { code: "acl_failed" } });
    expect(JSON.stringify(outcome)).not.toContain("private helper path");
    expect(partialGrant).toBe(false);
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
    expect(mocks.reset).not.toHaveBeenCalled();
    expect(mocks.initialize).not.toHaveBeenCalled();
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it("WFP 初始化失败后先重置 SDK 再撤启动授权，成功清理仍保留原始固定诊断", async () => {
    await sb.initSandbox();
    mocks.initialize.mockRejectedValueOnce(Object.assign(new Error("raw stderr"), { code: "wfp_verify_inconclusive" }));
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ ok: false, diagnostic: { code: "wfp_verify_inconclusive" } });
    expect(mocks.reset).toHaveBeenCalledTimes(1);
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
    expect(mocks.reset.mock.invocationCallOrder[0]).toBeLessThan(mocks.revoke.mock.invocationCallOrder[0]);
    await sb.resetSandbox();
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
    expect(mocks.wrapArgv).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    [{ path: "private helper", status: "revoked" }, { path: "private child", status: "accessDenied" }],
    [{ path: "private helper" }],
  ])("撤销结果未确认完成时保留清理身份，只读状态检查不丢弃失败，下一次重置重试 (%j)", async result => {
    await sb.initSandbox();
    await sb.wrapWithSandbox("echo", makeTempDir());
    mocks.revoke.mockReturnValueOnce(result);
    const status = await sb.resetSandbox();
    expect(status).toMatchObject({ state: "failed", code: "acl_failed" });
    expect(JSON.stringify(status)).not.toContain("private");
    await expect(sb.getSandboxStatus()).resolves.toMatchObject({ state: "failed", code: "acl_failed" });
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
    await expect(sb.resetSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.revoke).toHaveBeenCalledTimes(2);
    expect(mocks.reset).toHaveBeenCalledTimes(1);
    expect(mocks.revoke.mock.calls[1]).toEqual(mocks.revoke.mock.calls[0]);
  });

  it("撤销抛错时不清标记，清理成功前不重装账户或初始化新工作区", async () => {
    await sb.initSandbox();
    await sb.wrapWithSandbox("echo", makeTempDir());
    mocks.revoke.mockImplementation(() => { throw new Error("private cleanup failure"); });
    await expect(sb.resetSandbox()).resolves.toMatchObject({ code: "acl_failed" });
    mocks.checkStatus.mockResolvedValue({ user: { provisioned: false }, wfp: { state: "absent" } });
    const next = makeTempDir();
    await expect(sb.wrapWithSandbox("echo", next)).resolves.toMatchObject({ ok: false, diagnostic: { code: "acl_failed" } });
    await expect(sb.repairSandbox()).resolves.toMatchObject({ code: "acl_failed" });
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.initialize).toHaveBeenCalledTimes(1);
    expect(mocks.grant).toHaveBeenCalledTimes(1);
    mocks.revoke.mockReturnValue([]);
    expect((await sb.wrapWithSandbox("echo", next)).ok).toBe(true);
    expect(mocks.install).toHaveBeenCalledTimes(1);
    expect(mocks.grant).toHaveBeenCalledTimes(2);
    expect(mocks.initialize).toHaveBeenCalledTimes(2);
  });

  it("SDK reset 抛错时保留整个会话，恢复后再撤 helper 授权", async () => {
    await sb.initSandbox();
    await sb.wrapWithSandbox("echo", makeTempDir());
    mocks.reset.mockRejectedValueOnce(new Error("SDK cleanup failed"));
    await expect(sb.resetSandbox()).resolves.toMatchObject({ state: "failed" });
    expect(mocks.revoke).not.toHaveBeenCalled();
    await expect(sb.resetSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.reset).toHaveBeenCalledTimes(2);
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
  });

  it("存在 Shell 租约时不得撤 helper RX，同根可继续包装，全部释放后才清理", async () => {
    await sb.initSandbox();
    const cwd = makeTempDir();
    const first = await sb.wrapWithSandbox("echo a", cwd, undefined, cwd, { holdSession: true });
    const second = await sb.wrapWithSandbox("echo b", cwd, undefined, cwd, { holdSession: true });
    if (!first.ok || !second.ok) throw new Error("expected session leases");
    await expect(sb.resetSandbox()).resolves.toMatchObject({ code: "busy" });
    await expect(sb.repairSandbox()).resolves.toMatchObject({ code: "busy" });
    await expect(sb.wrapWithSandbox("echo", makeTempDir())).resolves.toMatchObject({ diagnostic: { code: "busy" } });
    first.release!(); first.release!();
    await expect(sb.resetSandbox()).resolves.toMatchObject({ code: "busy" });
    expect(mocks.grant).toHaveBeenCalledTimes(1);
    expect(mocks.revoke).not.toHaveBeenCalled();
    second.release!();
    await expect(sb.resetSandbox()).resolves.toMatchObject({ state: "available" });
    expect(mocks.revoke).toHaveBeenCalledTimes(1);
  });

  it.each(["linux", "disabled", "full"])("%s 不进入 helper ACL 授权", async kind => {
    if (kind === "linux") Object.defineProperty(process, "platform", { value: "linux", configurable: true });
    if (kind === "disabled") process.env.CYRENE_SRT = "0";
    if (kind === "full") permState.level = "full";
    await sb.initSandbox();
    expect((await sb.wrapWithSandbox("echo", makeTempDir())).ok).toBe(false);
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
