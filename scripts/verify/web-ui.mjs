// Run after build:web. This uses the real HTTP and WebSocket services, with
// disposable local credentials. No model settings or external requests needed.
import { strict as assert } from "node:assert";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { withWeb } from "./web-workspace.mjs";

const out = path.resolve(process.argv[2] || ".build-temp/web-ui");
await mkdir(out, { recursive: true });
const desktop = { width: 1440, height: 900 };
const mobile = { width: 390, height: 844 };
const results = { captures: [], layout: [], errors: [] };

await withWeb(async ({ browser, base, setupToken, credentials }) => {
  const context = await browser.newContext({ viewport: desktop, locale: "zh-CN", colorScheme: "dark" });
  // An isolated LAN may be reachable when the OS connectivity probe fails.
  await context.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
  const page = await context.newPage();
  page.setDefaultTimeout(16000);
  const paths = [], sockets = [];
  page.on("console", msg => { if (msg.type() === "error") results.errors.push(msg.text()); });
  page.on("pageerror", error => results.errors.push(error.message));
  page.on("websocket", socket => sockets.push(new URL(socket.url()).pathname));
  page.on("request", request => paths.push(new URL(request.url()).pathname));
  const el = selector => page.locator(selector).first();
  const snap = async name => {
    await delay(410);
    await page.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
    results.captures.push(name);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(overflow <= 1, name + " has horizontal overflow");
  };
  const workspace = async () => {
    await el(".cy-composer textarea:visible").waitFor();
    await el(".cy-web-auth__bar button:visible").waitFor();
    assert(sockets.includes("/ws"));
  };
  const setTheme = async (index, name) => {
    await page.locator(".cy-theme-choice").nth(index).click();
    await el('html[data-ui-theme="' + name + '"]').waitFor();
  };
  const checkControls = async () => {
    const geometry = await page.evaluate(() => {
      const boxes = selector => [...document.querySelectorAll(selector)].map(node => {
        const { left, right, height, y } = node.getBoundingClientRect();
        return { left, right, height, y, label: node.textContent.trim() };
      }).filter(item => item.height);
      return {
        width: innerWidth, modes: boxes(".cy-mode-switch__label"),
        options: boxes(".cy-composer__options > button"),
      };
    });
    results.layout.push(geometry);
    const { width, options, modes } = geometry;
    assert.deepEqual(modes.map(m => m.label), ["Work", "Chat", "Code", "Learn"]);
    assert(Math.abs(modes[0].left + modes.at(-1).right - width) < 5, "mode switch off center");
    assert(options.length >= 3);
    assert(Math.max(...options.map(o => o.y)) - Math.min(...options.map(o => o.y)) < 2, "orphaned control");
    for (const item of [...modes, ...options]) {
      assert(item.left >= 0 && item.right <= width && item.height >= 32, JSON.stringify(item));
    }
  };
  const openBrowser = async (theme, isDark) => {
    await el('button[aria-label="打开浏览器"]').click();
    await el(".cy-browser-panel__guide").waitFor();
    assert.equal(await page.locator(".cy-browser-panel__page-title").count(), 0);
    await snap(theme + "-browser");
    await el(".cy-browser-panel__guide button").click();
    assert(await el(".cy-browser-panel__address").evaluate(n => n === document.activeElement));
    if (isDark) {
      const white = await page.evaluate(() => [...document.querySelectorAll(".cy-right-inspector, .cy-right-inspector *")]
        .filter(n => n.clientWidth > 120 && n.clientHeight > 70 && getComputedStyle(n).backgroundColor === "rgb(255, 255, 255)")
        .map(n => n.className));
      assert.deepEqual(white, []);
    }
    await el('button[aria-label="关闭 浏览器"]').click();
    await el(".cy-right-inspector").waitFor({ state: "detached" });
  };
  const openSettings = async () => {
    if (page.viewportSize().width <= 760 && await el(".cy-page--chat.is-collapsed").count()) {
      await el(".cy-sidebar-toggle").click();
    }
    await el(".cy-settings-btn").click();
    await el(".cy-settings-page").waitFor();
    if (await el(".cy-web-settings-toggle").isVisible()) await el(".cy-web-settings-toggle").click();
    await page.locator(".cy-settings-nav-item").filter({ hasText: "外观" }).first().click();
    await el(".cy-theme-choice").waitFor();
  };
  try {
    await page.goto(base + "/");
    await el(".cy-web-auth__submit").waitFor();
    await snap("setup-dark");
    await el('input[autocomplete="username"]').fill(credentials.username);
    await el('button[aria-label="显示密码"]').click();
    assert.equal(await el("#web-password").getAttribute("type"), "text");
    await el('button[aria-label="隐藏密码"]').click();
    await el("#web-password").fill(credentials.password);
    await el('input[autocomplete="off"]').fill(setupToken);
    await delay(750);
    assert.deepEqual(paths.filter(p => p.startsWith("/api/") && !p.startsWith("/api/auth/")), []);
    assert.equal(sockets.length, 0);
    await el(".cy-web-auth__submit").click();
    await workspace();
    await snap("workspace-light");
    const initialScripts = paths.filter(p => p.endsWith(".js"));
    assert(initialScripts.some(p => p.includes("/zh-CN-")));
    assert.deepEqual(initialScripts.filter(p =>
      /\/(?:ja-JP|en|BrowserPanel|CodeGitPanel|MomentsPanel|ScheduledTasksPanel|StickerManagerModal|AppearanceSettingsPage|NewsDialog|syntax-engine|katex|mermaid|MermaidBlock|StreamdownMessageContent)-/i.test(p)), []);
    await openBrowser("light", false);
    assert(paths.some(p => p.includes("/BrowserPanel-")));
    const sidebarAction = label => page.locator(".cy-page-newtask button").filter({ hasText: label }).first();
    await sidebarAction("定时任务").click();
    await el(".cy-scheduled-page").waitFor();
    assert(paths.some(p => p.includes("/ScheduledTasksPanel-")));
    assert(!paths.some(p => p.includes("/MomentsPanel-")));
    await sidebarAction("空间动态").click();
    await el(".moments-panel").waitFor();
    assert(paths.some(p => p.includes("/MomentsPanel-")));
    await sidebarAction("空间动态").click();
    await workspace();
    await openSettings();
    await snap("settings-light");
    const preview = el(".cy-message-typography-preview");
    const box = await preview.boundingBox();
    assert(box && box.y + box.height <= desktop.height, "preview below the fold");
    const font = () => preview.evaluate(node => getComputedStyle(node).fontSize);
    const before = await font();
    await el('.cy-appearance__grid [role="slider"]').press("ArrowRight");
    await delay(320);
    assert.notEqual(await font(), before);
    await setTheme(2, "charcoal-pink");
    await snap("settings-dark");
    await page.keyboard.press("Control+k");
    await el(".cy-settings-search input").fill("字体");
    await page.keyboard.press("ArrowDown");
    await snap("search-dark");
    await page.keyboard.press("Escape");
    await el(".cy-settings-search input").waitFor({ state: "hidden" });
    await el(".cy-settings-back").click();
    await workspace();
    await snap("workspace-dark");
    await openBrowser("dark", true);
    for (const width of [760, 390, 320]) {
      await page.setViewportSize({ width, height: width === 320 ? 672 : 844 });
      await snap("phone-" + width);
      await checkControls();
    }
    await page.setViewportSize(mobile);
    await openSettings();
    await snap("phone-settings");
    await el(".cy-web-settings-toggle").click();
    await snap("phone-drawer");
    await page.keyboard.press("Escape");
    await el(".cy-settings-page.is-mobile-nav-open").waitFor({ state: "detached" });
    await el(".cy-web-settings-toggle").click();
    await page.locator(".cy-settings-nav-item").filter({ hasText: "工具开关" }).first().click();
    await el(".tool-panel__quick-actions").waitFor();
    for (const width of [320, mobile.width]) {
      await page.setViewportSize({ width, height: mobile.height });
      const layout = await page.evaluate(() => [".tool-panel__quick-actions", ".tool-panel__tabs"].map(selector => {
        const row = document.querySelector(selector);
        const hint = row.querySelector(":scope > span").getBoundingClientRect();
        const actions = Array.from(row.querySelectorAll("button"), button => button.getBoundingClientRect());
        return {
          hintRatio: hint.width / row.clientWidth,
          belowControls: actions.every(b => b.bottom <= hint.top && b.height >= 34),
          fits: row.scrollWidth <= row.clientWidth + 1,
        };
      }));
      for (const row of layout) {
        assert(row.fits && row.belowControls && row.hintRatio > 0.8, JSON.stringify({ width, row }));
      }
    }
    await el(".cy-web-settings-toggle").click();
    await el(".cy-settings-back").click();
    await workspace();
    await el(".cy-web-auth__bar button").click();
    await el("#web-password").waitFor();
    assert.equal(await el("#web-password").inputValue(), "");
    await snap("phone-login");
    await page.setViewportSize(desktop);
    const authColors = () => el(".cy-web-auth__card").evaluate(card => ({
      page: getComputedStyle(document.documentElement).backgroundColor,
      card: getComputedStyle(card).backgroundColor,
    }));
    await el('html[data-ui-theme="charcoal-pink"]').waitFor();
    await snap("login-dark");
    const dark = await authColors();
    await page.emulateMedia({ colorScheme: "light" });
    await el('html[data-ui-theme="pearl-white"]').waitFor();
    await snap("login-light");
    const light = await authColors();
    assert.notEqual(dark.page, light.page);
    assert.notEqual(dark.card, light.card);
    await el('input[autocomplete="username"]').fill(credentials.username);
    await el("#web-password").fill(credentials.password);
    await el(".cy-web-auth__submit").click();
    await workspace();
    await el('html[data-ui-theme="charcoal-pink"]').waitFor();
    assert(sockets.length >= 2);
    assert.deepEqual(results.errors, []);
    console.log("Web UI passed", results.captures.length, "screens", results.layout.map(l => l.width));
  } finally {
    await context.close();
    await writeFile(path.join(out, "ui.json"), JSON.stringify(results, null, 2));
  }
});
