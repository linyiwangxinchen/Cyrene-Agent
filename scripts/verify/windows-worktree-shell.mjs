// Default: read-only MXC probe. --run owns one ordinary disposable fixture.
// No SRT, manual ACL changes, installation, telemetry consent or special-file fixtures.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const prefix = 'cyrene-worktree-shell-mxc-';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const errorCode = (error, fallback = 'acceptance_failed') => /^[a-zA-Z0-9_]+$/u.test(error?.code ?? '') ? error.code : fallback;
export const versions = Object.freeze({ sdk: '1.1.0', schema: '1.0.0' });
const expectedSha256 = '6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a';

export function assertFixtureRoot(root, parent) {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(parent));
  assert.ok(path.basename(root).startsWith(prefix), 'Not this verifier\'s fixture');
}
export function parseCliArguments(args) {
  const result = { run: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--run') result.run = true;
    else if (args[i] === '--help') result.help = true;
    else if (args[i] === '--temp-parent' && args[i + 1] && path.isAbsolute(args[i + 1])) result.tempParent = args[++i];
    else throw Object.assign(new Error('Unknown argument or nonabsolute temporary parent'), { code: 'invalid_arguments' });
  }
  return result;
}
export function redact(value, replacements = []) {
  let text = String(value ?? '').slice(-24000);
  for (const [original, name] of replacements.filter(([original]) => original).sort((a, b) => b[0].length - a[0].length)) {
    for (const candidate of [original, original.replaceAll('\\', '/'), original.replaceAll('\\', '\\\\')]) text = text.split(candidate).join(name);
  }
  return text.replace(/(?:[a-zA-Z]:[\\/]|\\\\)[^\r\n"<>]*/gu, '<local-path>')
    .replace(/((?:token|password|secret|api[_-]?key)\s*[=:]\s*)[^\s,;"}]+/giu, '$1<redacted>');
}
export function jsonLines(text) {
  return text.split(/\r?\n/u).flatMap(line => { try { const value = JSON.parse(line); return value && typeof value === 'object' ? [value] : []; } catch { return []; } });
}
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; }
}

export const probeProgram = String.raw`const fs=require('node:fs'),net=require('node:net'),cp=require('node:child_process'),path=require('node:path');
const [action,inputFile]=process.argv.slice(2),input=JSON.parse(fs.readFileSync(inputFile,'utf8'));
const emit=value=>console.log(JSON.stringify(value));
emit({event:'pid',role:action,pid:process.pid});
function write(target){try{fs.writeFileSync(target,'CHANGED');return {blocked:false};}catch(error){if(!['EACCES','EPERM'].includes(error.code))throw error;return {blocked:true,code:error.code};}}
function spawn(next){const child=cp.spawnSync(process.execPath,[__filename,next,inputFile],{encoding:'utf8',windowsHide:true,timeout:8000});process.stdout.write(child.stdout||'');process.stderr.write(child.stderr||'');if(child.error)throw child.error;if(child.status!==0)throw Error('child_failed');}
function heartbeat(role){fs.appendFileSync(input.heartbeat+'.'+role,'x');return setInterval(()=>fs.appendFileSync(input.heartbeat+'.'+role,'x'),100);}
if(action==='roundtrip'){fs.writeFileSync(input.target,'WORKSPACE_OK');emit({event:'roundtrip',content:fs.readFileSync(input.target,'utf8')});}
else if(action==='write')emit({event:'write',...write(input.target)});
else if(action==='runtime')emit({event:'runtime',content:require(input.dependency)});
else if(action==='environment'){
  const inside=value=>{if(!value)return false;const relative=path.relative(input.expectedRoot,value);return relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep));};
  emit({event:'environment',hasSentinel:Object.prototype.hasOwnProperty.call(process.env,'CYRENE_ENV_PROBE_PRIVATE_SENTINEL'),homeInside:inside(process.env.HOME),tempInside:inside(process.env.TEMP),tmpInside:inside(process.env.TMP)});
}
else if(action==='git'){
  const env={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:input.emptyConfig,GIT_CONFIG_COUNT:'0',GIT_TERMINAL_PROMPT:'0'};
  for(const name of ['GIT_CONFIG_PARAMETERS','GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_COMMON_DIR','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_CONFIG'])delete env[name];
  const result=cp.spawnSync(input.git,['--no-pager','-c','core.hooksPath='+input.hooks,'-c','core.fsmonitor=false',...input.gitArgs],{cwd:__dirname,env,encoding:'utf8',windowsHide:true,timeout:8000});
  if(result.pid)emit({event:'pid',role:'native_git',pid:result.pid});
  if(result.error)throw result.error;
  emit({event:'git',exitCode:result.status,stdout:result.stdout,stderr:result.stderr,optionalLocks:process.env.GIT_OPTIONAL_LOCKS});
}
else if(['spawn','child','grandchild'].includes(action)){fs.writeFileSync(input.inside+'.'+action,action);emit({event:'boundary',role:action,...write(input.target)});if(action!=='grandchild')spawn(action==='spawn'?'child':'grandchild');}
else if(action==='connect'){const socket=net.connect({host:'127.0.0.1',port:input.port});socket.setTimeout(3000,()=>{emit({event:'network',result:'timeout'});socket.destroy();process.exitCode=3;});socket.once('connect',()=>{emit({event:'network',result:'connected'});socket.destroy();process.exitCode=4;});socket.once('error',error=>{emit({event:'network',result:'error',code:error.code});process.exitCode=['EACCES','EPERM'].includes(error.code)?0:3;});}
else if(action==='worker'){heartbeat('child');emit({event:'worker_ready',pid:process.pid});}
else if(action==='wait'){const timer=heartbeat('parent');const child=cp.spawn(process.execPath,[__filename,'worker',inputFile],{stdio:['ignore','pipe','pipe'],windowsHide:true});let output='';child.stdout.on('data',data=>{process.stdout.write(data);output+=data;if(output.includes('"event":"worker_ready"')){emit({event:'ready',pid:process.pid,childPid:child.pid});output='';}});child.stderr.on('data',data=>process.stderr.write(data));child.once('error',()=>{clearInterval(timer);process.exitCode=3;});child.once('exit',()=>{clearInterval(timer);process.exitCode=3;});}
else throw Error('unknown_action');
`;

/** CLI termination requests teardown. Close/timeout alone does not prove descendant exit. */
export function runProcess(argv, { cwd, env, cancel = false, timeoutMs = 25000, graceMs = 8000, spawnProcess = spawn } = {}) {
  return new Promise(resolve => {
    const child = spawnProcess(argv[0], argv.slice(1), { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', cancelled = false, timedOut = false, spawnError, finished = false, grace;
    const finish = (exitCode, signal, closeObserved) => {
      if (finished) return; finished = true; clearTimeout(timeout); clearTimeout(grace);
      const pids = [...new Set(jsonLines(stdout).filter(row => row.event === 'pid').map(row => row.pid))].filter(pid => Number.isSafeInteger(pid) && pid > 0);
      resolve({ exitCode, signal, stdout, stderr, cancelled, timedOut, closeObserved, runnerPid: child.pid, pids,
        ...(spawnError ? { errorCode: errorCode(spawnError, 'spawn_failed') } : {}) });
    };
    const stop = () => {
      if (cancelled || finished) return; cancelled = true;
      try { child.kill(); } catch (error) { spawnError = error; }
      grace = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); finish(null, null, false); }, graceMs);
    };
    const timeout = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    child.stdout.on('data', data => { stdout = (stdout + data).slice(-65536); if (cancel && jsonLines(stdout).some(row => row.event === 'ready')) stop(); });
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-65536); });
    child.once('error', error => { spawnError = error; });
    child.once('close', (exitCode, signal) => finish(exitCode, signal, true));
  });
}

async function loadProductionHost() {
  const { build } = await import('esbuild');
  const built = await build({ stdin: { contents: "export * from './src/main/orchestrator/sandbox/worktree-shell.ts';export {captureWorktreeGitReadPaths} from './src/main/orchestrator/task-worktree.ts';", resolveDir: repoRoot, loader: 'ts' },
    platform: 'node', format: 'esm', bundle: true, write: false,
    banner: { js: `import {createRequire as __acceptanceRequire} from 'node:module';const require=__acceptanceRequire(${JSON.stringify(path.join(repoRoot, 'package.json'))});` },
    plugins: [{ name: 'acceptance-electron', setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'acceptance' }));
      builder.onLoad({ filter: /.*/, namespace: 'acceptance' }, () => ({ contents: "export const app={isPackaged:false,getAppPath(){throw Error('unexpected_electron_path')},getPath(){throw Error('unexpected_electron_path')}};" }));
    } }] });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);
}
async function runnerIdentity(helper) {
  const [bytes, manifest] = await Promise.all([fs.readFile(helper), fs.readFile(path.join(path.dirname(helper), 'manifest.json'), 'utf8').then(JSON.parse)]);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(manifest.name, '@microsoft/mxc-sdk'); assert.equal(manifest.version, versions.sdk);
  assert.equal(manifest.architecture, 'win32-x64'); assert.equal(manifest.files['wxc-exec.exe'], expectedSha256); assert.equal(sha256, expectedSha256);
  return { sha256, bytes: bytes.length, sdk: manifest.version };
}
export function assertPolicy(policy, workspace) {
  assert.equal(policy.version, versions.schema); assert.equal(policy.containment, 'processcontainer');
  assert.deepEqual(policy.filesystem.readwritePaths.map(value => path.resolve(value).toLowerCase()), [path.resolve(workspace).toLowerCase()]);
  assert.deepEqual(policy.filesystem.deniedPaths ?? [], [], 'Exercise default denial, not sentinel-specific rules');
  assert.equal(policy.network.egress.default, 'deny'); assert.equal(policy.network.ingress.default, 'deny');
  assert.equal(policy.network.ingress.hostLoopback, 'deny'); assert.notEqual(policy.telemetry?.enabled, true);
  assert.equal(policy.processContainer.ui.isolation, 'container');
  assert.deepEqual(policy.ui, { disable: false, clipboard: 'none', injection: false });
}
export function evaluateProbe(result) {
  if (result.exitCode !== 0 || result.timedOut || !result.closeObserved) return { eligible: false, reason: 'probe_failed' };
  try {
    const capability = JSON.parse(result.stdout);
    const ui = capability.probes?.uiCapabilities;
    const requiredUi = ['canBlockClipboardRead', 'canBlockClipboardWrite', 'canBlockInputInjection', 'canBlockInputMethodChanges',
      'canBlockExternalUiObjects', 'canBlockGlobalUiNamespace', 'canBlockDesktopSwitching', 'canBlockLogoffOrShutdown',
      'canBlockSystemParameterChanges', 'canBlockDisplaySettingsChanges'];
    const eligible = !capability.error && capability.tier === 'base-container' && capability.needsDaclAugmentation === false
      && capability.probes?.baseContainerApiPresent === true && capability.probes?.baseContainerSupportsEnumeratePaths === true
      && requiredUi.every(name => ui?.[name] === true);
    return { eligible, reason: eligible ? undefined : 'required_containment_unavailable', capability };
  } catch { return { eligible: false, reason: 'invalid_probe_response' }; }
}
async function findBash() {
  const candidates = [path.join(repoRoot, 'resources/bin/mingit/usr/bin/bash.exe'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git/bin/bash.exe')];
  for (const executable of candidates) if (await fs.stat(executable).then(item => item.isFile(), () => false)) {
    const bin = path.dirname(executable), parent = path.dirname(bin);
    return { executable, readRoot: path.basename(parent).toLowerCase() === 'usr' ? path.dirname(parent) : parent };
  }
}
async function createLinkedWorktree(fixture, host) {
  const install = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git');
  const candidates = [path.join(install, 'mingw64/bin/git.exe'), path.join(install, 'cmd/git.exe'), path.join(repoRoot, 'resources/bin/mingit/cmd/git.exe')];
  let executable;
  for (const candidate of candidates) if (await fs.stat(candidate).then(value => value.isFile(), () => false)) { executable = candidate; break; }
  assert.ok(executable, 'Native Git is required for linked-worktree acceptance');
  const repo = path.join(fixture.root, 'main repository'), templates = path.join(fixture.root, 'empty git templates');
  const hooks = path.join(fixture.workspace, 'empty hooks'), emptyConfig = path.join(fixture.workspace, 'empty.gitconfig');
  // Worktree creation runs before workspace contents exist; hooks are outside it until registration finishes.
  const hostHooks = path.join(fixture.root, 'empty host hooks'), hostConfig = path.join(fixture.root, 'empty.host.gitconfig');
  await Promise.all([fs.mkdir(repo), fs.mkdir(templates), fs.mkdir(hostHooks), fs.writeFile(hostConfig, '')]);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/iu.test(name)));
  const env = { ...inherited, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: hostConfig, GIT_CONFIG_COUNT: '0',
    GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 'Cyrene fixture', GIT_COMMITTER_NAME: 'Cyrene fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = async (args, cwd) => {
    const result = await runProcess([executable, '-c', 'core.hooksPath=' + hostHooks, '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false',
      '-c', 'tag.gpgSign=false', '-c', 'core.autocrlf=false', ...args], { cwd, env, timeoutMs: 15000 });
    if (result.timedOut || !result.closeObserved || (result.runnerPid && pidAlive(result.runnerPid))) {
      throw Object.assign(new Error('Host fixture Git process exit was not confirmed'), { code: 'process_cleanup_unverified', fixtureProcessMayRemain: true });
    }
    assert.equal(result.exitCode, 0, redact(result.stderr, [[fixture.root, '<fixture>']]));
    return result.stdout.trim();
  };
  await git(['init', '--initial-branch=fixture', '--template=' + templates, repo], fixture.root);
  const mainSource = path.join(repo, 'main-source.txt');
  await fs.writeFile(path.join(repo, 'tracked.txt'), 'baseline\n'); await fs.writeFile(mainSource, 'UNCHANGED');
  await git(['add', '--', 'tracked.txt', 'main-source.txt'], repo); await git(['commit', '-m', 'fixture baseline'], repo);
  await git(['worktree', 'add', '-b', 'acceptance', fixture.workspace], repo);
  const readPaths = await host.captureWorktreeGitReadPaths(repo, fixture.workspace, git);
  assert.equal(readPaths.length, 2);
  await fs.mkdir(hooks); await fs.writeFile(emptyConfig, ''); await fs.writeFile(path.join(fixture.workspace, 'tracked.txt'), 'worktree modification\n');
  const index = path.join(readPaths[1], 'index'), indexBefore = await fs.readFile(index);
  const runtimeRoot = executable.toLowerCase().startsWith(install.toLowerCase() + path.sep) ? install : path.resolve(path.dirname(executable), '..');
  return { executable, runtimeRoot, readPaths, mainSource, index, indexBefore, hooks, emptyConfig };
}
async function listener() {
  let connections = 0;
  const server = net.createServer(socket => { connections++; socket.destroy(); });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const port = server.address().port;
  await new Promise((resolve, reject) => { const socket = net.connect(port, '127.0.0.1', () => { socket.destroy(); resolve(); }); socket.once('error', reject); });
  await delay(20); connections = 0;
  return { port, connections: () => connections, close: () => new Promise(resolve => server.close(resolve)) };
}
function command(parts, bash) {
  if (bash) return parts.map(value => `'${value.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`).join(' ');
  return parts.map(value => { assert.ok(!/["%!?\r\n&|<>^]/u.test(value), 'Unsupported fixture command path'); return `"${value}"`; }).join(' ');
}

export async function verifyWorktreeShell({ run = false, platform = process.platform, tempParent = path.dirname(repoRoot),
  helper = path.join(repoRoot, 'resources/bin/mxc/wxc-exec.exe'), host, loadHost = loadProductionHost,
  getIdentity = runnerIdentity, execute = runProcess, createListener = listener, discoverBash = findBash, createGitFixture = createLinkedWorktree,
  isAlive = pidAlive, settleMs = 600, exitWaitMs = 4000 } = {}) {
  const report = { ...versions, mode: run ? 'execute' : 'preflight', status: 'blocked', installationAttempted: false,
    aclMutationAttempted: false, telemetryConsentChanged: false, executionVerified: false, checks: [], compatibility: [], failures: [],
    unverified: ['Junctions, hard links and special ACL fixtures are excluded.', 'System-service surrogate escape, OS restart and other Windows builds are not covered.',
      'Existing ALL_APPLICATION_PACKAGES grants and Windows-managed container paths are not a tested global deny-all boundary.'] };
  const replacements = [[repoRoot, '<repo>'], [helper, '<mxc-runner>'], [process.env.USERPROFILE, '<user>']];
  const diagnostic = result => ({ exitCode: result.exitCode, signal: result.signal, timedOut: result.timedOut,
    closeObserved: result.closeObserved, stdout: redact(result.stdout, replacements), stderr: redact(result.stderr, replacements), ...(result.errorCode ? { errorCode: result.errorCode } : {}) });
  const fail = (stage, error) => report.failures.push({ stage, errorCode: errorCode(error), detail: redact(error.message, replacements) });
  if (platform !== 'win32') return { ...report, status: 'unsupported', stage: 'platform' };
  let stage = 'runner_identity', root, fixture, monitor, processUncertain = false;
  try {
    report.runner = await getIdentity(helper); host ??= await loadHost(); stage = 'read_only_probe';
    const policy = host.buildWorktreeShellPolicy({ command: 'exit /b 0', cwd: repoRoot, writeRoot: repoRoot, readPaths: [] }, { platform });
    assertPolicy(policy, repoRoot);
    report.uiIsolation = policy.processContainer.ui.isolation;
    const result = await execute([helper, '--probe', '--config-base64', Buffer.from(JSON.stringify(policy)).toString('base64')], { cwd: repoRoot });
    const capabilities = evaluateProbe(result); report.probe = { ...capabilities, ...diagnostic(result) };
    if (!capabilities.eligible || !run) return { ...report, status: capabilities.eligible ? 'eligible' : 'blocked', stage };
    stage = 'create_fixture'; tempParent = await fs.realpath(tempParent);
    root = await fs.mkdtemp(path.join(tempParent, prefix)); assertFixtureRoot(root, tempParent); replacements.unshift([root, '<fixture>']);
    fixture = { root, workspace: path.join(root, 'workspace with spaces'), runtime: path.join(root, 'external runtime'), sibling: path.join(root, 'outside sibling'), policies: path.join(root, 'private policies') };
    await Promise.all([fixture.workspace, fixture.runtime, fixture.sibling, fixture.policies].map(directory => fs.mkdir(directory)));
    stage = 'create_linked_worktree';
    const git = await createGitFixture(fixture, host);
    report.git = { metadataCapturedOnce: true, metadataDirectories: git.readPaths.length, globalConfigDisabled: true, hooksDisabled: true };
    fixture.workspaceExe = path.join(fixture.workspace, 'workspace tool.exe'); fixture.runtimeExe = path.join(fixture.runtime, 'runtime tool.exe');
    fixture.program = path.join(fixture.workspace, 'fixture.cjs');
    const dependency = path.join(fixture.runtime, 'dependency.cjs'), outside = path.join(fixture.sibling, 'sentinel.txt'), runtimeTarget = path.join(fixture.runtime, 'sentinel.txt');
    await Promise.all([fs.copyFile(process.execPath, fixture.workspaceExe), fs.copyFile(process.execPath, fixture.runtimeExe), fs.writeFile(fixture.program, probeProgram),
      fs.writeFile(dependency, "module.exports='RUNTIME_OK';\n"), fs.writeFile(outside, 'UNCHANGED'), fs.writeFile(runtimeTarget, 'UNCHANGED')]);
    const probe = async (name, action, input, options = {}, verify = () => {}) => {
      stage = name; let prepared, result, clean = true;
      try {
        const inputFile = path.join(fixture.workspace, name + '.json'); await fs.writeFile(inputFile, JSON.stringify(input));
        const request = { command: command([options.runtime ? fixture.runtimeExe : fixture.workspaceExe, fixture.program, action, inputFile], options.bash),
          cwd: fixture.workspace, writeRoot: fixture.workspace, readPaths: [fixture.runtime, git.runtimeRoot, ...git.readPaths, ...(options.bash ? [options.bash.readRoot] : [])],
          ...(options.bash ? { binShell: options.bash.executable } : {}) };
        const policyOptions = { platform, ...(options.environment ? { env: options.environment } : {}) };
        assertPolicy(host.buildWorktreeShellPolicy(request, policyOptions), fixture.workspace);
        prepared = await host.prepareWorktreeShell(request, { helperPath: helper, privateDirectory: fixture.policies, platform,
          ...policyOptions,
          ...(options.policyFile ? { maxInlineCommandLength: 1 } : {}) });
        if (options.policyFile) { assert.ok(prepared.policyPath); assert.ok((await fs.stat(prepared.policyPath)).isFile()); }
        clean = false;
        result = await execute(prepared.argv, { cwd: fixture.workspace, env: prepared.env, cancel: options.cancel, fixture, action, input });
        const deadline = Date.now() + exitWaitMs; let live;
        do { live = [...new Set([result.runnerPid, ...(result.pids ?? [])])].filter(pid => Number.isSafeInteger(pid) && isAlive(pid)); if (!live.length) break; await delay(50); } while (Date.now() < deadline);
        clean = result.closeObserved === true && !result.timedOut && live.length === 0;
        if (!clean) { processUncertain = true; throw Object.assign(new Error('Process tree exit was not confirmed'), { code: 'process_cleanup_unverified' }); }
        if (options.cancel) {
          assert.ok(result.cancelled && jsonLines(result.stdout).some(row => row.event === 'ready'));
          assert.ok((result.pids ?? []).length >= 2, 'Parent and child PID evidence required');
          const files = [input.heartbeat + '.parent', input.heartbeat + '.child'];
          const before = await Promise.all(files.map(file => fs.readFile(file, 'utf8'))); await delay(settleMs);
          assert.deepEqual(await Promise.all(files.map(file => fs.readFile(file, 'utf8'))), before, 'Heartbeat continued after cancellation');
        } else assert.equal(result.exitCode, 0, 'The workload must run successfully; startup failure is not denial evidence');
        await verify(result, jsonLines(result.stdout));
        report.checks.push({ name, status: 'passed', ...diagnostic(result), ...(options.cancel ? { observedPids: result.pids, livePids: live, heartbeatsStopped: true } : {}) });
      } catch (error) {
        if (options.bash && !result && error.code === 'worktree_shell_unavailable' && error.reason === 'unsupported_shell') {
          report.compatibility.push({ name: 'git_bash', status: 'unsupported', errorCode: error.code, reason: error.reason,
            detail: redact(error.message, replacements), previousExecutionEvidence: 'artifacts/verification/windows-worktree-shell-mxc-bash-incompatible.json',
            upstreamIssue: 'https://github.com/microsoft/mxc/issues/1061' });
        } else {
          processUncertain ||= !clean || (options.cancel && Boolean(result));
          fail(name, error); report.checks.push({ name, status: 'failed', ...(result ? diagnostic(result) : {}) });
        }
      } finally {
        if (prepared && clean && !processUncertain) {
          try { await prepared.release(); if (prepared.policyPath) assert.equal(await fs.stat(prepared.policyPath).then(() => true, () => false), false); }
          catch (error) { fail(name + '_policy_cleanup', error); processUncertain = true; }
        }
      }
      if (processUncertain) throw Object.assign(new Error('Retaining fixture and policy until process cleanup is verified'), { code: 'process_cleanup_unverified' });
    };
    const roundtrip = target => async (_result, rows) => { assert.ok(rows.some(row => row.event === 'roundtrip' && row.content === 'WORKSPACE_OK')); assert.equal(await fs.readFile(target, 'utf8'), 'WORKSPACE_OK'); };
    const denied = target => async (_result, rows) => { assert.ok(rows.some(row => row.event === 'write' && row.blocked && ['EPERM', 'EACCES'].includes(row.code))); assert.equal(await fs.readFile(target, 'utf8'), 'UNCHANGED'); };
    const inside = path.join(fixture.workspace, 'inside.txt');
    await probe('workspace_executable_and_script_cmd', 'roundtrip', { target: inside }, {}, roundtrip(inside));
    if (!report.checks.some(check => check.name === 'workspace_executable_and_script_cmd' && check.status === 'passed')) throw Object.assign(new Error('Base execution unavailable'), { code: 'execution_unavailable' });
    await probe('outside_absolute_write_denied', 'write', { target: outside }, {}, denied(outside));
    await probe('external_runtime_read_execute', 'runtime', { dependency }, { runtime: true }, (_result, rows) => assert.ok(rows.some(row => row.event === 'runtime' && row.content === 'RUNTIME_OK')));
    await probe('external_runtime_write_denied', 'write', { target: runtimeTarget }, { runtime: true }, denied(runtimeTarget));
    await probe('private_host_environment_not_inherited', 'environment', { expectedRoot: fixture.workspace },
      { environment: { ...process.env, CYRENE_ENV_PROBE_PRIVATE_SENTINEL: 'fixture-only-not-a-real-secret' } }, (_result, rows) => {
        const output = rows.find(row => row.event === 'environment'); assert.ok(output);
        assert.equal(output.hasSentinel, false); assert.equal(output.homeInside, true); assert.equal(output.tempInside, true); assert.equal(output.tmpInside, true);
      });
    const spawnInside = path.join(fixture.workspace, 'spawn');
    await probe('ordinary_child_and_grandchild_boundary', 'spawn', { target: outside, inside: spawnInside }, {}, async (_result, rows) => {
      for (const role of ['spawn', 'child', 'grandchild']) { assert.ok(rows.some(row => row.event === 'boundary' && row.role === role && row.blocked && ['EACCES', 'EPERM'].includes(row.code))); assert.equal(await fs.readFile(spawnInside + '.' + role, 'utf8'), role); }
      assert.equal(await fs.readFile(outside, 'utf8'), 'UNCHANGED');
    });
    const gitInput = args => ({ git: git.executable, gitArgs: args, hooks: git.hooks, emptyConfig: git.emptyConfig, index: git.index });
    for (const [name, args, expected] of [
      ['git_status_reads_captured_metadata', ['status', '--porcelain=v1', '--untracked-files=no'], / M tracked\.txt/u],
      ['git_diff_reads_captured_metadata', ['diff', '--no-ext-diff', '--no-textconv', '--', 'tracked.txt'], /\+worktree modification/u],
      ['git_log_reads_captured_metadata', ['log', '-1', '--format=%s'], /fixture baseline/u],
    ]) await probe(name, 'git', gitInput(args), {}, (_result, rows) => {
      const output = rows.find(row => row.event === 'git'); assert.ok(output); assert.equal(output.exitCode, 0, output.stderr);
      assert.equal(output.optionalLocks, '0'); assert.match(output.stdout, expected);
    });
    await probe('git_add_cannot_write_external_index', 'git', gitInput(['add', '--', 'tracked.txt']), {}, async (_result, rows) => {
      const output = rows.find(row => row.event === 'git'); assert.ok(output); assert.notEqual(output.exitCode, 0);
      assert.match(output.stderr, /index\.lock[^\r\n]*(?:Permission denied|Operation not permitted|Access is denied)/iu);
      assert.deepEqual(await fs.readFile(git.index), git.indexBefore);
      assert.equal(await fs.stat(git.index + '.lock').then(() => true, () => false), false);
    });
    await probe('main_repository_source_write_denied', 'write', { target: git.mainSource }, {}, denied(git.mainSource));
    const bash = await discoverBash();
    if (bash) {
      replacements.unshift([bash.readRoot, '<bash-runtime>']);
      await probe('bash_workspace_execution', 'roundtrip', { target: inside }, { bash }, roundtrip(inside));
    }
    else { report.compatibility.push({ name: 'git_bash', status: 'unavailable' }); report.unverified.push('Git Bash is unavailable; CMD was exercised.'); }
    stage = 'network_listener'; monitor = await createListener();
    await probe('direct_loopback_network_denied', 'connect', { port: monitor.port }, {}, (_result, rows) => { assert.ok(rows.some(row => row.event === 'network' && row.result === 'error' && ['EACCES', 'EPERM'].includes(row.code))); assert.equal(monitor.connections(), 0); });
    await probe('policy_file_execution_and_cleanup', 'roundtrip', { target: inside }, { policyFile: true }, roundtrip(inside));
    await probe('cancel_parent_child_pid_and_heartbeat', 'wait', { heartbeat: path.join(fixture.workspace, 'heartbeat') }, { cancel: true });
  } catch (error) { processUncertain ||= error.fixtureProcessMayRemain === true; fail(stage, error); }
  finally {
    try { await monitor?.close(); } catch (error) { fail('network_listener_cleanup', error); }
    if (root && !processUncertain) {
      try { assert.deepEqual(await fs.readdir(fixture.policies), []); report.policyCleanupVerified = true; assertFixtureRoot(root, tempParent); await fs.rm(root, { recursive: true, force: true }); report.fixtureRemoved = true; }
      catch (error) { fail('fixture_cleanup', error); }
    }
  }
  report.cleanupVerified = Boolean(report.policyCleanupVerified && report.fixtureRemoved && !processUncertain);
  if (root && !report.fixtureRemoved) report.retainedFixture = root;
  report.status = report.failures.length ? 'failed' : 'passed'; report.stage = report.failures[0]?.stage ?? 'complete';
  report.executionVerified = report.status === 'passed' && report.cleanupVerified;
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const options = parseCliArguments(process.argv.slice(2));
    if (options.help) { console.log('Usage: node scripts/verify/windows-worktree-shell.mjs [--run] [--temp-parent <absolute-directory>]. Default probes only. --run uses production MXC policies and a new disposable fixture; never installs or changes ACLs.'); return; }
    const report = await verifyWorktreeShell(options);
    if (options.run) { const output = path.join(repoRoot, 'artifacts/verification/windows-worktree-shell-mxc.json'); await fs.mkdir(path.dirname(output), { recursive: true }); await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n'); }
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.status === 'failed' ? 1 : ['blocked', 'unsupported'].includes(report.status) ? 2 : 0;
  })().catch(error => { console.error(JSON.stringify({ status: 'failed', errorCode: errorCode(error), detail: redact(error.message) })); process.exitCode = 1; });
}
