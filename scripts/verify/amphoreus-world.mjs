// Shared-core integration verification, with a temporary data root and a local fixture model only.
// Run after `corepack pnpm run build:server`; works on Windows and Linux with Node 24.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import WebSocket from 'ws';

const require = createRequire(import.meta.url);
const { createWebServer } = require('../../dist/server/server/index.js');
const { CURRENT_DISCLAIMER_VERSION } = require('../../dist/server/shared/disclaimer.js');
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'cyrene-amphoreus-'));
let modelCalls = 0;
// A legacy client may still toggle narrative generation. No reader action should reach a model.
const model = createServer((req, res) => {
  modelCalls++;
  req.resume();
  res.writeHead(500);
  res.end('Unexpected generation request');
});
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
await writeFile(path.join(dataDir, 'web-data.json'), JSON.stringify({ version: 1, sessions: [], settings: {
  general: { proactiveChatMode: 'off', momentsEnabled: false, disclaimerAcceptedVersion: CURRENT_DISCLAIMER_VERSION }, config: { memoryMode: 'off', runtimeSync: 'off' },
  modelProfiles: [{ id: 'world-fixture', provider: 'ChatGPT（OpenAI）', displayName: 'World fixture', apiKey: 'fixture-only', baseUrl: `http://127.0.0.1:${model.address().port}/v1`, explicitTransport: 'openai', model: 'world-fixture', models: ['world-fixture'] }], defaultModelProfileId: 'world-fixture',
} }));
await writeFile(path.join(dataDir, 'web-features.json'), JSON.stringify({ profile: { nickname: 'PRIVATE_USER_PROFILE', timezone: 'Asia/Shanghai' }, channels: { wechat: { enabled: false }, feishu: { enabled: false }, qq: { enabled: false }, qqbot: { enabled: false } } }));
const logs = [];
const options = { dataDir, staticRoot: path.resolve('dist/renderer'), sharedCore: true, secureCookies: false, setupToken: 'world-fixture', logger: { info: (v) => logs.push(String(v)), warn: (v) => logs.push(String(v)), error: (v) => logs.push(String(v)) } };
let handle;
let socket;
let base;
let cookie = '';
let clientToken = '';
const results = [];
async function http(route, body, extra = {}) {
  const response = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...extra }, body: JSON.stringify(body) });
  const value = await response.json(); return { response, value };
}
async function invoke(channel, ...args) {
  const result = await http('/api/core/invoke', { channel, args }, { 'X-Cyrene-Client': clientToken });
  if (!result.response.ok) throw new Error(`World IPC failed: ${channel} (${result.response.status})`);
  return result.value;
}
async function waitFor(predicate, label) {
  const end = Date.now() + 30_000;
  while (!await predicate()) { if (Date.now() > end) throw new Error(`Timed out: ${label}`); await new Promise((resolve) => setTimeout(resolve, 100)); }
}
async function connect(first) {
  handle = createWebServer(options);
  await new Promise((resolve) => handle.server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${handle.server.address().port}`;
  if (first) {
    assert.equal((await http('/api/core/invoke', { channel: 'companion:world:get', args: [] })).response.status, 401);
    await http('/api/auth/bootstrap', { username: 'world-test', password: 'world-fixture-password' }, { 'X-Cyrene-Setup-Token': 'world-fixture' });
  }
  const login = await http('/api/auth/login', { username: 'world-test', password: 'world-fixture-password' });
  assert.equal(login.response.status, 200);
  cookie = login.response.headers.get('set-cookie').split(';')[0];
  clientToken = '';
  socket = new WebSocket(base.replace('http:', 'ws:') + '/ws', { headers: { Cookie: cookie } });
  socket.on('message', (raw) => { const event = JSON.parse(String(raw)); if (event.type === 'ready') clientToken = event.clientToken; });
  await waitFor(() => clientToken, 'websocket handshake');
  await handle.startChannels();
}
async function close() { socket?.close(); if (handle?.server.listening) await handle.close(); }
try {
  await connect(true);
  const first = await invoke('companion:world:get');
  const world = first.amphoreus;
  assert.equal(world.name, '翁法罗斯');
  assert.equal(world.story.focusPage, undefined);
  assert.equal(world.story.revision, world.canonRevision);
  const { chapters } = world.story;
  assert.deepEqual(chapters.map(chapter => chapter.version), ['3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '补录']);
  const main = chapters.slice(0, -1).flatMap(chapter => chapter.tasks);
  const supplement = chapters.at(-1).tasks;
  assert.equal(main.length, 67);
  assert.deepEqual(main.map(task => task.page), Array.from({ length: 70 }, (_, index) => index + 1).filter(page => ![39, 40, 41].includes(page)));
  assert.deepEqual(supplement.map(task => task.page), [81]);
  assert.equal(supplement[0].title, '《如我所书》');
  for (const task of [...main, ...supplement]) {
    assert.ok(task.title && task.summary && task.tags.length && task.lines.length);
    assert.match(task.sha256, /^[a-f0-9]{64}$/);
    assert.ok(task.lines.every(([start, end]) => Number.isInteger(start) && Number.isInteger(end) && start > 0 && end >= start));
  }
  assert.equal((await invoke('settings:get-general')).proactiveChatMode, 'off');
  assert.doesNotMatch(JSON.stringify(first), /fixture-only|PRIVATE_USER_PROFILE/);
  results.push('67 ordered tasks across 3.0–3.7 and one supplement with source ranges, no private profile or credentials');

  await Promise.all(Array.from({ length: 5 }, () => invoke('companion:world:get')));
  await invoke('companion:world:configure', { narrativeEnabled: true });
  await invoke('companion:world:configure', { narrativeEnabled: true, retryNarrative: true });
  const inactive = (await invoke('companion:world:get')).amphoreus;
  assert.equal(inactive.narrativeEnabled, false);
  assert.equal(inactive.narrative, null);
  assert.deepEqual(inactive.events, []);
  assert.deepEqual(inactive.activities, []);
  assert.deepEqual((await invoke('companion:world:history', { limit: 2 })).entries, []);
  assert.equal(await invoke('companion:world:artifact', '../../outside'), null);
  assert.equal(modelCalls, 0);
  results.push('legacy simulation controls, repeated reads and retries do not generate a schedule or call a model');

  const rejected = await http('/api/core/invoke', { channel: 'companion:world:configure', args: [{ narrativeEnabled: 'yes' }] }, { 'X-Cyrene-Client': clientToken });
  assert.ok(rejected.response.status >= 400);
  const update = await invoke('companion:world:update');
  assert.ok(update.view);
  const unchanged = await invoke('companion:world:update', update.cursor);
  assert.equal(unchanged.view, undefined); assert.ok(unchanged.clock);
  assert.ok(Buffer.byteLength(JSON.stringify(unchanged)) < 500);
  const source = await invoke('companion:world:story-page', main[0].page);
  if (process.env.CYRENE_STORY_ROOT) assert.ok(source, 'The configured corpus must supply the verified first task');
  if (source !== null) {
    assert.equal(source.page, main[0].page);
    assert.equal(createHash('sha256').update(source.text).digest('hex'), main[0].sha256);
  }
  assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, undefined);
  await invoke('companion:world:story-focus', 81);
  for (const page of [39, 71, '81', '../../outside']) {
    assert.equal(await invoke('companion:world:story-page', page), null);
    const invalid = await http('/api/core/invoke', { channel: 'companion:world:story-focus', args: [page] }, { 'X-Cyrene-Client': clientToken });
    assert.ok(invalid.response.status >= 400);
  }
  const changed = await invoke('companion:world:update', update.cursor);
  assert.equal(changed.view.amphoreus.story.focusPage, 81);
  results.push('authenticated IPC, source page boundaries, unchanged updates under 500 bytes and explicit focus updates');

  await close();
  await connect(false);
  const restarted = await invoke('companion:world:get');
  assert.equal(restarted.amphoreus.story.focusPage, 81);
  assert.equal(restarted.amphoreus.story.revision, world.story.revision);
  await invoke('companion:world:story-focus', null);
  assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, undefined);
  await close();
  await connect(false);
  assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, undefined);
  results.push('selected and cleared reading focus both survive restarts');
  await mkdir('.build-temp', { recursive: true });
  if (process.argv.includes('--ui')) {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1366, height: 960 }, locale: 'zh-CN' });
      const equals = cookie.indexOf('=');
      await context.addCookies([{ name: cookie.slice(0, equals), value: cookie.slice(equals + 1), url: base }]);
      const page = await context.newPage();
      const errors = []; page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await page.getByRole('button', { name: '翁法罗斯', exact: true }).click();
      const reader = page.locator('.cy-story');
      const chapter = reader.locator('.cy-story__index select');
      const index = reader.locator('.cy-story__index li button');
      const actions = reader.locator('.cy-story__actions');
      const title = reader.locator('.cy-story__page h2');
      await title.waitFor();
      assert.equal(await page.evaluate(() => typeof window.companion.getWorldUpdate), 'function');
      assert.equal(await page.getByRole('heading', { name: '翁法罗斯', exact: true }).count(), 1);
      assert.ok(await page.getByRole('button', { name: '翁法罗斯', exact: true }).isVisible());
      assert.equal(await chapter.locator('option').count(), chapters.length);
      assert.equal(await title.textContent(), main[0].title);
      assert.equal(await reader.locator('.cy-story__summary p').textContent(), main[0].summary);
      await page.screenshot({ path: '.build-temp/amphoreus-desktop.png' });
      await actions.getByRole('button', { name: '查看原文' }).click();
      const dialog = page.getByRole('dialog');
      if (source) {
        const highlight = dialog.locator('[data-highlight="true"]').first();
        await highlight.waitFor();
        const start = main[0].lines[0][0];
        assert.equal(await highlight.locator('span').last().textContent(), source.text.split(/\r\n?|\n/)[start - 1]);
      } else {
        await dialog.getByRole('status').waitFor();
      }
      await dialog.getByRole('button', { name: /close|关闭/i }).click();
      await dialog.waitFor({ state: 'hidden' });
      await reader.locator('.cy-story__search input').fill(main.at(-1).title);
      await index.filter({ hasText: main.at(-1).title }).click();
      assert.equal(await title.textContent(), main.at(-1).title);
      assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, undefined);
      await chapter.selectOption('补录');
      await title.filter({ hasText: supplement[0].title }).waitFor();
      assert.equal(await index.count(), 1);
      await actions.locator('button[aria-pressed="false"]').click();
      await actions.locator('button[aria-pressed="true"]').waitFor();
      assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, 81);
      await page.screenshot({ path: '.build-temp/amphoreus-supplement-desktop.png' });
      await page.setViewportSize({ width: 390, height: 844 });
      await reader.locator('.cy-story__chapter button').first().click();
      await title.filter({ hasText: main.at(-1).title }).waitFor();
      await reader.locator('.cy-story__focus button:last-child').click();
      await reader.locator('.cy-story__focus').waitFor({ state: 'hidden' });
      assert.equal((await invoke('companion:world:get')).amphoreus.story.focusPage, undefined);
      await page.screenshot({ path: '.build-temp/amphoreus-mobile.png' });
      const client = await context.newCDPSession(page);
      await client.send('Network.enable');
      await client.send('Network.emulateNetworkConditions', { offline: false, latency: 250, downloadThroughput: 256 * 1024, uploadThroughput: 128 * 1024 });
      const cursor = await page.evaluate(async () => (await window.companion.getWorldUpdate()).cursor);
      const [updateResponse] = await Promise.all([
        page.waitForResponse((response) => response.url().endsWith('/api/core/invoke') && response.request().postDataJSON()?.channel === 'companion:world:update'),
        page.evaluate((previous) => window.companion.getWorldUpdate(previous), cursor),
      ]);
      assert.equal(updateResponse.status(), 200);
      assert.ok((await updateResponse.body()).length < 500);
      await client.detach();
      for (const panel of [reader, reader.locator('.cy-story__page')]) {
        const overflow = await panel.evaluate((element) => element.scrollWidth - element.clientWidth);
        assert.ok(overflow <= 1, `Reader overflow: ${overflow}px`);
      }
      assert.deepEqual(errors, []);
      results.push('desktop and 390px mobile browser: reader, source dialog, search, supplement, share and clear, 250ms latency cursor check, no panel overflow or page errors');
    } finally { await browser.close(); }
  }
  assert.equal(modelCalls, 0, 'No model requests during any reader action');
  await assert.rejects(readFile(path.join(dataDir, 'amphoreus-world.json')), { code: 'ENOENT' });
  await writeFile('.build-temp/amphoreus-verification.json', JSON.stringify({ at: new Date().toISOString(), platform: process.platform, dataDir, model: 'isolated fixture', results, modelCalls }, null, 2));
  console.log(JSON.stringify({ passed: results.length, modelCalls, platform: process.platform, report: '.build-temp/amphoreus-verification.json' }));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Verification failed');
  console.error('Fixture data:', dataDir);
  process.exitCode = 1;
} finally { await close(); await new Promise((resolve) => model.close(resolve)); }
