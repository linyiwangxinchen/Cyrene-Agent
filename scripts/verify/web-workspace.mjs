// Run after build:web. Cold, already authenticated visits. All credentials,
// sessions and drafts live only in a disposable loopback test environment.
import { chromium } from "playwright";
import { strict as assert } from "node:assert";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
export async function withWeb(test) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "cyrene-web-check-"));
  const general = {
    language: "zh-CN", disclaimerAcceptedVersion: "2026-11-02", proactiveChatMode: "off",
    momentsEnabled: false, playwrightMcpEnabled: false, filesystemMcpEnabled: false,
  };
  const settings = { general, config: { memoryMode: "off", runtimeSync: "off", rerankerMode: "none" } };
  const credentials = { username: "admin", password: randomUUID() };
  const setupToken = randomUUID();
  const { startWebServer } = require("../../dist/server/server/index.js");
  let server, browser;
  try {
    await writeFile(path.join(dataDir, "web-data.json"), JSON.stringify({ version: 1, sessions: [], settings }));
    server = await startWebServer({
      dataDir, host: "127.0.0.1", port: 0, setupToken,
      logger: { info() {}, warn() {}, error: console.error },
    });
    const base = "http://127.0.0.1:" + server.server.address().port;
    const post = (action, headers = {}) => fetch(base + "/api/auth/" + action, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(credentials),
    });
    const bootstrap = async () => assert.equal((await post("bootstrap", { "x-cyrene-setup-token": setupToken })).status, 201);
    const login = async context => {
      const response = await post("login");
      assert.equal(response.status, 200);
      const pair = response.headers.get("set-cookie").split(";")[0];
      const split = pair.indexOf("=");
      await context.addCookies([{ name: pair.slice(0, split), value: pair.slice(split + 1), url: base, httpOnly: true }]);
    };
    browser = await chromium.launch({ headless: true });
    await test({ browser, base, login, bootstrap, setupToken, credentials, dataDir });
  } finally {
    await browser?.close();
    await server?.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 4 });
  }
}

const profiles = {
  local: { kbps: 0, latency: 0 },
  broadband: { kbps: 2000, latency: 150 },
  slow3g: { kbps: 400, latency: 400 },
};

async function measure({ browser, login, base }, name, out, round) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
  const page = await context.newPage();
  const pending = new Set();
  page.on("request", request => {
    if (request.url().startsWith(base + "/")) pending.add(request);
  });
  page.on("requestfinished", request => pending.delete(request));
  page.on("requestfailed", request => pending.delete(request));
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  try {
    await login(context);
    const session = await context.newCDPSession(page);
    await session.send("Network.enable");
    const { kbps, latency } = profiles[name];
    if (kbps) await session.send("Network.emulateNetworkConditions", {
      offline: false, latency, downloadThroughput: kbps * 1000 / 8, uploadThroughput: kbps * 500 / 8,
    });
    await page.addInitScript(() => performance.setResourceTimingBufferSize(4000));
    await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 360_000 });
    // The workbench must accept a real user input. Never send the draft to a provider.
    const field = page.locator(".cy-composer textarea:visible").first();
    await field.fill("春", { timeout: 360_000 });
    await page.waitForFunction(() => [...document.querySelectorAll(".cy-composer textarea")].some(
      node => node.value === "春" && !node.disabled && node.getBoundingClientRect().width > 0
    ));
    const ms = await page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(Math.round(performance.now()))))));
    // networkidle is sticky. It can have fired before the first images were
    // even inserted on slow links. Wait for *current* requests and decodes.
    const deadline = Date.now() + 360_000;
    for (let quiet = 0; quiet < 10;) {
      assert(Date.now() < deadline, "first-screen requests did not finish");
      await delay(100);
      quiet = pending.size ? 0 : quiet + 1;
    }
    const visualMs = await page.evaluate(async () => {
      const visible = [...document.images].filter(img => {
        const r = img.getBoundingClientRect();
        return r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
      });
      await Promise.all(visible.map(img => img.decode()));
      return Math.round(performance.now());
    });
    const resources = await page.evaluate(() => ["navigation", "resource"].flatMap(kind =>
      performance.getEntriesByType(kind).filter(e => e.name.startsWith(location.origin + "/")).map(e => ({
        file: new URL(e.name).pathname, start: Math.round(e.startTime), end: Math.round(e.responseEnd),
        transfer: e.transferSize, encoded: e.encodedBodySize, decoded: e.decodedBodySize,
      }))).sort((a, b) => b.transfer - a.transfer));
    const result = {
      profile: name, round, ms, visualMs, total: resources.reduce((sum, item) => sum + item.transfer, 0),
      largest: resources[0], count: resources.length, errors, resources,
    };
    await writeFile(path.join(out, name + "-" + round + ".json"), JSON.stringify(result, null, 2));
    if (round === 1) await page.screenshot({ path: path.join(out, name + ".png") });
    console.log(JSON.stringify({ ...result, resources: undefined }));
    assert.equal(errors.length, 0);
    return result;
  } catch (error) {
    console.error(errors.slice(0, 5));
    await page.screenshot({ path: path.join(out, "failure.png"), timeout: 12000 }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] || ".build-temp/web-perf");
  const names = (process.argv[3] || "local,broadband,slow3g").split(",");
  const repeats = Number(process.argv[4] || 1);
  assert(names.every(n => Object.hasOwn(profiles, n)) && Number.isInteger(repeats) && repeats > 0);
  await mkdir(out, { recursive: true });
  await withWeb(async env => {
    await env.bootstrap();
    const rows = [];
    for (let i = 1; i <= repeats; i++) {
      for (const name of names) {
        const { resources, ...row } = await measure(env, name, out, i);
        rows.push(row);
        await writeFile(path.join(out, "summary.json"), JSON.stringify({
          chromium: env.browser.version(), profiles, results: rows,
        }, null, 2));
      }
    }
  });
}
