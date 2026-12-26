// Exercise the packaged application with an isolated profile. Windows login items,
// global shortcuts and visible windows are suppressed by the test bootstrap only.
// Run after packaging: node scripts/verify/windows-packaged.mjs [unpacked-directory]
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { chromium } from 'playwright';

assert.equal(process.platform, 'win32', 'This verification requires Windows');
const unpacked = path.resolve(process.argv[2] ?? 'release/win-unpacked');
const expectedVersion = JSON.parse(await readFile('package.json', 'utf8')).version;
const root = await mkdtemp(path.join(os.tmpdir(), 'cyrene-packaged-'));
const paths = Object.fromEntries(['profile', 'roaming', 'local', 'data', 'session', 'logs', 'temp', 'desktop', 'documents', 'downloads', 'pictures', 'music', 'videos'].map((key) => [key, path.join(root, key)]));
for (const directory of Object.values(paths)) await mkdir(directory, { recursive: true });
await writeFile(path.join(paths.data, 'app-settings.json'), JSON.stringify({ petVisible: false, launchAtLogin: false, proactiveChatMode: 'off', momentsEnabled: false, cyreneMomentsPostingEnabled: false, cyreneMomentsReactionsEnabled: false, momentsCharacterReactionsEnabled: false, disclaimerAcceptedVersion: '2026-11-02', language: 'zh-CN', playwrightMcpEnabled: false, filesystemMcpEnabled: false }));
await writeFile(path.join(paths.data, 'model-settings.json'), JSON.stringify({ memoryMode: 'off', runtimeSync: 'off', rerankerMode: 'none' }));
await writeFile(path.join(paths.data, 'user-profile.json'), JSON.stringify({ nickname: 'Release fixture', timezone: 'Asia/Shanghai' }));
await writeFile(path.join(paths.data, 'gpu-acl-ok'), 'Isolated release verification; ACL integration is excluded.');
const bootstrap = path.join(root, 'bootstrap.cjs');
await writeFile(bootstrap, `const { app, globalShortcut, dialog } = require('electron');
const paths = ${JSON.stringify(paths)};
process.execArgv = process.execArgv.filter((arg) => !arg.startsWith('--inspect'));
// Workers must not inherit the harness's initial --inspect-brk pause.
const threads = require('node:worker_threads');
const Worker = threads.Worker;
threads.Worker = class extends Worker {
  constructor(source, options) { super(source, { ...options, execArgv: [] }); }
};
app.setPath('home', paths.profile);
app.setPath('appData', paths.roaming);
app.setPath('userData', paths.data);
app.setPath('sessionData', paths.session);
app.setPath('logs', paths.logs);
for (const name of ['desktop', 'documents', 'downloads', 'pictures', 'music', 'videos']) app.setPath(name, paths[name]);
app.setLoginItemSettings = () => {};
globalShortcut.register = () => true;
dialog.showErrorBox = (title, message) => { console.error(title, message); app.exit(1); };
app.on('browser-window-created', (_event, window) => {
  window.show = window.showInactive = window.focus = () => {};
});
`);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|comspec|pathext|systemdrive|number_of_processors|processor_architecture)$/i.test(key)));
Object.assign(env, { APPDATA: paths.roaming, LOCALAPPDATA: paths.local, USERPROFILE: paths.profile, TEMP: paths.temp, TMP: paths.temp });
const logs = [], errors = [], results = [];
let application;
async function until(predicate, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out: ${label}`);
}
async function launchPackaged() {
  let output = '', browser, inspector, sequence = 0;
  const pending = new Map(), events = [];
  const child = spawn(path.join(unpacked, 'Cyrene.exe'), ['--inspect-brk=0', '--remote-debugging-port=0', `--user-data-dir=${paths.data}`], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.on('error', (error) => errors.push(error.message));
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', (value) => { output += String(value); logs.push(String(value)); appendFileSync(path.join(root, 'runtime.log'), value); });
  const exit = once(child, 'exit');
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Inspector timeout: ${method}`)); }, 15_000);
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
    inspector.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, includeCommandLineAPI: true, returnByValue: true, awaitPromise: true });
    assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const close = async () => {
    await browser?.close().catch(() => {});
    if (inspector?.readyState === WebSocket.OPEN) {
      await send('Runtime.evaluate', { expression: "require('electron').app.quit()", includeCommandLineAPI: true }).catch(() => {});
      inspector.close();
    }
    if (child.exitCode === null) {
      const timeout = setTimeout(() => child.kill(), 10_000);
      await exit;
      clearTimeout(timeout);
    }
  };
  try {
    const nodeUrl = await until(() => output.match(/Debugger listening on (ws:\/\/[^\s]+)/)?.[1], 'Node inspector');
    inspector = new WebSocket(nodeUrl);
    inspector.on('message', (data) => {
      const message = JSON.parse(String(data));
      if (message.id) {
        const request = pending.get(message.id); pending.delete(message.id);
        if (message.error) request?.reject(new Error(JSON.stringify(message.error))); else request?.resolve(message.result);
      } else events.push(message);
    });
    await once(inspector, 'open');
    await send('Runtime.enable');
    await send('Debugger.enable');
    await send('Runtime.runIfWaitingForDebugger');
    const pause = await until(() => events.find((event) => event.method === 'Debugger.paused'), 'application entry breakpoint');
    const boot = await send('Debugger.evaluateOnCallFrame', { callFrameId: pause.params.callFrames[0].callFrameId, expression: `require(${JSON.stringify(bootstrap)})`, returnByValue: true });
    assert.ok(!boot.exceptionDetails, JSON.stringify(boot.exceptionDetails));
    await send('Debugger.resume');
    const browserUrl = await until(() => output.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1], 'Chromium debugging endpoint');
    await send('Debugger.disable');
    await evaluate("require('electron').app.whenReady().then(() => true)");
    for (let attempt = 0; attempt < 100; attempt++) {
      const loaded = await evaluate("require('electron').BrowserWindow.getAllWindows().some(w => w.webContents.getURL().includes('/react/index.html'))");
      if (loaded) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.connectOverCDP(browserUrl, { noDefaults: true });
    await until(() => output.includes('[StartupTiming] bg/proactive-trigger'), 'background startup');
    assert.ok(!/\[Background\].*failed:/.test(output), 'Background startup must complete without failures');
    return { evaluate, windows: () => browser.contexts().flatMap((context) => context.pages()), close };
  } catch (error) { await close(); throw error; }
}
async function start() {
  application = await launchPackaged();
  const info = await application.evaluate("(() => { const { app } = require('electron'); return { version: app.getVersion(), packaged: app.isPackaged, userData: app.getPath('userData'), appData: app.getPath('appData'), appPath: app.getAppPath() }; })()");
  assert.equal(info.version, expectedVersion);
  assert.equal(info.packaged, true);
  assert.equal(info.userData, paths.data);
  assert.equal(info.appData, paths.roaming);
  assert.equal(info.appPath, path.join(unpacked, 'resources', 'app.asar'));
  const deadline = Date.now() + 30_000;
  let page;
  while (Date.now() < deadline) {
    page = application.windows().find((window) => window.url().includes('/react/index.html'));
    if (page) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(page, 'Packaged workspace window must open');
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(() => Boolean(window.companion?.getWorld), { timeout: 30_000 });
  return page;
}
// Keep the Windows clipboard untouched. A synthetic paste has no default action,
// so let Chromium perform one undoable edit if the composer's paste handler permits it.
async function verifyComposerPaste(page) {
  const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const workspace = "require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/react/index.html')).webContents";
  await application.evaluate(workspace + ".setBackgroundThrottling(false)");
  await page.setViewportSize({ width: 960, height: 540 });
  const input = page.locator('.cy-composer textarea');
  const source = '\tconst label = "<p>你好</p>";\r\n'.repeat(180) + 'const id = "' + 'abc_'.repeat(2048) + '";';
  await input.evaluate((el, text) => {
    el.focus();
    const data = new DataTransfer();
    data.setData('text/plain', text);
    data.setData('text/html', '<pre>formatted copy</pre>');
    const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data });
    if (!el.dispatchEvent(paste) || !document.execCommand('insertText', false, text)) throw Error('Text paste blocked');
  }, source);
  // The hidden test window needs a compositor frame for the post-paste caret adjustment.
  await application.evaluate(workspace + ".capturePage(undefined, {stayHidden:true, stayAwake:true}).then(() => true)");
  assert.equal(await input.inputValue(), source.replaceAll('\r\n', '\n'));
  await page.waitForFunction(() => {
    const el = document.querySelector('.cy-composer textarea');
    const send = document.querySelector('.cy-composer .ant-sender-actions-list button');
    const footer = document.querySelector('.cy-composer__footer');
    const panel = document.querySelector('.cy-workspace');
    if (!el || !send || !footer || !panel) return false;
    const box = send.getBoundingClientRect();
    return el.selectionEnd === el.value.length && el.scrollHeight > el.clientHeight
      && el.scrollHeight - el.clientHeight - el.scrollTop <= 8 && el.scrollWidth <= el.clientWidth + 1
      && footer.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1
      && send.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }, undefined, { polling: 75, timeout: 5000 });
  await page.keyboard.press('Control+z');
  assert.equal(await input.inputValue(), '');
  await page.setViewportSize(original);
  results.push('Long CRLF and single-line paste, caret, send button and undo at 960 × 540');
}
// Replay a saved conversation in the disposable profile. No tool is executed.
async function seedToolHistory() {
  const dir = path.join(paths.data, 'cyrene-chats');
  await mkdir(path.join(dir, 'sessions'), { recursive: true });
  const at = Date.now();
  const meta = {
    mode: 'work', id: 'check-tool-history', title: '检查执行记录', identityId: null,
    createdAt: at, updatedAt: at + 1, messageCount: 2,
  };
  const toolExecutions = [
    { name: 'read_file', status: 'success', durationMs: 424, argsText: '{"path":"src/main.py"}' },
    { name: 'list_directory', status: 'success', durationMs: 308, argsText: '{"path":"tests"}' },
    { name: 'run_shell', status: 'error', durationMs: 1420, argsText: '{"command":"pytest"}' },
    { name: 'write_file', status: 'error', outcome: 'unknown', argsText: '{"path":"src/main.py"}' },
    { name: 'run_shell', status: 'error', outcome: 'not_executed', argsText: '{"command":"pytest"}' },
  ].map((call, index) => ({ ...call, id: 'call-' + index, seq: index + 1 }));
  await writeFile(path.join(dir, 'index.json'), JSON.stringify([meta]));
  await writeFile(path.join(dir, 'sessions', meta.id + '.json'), JSON.stringify({
    ...meta, schemaVersion: 1, messages: [
      { role: 'user', id: 'question', at, content: '检查测试结果。' },
      { role: 'model', id: 'response', at: at + 1, content: '请确认文件内容。', toolExecutions },
    ],
  }));
}

async function verifyToolHistory(page) {
  const original = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.setViewportSize({ width: 1440, height: 900 });
  if (await page.evaluate(() => localStorage.getItem('cyrene-react-last-mode')) !== 'work') {
    await page.getByText('Work', { exact: true }).first().click();
  }
  const heading = page.locator('.cy-tool-executions__heading').first();
  await heading.waitFor({ timeout: 10000 });
  assert.equal(await heading.getAttribute('aria-expanded'), 'false');
  await heading.click();
  const rows = page.locator('.cy-tool-row');
  await rows.last().waitFor();
  assert.deepEqual(await rows.evaluateAll(items => items.map(row => row.dataset.state)),
    ['success', 'success', 'failure', 'unknown', 'not_executed']);
  const uncertain = rows.nth(3);
  // The empty area after the file link must pass the pointer through to the row.
  await uncertain.locator('.cy-tool-row__toggle').click({ timeout: 5000 });
  await uncertain.locator('.cy-tool-details__warning').waitFor({ timeout: 5000 });
  assert.match(await uncertain.locator('.cy-tool-details__args pre').innerText(), /src\/main\.py/);
  await heading.click();
  assert.equal(await heading.getAttribute('aria-expanded'), 'false');
  await page.setViewportSize(original);
  results.push('Saved tool history, file row hit testing and uncertain outcome warning');
}

try {
  const cli = execFileSync(path.join(unpacked, 'Cyrene.exe'), [path.join(unpacked, 'resources', 'app.asar', 'dist', 'cli', 'index.js'), 'config', '--help'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, encoding: 'utf8', timeout: 15_000 });
  assert.match(cli, /init/); assert.match(cli, /validate/); assert.match(cli, /apply/);
  results.push('CLI configuration commands from the packaged ASAR');
  await seedToolHistory();
  const page = await start();
  const view = await page.evaluate(() => window.companion.getWorld());
  assert.equal(view.amphoreus.name, '翁法罗斯');
  assert.equal(view.amphoreus.clock.timezone, 'Asia/Shanghai');
  assert.equal(view.amphoreus.narrativeEnabled, false);
  assert.deepEqual(view.amphoreus.events, []);
  assert.deepEqual(view.amphoreus.activities, []);
  const { chapters, focusPage } = view.amphoreus.story;
  assert.equal(focusPage, undefined);
  assert.deepEqual(chapters.map(chapter => chapter.version), ['3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '补录']);
  const main = chapters.slice(0, -1).flatMap(chapter => chapter.tasks);
  assert.equal(main.length, 67);
  assert.deepEqual(chapters.at(-1).tasks.map(task => task.page), [81]);
  assert.equal(chapters.at(-1).tasks[0].title, '《如我所书》');
  results.push('Packaged Electron and preload IPC, 67 main tasks and one supplement, no simulated activity');
  const history = await page.evaluate(() => window.companion.getWorldHistory({ limit: 20 }));
  assert.deepEqual(history.entries, []);
  const update = await page.evaluate(() => window.companion.getWorldUpdate());
  const unchanged = await page.evaluate((cursor) => window.companion.getWorldUpdate(cursor), update.cursor);
  assert.equal(unchanged.view, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(unchanged)) < 500);
  results.push('No simulated history and small unchanged-update response');
  await verifyComposerPaste(page);
  await verifyToolHistory(page);
  await writeFile(path.join(root, 'workspace-text.txt'), await page.locator('body').innerText());
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '翁法罗斯', exact: true }).click();
  await page.getByRole('heading', { name: '翁法罗斯', exact: true }).waitFor();
  const reader = page.locator('.cy-story');
  const title = reader.locator('.cy-story__page h2');
  await title.filter({ hasText: main[0].title }).waitFor();
  await reader.locator('.cy-story__index select').selectOption('补录');
  await title.filter({ hasText: '《如我所书》' }).waitFor();
  assert.equal((await page.evaluate(() => window.companion.getWorld())).amphoreus.story.focusPage, undefined);
  await reader.locator('.cy-story__actions button[aria-pressed="false"]').click();
  await reader.locator('.cy-story__actions button[aria-pressed="true"]').waitFor();
  assert.equal((await page.evaluate(() => window.companion.getWorld())).amphoreus.story.focusPage, 81);
  // The test suppresses show() on every BrowserWindow. Chromium can wait forever
  // for a visible compositor frame when capturing a hidden page through CDP.
  const readerImage = await application.evaluate(
    "require('electron').BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/react/index.html'))" +
    ".webContents.capturePage().then(image => image.toPNG().toString('base64'))",
  );
  const png = Buffer.from(readerImage, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(png.readUInt32BE(16) > 0 && png.readUInt32BE(20) > 0, 'Reader screenshot must have a non-empty viewport');
  await writeFile(path.join(root, 'amphoreus-reader.png'), png);
  results.push('Settings navigation, supplement and explicit reading focus');
  await page.evaluate(() => window.companion.configureWorld({ narrativeEnabled: true }));
  assert.equal((await page.evaluate(() => window.companion.getWorld())).amphoreus.narrativeEnabled, false);
  await application.close(); application = undefined;
  const restored = await start();
  const restarted = await restored.evaluate(() => window.companion.getWorld());
  assert.equal(restarted.amphoreus.narrativeEnabled, false);
  assert.equal(restarted.amphoreus.story.focusPage, 81);
  await restored.evaluate(() => window.companion.setWorldStoryFocus(null));
  assert.equal((await restored.evaluate(() => window.companion.getWorld())).amphoreus.story.focusPage, undefined);
  await assert.rejects(readFile(path.join(paths.data, 'amphoreus-world.json')), { code: 'ENOENT' });
  results.push('Reading focus survives packaged-app restart, can be cleared and leaves simulation disabled');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ root, expectedVersion, results, rendererErrors: errors }, null, 2));
} finally {
  await writeFile(path.join(root, 'runtime.log'), logs.join(''));
  await writeFile(path.join(root, 'verification.json'), JSON.stringify({ root, expectedVersion, results, rendererErrors: errors }, null, 2));
  await application?.close();
  console.log(`Verification artifacts: ${root}`);
}
