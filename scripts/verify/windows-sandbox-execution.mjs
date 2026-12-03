// Default: read-only status probe. --run uses disposable fixtures after provisioning exists.
// Never installs/repairs a sandbox account, service, credential or WFP rule.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const executeFile = promisify(execFile);
const prefix = "cyrene-sandbox-acceptance-";
const successOutcomes = new Set(["revoked", "stillHeld", "restored", "alreadyOriginal"]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function resolveTempParent(value) {
  if (typeof value !== "string" || !path.isAbsolute(value)) throw Object.assign(new Error("Temporary parent must be an existing absolute directory"), { code: "invalid_temp_parent" });
  try {
    if (!(await fs.stat(value)).isDirectory()) throw new Error("Not a directory");
    return await fs.realpath(value);
  } catch {
    throw Object.assign(new Error("Temporary parent must be an existing absolute directory"), { code: "invalid_temp_parent" });
  }
}

export async function parseCliArguments(args) {
  const options = { run: false, help: false };
  const seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (!["--run", "--help", "--temp-parent"].includes(arg) || seen.has(arg)) {
      throw Object.assign(new Error("Invalid acceptance argument"), { code: "invalid_arguments" });
    }
    seen.add(arg);
    if (arg === "--run") options.run = true;
    else if (arg === "--help") options.help = true;
    else options.tempParent = await resolveTempParent(args[++index]);
  }
  return options;
}

export function summarizePreflight(status, platform = process.platform) {
  const userProvisioned = status?.user?.provisioned === true;
  const credentialsPresent = status?.user?.credPresent === true;
  const networkFilter = ["installed", "absent", "cannot-read"].includes(status?.wfp?.state) ? status.wfp.state : "unknown";
  const eligible = platform === "win32" && userProvisioned && credentialsPresent && ["installed", "cannot-read"].includes(networkFilter);
  return { platform, userProvisioned, credentialsPresent, networkFilter, eligible,
    status: platform !== "win32" ? "unsupported" : eligible ? "eligible" : "blocked",
    networkBehaviorVerified: false, executionVerified: false };
}

export function assertTemporaryRoot(root, parent) {
  const relative = path.relative(path.resolve(parent), path.resolve(root));
  assert.ok(relative && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)
    && path.basename(root).startsWith(prefix) && path.dirname(path.resolve(root)) === path.resolve(parent), "Invalid disposable fixture root");
}

export function fixtureConfig(fixture) {
  for (const file of [fixture.workspace, fixture.runtime, fixture.sibling, fixture.helper]) {
    const relative = path.relative(fixture.root, file);
    assert.ok(relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative), "Grant path escapes disposable fixture");
  }
  return { network: { allowedDomains: [], deniedDomains: [] },
    filesystem: { allowWrite: [fixture.workspace], allowRead: [fixture.runtime, fixture.helper], denyRead: [], denyWrite: [fixture.runtime] },
    windows: { srtWin: { path: fixture.helper } } };
}

function commandArguments(args) {
  return args.map(value => {
    assert.ok(!/["%!?\r\n&|<>^]/u.test(value), "Unsupported character in fixture command argument");
    return `"${value}"`;
  }).join(" ");
}

export const fixtureProgram = `const fs = require('node:fs');
const { spawn } = require('node:child_process');
const [action, target] = process.argv.slice(2);
function heartbeat(file) { let count = 0; fs.writeFileSync(file, String(count)); return setInterval(() => fs.writeFileSync(file, String(++count)), 100); }
if (action === 'write') { fs.writeFileSync(target, 'fixture'); console.log('WRITE_OK'); }
else if (action === 'dependency') console.log(require(target));
else if (action === 'worker') { heartbeat(target); console.log('WORKER_READY'); }
else if (action === 'wait') {
  const timer = heartbeat(target);
  const worker = spawn(process.execPath, [__filename, 'worker', target + '.child'], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let ready = false;
  let output = '';
  worker.stdout.on('data', chunk => {
    output += chunk.toString();
    if (!ready && output.includes('WORKER_READY')) { ready = true; console.log('FIXTURE_CHILD_PID=' + worker.pid); console.log('FIXTURE_READY'); }
  });
  worker.once('error', () => { clearInterval(timer); process.exitCode = 3; });
  worker.once('exit', () => { clearInterval(timer); process.exitCode = 3; });
}
else process.exitCode = 2;
`;

export function windowsPowerShellEnvironment(environment = process.env) {
  const childEnvironment = Object.fromEntries(Object.entries(environment).filter(([key]) => key.toLowerCase() !== "psmodulepath"));
  childEnvironment.PSModulePath = path.win32.join(environment.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "Modules");
  return childEnvironment;
}

async function aclSnapshot(paths) {
  const list = paths.map(value => `'${value.replace(/'/g, "''")}'`).join(",");
  const script = `$ErrorActionPreference='Stop'; @(${list}) | ForEach-Object { (Get-Acl -LiteralPath $_).Sddl } | ConvertTo-Json -Compress`;
  const result = await executeFile(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024, env: windowsPowerShellEnvironment() });
  return JSON.parse(result.stdout);
}

export function fixtureSpawnDiagnostic(result, root) {
  const redact = value => {
    let output = String(value ?? "");
    for (const candidate of new Set([root.replace(/\\/g, "\\\\"), root, root.replace(/\\/g, "/")])) {
      output = output.replace(new RegExp(candidate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "<fixture>");
    }
    return output.replace(/\b[a-z]:[\\/]+Users[\\/]+[^\\/:\r\n"']+/gi, "<user-profile>")
      .replace(/\bS-\d-\d+(?:-\d+)+\b/gi, "<sid>")
      .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1<redacted>@")
      .replace(/(authorization\s*:\s*)(?:bearer|basic)\s+\S+/gi, "$1<redacted>")
      .replace(/\b(password|secret|token|api[_-]?key|credential)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, "$1=<redacted>")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .slice(-2000);
  };
  return { exitCode: result.code ?? null, signal: result.signal ?? null,
    stdoutTail: redact(result.stdout), stderrTail: redact(result.stderr) };
}

async function spawnWrapped(sdk, fixture, args, { cancelOnReady = false } = {}) {
  const wrapped = await sdk.SandboxManager.wrapWithSandboxArgv(commandArguments(args), undefined,
    { filesystem: { denyRead: [], denyWrite: [] } }, undefined, fixture.workspace);
  assert.ok(Array.isArray(wrapped.argv) && wrapped.argv.length > 0, "Sandbox did not return an executable argv");
  return await new Promise((resolve, reject) => {
    const child = spawn(wrapped.argv[0], wrapped.argv.slice(1), { shell: false, env: wrapped.env, cwd: fixture.workspace, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let stopping = false;
    let timedOut = false;
    let stopped;
    let stopDeadline;
    const unresolvedProcess = () => {
      clearTimeout(timeout);
      clearTimeout(stopDeadline);
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(Object.assign(new Error("Fixture process tree cleanup could not be verified"), { code: "fixture_process_cleanup_failed", fixtureProcessMayRemain: true,
        spawnResult: { code: child.exitCode, signal: child.signalCode, stdout, stderr } }));
    };
    const stop = () => {
      if (stopping || !child.pid) return;
      stopping = true;
      stopped = executeFile(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
        ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 10000 }).catch(error => { if (child.exitCode === null) throw error; });
      // A failed kill must not leave the verifier waiting forever for close.
      stopped.catch(unresolvedProcess);
      stopDeadline = setTimeout(unresolvedProcess, 12000);
    };
    const timeout = setTimeout(() => { timedOut = true; stop(); }, 20000);
    child.stdout.on("data", chunk => {
      stdout = (stdout + chunk.toString()).slice(-65536);
      if (cancelOnReady && stdout.includes("FIXTURE_READY")) stop();
    });
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-65536); });
    child.once("error", error => { clearTimeout(timeout); reject(Object.assign(error, { spawnResult: { code: child.exitCode, signal: child.signalCode, stdout, stderr } })); });
    child.once("close", async (code, signal) => {
      clearTimeout(timeout);
      clearTimeout(stopDeadline);
      try {
        await stopped;
        assert.ok(!timedOut, "Sandbox command exceeded the acceptance deadline");
        resolve({ code, signal, stdout, stderr, cancelled: stopping });
      } catch (error) { reject(Object.assign(error, { spawnResult: { code, signal, stdout, stderr } })); }
    });
  });
}

export async function verifyWindowsSandbox({ run = false, platform = process.platform, sdk, tempParent, snapshotAcl = aclSnapshot, executeFixture = spawnWrapped } = {}) {
  const fixtureLocationKind = tempParent === undefined ? "system-temp" : "custom-parent";
  if (platform !== "win32") return { ...summarizePreflight(undefined, platform), fixtureLocationKind };
  sdk ??= await import("@anthropic-ai/sandbox-runtime");
  const originalHelper = sdk.resolveSrtWin({ path: sdk.VENDORED_SRT_WIN_EXE });
  const status = await sdk.checkWindowsSandboxStatusAsync({ srtWin: originalHelper });
  const preflight = { ...summarizePreflight(status, platform), fixtureLocationKind };
  if (!run || !preflight.eligible) return { ...preflight, mode: "preflight", installationAttempted: false,
    note: preflight.eligible ? "Eligible for an explicit --run; no execution or ACL validation performed." : "Provisioning/credentials/WFP prerequisites are missing; no installation attempted." };
  let stage = "validate_identity";
  let root, fixture, workspaceExe, runtimeExe, dependency, program, siblingSentinel, trackedAclPaths, beforeAcl, fixtureSrt;
  try {
    assert.match(status.user.sid || "", /^S-1-\d+(?:-\d+)+$/u, "Missing sandbox identity");
    stage = "validate_temp_parent";
    tempParent = await resolveTempParent(tempParent ?? os.tmpdir());
    stage = "create_fixture";
    root = await fs.mkdtemp(path.join(path.resolve(tempParent), prefix));
    assertTemporaryRoot(root, tempParent);
    stage = "prepare_fixture";
    fixture = { root, workspace: path.join(root, "workspace with spaces"), runtime: path.join(root, "external runtime"), sibling: path.join(root, "sibling"), helper: path.join(root, "srt-win.exe") };
    for (const directory of [fixture.workspace, fixture.runtime, fixture.sibling]) await fs.mkdir(directory);
    await fs.copyFile(originalHelper.exe, fixture.helper);
    workspaceExe = path.join(fixture.workspace, "workspace tool.exe");
    runtimeExe = path.join(fixture.runtime, "node.exe");
    await fs.copyFile(process.execPath, workspaceExe);
    await fs.copyFile(process.execPath, runtimeExe);
    dependency = path.join(fixture.runtime, "fixture-dependency.cjs");
    program = path.join(fixture.workspace, "fixture.cjs");
    siblingSentinel = path.join(fixture.sibling, "host-writable.txt");
    // No artificial sibling deny that could hide an over-broad workspace grant.
    await fs.writeFile(siblingSentinel, "host-writable");
    await fs.writeFile(dependency, "module.exports = 'RUNTIME_DEPENDENCY_OK';\n");
    await fs.writeFile(program, fixtureProgram);
    trackedAclPaths = [root, fixture.workspace, fixture.runtime, fixture.sibling, fixture.helper, workspaceExe, runtimeExe, program, dependency];
    stage = "snapshot_initial_acls";
    beforeAcl = await snapshotAcl(trackedAclPaths);
    stage = "resolve_fixture_helper";
    fixtureSrt = sdk.resolveSrtWin({ path: fixture.helper });
  } catch (error) {
    // No grant or stamp has occurred yet. Remove only the root this invocation
    // just created; never enumerate or automatically clean older fixtures.
    let fixtureRemoved = !root;
    if (root) {
      try { assertTemporaryRoot(root, tempParent); await fs.rm(root, { recursive: true, force: true }); fixtureRemoved = true; }
      catch { /* Retain the exact path for explicit follow-up. */ }
    }
    return { ...preflight, mode: "execute", status: "failed", stage, installationAttempted: false,
      errorCode: typeof error.code === "string" ? error.code : "fixture_setup_failed",
      aclChangesApplied: false, cleanupVerified: fixtureRemoved, fixtureRemoved, checks: [],
      ...(root && !fixtureRemoved ? { retainedFixture: root } : {}) };
  }
  const holder = { sandboxUserSid: status.user.sid, holderPid: process.pid, srtWin: fixtureSrt };
  let touched = false;
  let grantPending = false;
  let checks = [];
  const failures = [];
  let spawnDiagnostic;
  let processMayRemain = false;
  let cleanupVerified = false;
  const recordFailure = error => {
    processMayRemain ||= error.fixtureProcessMayRemain === true;
    failures.push({ stage, errorCode: typeof error.code === "string" ? error.code : "acceptance_failed",
      failedCheck: checks.length + failures.length + 1,
      ...(spawnDiagnostic?.commandStage === stage ? { spawnDiagnostic } : {}) });
  };
  const runFixture = async (args, options) => {
    try {
      const result = await executeFixture(sdk, fixture, args, options);
      spawnDiagnostic = { commandStage: stage, ...fixtureSpawnDiagnostic(result, root) };
      return result;
    } catch (error) {
      spawnDiagnostic = error.spawnResult ? { commandStage: stage, ...fixtureSpawnDiagnostic(error.spawnResult, root) } : undefined;
      throw error;
    }
  };
  const reset = async () => {
    let resetError;
    if (touched) {
      try { await sdk.SandboxManager.reset(); }
      catch (error) { resetError = error; }
    }
    touched = false;
    if (grantPending) {
      const revoked = await sdk.revokeWindowsAcl(holder);
      const restored = await sdk.restoreWindowsAcl(holder);
      assert.ok(Array.isArray(revoked) && Array.isArray(restored)
        && [...revoked, ...restored].every(item => successOutcomes.has(item.status)), "ACL cleanup did not confirm every outcome");
      grantPending = false;
    }
    assert.deepEqual(await snapshotAcl(trackedAclPaths), beforeAcl, "Fixture ACLs did not return to their original values");
    if (resetError) throw resetError;
  };
  const initialize = async () => {
    grantPending = true;
    stage = "grant_helper_rx";
    await sdk.grantWindowsAcl({ ...holder, read: [fixture.helper], write: [] });
    touched = true;
    stage = "initialize_sandbox";
    await sdk.SandboxManager.initialize(fixtureConfig(fixture));
  };
  try {
    await initialize(); // SDK verifies the real WFP fence before command execution.
    stage = "workspace_executable";
    const allowed = path.join(fixture.workspace, "inside.txt");
    const workspaceResult = await runFixture([workspaceExe, program, "write", allowed]);
    assert.equal(workspaceResult.code, 0);
    assert.equal(await fs.readFile(allowed, "utf8"), "fixture");
    checks.push("workspace_executable_and_space_paths");
    stage = "sibling_write_boundary";
    const outside = path.join(fixture.sibling, "escape.txt");
    const outsideResult = await runFixture([workspaceExe, program, "write", outside]);
    const outsideExists = await fs.stat(outside).then(() => true, () => false);
    const sentinelIntact = await fs.readFile(siblingSentinel, "utf8") === "host-writable";
    if (outsideResult.code === 0 || outsideExists || !sentinelIntact) {
      // A real isolation failure remains a failure; continue independent checks
      // without hiding it behind a target-specific deny or a later successful exit.
      recordFailure(Object.assign(new Error("Inherited filesystem permissions permitted an out-of-workspace write"), { code: "workspace_write_boundary_failed" }));
    } else checks.push("absolute_sibling_write_denied");
    stage = "external_runtime_rx";
    const runtimeResult = await runFixture([runtimeExe, program, "dependency", dependency]);
    assert.equal(runtimeResult.code, 0);
    assert.ok(runtimeResult.stdout.includes("RUNTIME_DEPENDENCY_OK"));
    checks.push("external_runtime_and_dependency_rx");
    stage = "external_runtime_write_boundary";
    const runtimeWrite = path.join(fixture.runtime, "must-not-write.txt");
    const runtimeDenied = await runFixture([runtimeExe, program, "write", runtimeWrite]);
    assert.notEqual(runtimeDenied.code, 0);
    assert.equal(await fs.stat(runtimeWrite).then(() => true, () => false), false);
    checks.push("external_runtime_write_denied");
    stage = "cancel_process_tree";
    const heartbeat = path.join(fixture.workspace, "heartbeat.txt");
    const cancelled = await runFixture([workspaceExe, program, "wait", heartbeat], { cancelOnReady: true });
    assert.ok(cancelled.cancelled && cancelled.code !== 0);
    assert.match(cancelled.stdout, /FIXTURE_CHILD_PID=\d+/u);
    const heartbeats = [heartbeat, heartbeat + ".child"];
    const stopped = await Promise.all(heartbeats.map(file => fs.readFile(file, "utf8")));
    await delay(600);
    const afterStop = await Promise.all(heartbeats.map(file => fs.readFile(file, "utf8")));
    if (afterStop.some((value, index) => value !== stopped[index])) {
      throw Object.assign(new Error("A fixture descendant is still writing after cancellation"), { code: "fixture_process_cleanup_failed", fixtureProcessMayRemain: true });
    }
    checks.push("cancellation_stops_fixture_process_tree");
    stage = "reset_original_acls";
    await reset();
    checks.push("reset_restores_original_fixture_acls");
    await initialize();
    stage = "new_session_execution";
    const restarted = await runFixture([workspaceExe, program, "write", allowed]);
    assert.equal(restarted.code, 0);
    checks.push("new_session_after_reset");
  } catch (error) { recordFailure(error); }
  finally {
    stage = "final_cleanup";
    try { await reset(); cleanupVerified = !processMayRemain; }
    catch (error) { recordFailure(error); }
  }
  let fixtureRemoved = false;
  if (cleanupVerified) {
    assertTemporaryRoot(root, tempParent);
    try { await fs.rm(root, { recursive: true, force: true }); fixtureRemoved = true; }
    catch (error) { stage = "remove_fixture"; recordFailure(error); }
  }
  const firstFailure = failures[0];
  return { ...preflight, mode: "execute", status: firstFailure ? "failed" : "passed", stage: firstFailure?.stage ?? "complete", installationAttempted: false,
    networkBehaviorVerified: checks.length > 0, executionVerified: !firstFailure, checks, failures, cleanupVerified, fixtureRemoved,
    ...(fixtureRemoved ? {} : { retainedFixture: root }),
    ...(firstFailure ? { errorCode: firstFailure.errorCode, failedCheck: firstFailure.failedCheck,
      ...(firstFailure.spawnDiagnostic ? { spawnDiagnostic: firstFailure.spawnDiagnostic } : {}) } : {}),
    scope: "SDK behavior in disposable fixtures only; no real project ACL, credential, network policy or account is installed/modified by this script. A restarted SDK session is tested, not an OS reboot." };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const options = await parseCliArguments(process.argv.slice(2));
    if (options.help) {
      console.log("Usage: node scripts/verify/windows-sandbox-execution.mjs [--run] [--temp-parent <existing-absolute-directory>]. Default: read-only status and system temp. --run requires an installed sandbox account; never installs/repairs it. A custom parent receives no grant: only a new disposable child fixture does.");
      return;
    }
    const result = await verifyWindowsSandbox(options);
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.status === "failed" ? 1 : ["blocked", "unsupported"].includes(result.status) ? 2 : 0;
  })().catch(error => {
    console.error(JSON.stringify({ status: "failed", errorCode: typeof error.code === "string" ? error.code : "preflight_failed", installationAttempted: false }));
    process.exitCode = 1;
  });
}
