import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const { showMessageBox, spawn } = vi.hoisted(() => ({ showMessageBox: vi.fn(), spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("electron", () => ({
  app: { getPath: () => path.join(os.tmpdir(), "cyrene-owner-security-test") },
  dialog: { showMessageBox },
}));

import { OwnerSecurityManager, securityContextFromSender } from "./owner-security";

const owner = {
  kind: "web-owner" as const,
  username: "本人",
  sessionHash: "session-a",
  deviceId: "device-a",
  clientHash: "client-a",
  issuedAt: Date.now(),
};

describe("OwnerSecurityManager", () => {
  let root: string;

  afterEach(() => {
    vi.unstubAllEnvs();
    showMessageBox.mockReset();
    spawn.mockReset();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("keeps remote owner capabilities bounded to the authenticated session", () => {
    root = mkdtempSync(path.join(os.tmpdir(), "cyrene-owner-security-"));
    const manager = new OwnerSecurityManager(root);
    expect(manager.hasCapability(owner, "owner_safe")).toBe(true);
    expect(manager.hasCapability(owner, "owner_sensitive")).toBe(true);
    expect(manager.hasCapability({ ...owner, sessionHash: "other" }, "device_elevated")).toBe(false);
    expect(manager.state(owner)).toMatchObject({ authenticated: true, username: "本人", deviceId: "device-a" });
  });

  it("远端弹窗不能代表本机授权，缺少可信设备回执时不会启动子进程", async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "cyrene-owner-security-"));
    const manager = new OwnerSecurityManager(root);
    vi.stubEnv("CYRENE_HEADLESS", "1");
    showMessageBox.mockResolvedValue({ response: 1 });
    for (const context of [owner, { kind: "local" } as const, undefined]) {
      await expect(manager.ensureElevation(context, { reason: "确认测试" })).resolves.toBe(false);
      await expect(manager.restart(context, {})).resolves.toMatchObject({ ok: false });
      await expect(manager.runAsAdmin(context, { command: "fixture" })).resolves.toMatchObject({ ok: false });
      expect(manager.state(context).capabilities).not.toContain("device_elevated");
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(showMessageBox).not.toHaveBeenCalled();
  });

  it.each(["requested", "reconnected"])("进程重开不证明系统已重启，旧状态 %s 仍需核验", status => {
    root = mkdtempSync(path.join(os.tmpdir(), "cyrene-owner-security-"));
    mkdirSync(path.join(root, "security"));
    writeFileSync(path.join(root, "security", "restart-intent.json"), JSON.stringify({
      requestId: "fixture", requestedAt: 12345, status, privateText: "must-not-leak",
    }));
    const manager = new OwnerSecurityManager(root);
    expect(manager.state({ kind: "local" }).pendingRestart).toEqual({ requestId: "fixture", requestedAt: 12345, status: "unknown" });
    expect(manager.state(undefined)).toEqual({ authenticated: false, capabilities: [] });
  });

  it("拒绝缺失或不完整的远端身份，不能回退成本机权限", () => {
    expect(securityContextFromSender({})).toEqual({ kind: "local" });
    expect(securityContextFromSender({ securityContext: { kind: "web-owner", sessionHash: "x" } })).toBeUndefined();
    vi.stubEnv("CYRENE_HEADLESS", "1");
    expect(securityContextFromSender({})).toBeUndefined();
    expect(securityContextFromSender({ securityContext: owner })).toEqual(owner);
  });
});
