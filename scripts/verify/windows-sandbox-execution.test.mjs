import assert from "node:assert/strict";
import test from "node:test";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { assertTemporaryRoot, fixtureConfig, fixtureProgram, fixtureSpawnDiagnostic, parseCliArguments, summarizePreflight, verifyWindowsSandbox, windowsPowerShellEnvironment } from "./windows-sandbox-execution.mjs";

const provisioned = { user: { provisioned: true, credPresent: true, sid: "S-1-5-21-123" }, wfp: { state: "installed" } };

test("CLI custom temp parent must exist and be absolute without changing default selection", async () => {
  assert.deepEqual(await parseCliArguments([]), { run: false, help: false });
  const options = await parseCliArguments(["--temp-parent", os.tmpdir(), "--run"]);
  assert.equal(options.tempParent, await fs.realpath(os.tmpdir()));
  assert.equal(options.run, true);
  for (const args of [["--temp-parent"], ["--temp-parent", "relative"], ["--temp-parent", process.execPath],
    ["--temp-parent", path.join(os.tmpdir(), "nonexistent-cyrene-acceptance-parent-82fa05")]]) {
    await assert.rejects(parseCliArguments(args), { code: "invalid_temp_parent" });
  }
  await assert.rejects(parseCliArguments(["--run", "--run"]), { code: "invalid_arguments" });
  await assert.rejects(parseCliArguments(["--unknown"]), { code: "invalid_arguments" });
});

test("location kind reports system temp versus explicit parent without reporting its path", async () => {
  const standard = await verifyWindowsSandbox({ platform: "win32", sdk: readOnlySdk(provisioned) });
  const custom = await verifyWindowsSandbox({ platform: "win32", sdk: readOnlySdk(provisioned), tempParent: os.tmpdir() });
  assert.equal(standard.fixtureLocationKind, "system-temp");
  assert.equal(custom.fixtureLocationKind, "custom-parent");
  assert.equal(JSON.stringify(custom).includes(os.tmpdir()), false);
});

test("failure diagnostics retain exit status and bounded useful output while masking fixture identity and credentials", () => {
  const root = "C:\\Temp\\cyrene-sandbox-acceptance-[example]";
  const result = fixtureSpawnDiagnostic({ code: 5, signal: null,
    stdout: "x".repeat(3000) + "STDOUT_END",
    stderr: `denied ${root}\\workspace\\fixture.cjs S-1-5-21-123; ${root.replace(/\\/g, "/")}/runtime; password=hidden token='hidden' Authorization: Bearer hidden https://user:hidden@localhost:60080 ERROR_END` }, root);
  assert.equal(result.exitCode, 5);
  assert.equal(result.signal, null);
  assert.equal(result.stdoutTail.length, 2000);
  assert.ok(result.stdoutTail.endsWith("STDOUT_END"));
  assert.ok(result.stderrTail.endsWith("ERROR_END"));
  assert.ok(result.stderrTail.includes("<fixture>\\workspace\\fixture.cjs"));
  assert.ok(result.stderrTail.includes("<fixture>/runtime"));
  assert.ok(result.stderrTail.includes("<sid>"));
  assert.doesNotMatch(result.stderrTail, /hidden|S-1-5|cyrene-sandbox-acceptance/);
});

test("signal termination and missing command output produce a usable diagnostic", () => {
  assert.deepEqual(fixtureSpawnDiagnostic({ code: null, signal: "SIGTERM" }, "C:\\Temp\\fixture"),
    { exitCode: null, signal: "SIGTERM", stdoutTail: "", stderrTail: "" });
});

test("Node profile-ancestor errors and escaped fixture paths do not expose the user profile", () => {
  const root = "C:\\Users\\Example User\\AppData\\Local\\Temp\\fixture";
  const stderr = `lstat 'C:\\Users\\Example User\\AppData'; path: '${root.replace(/\\/g, "\\\\")}\\\\file.cjs'`;
  const result = fixtureSpawnDiagnostic({ code: 1, stderr }, root);
  assert.ok(result.stderrTail.includes("<user-profile>\\AppData"));
  assert.ok(result.stderrTail.includes("<fixture>"));
  assert.doesNotMatch(result.stderrTail, /Example User|C:.*Users/);
});

test("Windows PowerShell 5 receives only its own modules without changing the parent environment", () => {
  const parent = Object.freeze({ SystemRoot: "D:\\Windows", PSModulePath: "C:\\PowerShell7\\Modules", PSMODULEPATH: "C:\\OtherModules", PATH: "unchanged" });
  const child = windowsPowerShellEnvironment(parent);
  assert.equal(child.PSModulePath, "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules");
  assert.equal(Object.keys(child).filter(key => key.toLowerCase() === "psmodulepath").length, 1);
  assert.equal(child.PATH, parent.PATH);
  assert.equal(parent.PSModulePath, "C:\\PowerShell7\\Modules");
});

test("initial ACL snapshot failure reports its stage and removes only this ungranted fixture", async () => {
  const parent = os.tmpdir();
  const isolated = await fs.mkdtemp(path.join(parent, "cyrene-sandbox-acceptance-offline-"));
  const oldFixture = path.join(isolated, "cyrene-sandbox-acceptance-older");
  await fs.mkdir(oldFixture);
  await fs.writeFile(path.join(oldFixture, "keep.txt"), "keep");
  const sdk = readOnlySdk(provisioned);
  sdk.VENDORED_SRT_WIN_EXE = process.execPath;
  try {
    const result = await verifyWindowsSandbox({ run: true, platform: "win32", sdk, tempParent: isolated,
      snapshotAcl: async () => { throw Object.assign(new Error("Synthetic PowerShell module failure"), { code: "MOCK_MODULE_FAILURE" }); } });
    assert.equal(result.status, "failed");
    assert.equal(result.stage, "snapshot_initial_acls");
    assert.equal(result.errorCode, "MOCK_MODULE_FAILURE");
    assert.equal(result.aclChangesApplied, false);
    assert.equal(result.fixtureRemoved, true);
    assert.equal(result.retainedFixture, undefined);
    assert.deepEqual(await fs.readdir(isolated), [path.basename(oldFixture)]);
    assert.equal(await fs.readFile(path.join(oldFixture, "keep.txt"), "utf8"), "keep");
    assert.deepEqual(sdk.calls, ["resolve", "status"]);
  } finally {
    assertTemporaryRoot(isolated, parent);
    await fs.rm(isolated, { recursive: true, force: true });
  }
});
function readOnlySdk(status) {
  const calls = [];
  const forbidden = () => { throw new Error("Read-only probe attempted a mutation"); };
  return { calls, VENDORED_SRT_WIN_EXE: "fixture-helper.exe",
    resolveSrtWin: value => { calls.push("resolve"); return { exe: value.path, prependArgs: [] }; },
    checkWindowsSandboxStatusAsync: async () => { calls.push("status"); return status; },
    SandboxManager: { initialize: forbidden, reset: forbidden, wrapWithSandboxArgv: forbidden },
    grantWindowsAcl: forbidden, revokeWindowsAcl: forbidden, restoreWindowsAcl: forbidden,
    installWindowsSandbox: forbidden, installWindowsSandboxAsync: forbidden };
}

function simulatedExecutionSdk() {
  const sdk = readOnlySdk(provisioned);
  sdk.VENDORED_SRT_WIN_EXE = process.execPath;
  sdk.SandboxManager.initialize = async () => { sdk.calls.push("initialize"); };
  sdk.SandboxManager.reset = async () => { sdk.calls.push("reset"); };
  sdk.grantWindowsAcl = () => { sdk.calls.push("grant"); };
  sdk.revokeWindowsAcl = () => [];
  sdk.restoreWindowsAcl = () => [];
  return sdk;
}

test("a simulated inherited sibling write stays failed while independent checks and session cleanup still run", async () => {
  const sdk = simulatedExecutionSdk();
  const calls = [];
  const result = await verifyWindowsSandbox({ run: true, platform: "win32", sdk, tempParent: os.tmpdir(), snapshotAcl: async () => [],
    executeFixture: async (_sdk, fixture, args, options) => {
      const [, , action, target] = args;
      calls.push({ action, runtime: args[0].startsWith(fixture.runtime) });
      if (action === "write") {
        if (path.dirname(target) === fixture.runtime) return { code: 1, stderr: "write denied", stdout: "" };
        await fs.writeFile(target, "fixture");
        return { code: 0, stdout: "WRITE_OK", stderr: "" };
      }
      if (action === "dependency") return { code: 0, stdout: "RUNTIME_DEPENDENCY_OK", stderr: "" };
      assert.equal(options.cancelOnReady, true);
      await Promise.all([target, target + ".child"].map(file => fs.writeFile(file, "1")));
      return { code: 1, cancelled: true, stdout: "FIXTURE_CHILD_PID=123\nFIXTURE_READY", stderr: "" };
    } });
  assert.equal(result.status, "failed");
  assert.equal(result.stage, "sibling_write_boundary");
  assert.equal(result.errorCode, "workspace_write_boundary_failed");
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].spawnDiagnostic.exitCode, 0);
  assert.equal(result.spawnDiagnostic.commandStage, "sibling_write_boundary");
  assert.equal(result.spawnDiagnostic.stdoutTail, "WRITE_OK");
  assert.equal(result.checks.includes("absolute_sibling_write_denied"), false);
  for (const check of ["external_runtime_and_dependency_rx", "external_runtime_write_denied", "cancellation_stops_fixture_process_tree", "reset_restores_original_fixture_acls", "new_session_after_reset"]) {
    assert.ok(result.checks.includes(check), check);
  }
  assert.equal(calls.length, 6);
  assert.equal(sdk.calls.filter(value => value === "initialize").length, 2);
  assert.equal(result.cleanupVerified, true);
  assert.equal(result.fixtureRemoved, true);
});

test("a simulated workspace executable failure still stops later checks and cleans its fixture", async () => {
  const sdk = simulatedExecutionSdk();
  let commands = 0;
  const result = await verifyWindowsSandbox({ run: true, platform: "win32", sdk, tempParent: os.tmpdir(), snapshotAcl: async () => [],
    executeFixture: async () => { commands++; return { code: 1, stdout: "", stderr: "load failed" }; } });
  assert.equal(result.status, "failed");
  assert.equal(result.stage, "workspace_executable");
  assert.equal(commands, 1);
  assert.deepEqual(result.checks, []);
  assert.equal(result.spawnDiagnostic.stderrTail, "load failed");
  assert.equal(result.cleanupVerified, true);
  assert.equal(result.fixtureRemoved, true);
});

test("default preflight never creates fixtures or mutates a fully provisioned machine", async () => {
  const sdk = readOnlySdk(provisioned);
  const result = await verifyWindowsSandbox({ platform: "win32", sdk, tempParent: "missing-parent/never-created" });
  assert.equal(result.status, "eligible");
  assert.equal(result.executionVerified, false);
  assert.equal(result.networkBehaviorVerified, false);
  assert.equal(result.installationAttempted, false);
  assert.deepEqual(sdk.calls, ["resolve", "status"]);
});

for (const [name, status] of [
  ["missing account", { ...provisioned, user: { provisioned: false, credPresent: true } }],
  ["missing credential", { ...provisioned, user: { provisioned: true, credPresent: false } }],
  ["missing WFP", { ...provisioned, wfp: { state: "absent" } }],
  ["unknown WFP result", { ...provisioned, wfp: { state: "unexpected" } }],
]) test(`explicit run fails closed for ${name} without installation or fixture creation`, async () => {
  const sdk = readOnlySdk(status);
  const result = await verifyWindowsSandbox({ run: true, platform: "win32", sdk, tempParent: "missing-parent/never-created" });
  assert.equal(result.status, "blocked");
  assert.equal(result.mode, "preflight");
  assert.equal(result.installationAttempted, false);
  assert.deepEqual(sdk.calls, ["resolve", "status"]);
});

test("non-admin unreadable WFP is eligible only for the later behavioral gate", () => {
  const result = summarizePreflight({ ...provisioned, wfp: { state: "cannot-read" } }, "win32");
  assert.equal(result.eligible, true);
  assert.equal(result.networkBehaviorVerified, false);
});

test("unsupported hosts never resolve or execute the Windows helper", async () => {
  const sdk = readOnlySdk(provisioned);
  assert.equal((await verifyWindowsSandbox({ run: true, platform: "linux", sdk })).status, "unsupported");
  assert.deepEqual(sdk.calls, []);
});

test("temporary cleanup root must be the named direct child of its parent", () => {
  const parent = os.tmpdir();
  assert.doesNotThrow(() => assertTemporaryRoot(path.join(parent, "cyrene-sandbox-acceptance-example"), parent));
  for (const candidate of [parent, path.dirname(parent), path.join(parent, "unrelated"), path.join(parent, "nested", "cyrene-sandbox-acceptance-example")]) {
    assert.throws(() => assertTemporaryRoot(candidate, parent));
  }
});

test("grants stay within the fixture, external runtime is denied writes, and no CA/install config is enabled", () => {
  const root = path.join(os.tmpdir(), "cyrene-sandbox-acceptance-example");
  const fixture = { root, workspace: path.join(root, "workspace"), runtime: path.join(root, "runtime"), sibling: path.join(root, "sibling"), helper: path.join(root, "srt-win.exe") };
  const config = fixtureConfig(fixture);
  assert.deepEqual(config.filesystem.allowWrite, [fixture.workspace]);
  assert.ok(config.filesystem.allowRead.includes(fixture.runtime));
  assert.ok(config.filesystem.denyWrite.includes(fixture.runtime));
  assert.deepEqual(config.filesystem.denyWrite, [fixture.runtime]);
  assert.equal(Object.values(config.filesystem).flat().includes(fixture.sibling), false,
    "The sibling boundary must be enforced by workspace grants, not a target-specific deny");
  assert.equal(config.network.tlsTerminate, undefined);
  assert.deepEqual(config.network.allowedDomains, []);
  assert.throws(() => fixtureConfig({ ...fixture, runtime: path.dirname(root) }));
  assert.throws(() => fixtureConfig({ ...fixture, helper: root }));
});

test("cancellation fixture actually starts a second process with an independent heartbeat", { timeout: 10000 }, async () => {
  const parent = os.tmpdir();
  const root = await fs.mkdtemp(path.join(parent, "cyrene-sandbox-acceptance-offline-"));
  const program = path.join(root, "fixture.cjs");
  const heartbeat = path.join(root, "parent.txt");
  await fs.writeFile(program, fixtureProgram);
  const child = spawn(process.execPath, [program, "wait", heartbeat], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let workerPid;
  try {
    await new Promise((resolve, reject) => {
      let stdout = "";
      const timeout = setTimeout(() => reject(new Error("Fixture worker did not become ready")), 4000);
      child.once("error", error => { clearTimeout(timeout); reject(error); });
      child.stdout.on("data", chunk => {
        stdout += chunk.toString();
        const match = stdout.match(/FIXTURE_CHILD_PID=(\d+)/u);
        if (match) workerPid = Number(match[1]);
        if (workerPid && stdout.includes("FIXTURE_READY")) { clearTimeout(timeout); resolve(); }
      });
    });
    assert.ok(workerPid && workerPid !== child.pid && workerPid !== process.pid);
    const before = await Promise.all([heartbeat, heartbeat + ".child"].map(file => fs.readFile(file, "utf8")));
    await new Promise(resolve => setTimeout(resolve, 350));
    const after = await Promise.all([heartbeat, heartbeat + ".child"].map(file => fs.readFile(file, "utf8")));
    assert.ok(after.every((value, index) => Number(value) > Number(before[index])));
  } finally {
    // Only these two disposable, freshly spawned Node PIDs are terminated. This
    // verifies fixture behavior, not Windows sandbox/taskkill/ACL behavior.
    if (workerPid) { try { process.kill(workerPid); } catch (error) { if (error.code !== "ESRCH") throw error; } }
    child.kill();
    await closed;
    assertTemporaryRoot(root, parent);
    await fs.rm(root, { recursive: true, force: true });
  }
});
