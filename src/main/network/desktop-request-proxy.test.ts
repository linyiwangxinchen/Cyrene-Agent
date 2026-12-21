import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDesktopRequestProxy } from "./desktop-request-proxy";
import { PROXY_PROBE_URL } from "./node-request-proxy";

const servers: http.Server[] = [];
const sockets = new Set<Duplex>();
let controller: ReturnType<typeof createDesktopRequestProxy> | undefined;
const original = { fetch, http: http.globalAgent, https: https.globalAgent };

afterEach(async () => {
  controller?.dispose();
  controller = undefined;
  vi.unstubAllGlobals();
  for (const s of sockets) s.destroy();
  sockets.clear();
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
  expect(fetch).toBe(original.fetch);
  expect(http.globalAgent).toBe(original.http);
  expect(https.globalAgent).toBe(original.https);
});

async function listen(server: http.Server, host = "127.0.0.1") {
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  return (server.address() as AddressInfo).port;
}

async function proxy(label: string, reply?: (socket: Duplex) => void) {
  const server = http.createServer();
  const calls: string[] = [];
  server.on("connect", (request, socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.once("data", () => {
      calls.push(request.url!);
      if (reply) return reply(socket);
      socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${label.length}\r\nConnection: close\r\n\r\n${label}`);
    });
  });
  const port = await listen(server);
  return { calls, server, port, rule: "PROXY 127.0.0.1:" + port };
}

async function start(resolveProxy: (url: string) => Promise<string>, env: NodeJS.ProcessEnv = {}, reload = async () => {}) {
  const log = { info: vi.fn(), warn: vi.fn() };
  controller = createDesktopRequestProxy({ resolveProxy, env, reload, log });
  await controller.start();
  return log;
}

async function direct(host = "127.0.0.2") {
  const calls: string[] = [];
  const port = await listen(http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    calls.push(body);
    res.end("DIRECT");
  }), host);
  return { url: `http://${host}:${port}`, calls };
}

const post = { method: "POST", body: "synthetic" };
const send = (url: string, options: RequestInit = post) =>
  fetch(url, { signal: AbortSignal.timeout(4_000), ...options }).then(r => r.text());

describe("桌面端运行时切换系统代理", () => {
  it.each([true, false])("启动时已开启=%s，反复切换代理、端口和直连，旧代理关闭后立即恢复", async enabled => {
    const a = await proxy("A"), b = await proxy("B"), target = await direct();
    let rule = enabled ? a.rule : "DIRECT";
    await start(async () => rule);
    expect(await send(target.url)).toBe(enabled ? "A" : "DIRECT");
    rule = a.rule;
    expect(await send(target.url)).toBe("A");
    rule = b.rule;
    expect(await send(target.url)).toBe("B");
    await new Promise<void>(resolve => a.server.close(() => resolve()));
    rule = "DIRECT";
    expect(await send(target.url)).toBe("DIRECT");
    rule = b.rule;
    expect(await send(target.url)).toBe("B");
    rule = "DIRECT";
    expect(await send(target.url)).toBe("DIRECT");
    expect(a.calls).toHaveLength(enabled ? 2 : 1);
    expect(b.calls).toHaveLength(2);
    expect(target.calls).toEqual(Array(enabled ? 2 : 3).fill(post.body));
  });

  it("按各自目标地址分流，同时发送不会串线，解析器看不到查询参数", async () => {
    const target = await direct(), second = await direct(), p = await proxy("PAC");
    const lookup = vi.fn(async (url: string) => url === target.url + "/" ? p.rule : "DIRECT");
    await start(lookup);
    const data = await Promise.all([
      send(target.url + "/v1/responses?key=not-for-pac"), send(second.url),
      fetch(new Request(target.url + "/models")).then(r => r.text()),
    ]);
    expect(data).toEqual(["PAC", "DIRECT", "PAC"]);
    expect(lookup.mock.calls.flat()).toEqual([PROXY_PROBE_URL, target.url + "/", second.url + "/"]);
    expect(target.calls).toEqual([]);
  });

  it("切回直连不会中断仍在流式输出的旧请求", async () => {
    let finish!: () => void;
    const p = await proxy("stream", socket => {
      socket.write("HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nabc");
      finish = () => { socket.end("def"); };
    });
    const target = await direct();
    let rule = p.rule;
    await start(async () => rule);
    const stream = await fetch(target.url, { ...post, signal: AbortSignal.timeout(4000) });
    rule = "DIRECT";
    expect(await send(target.url)).toBe("DIRECT");
    finish();
    expect(await stream.text()).toBe("abcdef");
    expect(p.calls).toHaveLength(1);
  });

  it.each(["error", "follow"] as const)("上一次查询后代理刚好退出，未建立连接时按刷新后的线路发送一次 (%s)", async redirect => {
    const old = await proxy("old"), target = await direct();
    await new Promise<void>(resolve => old.server.close(() => resolve()));
    let rule = old.rule;
    const reload = vi.fn(async () => { rule = "DIRECT"; });
    await start(async () => rule, {}, reload);
    expect(await send(target.url, { ...post, redirect })).toBe("DIRECT");
    expect(target.calls).toEqual(["synthetic"]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("已送达的 POST 重定向到失效端口，不重复提交原请求", async () => {
    const old = await proxy("old");
    await new Promise<void>(resolve => old.server.close(() => resolve()));
    let submitted = 0;
    const port = await listen(http.createServer((_req, res) => {
      submitted++;
      res.writeHead(307, { Location: "http://127.0.0.2:" + old.port + "/refused" }).end();
    }), "127.0.0.2");
    const reload = vi.fn(async () => {});
    await start(async () => "DIRECT", {}, reload);
    await expect(send("http://127.0.0.2:" + port)).rejects.toThrow();
    expect(submitted).toBe(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("普通请求已经有响应时不重试，即使代理随后切换", async () => {
    const target = await direct();
    const reload = vi.fn(async () => {});
    const port = await listen(http.createServer((_req, res) => {
      res.writeHead(503).end("busy");
    }), "127.0.0.2");
    await start(async () => "DIRECT", {}, reload);
    expect(await send("http://127.0.0.2:" + port)).toBe("busy");
    expect(await send(target.url)).toBe("DIRECT");
    expect(reload).not.toHaveBeenCalled();
  });

  it("系统仍指定失效代理时不绕过它，不重复发送", async () => {
    const old = await proxy("old"), target = await direct();
    await new Promise<void>(resolve => old.server.close(() => resolve()));
    const reload = vi.fn(async () => {});
    await start(async () => old.rule, {}, reload);
    await expect(send(target.url, { method: "GET" })).rejects.toThrow();
    expect(reload).toHaveBeenCalledOnce();
    expect(target.calls).toEqual([]);
  });

  it("已经送达代理的 POST 被断开时不会重放", async () => {
    const old = await proxy("old", socket => socket.destroy()), target = await direct();
    const reload = vi.fn(async () => {});
    await start(async () => old.rule, {}, reload);
    await expect(send(target.url)).rejects.toThrow();
    expect(old.calls).toHaveLength(1);
    expect(target.calls).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });

  it("取消一个等待中的请求，其他请求共用的解析仍能完成", async () => {
    const waiting = Promise.withResolvers<string>(), target = await direct();
    const lookup = vi.fn(async (url: string) => url === PROXY_PROBE_URL ? "DIRECT" : waiting.promise);
    await start(lookup);
    const abort = new AbortController();
    const cancelled = send(target.url, { ...post, signal: abort.signal });
    const pending = send(target.url);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    waiting.resolve("DIRECT");
    expect(await pending).toBe("DIRECT");
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(target.calls).toEqual(["synthetic"]);
  });

  it("系统代理、显式代理与本地服务绕过规则互不覆盖", async () => {
    const p = await proxy("env"), target = await direct(), local = await direct("127.0.0.1");
    const resolve = vi.fn(async () => "DIRECT");
    const value = "http://127.0.0.1:" + p.port;
    await start(resolve, { HTTP_PROXY: value, HTTPS_PROXY: value });
    await controller!.refresh();
    expect(await send(local.url)).toBe("DIRECT");
    expect(await send(target.url)).toBe("env");
    expect(resolve).not.toHaveBeenCalled();
  });

  it("按本机地址和 NO_PROXY 绕过，窗口激活后同步传统 http 请求", async () => {
    const p = await proxy("system"), target = await direct(), local = await direct("127.0.0.1");
    let rule = "DIRECT";
    const resolve = vi.fn(async () => rule);
    await start(resolve, { NO_PROXY: "127.0.0.2" });
    rule = p.rule;
    await controller!.refresh();
    expect(http.globalAgent).not.toBe(original.http);
    expect(https.globalAgent).not.toBe(original.https);
    expect(await send(local.url)).toBe("DIRECT");
    expect(await send(target.url)).toBe("DIRECT");
    expect(resolve).not.toHaveBeenCalledWith(local.url + "/");
    expect(p.calls).toEqual([]);
    rule = "DIRECT";
    await controller!.refresh();
    expect(http.globalAgent).toBe(original.http);
    expect(https.globalAgent).toBe(original.https);
  });

  it("退出时即使解析仍在进行，也不会重新安装代理或发出请求", async () => {
    const waiting = Promise.withResolvers<string>(), target = await direct();
    await start(async url => url === PROXY_PROBE_URL ? "DIRECT" : waiting.promise);
    const pending = send(target.url);
    controller!.dispose();
    waiting.resolve("DIRECT");
    await expect(pending).rejects.toThrow("网络服务已停止");
    expect(target.calls).toEqual([]);
  });

  it("网络切换期间第一次解析失败，在发出请求前刷新一次", async () => {
    const target = await direct(), p = await proxy("current");
    let switching = true;
    const reload = vi.fn(async () => { switching = false; });
    await start(async url => {
      if (url === PROXY_PROBE_URL) return "DIRECT";
      if (switching) throw new Error("ERR_NETWORK_CHANGED");
      return p.rule;
    }, {}, reload);
    expect(await send(target.url)).toBe("current");
    expect(p.calls).toHaveLength(1);
    expect(target.calls).toEqual([]);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("不泄露代理凭据，解析失败不会导致请求自行直连", async () => {
    const target = await direct();
    const log = await start(async () => { throw new Error("http://name:test-credential@proxy.invalid"); });
    await expect(send(target.url)).rejects.toThrow("暂时无法读取系统代理");
    expect(target.calls).toEqual([]);
    expect(JSON.stringify([log.info.mock.calls, log.warn.mock.calls])).not.toContain("test-credential");
  });
});
