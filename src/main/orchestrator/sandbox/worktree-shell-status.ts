import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { getWorktreeShellHelperPath, verifyWorktreeShellProbe } from "./worktree-shell";
import type { WorktreeSandboxStatus } from "../../../shared/sandbox-status";

export interface WorktreeSandboxStatusOptions {
  platform?: NodeJS.Platform;
  helperPath?: string;
  systemRoot?: string;
}
/** Capability inspection only: --probe never starts the configured command or grants ACLs. */
export async function getWorktreeSandboxStatus(options: WorktreeSandboxStatusOptions = {}): Promise<WorktreeSandboxStatus> {
  if ((options.platform ?? process.platform) !== "win32") return { state: "unsupported", code: "unsupported_platform" };
  let helper: string;
  try {
    helper = options.helperPath ?? getWorktreeShellHelperPath();
    if (!fs.lstatSync(helper).isFile()) return { state: "failed", code: "helper_unreadable" };
  } catch (error) {
    return { state: "failed", code: (error as NodeJS.ErrnoException).code === "ENOENT" ? "helper_missing" : "helper_unreadable" };
  }
  const windows = options.systemRoot ?? process.env.SystemRoot ?? process.env.WINDIR;
  if (!windows || !path.isAbsolute(windows)) return { state: "failed", code: "probe_failed" };
  const policy = {
    version: "1.0.0", containment: "processcontainer",
    process: { commandLine: "cmd.exe /d /c exit 0", cwd: windows },
    filesystem: { readwritePaths: [], readonlyPaths: [], deniedPaths: [] },
    processContainer: { filesystem: { enumeratePaths: [] }, ui: {
      isolation: "container", desktopSystemControl: false, systemSettings: "none", ime: false,
    } },
    network: { egress: { default: "deny" }, ingress: { default: "deny", hostLoopback: "deny" } },
    ui: { disable: false, clipboard: "none", injection: false },
  };
  return new Promise(resolve => {
    try {
    execFile(helper, ["--probe", "--config-base64", Buffer.from(JSON.stringify(policy)).toString("base64")],
      { windowsHide: true, timeout: 15_000, maxBuffer: 256 * 1024, encoding: "utf8",
        env: { SystemRoot: windows, WINDIR: windows, PATH: path.join(windows, "System32") } }, (error, stdout) => {
        if (error) return resolve({ state: "failed", code: "probe_failed" });
        let result: unknown;
        try { result = JSON.parse(stdout); }
        catch { return resolve({ state: "failed", code: "probe_invalid" }); }
        if (!result || typeof result !== "object" || typeof (result as { tier?: unknown }).tier !== "string") {
          return resolve({ state: "failed", code: "probe_invalid" });
        }
        try { verifyWorktreeShellProbe(result); resolve({ state: "available" }); }
        catch { resolve({ state: "unsupported", code: "unsupported_policy" }); }
      });
    } catch { resolve({ state: "failed", code: "probe_failed" }); }
  });
}
