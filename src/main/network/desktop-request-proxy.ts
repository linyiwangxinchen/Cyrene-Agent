import http from "node:http";
import https from "node:https";
import type { EnvHttpProxyAgent } from "undici";
import {
  configureNodeRequestProxy, hasEnvProxy, noProxyWithLocal, PROXY_PROBE_URL,
  proxyEnvFromChromiumRules, type NodeRequestProxyLogger,
} from "./node-request-proxy";

interface DesktopProxyOptions {
  env: NodeJS.ProcessEnv;
  resolveProxy(url: string): Promise<string>;
  reload(): Promise<void>;
  log: NodeRequestProxyLogger;
}

type Route = { proxy: string; agent: EnvHttpProxyAgent };

// A caller cancelling a shared lookup must not cancel the other requests.
function waitFor<T>(task: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return task;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function canRetry(error: unknown, input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  const cause = (error as { cause?: NodeJS.ErrnoException } | null)?.cause;
  if (!cause?.code) return false;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return ["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENOTFOUND", "EAI_AGAIN",
      "ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"].includes(cause.code);
  }
  // Never replay an ambiguous model request, a consumed Request or a stream.
  // A refused TCP connection cannot have transmitted the POST body.
  return method === "POST" && cause.syscall === "connect" && cause.code === "ECONNREFUSED"
    && !(input instanceof Request && input.body)
    && (typeof init?.body === "string" || init?.body instanceof FormData);
}

/**
 * Resolve each destination before dispatch. System PAC rules can select different
 * proxies for simultaneous requests. Changing the process-wide dispatcher here
 * would also affect other chats, downloads and streams already in progress.
 */
export function createDesktopRequestProxy(options: DesktopProxyOptions) {
  const explicit = hasEnvProxy(options.env);
  const noProxy = noProxyWithLocal(options.env);
  const lookups = new Map<string, Promise<string | undefined>>();
  const routes = new Map<string, Route>();
  const originalHttp = http.globalAgent;
  const originalHttps = https.globalAgent;
  let installed: { http: http.Agent; https: https.Agent; proxy: string } | undefined;
  let restoreEnv: (() => void) | undefined;
  let originalFetch: typeof fetch;
  let reloading: Promise<void> | undefined;
  let running = false;
  let generation = 0;

  function resolve(origin: string): Promise<string | undefined> {
    const pending = lookups.get(origin);
    if (pending) return pending;
    const cycle = generation;
    const task = (async () => {
      // Never pass paths, query strings or credentials to the proxy resolver.
      const rules = await waitFor(options.resolveProxy(origin + "/"), AbortSignal.timeout(5_000));
      if (cycle !== generation && running) return resolve(origin);
      const parsed = proxyEnvFromChromiumRules(rules, options.env);
      return parsed && parsed !== "unsupported" ? parsed.proxy : undefined;
    })().finally(() => {
      if (lookups.get(origin) === task) lookups.delete(origin);
    });
    lookups.set(origin, task);
    return task;
  }

  function retire(origin: string): void {
    const old = routes.get(origin);
    if (!old) return;
    routes.delete(origin);
    // close() drains existing responses. destroy() would interrupt streaming.
    void old.agent.close().catch(() => {});
  }

  function route(origin: string, proxy?: string) {
    const previous = routes.get(origin);
    if (previous?.proxy === proxy) return previous?.agent;
    retire(origin);
    if (!proxy) return;
    if (routes.size >= 32) retire(routes.keys().next().value!);
    const { EnvHttpProxyAgent } = require("undici") as typeof import("undici");
    const agent = new EnvHttpProxyAgent({ httpProxy: proxy, httpsProxy: proxy, noProxy });
    routes.set(origin, { agent, proxy });
    return agent;
  }

  function reload(): Promise<void> {
    return reloading ??= (async () => {
      await waitFor(options.reload(), AbortSignal.timeout(5_000));
      generation++;
      lookups.clear();
      void refresh();
    })().finally(() => { reloading = undefined; });
  }

  async function currentRoute(origin: string, signal?: AbortSignal | null) {
    try {
      return await waitFor(resolve(origin), signal);
    } catch {
      signal?.throwIfAborted();
      if (!running) throw new Error("网络服务已停止");
      // Chromium may itself be switching networks. This is still before
      // dispatch, so refreshing here is safe even for a streaming upload.
      try {
        await waitFor(reload(), signal);
        return await waitFor(resolve(origin), signal);
      } catch {
        signal?.throwIfAborted();
        throw new Error("暂时无法读取系统代理，请检查网络和代理设置后重试");
      }
    }
  }

  const fetchCurrent: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const signal = init?.signal === undefined ? request?.signal : init.signal;
    signal?.throwIfAborted();
    const target = request?.url ?? String(input);
    if (!running || (init && "dispatcher" in init && init.dispatcher != null) || !URL.canParse(target)) {
      return originalFetch(input, init);
    }
    const { protocol, hostname, origin } = new URL(target);
    if (!["http:", "https:"].includes(protocol) || ["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
      return originalFetch(input, init);
    }

    let dispatches = 0;
    const mayFollow = (init?.method ?? request?.method)?.toUpperCase() === "POST"
      && (init?.redirect ?? request?.redirect ?? "follow") === "follow";
    const send = (proxy?: string) => {
      signal?.throwIfAborted();
      if (!running) throw new Error("网络服务已停止");
      const agent = route(origin, proxy);
      // A refused connection on a *redirect* does not prove that the first
      // server never saw the POST. Count dispatches without copying its body.
      const base = agent ?? (mayFollow ? (require("undici") as typeof import("undici")).getGlobalDispatcher() : undefined);
      const dispatcher = mayFollow && typeof base?.compose === "function"
        ? base.compose(dispatch => (opts, handler) => {
          dispatches++;
          return dispatch(opts, handler);
        })
        : agent;
      if (!dispatcher) return originalFetch(input, init);
      // Electron and our pinned Node 24 runtime speak Undici 7. @types/node 26
      // declares the incompatible Undici 8 handler signature for this option.
      return originalFetch(input, { ...init, dispatcher } as RequestInit);
    };
    const proxy = await currentRoute(origin, signal);
    try {
      return await send(proxy);
    } catch (error) {
      if (!running || signal?.aborted || (mayFollow && dispatches !== 1) || !canRetry(error, input, init)) throw error;
      // A toggle can race the first lookup. Only try once, and only if Chromium
      // explicitly selected another route. Never assume DIRECT on an error.
      let next: string | undefined;
      try {
        await waitFor(reload(), signal);
        next = await waitFor(resolve(origin), signal);
      } catch {
        signal?.throwIfAborted();
        throw error;
      }
      if (proxy === next) throw error;
      return send(next);
    }
  };

  function restoreAgents(): void {
    if (!installed) return;
    if (http.globalAgent === installed.http) http.globalAgent = originalHttp;
    if (https.globalAgent === installed.https) https.globalAgent = originalHttps;
    installed = undefined;
  }

  // Legacy http.request clients pick their agent synchronously. Keep their
  // default proxy in sync at startup, on window focus and after system resume.
  async function refresh(): Promise<void> {
    if (!running || explicit || noProxy === "*") return;
    try {
      const proxy = await resolve(new URL(PROXY_PROBE_URL).origin);
      if (!running || proxy === installed?.proxy) return;
      if (!proxy) {
        restoreAgents();
        options.log.info("Node HTTP 代理已切回直连");
        return;
      }
      const proxyEnv = { HTTP_PROXY: proxy, HTTPS_PROXY: proxy, NO_PROXY: noProxy, no_proxy: noProxy };
      installed = {
        proxy, http: new http.Agent({ keepAlive: true, timeout: 5000, proxyEnv }),
        https: new https.Agent({ keepAlive: true, timeout: 5000, proxyEnv }),
      };
      http.globalAgent = installed.http;
      https.globalAgent = installed.https;
      options.log.info("Node HTTP 代理已跟随系统设置");
    } catch {
      options.log.warn("读取系统代理失败，下次请求时会重新检查");
    }
  }

  return {
    async start() {
      if (running) return;
      running = true;
      if (explicit) {
        await configureNodeRequestProxy({
          ...options,
          setGlobalProxyFromEnv: env => { restoreEnv = http.setGlobalProxyFromEnv(env); },
        });
      } else if (noProxy !== "*") {
        originalFetch = globalThis.fetch;
        globalThis.fetch = fetchCurrent;
        await refresh();
      }
    },
    refresh,
    dispose() {
      running = false;
      generation++;
      if (globalThis.fetch === fetchCurrent) globalThis.fetch = originalFetch;
      restoreEnv?.();
      restoreEnv = undefined;
      restoreAgents();
      for (const origin of routes.keys()) retire(origin);
      lookups.clear();
    },
  };
}
