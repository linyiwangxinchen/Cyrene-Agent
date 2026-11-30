import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcScope } from "./application/ipc-scope";

const mocks = vi.hoisted(() => ({ status: vi.fn(), repair: vi.fn() }));
vi.mock("electron", () => ({
  app: { getPath: () => "C:/tmp/cyrene-sandbox-ipc-test" },
  BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() },
}));
vi.mock("./orchestrator/sandbox/sandbox-exec", () => ({ getSandboxStatus: mocks.status, repairSandbox: mocks.repair }));
import { IPC } from "../shared/ipc-channels";
import { getCurrentLevel, registerPermissionIpc } from "./permission";

describe("desktop sandbox recovery IPC", () => {
  const handlers = new Map<string, (...args: any[]) => unknown>();
  beforeEach(() => {
    handlers.clear();
    mocks.status.mockReset().mockResolvedValue({ state: "not_installed", code: "not_provisioned" });
    mocks.repair.mockReset().mockResolvedValue({ state: "available" });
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
});
