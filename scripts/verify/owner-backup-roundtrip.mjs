// After build:web and build. Use separate disposable profiles and only loopback connections.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { get, edit, isolatedDesktop } from "./cyrene-isolated-desktop.mjs";
import { withWeb } from "./web-workspace.mjs";

const password = randomUUID();
const run = (page, request) => page.evaluate(input => window.ownerBackup.run(input), request);

async function configure(page) {
  await page.evaluate(async () => {
    const api = window.companion, current = await api.get();
    await api.update({ type: "preferences", expectedRevision: current.revision,
      patch: { recordHistory: true, innerLifeEnabled: true, paused: false } });
  });
  const result = await edit(page, { type: "configure", patch: { enabled: true, automatic: false } });
  assert.equal(result.error, undefined);
  assert.equal(result.view.readingCount, 0);
}

async function add(page, title) {
  const result = await edit(page, { type: "add_reading", title, text: "供迁移测试使用的独立材料。" + title });
  assert.equal(result.error, undefined);
}

async function check(page, expected) {
  const desk = await get(page, true);
  assert.equal(desk.policy.automatic, false);
  assert.equal(desk.readingCount, expected.length);
  assert.deepEqual(desk.readings.map(r => r.title).sort(), [...expected].sort());
  assert.equal((await get(page)).readings, undefined);
}

async function pack(page, incremental = false) {
  const { token, bytes } = await run(page, { op: "export", incremental, password });
  const parts = [];
  for (let offset = 0; offset < bytes;) {
    const part = await run(page, { op: "read", token, offset });
    assert.ok(part.bytes > offset && part.bytes <= bytes);
    offset = part.bytes;
    parts.push(part.data);
  }
  await run(page, { op: "saved", token });
  return parts;
}

async function merge(page, parts, expected) {
  let token, offset = 0;
  for (const data of parts) {
    const part = await run(page, { op: "upload", token, offset, data });
    token = part.token;
    offset = part.bytes;
  }
  const { digest, summary } = await run(page, { op: "preview", token, password });
  assert.equal(summary["personal-life"].added, expected);
  const result = await run(page, { op: "apply", token, digest, keepCopies: true });
  assert.deepEqual(result.summary, summary);
}

const initial = ["桌面材料"], next = [...initial, "补充材料"], all = [...next, "网页材料"];
await isolatedDesktop({
  model: "test-offline-cyrene", version: "0.177.4",
  fixture: (_, res) => res.writeHead(403).end()
}, async ({ launch }) => {
  const desktop = await launch();
  try {
    const { page } = desktop;
    await configure(page);
    await add(page, initial[0]);
    const first = await pack(page);
    await add(page, next[1]);
    const extra = await pack(page, true);
    await check(page, next);
    await withWeb(async ({ bootstrap, browser, login, base }) => {
      await bootstrap();
      const context = await browser.newContext();
      await login(context);
      const web = await context.newPage();
      await web.goto(base);
      await web.locator(".cy-composer textarea:visible").first().waitFor();
      await configure(web);
      await merge(web, first, 1);
      // The destination starts with memory turned off. Imports must not turn it on.
      const hidden = await get(web, true);
      assert.equal(hidden.readingCount, 1);
      assert.equal(hidden.readings, undefined);
      assert.equal(hidden.blocked, "memory");
      await web.evaluate(() => window.settings.saveConfig({ memoryMode: "summary" }));
      await check(web, initial);
      await merge(web, first, 0);
      await merge(web, extra, 1);
      await check(web, next);
      console.log("PASS Electron to Web, encrypted full backup, replay and incremental update.");
      await add(web, all[2]);
      const back = await pack(web);
      await merge(page, back, 1);
      await merge(page, back, 0);
      await check(page, all);
      await context.close();
      console.log("PASS Web to Electron and replay, distinct materials retained.");
    });
  } finally {
    await desktop.app.close();
  }
  const restarted = await launch();
  try {
    await check(restarted.page, all);
    console.log("PASS Electron restart, automatic activity remains off and preview hides materials.");
  } finally {
    await restarted.app.close();
  }
});
