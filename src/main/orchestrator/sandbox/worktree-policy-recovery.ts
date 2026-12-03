import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";

const markerName = "owner.json";
interface Owner { version: 1; kind: "cyrene-worktree-policy"; ownerPid: number; policySha256: string; helperName: string }
export interface PolicyRecoveryOptions {
  ownerAlive?: (pid: number) => boolean;
  policyInUse?: (policyPath: string, helperName: string) => Promise<boolean>;
}
export interface PolicyRecoveryResult { removed: number; retained: number; failed: number }
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function regular(file: string): boolean { const st = fs.lstatSync(file); return st.isFile() && !st.isSymbolicLink() && st.nlink === 1; }
function ownDirectory(directory: string): boolean {
  const st = fs.lstatSync(directory);
  return st.isDirectory() && !st.isSymbolicLink() && path.resolve(fs.realpathSync.native(directory)).toLowerCase() === path.resolve(directory).toLowerCase();
}
function ownerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
async function policyInUse(policyPath: string, helperName: string): Promise<boolean> {
  // A dead Electron owner does not establish that its CLI also exited. Query only
  // that helper name, return a boolean, and retain files if inspection is uncertain.
  if (process.platform !== "win32") return true;
  const system = process.env.SystemRoot || "C:\\Windows";
  const encodedPath = Buffer.from(policyPath, "utf8").toString("base64");
  const encodedName = Buffer.from(helperName, "utf8").toString("base64");
  const script = `$ErrorActionPreference='Stop'; $p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedPath}')); $n=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedName}')); $items=@(Get-CimInstance Win32_Process -Filter ("Name='"+$n.Replace("'","''")+"'")); if (@($items | Where-Object { !$_.CommandLine -or $_.CommandLine.IndexOf($p,[StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count) { 'busy' } else { 'unused' }`;
  return new Promise(resolve => execFile(path.join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { windowsHide: true, timeout: 10_000, maxBuffer: 4096, encoding: "utf8",
      env: { ...process.env, PSModulePath: path.join(system, "System32", "WindowsPowerShell", "v1.0", "Modules") } },
    (error, stdout) => resolve(Boolean(error) || stdout.trim() !== "unused")));
}

export function writePolicyOwner(directory: string, policy: string, helper: string): void {
  const owner: Owner = { version: 1, kind: "cyrene-worktree-policy", ownerPid: process.pid,
    policySha256: hash(policy), helperName: path.basename(helper) };
  fs.writeFileSync(path.join(directory, markerName), JSON.stringify(owner), { flag: "wx", mode: 0o600 });
}

/** Exact owned files only: unexpected content is retained for inspection. */
export function removeOwnedPolicy(directory: string): void {
  if (!fs.existsSync(directory)) return;
  if (!ownDirectory(directory)) throw new Error("POLICY_DIRECTORY_CHANGED");
  const names = fs.readdirSync(directory);
  if (names.some(name => name !== "policy.json" && name !== markerName)) throw new Error("POLICY_DIRECTORY_NOT_EMPTY");
  for (const name of names) if (!regular(path.join(directory, name))) throw new Error("POLICY_FILE_CHANGED");
  for (const name of ["policy.json", markerName]) {
    const file = path.join(directory, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(directory);
}

/** No recursive delete; old unmarked directories are deliberately not guessed. */
export async function recoverWorktreePolicyDirectory(parent: string, options: PolicyRecoveryOptions = {}): Promise<PolicyRecoveryResult> {
  const result: PolicyRecoveryResult = { removed: 0, retained: 0, failed: 0 };
  if (!fs.existsSync(parent)) return result;
  if (!ownDirectory(parent)) return { ...result, failed: 1 };
  const names = fs.readdirSync(parent).filter(name => /^run-[A-Za-z0-9]{6}$/u.test(name));
  for (const name of names) {
    const directory = path.join(parent, name), policyPath = path.join(directory, "policy.json");
    try {
      if (!ownDirectory(directory) || !regular(path.join(directory, markerName))) { result.retained++; continue; }
      const owner = JSON.parse(fs.readFileSync(path.join(directory, markerName), "utf8")) as Owner;
      if (owner.version !== 1 || owner.kind !== "cyrene-worktree-policy" || !Number.isSafeInteger(owner.ownerPid) || owner.ownerPid <= 0
        || !/^[a-f0-9]{64}$/u.test(owner.policySha256) || typeof owner.helperName !== "string" || !/^[A-Za-z0-9_.-]+\.exe$/iu.test(owner.helperName)) { result.retained++; continue; }
      if ((options.ownerAlive ?? ownerAlive)(owner.ownerPid)) { result.retained++; continue; }
      if (fs.existsSync(policyPath) && (!regular(policyPath) || hash(fs.readFileSync(policyPath, "utf8")) !== owner.policySha256)) { result.retained++; continue; }
      if (await (options.policyInUse ?? policyInUse)(policyPath, owner.helperName)) { result.retained++; continue; }
      removeOwnedPolicy(directory); result.removed++;
    } catch { result.failed++; }
  }
  return result;
}
