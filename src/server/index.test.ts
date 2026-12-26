import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import { brotliCompressSync, gzipSync } from "node:zlib";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { createWebServer, isWebCoreChannelAllowed, MAX_CORE_FILE_BYTES, resolveAuthorizedWebPath, type WebServerHandle, validateCoreDirectoryEntryCount, validateCoreFileTransferSize } from "./index";
import { IPC } from "../shared/ipc-channels";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function startFixture(): Promise<{ handle: WebServerHandle; base: string; dataDir: string; staticRoot: string }> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-"));
  const staticRoot = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-static-"));
  temporaryDirectories.push(dataDir, staticRoot);
  await mkdir(path.join(staticRoot, "web"), { recursive: true });
  await writeFile(path.join(staticRoot, "web", "index.html"), "<main id=cyrene-web-root></main>");
  await writeFile(path.join(staticRoot, "asset.txt"), "asset");
  await writeFile(path.join(staticRoot, "animation.gif"), "GIF89a");

  const handle = createWebServer({
    sharedCore: false, // Migration regression fixture; shared runtime is exercised by verify:shared-core.
    dataDir,
    staticRoot,
    setupToken: "fixture-setup-token",
    secureCookies: false,
    logger: { info() {}, warn() {}, error() {} },
  });
  await new Promise<void>((resolve) => handle.server.listen(0, "127.0.0.1", resolve));
  const address = handle.server.address();
  if (!address || typeof address === "string") throw new Error("fixture server did not bind a TCP port");
  return { handle, base: `http://127.0.0.1:${address.port}`, dataDir, staticRoot };
}

async function closeFixture(handle: WebServerHandle): Promise<void> {
  await handle.close();
}

describe("Web static file delivery", () => {
  it("negotiates sidecars, keeps the original MIME and scopes validators to the selected encoding", async () => {
    const { handle, base, staticRoot } = await startFixture();
    try {
      const file = path.join(staticRoot, "assets", "app-12345678.js");
      const source = "console.log('昔涟');\n".repeat(200);
      const br = brotliCompressSync(source);
      const gz = gzipSync(source);
      await mkdir(path.dirname(file));
      await writeFile(file, source);
      await writeFile(file + ".br", br);
      await writeFile(file + ".gz", gz);
      const read = (accept: string, extra = {}, method = "GET") => fetch(base + "/assets/app-12345678.js", {
        method, headers: { "Accept-Encoding": accept, ...extra },
      });
      const compressed = await read("gzip, br");
      expect(compressed.headers.get("content-encoding")).toBe("br");
      expect(compressed.headers.get("content-type")).toMatch(/javascript/);
      expect(compressed.headers.get("content-length")).toBe(String(br.length));
      expect(compressed.headers.get("vary")).toBe("Accept-Encoding");
      expect(compressed.headers.get("cache-control")).toContain("immutable");
      expect(await compressed.text()).toBe(source);
      const etag = compressed.headers.get("etag")!;
      const cached = await read("br", { "If-None-Match": '"old", W/' + etag });
      expect(cached.status).toBe(304);
      expect(cached.headers.get("etag")).toBe(etag);
      expect(cached.headers.get("vary")).toBe("Accept-Encoding");
      const gzip = await read("BR;q=0.4, gzip;q=1", { "If-None-Match": etag });
      expect(gzip.headers.get("content-encoding")).toBe("gzip");
      expect(gzip.headers.get("content-length")).toBe(String(gz.length));
      expect(gzip.headers.get("etag")).not.toBe(etag);
      expect(await gzip.text()).toBe(source);
      const plain = await read("br;q=0,gzip;q=0,*;q=1", { "If-None-Match": etag });
      expect(plain.headers.get("content-encoding")).toBeNull();
      expect(plain.headers.get("vary")).toBe("Accept-Encoding");
      expect(plain.headers.get("etag")).not.toBe(etag);
      expect(await plain.text()).toBe(source);
      expect((await read("*;q=0")).status).toBe(406);
      const head = await read("gzip", {}, "HEAD");
      expect(head.headers.get("content-length")).toBe(String(gz.length));
      expect(await head.text()).toBe("");
      await rm(file + ".br");
      expect((await read("br,gzip")).headers.get("content-encoding")).toBe("gzip");
      expect((await read("br, identity;q=0")).status).toBe(406);
      expect((await fetch(base + "/assets/app-12345678.js.gz")).status).toBe(404);
    } finally { await closeFixture(handle); }
  });

  it("revalidates SPA entry, caches stable images for one day and leaves APIs private", async () => {
    const { handle, base, staticRoot } = await startFixture();
    try {
      await mkdir(path.join(staticRoot, "avatars"));
      await writeFile(path.join(staticRoot, "avatars/cyrene-avatar.webp"), "avatar");
      const avatar = await fetch(base + "/avatars/cyrene-avatar.webp");
      expect(avatar.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
      expect(avatar.headers.get("content-type")).toBe("image/webp");
      await writeFile(path.join(staticRoot, "web/index.html.gz"), gzipSync("<main id=cyrene-web-root></main>"));
      const page = await fetch(base + "/workspace", { headers: { "Accept-Encoding": "gzip" } });
      expect(page.headers.get("cache-control")).toBe("no-cache");
      expect(page.headers.get("content-encoding")).toBe("gzip");
      expect(await page.text()).toContain("cyrene-web-root");
      const status = await fetch(base + "/api/auth/status");
      expect(status.headers.get("cache-control")).not.toContain("public");
      expect(status.headers.get("content-encoding")).toBeNull();
    } finally { await closeFixture(handle); }
  });
});

describe("legacy web data migration regression", () => {
  it("uses a default-deny Web IPC allowlist", () => {
    expect(isWebCoreChannelAllowed("invoke", "agui:run")).toBe(true);
    expect(isWebCoreChannelAllowed("send", "toast:clicked")).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", "window:close")).toBe(false);
    expect(isWebCoreChannelAllowed("invoke", "gmail:get-status")).toBe(false);
    expect(isWebCoreChannelAllowed("invoke", "tts:upload")).toBe(false);
    expect(isWebCoreChannelAllowed("invoke", "tts:synthesize")).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.TTS_LIST_GSVI_MODELS)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.TTS_SYNTHESIZE_GSVI)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.OPEN_EXTERNAL)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", "web:asr-transcribe")).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.CALL_OPEN)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.CHATS_OPEN_FOLDER)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.REVIEW_CONFIRM_DELIVERY)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", IPC.SECURITY_GET_STATE)).toBe(true);
    for (const channel of [IPC.SECURITY_REQUEST_ELEVATION, IPC.SECURITY_REVOKE_ELEVATION, IPC.SECURITY_RESTART]) {
      expect(isWebCoreChannelAllowed("invoke", channel)).toBe(false);
      expect(isWebCoreChannelAllowed("send", channel)).toBe(false);
    }
    expect(isWebCoreChannelAllowed("send", IPC.REVIEW_CONFIRM_DELIVERY)).toBe(false);
    expect(isWebCoreChannelAllowed("invoke", IPC.MUSIC_IMPORT_LOCAL_TRACKS)).toBe(true);
    expect(isWebCoreChannelAllowed("invoke", "unknown:channel")).toBe(false);
    expect(isWebCoreChannelAllowed("invoke", IPC.APP_RUNTIME_IPC_READY)).toBe(false);
    expect(isWebCoreChannelAllowed("send", IPC.CHATS_REACT_READY)).toBe(false);
    expect(isWebCoreChannelAllowed("send", "agui:run")).toBe(false);
  });

  it("enforces bounded Web file responses", () => {
    expect(() => validateCoreDirectoryEntryCount(2_000)).not.toThrow();
    expect(() => validateCoreDirectoryEntryCount(2_001)).toThrow("CORE_DIRECTORY_TOO_LARGE");
    expect(() => validateCoreFileTransferSize(MAX_CORE_FILE_BYTES + 1, MAX_CORE_FILE_BYTES + 1, false)).toThrow("CORE_FILE_TOO_LARGE");
    expect(() => validateCoreFileTransferSize(MAX_CORE_FILE_BYTES + 1, 1024, true)).not.toThrow();
    expect(() => validateCoreFileTransferSize(MAX_CORE_FILE_BYTES + 1, MAX_CORE_FILE_BYTES + 1, true)).toThrow("CORE_FILE_TOO_LARGE");
  });

  it("keeps Web file paths inside dataDir or bound workspaces", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-path-data-"));
    const workspace = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-path-workspace-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-path-outside-"));
    temporaryDirectories.push(dataDir, workspace, outside);
    await writeFile(path.join(dataDir, "ok.txt"), "ok");
    await writeFile(path.join(workspace, "workspace.txt"), "workspace");
    await writeFile(path.join(outside, "secret.txt"), "secret");

    const resolved = await resolveAuthorizedWebPath(path.join(dataDir, "ok.txt"), dataDir, [workspace]);
    expect(resolved.path).toBe(path.join(dataDir, "ok.txt"));
    await expect(resolveAuthorizedWebPath(path.join(outside, "secret.txt"), dataDir, [workspace])).rejects.toThrow("CORE_PATH_FORBIDDEN");
    await expect(resolveAuthorizedWebPath(path.join(dataDir, "..", path.basename(outside), "secret.txt"), dataDir, [workspace])).rejects.toThrow("CORE_PATH_FORBIDDEN");
    const link = path.join(dataDir, "link");
    let linkCreated = false;
    try {
      const target = path.join(dataDir, "target");
      await mkdir(target);
      await writeFile(path.join(target, "secret.txt"), "secret");
      await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
      linkCreated = true;
    } catch {
      // Creating symlinks may be disabled on Windows CI; traversal coverage above remains portable.
    }
    if (linkCreated) await expect(resolveAuthorizedWebPath(path.join(link, "secret.txt"), dataDir, [workspace])).rejects.toThrow("CORE_SYMLINK_FORBIDDEN");
  });

  it("resolves thinking from the chosen model profile, saves it, and emits only scoped changes", async () => {
    const fixture = await startFixture();
    let socket: WebSocket | undefined;
    try {
      const credentials = JSON.stringify({ username: "admin", password: "123456" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { "Content-Type": "application/json", "X-Cyrene-Setup-Token": "fixture-setup-token" }, body: credentials });
      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: credentials });
      const headers = { "Content-Type": "application/json", cookie: login.headers.get("set-cookie")!.split(";", 1)[0] };
      const request = async (route: string, method: string, body: unknown) => {
        const response = await fetch(`${fixture.base}${route}`, { method, headers, body: JSON.stringify(body) });
        expect(response.status).toBeLessThan(300); return response.json();
      };
      const events: any[] = [];
      socket = new WebSocket(`${fixture.base.replace("http", "ws")}/ws`, { headers });
      await new Promise<void>((resolve, reject) => { socket!.once("message", () => resolve()); socket!.once("error", reject); });
      socket.on("message", value => events.push(JSON.parse(String(value))));
      const profile = { id: "gpt", provider: "ChatGPT（OpenAI）", baseUrl: "https://example.com/v1", model: "gpt-4o", models: ["gpt-4o", "gpt-6.1-sol"], explicitTransport: "responses" };
      await request("/api/model-profiles", "PUT", { profiles: [profile], defaultModelProfileId: "gpt" });
      await request("/api/settings/config", "PATCH", { thinkingOverride: -1 });
      const state = await request("/api/models/reasoning", "POST", { modelProfileId: "gpt", model: "gpt-6.1-sol" });
      expect(state).toMatchObject({ providerId: "chatgpt", model: "gpt-6.1-sol", thinkingOverride: 0, modelProfileId: "gpt" });
      await request("/api/models/reasoning", "PATCH", { modelProfileId: "gpt", providerKey: profile.provider, preference: { mode: "on", effort: "high" } });
      expect(await request("/api/models/reasoning", "POST", { modelProfileId: "gpt", model: "gpt-6.1-sol" })).toMatchObject({ preference: { mode: "on", effort: "high" } });
      const settings = await (await fetch(`${fixture.base}/api/model-profiles`, { headers })).json() as any;
      const preview = await request("/api/models/preview", "POST", { ...settings.profiles[0], model: "gpt-6.1-sol" });
      expect(preview.reasoning).toMatchObject({ effort: "high" });
      const session = await request("/api/chat/sessions", "POST", { mode: "chat" });
      await request(`/api/chat/sessions/${session.id}`, "PATCH", { modelProfileId: "gpt", model: "gpt-6.1-sol" });
      expect(await request("/api/models/reasoning", "POST", { sessionId: session.id })).toMatchObject({ model: "gpt-6.1-sol", thinkingOverride: 0 });
      await vi.waitFor(() => expect(events.filter(event => event.type === "CHAT_SESSIONS_CHANGED")).toHaveLength(2));
      expect(events.filter(event => event.type === "SETTINGS_CHANGED")).toHaveLength(3);
      expect(events.filter(event => event.type === "SIDEBAR_CHANGED")).toHaveLength(0);
    } finally { socket?.terminate(); await closeFixture(fixture.handle); }
  });
  it("keeps legacy Web reasoning state and preview aligned with official Gemini forwarding", async () => {
    const fixture = await startFixture();
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 11, 1));
    try {
      const credentials = JSON.stringify({ username: "admin", password: "123456" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { "Content-Type": "application/json", "X-Cyrene-Setup-Token": "fixture-setup-token" }, body: credentials });
      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: credentials });
      const headers = { "Content-Type": "application/json", cookie: login.headers.get("set-cookie")!.split(";", 1)[0] };
      const request = async (route: string, method: string, body: unknown) => {
        const response = await fetch(`${fixture.base}${route}`, { method, headers, body: JSON.stringify(body) });
        expect(response.status).toBeLessThan(300);
        return response.json();
      };
      const profile = {
        id: "gemini", provider: "Gemini（Google）", model: "gemini-2.5-flash",
        models: ["gemini-2.5-flash"], explicitTransport: "openai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", reasoning: { mode: "off" },
      };
      await request("/api/model-profiles", "PUT", { profiles: [profile], defaultModelProfileId: profile.id });
      expect(await request("/api/models/reasoning", "POST", { modelProfileId: profile.id })).toMatchObject({
        model: profile.model, reasoningModel: "gemini-3.5-flash-lite", preference: { mode: "off" },
      });
      expect(await request("/api/models/preview", "POST", profile)).toMatchObject({ model: profile.model, reasoning_effort: "minimal" });

      const relay = { ...profile, baseUrl: "https://relay.example/v1" };
      await request("/api/model-profiles", "PUT", { profiles: [relay], defaultModelProfileId: profile.id });
      const state = await request("/api/models/reasoning", "POST", { modelProfileId: profile.id });
      expect(state).not.toHaveProperty("reasoningModel");
      expect(state).toMatchObject({ model: profile.model, preference: { mode: "off" } });
      expect(await request("/api/models/preview", "POST", relay)).toMatchObject({ model: profile.model, reasoning_effort: "none" });
    } finally {
      now.mockRestore();
      await closeFixture(fixture.handle);
    }
  });

  it("protects bootstrap with the setup token and authenticates with a cookie", async () => {
    const fixture = await startFixture();
    try {
      const jsonHeaders = { "Content-Type": "application/json" };
      const body = JSON.stringify({ username: "admin", password: "a sufficiently long password" });
      expect((await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: jsonHeaders, body })).status).toBe(403);
      expect((await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { ...jsonHeaders, "X-Cyrene-Setup-Token": "fixture-setup-token" }, body })).status).toBe(201);

      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body });
      expect(login.status).toBe(200);
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      expect(cookie).toBeTruthy();
      const me = await fetch(`${fixture.base}/api/auth/me`, { headers: { cookie: cookie! } });
      expect(await me.json()).toEqual({ ok: true, username: "admin" });
      expect((await fetch(`${fixture.base}/api/private`)).status).toBe(401);
    } finally {
      await closeFixture(fixture.handle);
    }
  });

  it("requires a challenge after repeated login failures", async () => {
    const fixture = await startFixture();
    try {
      const jsonHeaders = { "Content-Type": "application/json" };
      const good = JSON.stringify({ username: "admin", password: "a sufficiently long password" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { ...jsonHeaders, "X-Cyrene-Setup-Token": "fixture-setup-token" }, body: good });
      const bad = JSON.stringify({ username: "admin", password: "wrong password" });
      expect((await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body: bad })).status).toBe(401);
      expect((await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body: bad })).status).toBe(401);
      const challenge = await (await fetch(`${fixture.base}/api/auth/challenge`)).json() as { challengeId: string; captchaRequired: boolean; captchaImage: string };
      expect(challenge.captchaRequired).toBe(true);
      const svg = decodeURIComponent(challenge.captchaImage.split(",", 2)[1]);
      const answer = /<text[^>]*>([^<]+)<\/text>/.exec(svg)?.[1]?.replace(/\s/g, "");
      expect(answer).toMatch(/^[A-F0-9]{5}$/);
      const login = await fetch(`${fixture.base}/api/auth/login`, {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ username: "admin", password: "a sufficiently long password", challengeId: challenge.challengeId, captcha: answer }),
      });
      expect(login.status).toBe(200);
    } finally {
      await closeFixture(fixture.handle);
    }
  });

  it("serves the Web SPA and falls back for extensionless routes", async () => {
    const fixture = await startFixture();
    try {
      expect(fixture.handle.server.keepAliveTimeout).toBe(60_000);
      expect(fixture.handle.server.headersTimeout).toBe(65_000);
      expect((await fetch(`${fixture.base}/`)).status).toBe(200);
      expect(await (await fetch(`${fixture.base}/`)).text()).toContain("cyrene-web-root");
      expect(await (await fetch(`${fixture.base}/asset.txt`)).text()).toBe("asset");
      expect((await fetch(`${fixture.base}/chat/session-1`)).status).toBe(200);
      expect((await fetch(`${fixture.base}/avatars/missing.png`)).status).toBe(404);
      expect((await fetch(`${fixture.base}/animation.gif`)).headers.get("content-type")).toContain("image/gif");
      const asset = await fetch(`${fixture.base}/asset.txt`);
      expect(asset.headers.get("cache-control")).toBe("no-cache");
      expect(asset.headers.get("etag")).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
      expect(asset.headers.get("last-modified")).toBeTruthy();
      expect((await fetch(`${fixture.base}/asset.txt`, { headers: { "If-None-Match": asset.headers.get("etag") || "" } })).status).toBe(304);
      const index = await fetch(`${fixture.base}/`);
      expect((await fetch(`${fixture.base}/`, { headers: { "If-Modified-Since": index.headers.get("last-modified") || "" } })).status).toBe(304);
    } finally {
      await closeFixture(fixture.handle);
    }
  });

  it("only upgrades authenticated WebSocket clients", async () => {
    const fixture = await startFixture();
    try {
      const jsonHeaders = { "Content-Type": "application/json" };
      const body = JSON.stringify({ username: "admin", password: "a sufficiently long password" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { ...jsonHeaders, "X-Cyrene-Setup-Token": "fixture-setup-token" }, body });
      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body });
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      const message = await new Promise<string>((resolve, reject) => {
        const socket = new WebSocket(`${fixture.base.replace("http", "ws")}/ws`, { headers: { cookie } });
        const timer = setTimeout(() => reject(new Error("websocket timeout")), 3_000);
        socket.on("message", (data) => { clearTimeout(timer); socket.close(); resolve(data.toString()); });
        socket.on("error", reject);
      });
      expect(JSON.parse(message)).toMatchObject({ type: "ready", authenticated: true, clientToken: expect.any(String) });
    } finally {
      await closeFixture(fixture.handle);
    }
  });

  it("persists sessions, pending messages, settings, and an AG-UI response", async () => {
    const fixture = await startFixture();
    try {
      const jsonHeaders = { "Content-Type": "application/json" };
      const credentials = JSON.stringify({ username: "admin", password: "123456" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { ...jsonHeaders, "X-Cyrene-Setup-Token": "fixture-setup-token" }, body: credentials });
      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body: credentials });
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      const auth = { ...jsonHeaders, cookie: cookie! };
      const created = await fetch(`${fixture.base}/api/chat/sessions`, { method: "POST", headers: auth, body: JSON.stringify({ mode: "work" }) });
      const session = await created.json() as { id: string };
      await fetch(`${fixture.base}/api/chat/sessions/${session.id}/pending`, { method: "POST", headers: auth, body: JSON.stringify({ id: "user-1", rawContent: "hello", visibleContent: "hello" }) });
      const claim = await fetch(`${fixture.base}/api/chat/sessions/${session.id}/claim`, { method: "POST", headers: auth });
      expect((await claim.json()).claimed).toBe(true);
      const run = await fetch(`${fixture.base}/api/agui/run`, { method: "POST", headers: auth, body: JSON.stringify({ sessionId: session.id, assistantTurnId: "assistant-1", currentUser: { text: "hello" } }) });
      expect((await run.json()).success).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 500));
      const read = await fetch(`${fixture.base}/api/chat/sessions/${session.id}`, { headers: auth });
      const persisted = await read.json() as { messages: Array<{ content: string }> };
      expect(persisted.messages.some((message) => message.content.includes("尚未配置模型"))).toBe(true);
      expect(persisted.messages.some((message) => message.content.includes("Linux Web 运行时已接管"))).toBe(false);
      const settings = await fetch(`${fixture.base}/api/settings/general`, { method: "PATCH", headers: auth, body: JSON.stringify({ language: "en" }) });
      expect((await settings.json()).general.language).toBe("en");
    } finally {
      await closeFixture(fixture.handle);
    }
  });

  it("persists Linux feature state and exposes workspace feature contracts", async () => {
    const fixture = await startFixture();
    try {
      const jsonHeaders = { "Content-Type": "application/json" };
      const credentials = JSON.stringify({ username: "admin", password: "123456" });
      await fetch(`${fixture.base}/api/auth/bootstrap`, { method: "POST", headers: { ...jsonHeaders, "X-Cyrene-Setup-Token": "fixture-setup-token" }, body: credentials });
      const login = await fetch(`${fixture.base}/api/auth/login`, { method: "POST", headers: jsonHeaders, body: credentials });
      const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
      const auth = { ...jsonHeaders, cookie: cookie! };
      const memory = await fetch(`${fixture.base}/api/memory`, { method: "PATCH", headers: auth, body: JSON.stringify({ l0: { preferredName: "验收" } }) });
      expect((await memory.json()).l0.preferredName).toBe("验收");
      const collectionResponse = await fetch(`${fixture.base}/api/knowledge/collections`, { method: "POST", headers: auth, body: JSON.stringify({ name: "fixture" }) });
      const collection = await collectionResponse.json() as { id: string };
      const collectionPatch = await fetch(`${fixture.base}/api/knowledge/collections/${collection.id}`, { method: "PATCH", headers: auth, body: JSON.stringify({ enabled: true, paths: [{ path: fixture.dataDir, addedAt: Date.now() }] }) });
      expect((await collectionPatch.json()).enabled).toBe(true);
      const schedule = await fetch(`${fixture.base}/api/scheduler`, { method: "POST", headers: auth, body: JSON.stringify({ title: "fixture task", prompt: "test", schedule: { kind: "daily", timeOfDay: "08:00" } }) });
      expect((await schedule.json()).ok).toBe(true);
      const schedules = await fetch(`${fixture.base}/api/scheduler`, { headers: { cookie: cookie! } });
      expect((await schedules.json()).value.length).toBe(1);
      const channels = await fetch(`${fixture.base}/api/channels/config`, { method: "PATCH", headers: auth, body: JSON.stringify({ rateLimitPerUser: 7 }) });
      expect((await channels.json()).rateLimitPerUser).toBe(7);
      const skills = await fetch(`${fixture.base}/api/skills`, { headers: { cookie: cookie! } });
      expect(Array.isArray(await skills.json())).toBe(true);
    } finally {
      await closeFixture(fixture.handle);
    }
  });
});
