import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { runProcess } from './windows-worktree-shell.mjs';
import { verifyMxcHelper } from './mxc-helper.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const helper = path.join(repo, 'resources/bin/mxc/wxc-exec.exe');
const report = { status: 'blocked', checks: [], cleanupVerified: false };
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code !== 'ESRCH'; } };
const sha = value => createHash('sha256').update(value).digest('hex');
if (!process.argv.includes('--run')) {
  console.log('Usage: node scripts/verify/worktree-dependencies.mjs --run. Creates an isolated synthetic Git project, prepares local dependencies, edits and tests through production Windows MXC, then removes its own fixture after verified process exit.');
} else if (process.platform !== 'win32') {
  console.log(JSON.stringify({ ...report, status: 'unsupported' }));
  process.exitCode = 2;
} else {
  let root, handle, prepared, canClean = true;
  try {
    await verifyMxcHelper(path.dirname(helper));
    const bundled = await build({ stdin: { contents: "export {createTaskWorktreeManager} from './src/main/orchestrator/task-worktree.ts';export {prepareWorktreeShell} from './src/main/orchestrator/sandbox/worktree-shell.ts';", resolveDir: repo, loader: 'ts' },
      platform: 'node', format: 'esm', bundle: true, write: false,
      banner: { js: `import {createRequire as __fixtureRequire} from 'node:module';const require=__fixtureRequire(${JSON.stringify(path.join(repo, 'package.json'))});` },
      plugins: [{ name: 'fixture-electron', setup(builder) {
        builder.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'fixture' }));
        builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: "export const app={isPackaged:false,getAppPath(){throw Error('unexpected_electron_path')},getPath(){throw Error('unexpected_electron_path')}};" }));
      } }] });
    const host = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
    const tempParent = path.join(repo, '.build-temp');
    await fs.mkdir(tempParent, { recursive: true });
    root = await fs.realpath(await fs.mkdtemp(path.join(tempParent, 'dependency-acceptance-')));
    const project = path.join(root, 'project');
    await fs.mkdir(project);
    const git = args => execFileSync('git', args, { cwd: project, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    git(['init', '-q', '-b', 'main']);
    git(['config', 'user.name', 'Synthetic verification']); git(['config', 'user.email', 'fixture@example.invalid']);
    const pkg = { name: 'cyrene-dependency-fixture', dependencies: { arithmetic: '1.0.0' } };
    await fs.writeFile(path.join(project, 'package.json'), JSON.stringify(pkg));
    await fs.writeFile(path.join(project, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': pkg } }));
    await fs.writeFile(path.join(project, '.gitignore'), 'node_modules/\n');
    await fs.writeFile(path.join(project, 'app.cjs'), 'exports.result = 0;\n');
    await fs.writeFile(path.join(project, 'test.cjs'), "const a=require('node:assert/strict');a.equal(require('./app.cjs').result,5);console.log('TEST_PASSED');\n");
    await fs.writeFile(path.join(project, 'shim-test.cjs'), "const path=require('node:path');console.log(JSON.stringify({event:'pid',pid:process.pid}));require('node:assert/strict').equal(process.env.NODE_PATH,path.join(process.cwd(),'node_modules'));require('./test.cjs');console.log('SHIM_PASSED');\n");
    git(['add', '.']); git(['commit', '-qm', 'synthetic baseline']);
    const sourceDependency = path.join(project, 'node_modules/arithmetic/index.js');
    await fs.mkdir(path.dirname(sourceDependency), { recursive: true });
    const original = 'exports.add=(a,b)=>a+b;\n';
    await fs.writeFile(sourceDependency, original);
    await fs.mkdir(path.join(project, 'node_modules/.bin'));
    await fs.writeFile(path.join(project, 'node_modules/.bin/arithmetic.cmd'), `@SET "NODE_PATH=${path.join(project, 'node_modules')}"\r\n@"${process.execPath}" shim-test.cjs\r\n`);
    const manager = host.createTaskWorktreeManager();
    handle = await manager.acquire({ workspaceRoot: project, taskId: 'dependency-test' });
    assert.equal(handle.dependencyStatus[0]?.state, 'prepared');
    report.checks.push('production_worktree_prepared_local_packages');
    const commandFile = path.join(handle.workspaceRoot, 'exercise.cjs');
    await fs.writeFile(commandFile, "const fs=require('node:fs'),path=require('node:path');console.log(JSON.stringify({event:'pid',pid:process.pid}));fs.writeFileSync('app.cjs',\"exports.result=require('arithmetic').add(2,3);\\n\");require('./test.cjs');const child=require('node:child_process').spawnSync(path.join(process.env.SystemRoot,'System32','cmd.exe'),['/d','/c','node_modules\\\\.bin\\\\arithmetic.cmd'],{encoding:'utf8',windowsHide:true});process.stdout.write(child.stdout||'');require('node:assert/strict').equal(child.status,0);fs.writeFileSync('node_modules/arithmetic/index.js','child-copy-only');");
    prepared = await host.prepareWorktreeShell({ command: `"${process.execPath}" exercise.cjs`, cwd: handle.workspaceRoot, writeRoot: handle.worktreePath,
      readPaths: [path.dirname(process.execPath), ...handle.gitReadPaths] }, { helperPath: helper, privateDirectory: path.join(root, 'policies') });
    canClean = false;
    const result = await runProcess(prepared.argv, { cwd: handle.workspaceRoot, env: prepared.env });
    const pids = [result.runnerPid, ...result.pids].filter(Number.isSafeInteger);
    assert.ok(result.closeObserved && !result.timedOut && pids.length >= 2);
    const deadline = Date.now() + 5000;
    while (pids.some(alive) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(pids.every(pid => !alive(pid)), 'process exit unverified');
    canClean = true;
    assert.equal(result.exitCode, 0, 'workload did not complete');
    assert.ok(result.stdout.includes('TEST_PASSED'));
    assert.ok(result.stdout.includes('SHIM_PASSED'));
    assert.equal(await fs.readFile(sourceDependency, 'utf8'), original);
    assert.equal(await fs.readFile(path.join(project, 'app.cjs'), 'utf8'), 'exports.result = 0;\n');
    assert.equal(git(['status', '--porcelain']), '');
    report.checks.push('native_mxc_edit_then_test_passed', 'copied_cmd_shim_uses_child_node_path', 'main_source_and_dependencies_unchanged', 'process_tree_exit_verified');
    report.sourceDependencySha256 = sha(original);
    prepared.release(); prepared = undefined;
    const outcome = await manager.finalize(handle);
    assert.equal(outcome.kind, 'retained');
    assert.ok(outcome.changedFiles.some(file => file.includes('app.cjs')));
    report.checks.push('changed_worktree_retained_for_review');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.code ?? error.message?.replaceAll(root ?? '__none__', '<fixture>').slice(0, 500) ?? 'unknown';
    process.exitCode = 1;
  } finally {
    if (root && canClean) {
      try {
        prepared?.release();
        const expectedParent = await fs.realpath(path.join(repo, '.build-temp'));
        assert.equal(path.dirname(root).toLowerCase(), expectedParent.toLowerCase());
        assert.ok(path.basename(root).startsWith('dependency-acceptance-'));
        await fs.rm(root, { recursive: true, force: true });
        report.cleanupVerified = true;
      } catch { report.cleanupVerified = false; report.status = 'failed'; process.exitCode = 1; }
    }
    if (!report.cleanupVerified && root) report.retainedFixture = root;
    const output = path.join(repo, 'artifacts/verification/worktree-dependencies-real.json');
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  }
}
