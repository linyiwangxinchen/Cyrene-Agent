import { execFile } from "node:child_process";
import path from "node:path";

function powershell(script: string): Promise<string> {
  const system = process.env.SystemRoot || "C:\\Windows";
  const executable = path.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve, reject) => execFile(executable,
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 15_000, maxBuffer: 8192, encoding: "utf8",
      env: { ...process.env, PSModulePath: path.join(system, "System32", "WindowsPowerShell", "v1.0", "Modules") } },
    (error, stdout) => error ? reject(Object.assign(new Error("PROCESS_TREE_IDENTITY_UNVERIFIED"), { code: "PROCESS_TREE_IDENTITY_UNVERIFIED" })) : resolve(stdout.trim())));
}

/** Capture a creation identity while the ChildProcess still owns the original process. */
export async function captureShellProcessIdentity(pid: number): Promise<string | null> {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  try {
    const value = await powershell(`$ErrorActionPreference='Stop'; $p=[System.Diagnostics.Process]::GetProcessById(${pid}); try { $null=$p.Handle; $p.StartTime.ToUniversalTime().Ticks.ToString() } finally { $p.Dispose() }`);
    return /^\d+$/u.test(value) ? value : null;
  } catch { return null; }
}

/** The open process handle prevents PID reuse between identity checking and taskkill. */
export async function terminateVerifiedShellTree(pid: number, identity: string | null): Promise<void> {
  if (process.platform !== "win32" || !Number.isSafeInteger(pid) || pid <= 0 || !identity || !/^\d+$/u.test(identity)) {
    throw Object.assign(new Error("PROCESS_TREE_IDENTITY_UNVERIFIED"), { code: "PROCESS_TREE_IDENTITY_UNVERIFIED" });
  }
  await powershell(`$ErrorActionPreference='Stop'; $p=[System.Diagnostics.Process]::GetProcessById(${pid}); try { $null=$p.Handle; if ($p.HasExited -or $p.StartTime.ToUniversalTime().Ticks.ToString() -ne '${identity}') { throw 'identity mismatch' }; & ([System.IO.Path]::Combine($env:SystemRoot,'System32','taskkill.exe')) /PID ${pid} /T /F | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'tree termination failed' } } finally { $p.Dispose() }`);
}
