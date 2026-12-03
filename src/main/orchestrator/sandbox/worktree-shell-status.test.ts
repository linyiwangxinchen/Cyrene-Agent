import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock("node:child_process", () => ({ execFile: mocks.execFile }));
import { getWorktreeSandboxStatus } from "./worktree-shell-status";

let folder: string, helperPath: string;
const capable = () => ({ tier: "base-container", needsDaclAugmentation: false, probes: {
  baseContainerApiPresent: true, baseContainerSupportsEnumeratePaths: true,
  uiCapabilities: Object.fromEntries(["canBlockClipboardRead", "canBlockClipboardWrite", "canBlockInputInjection", "canBlockInputMethodChanges",
    "canBlockExternalUiObjects", "canBlockGlobalUiNamespace", "canBlockDesktopSwitching", "canBlockLogoffOrShutdown",
    "canBlockSystemParameterChanges", "canBlockDisplaySettingsChanges"].map(key => [key, true])),
} });
const inspect = () => getWorktreeSandboxStatus({ platform: "win32", helperPath, systemRoot: folder });
beforeEach(() => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-mxc-status-"));
  helperPath = path.join(folder, "wxc-exec.exe"); fs.writeFileSync(helperPath, "fixture");
  mocks.execFile.mockReset().mockImplementation((_exe, _args, _opts, callback) => callback(null, JSON.stringify(capable())));
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it("unsupported platforms and missing helper never start a process", async () => {
  await expect(getWorktreeSandboxStatus({ platform: "linux" })).resolves.toEqual({ state: "unsupported", code: "unsupported_platform" });
  fs.unlinkSync(helperPath);
  await expect(inspect()).resolves.toEqual({ state: "failed", code: "helper_missing" });
  expect(mocks.execFile).not.toHaveBeenCalled();
});
it("inspects native capabilities without a write grant, command execution, host environment or installation", async () => {
  await expect(inspect()).resolves.toEqual({ state: "available" });
  expect(mocks.execFile).toHaveBeenCalledTimes(1);
  const [exe, args, options] = mocks.execFile.mock.calls[0];
  expect(exe).toBe(helperPath); expect(args.slice(0, 2)).toEqual(["--probe", "--config-base64"]);
  const policy = JSON.parse(Buffer.from(args[2], "base64").toString());
  expect(policy.filesystem).toEqual({ readwritePaths: [], readonlyPaths: [], deniedPaths: [] });
  expect(policy.network).toMatchObject({ egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } });
  expect(policy.processContainer.ui).toMatchObject({ isolation: "container", desktopSystemControl: false, systemSettings: "none", ime: false });
  expect(options).toMatchObject({ windowsHide: true, timeout: 15000 });
  expect(Object.keys(options.env).sort()).toEqual(["PATH", "SystemRoot", "WINDIR"]);
});
it.each(["legacy", "dacl", "ui"])("rejects unsupported %s capabilities with a fixed diagnostic", async kind => {
  const data = capable();
  if (kind === "legacy") data.tier = "appcontainer";
  if (kind === "dacl") data.needsDaclAugmentation = true;
  if (kind === "ui") data.probes.uiCapabilities.canBlockClipboardRead = false;
  mocks.execFile.mockImplementation((_exe, _args, _opts, callback) => callback(null, JSON.stringify(data)));
  await expect(inspect()).resolves.toEqual({ state: "unsupported", code: "unsupported_policy" });
});
it("redacts callback and synchronous launch failures", async () => {
  mocks.execFile.mockImplementation((_exe, _args, _opts, callback) => callback(new Error("secret C:/private/config"), "private output"));
  await expect(inspect()).resolves.toEqual({ state: "failed", code: "probe_failed" });
  mocks.execFile.mockImplementation(() => { throw new Error("private launch path"); });
  await expect(inspect()).resolves.toEqual({ state: "failed", code: "probe_failed" });
});
it.each(["{", "null", "{}"])("rejects malformed probe output %s", async text => {
  mocks.execFile.mockImplementation((_exe, _args, _opts, callback) => callback(null, text));
  await expect(inspect()).resolves.toEqual({ state: "failed", code: "probe_invalid" });
});
