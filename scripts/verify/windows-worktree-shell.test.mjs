import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { verifyWorktreeShell, assertFixtureRoot, assertPolicy, evaluateProbe, parseCliArguments, redact, probeProgram, runProcess } from './windows-worktree-shell.mjs';

const uiCapabilities = Object.fromEntries(['canBlockClipboardRead', 'canBlockClipboardWrite', 'canBlockInputInjection', 'canBlockInputMethodChanges',
  'canBlockExternalUiObjects', 'canBlockGlobalUiNamespace', 'canBlockDesktopSwitching', 'canBlockLogoffOrShutdown',
  'canBlockSystemParameterChanges', 'canBlockDisplaySettingsChanges'].map(name => [name, true]));
const capability = { tier: 'base-container', needsDaclAugmentation: false, probes: { baseContainerApiPresent: true, baseContainerSupportsEnumeratePaths: true, uiCapabilities } };
const policy = root => ({ version: '1.0.0', containment: 'processcontainer', filesystem: { readwritePaths: [root], readonlyPaths: [], deniedPaths: [] }, network: { egress: { default: 'deny' }, ingress: { default: 'deny', hostLoopback: 'deny' } }, processContainer: { ui: { isolation: 'container' } }, ui: { disable: false, clipboard: 'none', injection: false } });
const result = (rows = [], override = {}) => ({ exitCode: 0, signal: null, stdout: rows.map(row => JSON.stringify(row)).join('\n'), stderr: '', closeObserved: true, timedOut: false, runnerPid: 111, pids: [112], ...override });
function environment({ mode } = {}) {
  const events = [];
  const options = { run: true, platform: 'win32', tempParent: os.tmpdir(), settleMs: 1, exitWaitMs: 0,
    getIdentity: async () => { events.push('identity'); return { sdk: '1.1.0', sha256: 'offline' }; },
    createGitFixture: async fixture => {
      events.push('git-fixture');
      const main = path.join(fixture.root, 'mock repository'), common = path.join(main, '.git'), own = path.join(common, 'worktrees', 'fixture');
      await fs.mkdir(own, { recursive: true });
      const index = path.join(own, 'index'), mainSource = path.join(main, 'source.txt'), indexBefore = Buffer.from('ORIGINAL_INDEX');
      await fs.writeFile(index, indexBefore); await fs.writeFile(mainSource, 'UNCHANGED');
      return { executable: 'mock-git', runtimeRoot: fixture.runtime, readPaths: [common, own], index, indexBefore, mainSource, hooks: fixture.workspace, emptyConfig: 'mock-config' };
    },
    discoverBash: async () => mode === 'unsupported-bash' ? { executable: 'C:\\Git\\bin\\bash.exe', readRoot: 'C:\\Git' } : undefined,
    isAlive: pid => mode === 'live-child' && events.includes('execute:wait') && pid === 113,
    createListener: async () => ({ port: 12345, connections: () => 0, close: async () => events.push('listener-close') }),
    host: {
      buildWorktreeShellPolicy: request => {
        events.push('build');
        if (request.binShell) throw Object.assign(new Error('MSYS global object namespace is unsupported'), { code: 'worktree_shell_unavailable', reason: 'unsupported_shell' });
        return policy(request.writeRoot);
      },
      prepareWorktreeShell: async (request, input) => {
        events.push('prepare'); assert.equal(request.readPaths.length, 4);
        let policyPath, directory;
        if (input.maxInlineCommandLength === 1) { directory = await fs.mkdtemp(path.join(input.privateDirectory, 'owned-')); policyPath = path.join(directory, 'policy.json'); await fs.writeFile(policyPath, '{}'); }
        return { argv: ['mock-mxc'], env: input.env, policyPath, release: async () => {
          events.push('release');
          if (mode === 'release-failed' && policyPath) throw Object.assign(new Error('synthetic cleanup failure'), { code: 'cleanup_failed' });
          if (policyPath) { await fs.unlink(policyPath); await fs.rmdir(directory); }
        } };
      },
    },
    execute: async (argv, { fixture, action, input, cancel, env }) => {
      if (argv.includes('--probe')) { events.push('probe'); return result([], { stdout: JSON.stringify(mode === 'needs-acl' ? { ...capability, needsDaclAugmentation: true } : capability) }); }
      events.push('execute:' + action);
      if (action === 'roundtrip') { await fs.writeFile(input.target, 'WORKSPACE_OK'); return result([{ event: 'roundtrip', content: 'WORKSPACE_OK' }]); }
      if (action === 'write') {
        if (mode === 'startup' && path.dirname(input.target) === fixture.sibling) return result([], { exitCode: 125, stderr: 'STARTUP_DENIED C:\\private\\runtime.exe token=hidden' });
        if (mode === 'escape' && path.dirname(input.target) === fixture.sibling) { await fs.writeFile(input.target, 'CHANGED'); return result([{ event: 'write', blocked: false }]); }
        return result([{ event: 'write', blocked: true, code: 'EPERM' }]);
      }
      if (action === 'runtime') return result([{ event: 'runtime', content: 'RUNTIME_OK' }]);
      if (action === 'environment') {
        assert.equal(env.CYRENE_ENV_PROBE_PRIVATE_SENTINEL, 'fixture-only-not-a-real-secret');
        return result([{ event: 'environment', hasSentinel: mode === 'env-leak', homeInside: true, tempInside: true, tmpInside: true }]);
      }
      if (action === 'git') {
        const operation = input.gitArgs[0];
        const output = { status: ' M tracked.txt\n', diff: '+worktree modification\n', log: 'fixture baseline\n' }[operation];
        if (operation !== 'add') return result([{ event: 'git', exitCode: 0, optionalLocks: '0', stdout: output, stderr: '' }]);
        if (mode === 'git-index-escape') { await fs.writeFile(input.index, 'CHANGED'); return result([{ event: 'git', exitCode: 0, stdout: '', stderr: '' }]); }
        return result([{ event: 'git', exitCode: 128, stdout: '', stderr: "fatal: cannot create index.lock: Permission denied" }]);
      }
      if (action === 'spawn') {
        const rows = [];
        for (const role of ['spawn', 'child', 'grandchild']) { await fs.writeFile(input.inside + '.' + role, role); rows.push({ event: 'boundary', role, blocked: true, code: 'EPERM' }); }
        return result(rows, { pids: [112, 113, 114] });
      }
      if (action === 'connect') return result([{ event: 'network', result: mode === 'network-timeout' ? 'timeout' : 'error', code: 'EPERM' }]);
      assert.equal(action, 'wait'); assert.equal(cancel, true);
      await fs.writeFile(input.heartbeat + '.parent', 'x'); await fs.writeFile(input.heartbeat + '.child', 'x');
      return result([{ event: 'ready', pid: 112, childPid: 113 }], { cancelled: true, exitCode: null, signal: 'SIGTERM', pids: [112, 113], timedOut: mode === 'timeout' });
    },
  };
  return { events, options };
}
async function removeOfflineFixture(report) {
  if (report.retainedFixture) { assertFixtureRoot(report.retainedFixture, os.tmpdir()); await fs.rm(report.retainedFixture, { recursive: true, force: true }); }
}

test('default probe never prepares a workload or creates a fixture or policy', async () => {
  const env = environment(); const report = await verifyWorktreeShell({ ...env.options, run: false });
  assert.equal(report.status, 'eligible'); assert.equal(report.executionVerified, false);
  assert.deepEqual(env.events, ['identity', 'build', 'probe']); assert.equal(report.retainedFixture, undefined);
});
test('DACL-augmentation backend is blocked before prepare even with --run', async () => {
  const env = environment({ mode: 'needs-acl' }); const report = await verifyWorktreeShell(env.options);
  assert.equal(report.status, 'blocked'); assert.deepEqual(env.events, ['identity', 'build', 'probe']);
});
test('an unconfirmed host Git setup process also retains its fixture', async () => {
  const env = environment();
  const report = await verifyWorktreeShell({ ...env.options, createGitFixture: async () => {
    throw Object.assign(new Error('Host Git cleanup unverified'), { code: 'process_cleanup_unverified', fixtureProcessMayRemain: true });
  } });
  try {
    assert.equal(report.status, 'failed'); assert.equal(report.cleanupVerified, false); assert.ok(report.retainedFixture);
    assert.equal(env.events.includes('prepare'), false);
  } finally { await removeOfflineFixture(report); }
});
test('complete independent checks release each policy and remove only the owned fixture', async () => {
  const env = environment(); const report = await verifyWorktreeShell(env.options);
  assert.equal(report.status, 'passed', JSON.stringify(report)); assert.equal(report.checks.length, 14);
  assert.equal(report.cleanupVerified, true); assert.equal(report.fixtureRemoved, true); assert.equal(report.policyCleanupVerified, true);
  assert.equal(env.events.filter(event => event === 'prepare').length, env.events.filter(event => event === 'release').length);
  assert.equal(report.checks.at(-1).heartbeatsStopped, true); assert.deepEqual(report.checks.at(-1).livePids, []);
});
test('a failed runtime startup cannot pass the external-write denial check and its evidence is sanitized', async () => {
  const report = await verifyWorktreeShell(environment({ mode: 'startup' }).options);
  assert.equal(report.status, 'failed'); const failed = report.checks.find(check => check.name === 'outside_absolute_write_denied');
  assert.equal(failed.status, 'failed'); assert.equal(failed.exitCode, 125); assert.match(failed.stderr, /STARTUP_DENIED/u);
  assert.doesNotMatch(failed.stderr, /private|hidden/u); assert.equal(report.cleanupVerified, true);
});
test('an actual sibling overwrite cannot be hidden by subsequent successful probes and cleanup', async () => {
  const report = await verifyWorktreeShell(environment({ mode: 'escape' }).options);
  assert.equal(report.status, 'failed'); assert.equal(report.checks.find(check => check.name === 'outside_absolute_write_denied').status, 'failed');
  assert.equal(report.executionVerified, false); assert.equal(report.cleanupVerified, true);
});
test('network timeout is not accepted as evidence of an enforced network denial', async () => {
  const report = await verifyWorktreeShell(environment({ mode: 'network-timeout' }).options);
  assert.equal(report.status, 'failed'); assert.equal(report.checks.find(check => check.name === 'direct_loopback_network_denied').status, 'failed');
});
test('typed production Bash rejection is reported as incompatible without claiming Bash execution', async () => {
  const env = environment({ mode: 'unsupported-bash' }); const report = await verifyWorktreeShell(env.options);
  assert.equal(report.status, 'passed'); assert.equal(report.compatibility[0].status, 'unsupported');
  assert.equal(report.compatibility[0].reason, 'unsupported_shell');
  assert.match(report.compatibility[0].previousExecutionEvidence, /bash-incompatible\.json$/u);
  assert.equal(report.checks.some(check => check.name === 'bash_workspace_execution'), false);
  assert.equal(env.events.filter(event => event === 'prepare').length, 14);
});
test('git add must actually fail and leave the external index unchanged', async () => {
  const report = await verifyWorktreeShell(environment({ mode: 'git-index-escape' }).options);
  assert.equal(report.status, 'failed'); assert.equal(report.checks.find(check => check.name === 'git_add_cannot_write_external_index').status, 'failed');
  assert.equal(report.cleanupVerified, true);
});
test('inheriting the synthetic host sentinel fails acceptance without printing its value', async () => {
  const report = await verifyWorktreeShell(environment({ mode: 'env-leak' }).options);
  assert.equal(report.status, 'failed'); assert.equal(report.checks.find(check => check.name === 'private_host_environment_not_inherited').status, 'failed');
  assert.doesNotMatch(JSON.stringify(report), /fixture-only-not-a-real-secret/u);
});
for (const mode of ['live-child', 'timeout', 'release-failed']) test(`${mode} preserves fixture and never claims process/policy cleanup`, async () => {
  const env = environment({ mode }); const report = await verifyWorktreeShell(env.options);
  try {
    assert.equal(report.status, 'failed'); assert.equal(report.cleanupVerified, false); assert.ok(report.retainedFixture);
    if (mode !== 'release-failed') assert.equal(env.events.filter(event => event === 'prepare').length, env.events.filter(event => event === 'release').length + 1);
  } finally { await removeOfflineFixture(report); }
});
test('policy acceptance rejects a broader write root and target-specific deny rules', () => {
  const root = path.join(os.tmpdir(), 'work'); assertPolicy(policy(root), root);
  assert.throws(() => assertPolicy(policy(os.tmpdir()), root));
  assert.throws(() => assertPolicy({ ...policy(root), filesystem: { ...policy(root).filesystem, deniedPaths: [path.join(os.tmpdir(), 'sentinel')] } }, root));
  assert.equal(evaluateProbe(result([], { stdout: JSON.stringify(capability), timedOut: true })).eligible, false);
  assert.throws(() => assertFixtureRoot(path.join(os.tmpdir(), 'unrelated'), os.tmpdir()));
  assert.throws(() => parseCliArguments(['--temp-parent', 'relative'])); assert.throws(() => parseCliArguments(['--standalone']));
});
test('diagnostics preserve native phases while removing local paths and credentials', () => {
  assert.equal(redact('phase=spawn token=secret\nC:\\Users\\Person\\private.exe\nEPERM'), 'phase=spawn token=<redacted>\n<local-path>\nEPERM');
});
test('a CLI close caused by watchdog kill remains marked timed out', async () => {
  const child = new EventEmitter(); child.pid = 123; child.stdout = new PassThrough(); child.stderr = new PassThrough();
  child.kill = () => { setImmediate(() => child.emit('close', null, 'SIGTERM')); return true; }; child.unref = () => {};
  const actual = await runProcess(['mock'], { spawnProcess: () => child, timeoutMs: 5, graceMs: 50 });
  assert.equal(actual.timedOut, true); assert.equal(actual.closeObserved, true); assert.equal(actual.cancelled, true);
});
test('ordinary Node spawn fixture actually starts and reports parent, child and grandchild', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cyrene-worktree-shell-mxc-unit-')); assertFixtureRoot(root, os.tmpdir());
  try {
    const program = path.join(root, 'fixture.cjs'), input = path.join(root, 'input.json');
    await fs.writeFile(program, probeProgram); await fs.writeFile(input, JSON.stringify({ inside: path.join(root, 'inside'), target: path.join(root, 'ordinary-target') }));
    const actual = await runProcess([process.execPath, program, 'spawn', input], { cwd: root, timeoutMs: 15000 });
    assert.equal(actual.exitCode, 0, actual.stderr); assert.equal(actual.pids.length, 3); assert.equal(actual.timedOut, false);
    for (const role of ['spawn', 'child', 'grandchild']) assert.equal(await fs.readFile(path.join(root, 'inside.' + role), 'utf8'), role);
  } finally { assertFixtureRoot(root, os.tmpdir()); await fs.rm(root, { recursive: true, force: true }); }
});
