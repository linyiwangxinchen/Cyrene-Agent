import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcScope } from "./application/ipc-scope";

const mocks = vi.hoisted(() => ({ status: vi.fn(), worktreeStatus: vi.fn(), repair: vi.fn(), list: vi.fn(), change: vi.fn(), pick: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => "C:/tmp/cyrene-sandbox-ipc-test" },
  BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() },
  dialog: { showOpenDialog: mocks.pick },
}));
vi.mock("./orchestrator/sandbox/sandbox-exec", () => ({ getSandboxStatus: mocks.status, repairSandbox: mocks.repair,
  listSandboxRuntimeDirectories: mocks.list, changeSandboxRuntimeDirectory: mocks.change }));
vi.mock("./orchestrator/sandbox/worktree-shell-status", () => ({ getWorktreeSandboxStatus: mocks.worktreeStatus }));
import { IPC } from "../shared/ipc-channels";
import { getCurrentLevel, registerPermissionIpc } from "./permission";

describe("desktop sandbox recovery IPC", () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  beforeEach(() => {
    handlers.clear();
    mocks.status.mockReset().mockResolvedValue({ state: "not_installed", code: "not_provisioned" });
    mocks.worktreeStatus.mockReset().mockResolvedValue({ state: "available" });
    mocks.repair.mockReset().mockResolvedValue({ state: "available" });
    mocks.list.mockReset().mockResolvedValue({ directories: [] });
    mocks.change.mockReset().mockResolvedValue({ ok: true, directories: [] });
    mocks.pick.mockReset().mockResolvedValue({ canceled: false, filePaths: ["C:\\fixtures\\runtime"] });
    registerPermissionIpc({ handle: (channel, listener) => handlers.set(channel, listener),
      on() {}, removeHandler() {}, dispose() {} } as IpcScope);
  });

  it("registration and status inspection do not install or modify access level", async () => {
    const level = getCurrentLevel();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.repair).not.toHaveBeenCalled();
    await expect(handlers.get(IPC.SANDBOX_GET_STATUS)!({})).resolves.toMatchObject({ state: "not_installed" });
    expect(mocks.repair).not.toHaveBeenCalled();
    expect(getCurrentLevel()).toBe(level);
  });

  it("only the explicit repair handler installs and preserves cancellation status", async () => {
    const level = getCurrentLevel();
    mocks.repair.mockResolvedValue({ state: "cancelled", code: "cancelled", stage: "install" });
    await expect(handlers.get(IPC.SANDBOX_REPAIR)!({})).resolves.toEqual({ state: "cancelled", code: "cancelled", stage: "install" });
    expect(mocks.repair).toHaveBeenCalledTimes(1);
    expect(getCurrentLevel()).toBe(level);
  });
  it("worktree capability inspection is independent of SRT installation and user permissions", async () => {
    const level = getCurrentLevel();
    expect(mocks.worktreeStatus).not.toHaveBeenCalled();
    await expect(handlers.get(IPC.SANDBOX_WORKTREE_STATUS)!({})).resolves.toEqual({ state: "available" });
    expect(mocks.worktreeStatus).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.repair).not.toHaveBeenCalled();
    expect(mocks.change).not.toHaveBeenCalled();
    expect(getCurrentLevel()).toBe(level);
  });
  it.skipIf(process.platform !== "win32")("add accepts only the native user's selection, ignoring injected paths", async () => {
    await handlers.get(IPC.SANDBOX_RUNTIME_ADD)!({}, "C:\\");
    expect(mocks.pick).toHaveBeenCalledExactlyOnceWith({ properties: ["openDirectory"] });
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ add: "C:\\fixtures\\runtime" });
    expect(mocks.repair).not.toHaveBeenCalled();
  });
  it.skipIf(process.platform !== "win32")("cancelled selection does not change runtime grants", async () => {
    mocks.pick.mockResolvedValue({ canceled: true, filePaths: [] });
    expect(await handlers.get(IPC.SANDBOX_RUNTIME_ADD)!({})).toMatchObject({ ok: false, code: "cancelled" });
    expect(mocks.change).not.toHaveBeenCalled();
  });
  it("remove validates an opaque id and never takes a filesystem grant path", async () => {
    expect(await handlers.get(IPC.SANDBOX_RUNTIME_REMOVE)!({}, { path: "C:\\" })).toMatchObject({ code: "not_found" });
    expect(mocks.change).not.toHaveBeenCalled();
    await handlers.get(IPC.SANDBOX_RUNTIME_REMOVE)!({}, "fixture-id");
    expect(mocks.change).toHaveBeenCalledExactlyOnceWith({ remove: "fixture-id" });
  });
});
