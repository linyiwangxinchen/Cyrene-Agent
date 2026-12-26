import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveAsset } from "../../shared/renderer-base";
import type { RealtimeState } from "./realtime-client";
import { installWebRuntimeGlobals, webAuth } from "./web-runtime";
import "../ui/tokens.css";
import "../ui/theme.css";
import "./auth.css";

type AuthState = Awaited<ReturnType<typeof webAuth.status>>;
type AuthChallenge = Awaited<ReturnType<typeof webAuth.challenge>>;
type Workspace = typeof import("./WebWorkspace").WebWorkspace;

// A hint fetches plain static bytes. It never imports a module, opens a socket,
// or reads settings. Never compete with the login request on a metered link.
function prefetchWorkspace() {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (connection?.saveData || /2g/.test(connection?.effectiveType ?? "")) return;
  for (const hint of document.querySelectorAll<HTMLMetaElement>('meta[name="cyrene-workspace-asset"]')) {
    if (hint.dataset.hinted) continue;
    const url = new URL(hint.content, document.baseURI);
    if (url.origin !== location.origin || !/^\/assets\/[\w.-]+\.(?:css|js)$/.test(url.pathname)) continue;
    const link = document.createElement("link");
    link.rel = "prefetch";
    link.as = url.pathname.endsWith(".css") ? "style" : "script";
    link.fetchPriority = "low";
    link.href = url.href;
    document.head.append(link);
    hint.dataset.hinted = "true";
  }
}

async function prepareWorkspace() {
  const initial = import("./core-transport").then(module => module.resumeCoreConnection());
  const [workspace] = await Promise.all([
    import("./WebWorkspace"),
    // Start the selected dictionary as soon as settings are available, even
    // while the large workbench modules are still in flight.
    Promise.all([initial, import("../react/i18n")])
      .then(([state, locale]) => locale.initUiLocale(state.general)),
    Promise.all([initial, import("../ui/theme"), installWebRuntimeGlobals()])
      .then(([state, theme]) => theme.bindUiTheme(state)),
    import("../react/features/chat/pages/ChatPage"),
  ]);
  return workspace.WebWorkspace;
}

function WorkspaceLoading({ error, retry }: { error: string; retry: () => void }) {
  return <main className="cy-web-loading" role="status" aria-live="polite">
    <div className="cy-web-loading__sidebar" aria-hidden="true"><i /><i /><i /><i /><i /></div>
    <div className="cy-web-loading__workspace">
      <div className="cy-web-loading__title" aria-hidden="true" />
      <div className="cy-web-loading__notice">
        <img src={resolveAsset("avatars/cyrene-avatar.webp")} alt="" width={64} height={64} />
        {error ? <><span role="alert">{error}</span><button type="button" onClick={retry}>重新连接</button></> : "正在进入工作区…"}
      </div>
      <div className="cy-web-loading__composer" aria-hidden="true"><i /><i /></div>
    </div>
  </main>;
}

function authErrorMessage(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  return ({
    HTTPS_REQUIRED: "远程登录必须使用 HTTPS，请通过 HTTPS 地址访问。",
    CAPTCHA_REQUIRED: "请填写正确的验证码。",
    LOGIN_RATE_LIMITED: "登录失败次数过多，请稍后再试。",
    INVALID_CREDENTIALS: "账号或密码错误。",
    SETUP_TOKEN_REQUIRED: "初始化令牌不正确，请检查服务启动日志。",
    ALREADY_INITIALIZED: "服务已完成初始化，请使用管理员账号登录。",
  } as Record<string, string>)[code] || (code || "请求失败");
}

const paths = {
  account: "M20 21v-2a5 5 0 0 0-5-5H9a5 5 0 0 0-5 5v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  lock: "M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2M12 14v3",
  key: "M14.5 13A5.5 5.5 0 1 0 11 9L3 17v4h4v-3h3v-3h2zM17 7h.01",
  show: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  hide: "M3 3l18 18M10 5q7-1 12 7l-2 3M6 6.8Q4 8 2 12q6 10 15 6M9 9a4 4 0 0 0 6 6",
  refresh: "M20 5v5h-5M4 19v-5h5M4 10a8 8 0 0 1 15-2M20 14a8 8 0 0 1-15 2",
  enter: "M4 12h15M13 5l7 7-7 7",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function WebAuthGate() {
  const [connection, setConnection] = useState<RealtimeState>("online");
  const [state, setState] = useState<AuthState | null>(null);
  const [Workspace, setWorkspace] = useState<Workspace | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [setupToken, setSetupToken] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [challenge, setChallenge] = useState<AuthChallenge | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);

  // The authenticated workspace owns its saved theme. The public form should
  // follow the OS again after logout or expiry, even without a page reload.
  const authenticated = Boolean(state?.authenticated);
  useLayoutEffect(() => {
    if (authenticated || !window.matchMedia) return;
    const scheme = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      document.documentElement.dataset.uiTheme = scheme.matches ? "charcoal-pink" : "pearl-white";
    };
    apply();
    scheme.addEventListener("change", apply);
    return () => scheme.removeEventListener("change", apply);
  }, [authenticated]);

  const leave = useCallback((next: AuthState) => {
    ++generation.current;
    setState(next);
    setWorkspace(null);
    setVisible(false);
    setPassword("");
    setSetupToken("");
    setCaptcha("");
    setChallenge(null);
  }, []);
  const enter = useCallback(async (next: AuthState) => {
    leave(next);
    setError("");
    if (!next.authenticated) return;
    const attempt = generation.current;
    try {
      const Loaded = await prepareWorkspace();
      if (generation.current === attempt) setWorkspace(() => Loaded);
    } catch {
      if (generation.current === attempt) setError("工作区连接失败，请检查服务后重试。");
    }
  }, [leave]);
  const refresh = useCallback(async () => {
    const attempt = ++generation.current;
    setError("");
    try {
      const next = await webAuth.status();
      if (generation.current === attempt) await enter(next);
    } catch {
      if (generation.current === attempt) setError("连接服务失败，正在重试…");
    }
  }, [enter]);
  useEffect(() => {
    const onConnection = (event: Event) => {
      const next = (event as CustomEvent<RealtimeState>).detail;
      setConnection(next);
      if (next === "expired") {
        leave({ initialized: true, authenticated: false });
        setError("登录已过期，请重新登录。");
      }
    };
    window.addEventListener("cyrene:realtime", onConnection);
    void refresh();
    return () => { ++generation.current; window.removeEventListener("cyrene:realtime", onConnection); };
  }, [refresh, leave]);
  useEffect(() => {
    if ((!state?.authenticated && state !== null) || !error || Workspace) return;
    window.addEventListener("online", refresh);
    const timer = setTimeout(refresh, 5000);
    return () => { window.removeEventListener("online", refresh); clearTimeout(timer); };
  }, [state, error, Workspace, refresh]);

  const renew = useCallback(async () => {
    const attempt = generation.current;
    setCaptcha("");
    try {
      const challenge = await webAuth.challenge();
      if (attempt === generation.current) setChallenge(challenge);
    } catch (cause) {
      if (attempt === generation.current) setError(authErrorMessage(cause));
    }
  }, []);
  useEffect(() => {
    if (state?.initialized && !state.authenticated) void renew();
  }, [state, renew]);
  const editing = Boolean(username || password || setupToken);
  useEffect(() => {
    if (!editing || busy || !state || state.authenticated) return;
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(prefetchWorkspace, { timeout: 1600 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(prefetchWorkspace, 700);
    return () => window.clearTimeout(id);
  }, [state, editing, busy]);
  useEffect(() => {
    const viewport = window.visualViewport;
    const resize = () => document.documentElement.style.setProperty("--cy-web-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
    resize();
    viewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
      document.documentElement.style.removeProperty("--cy-web-viewport-height");
    };
  }, []);

  if (!state || (state.authenticated && !Workspace)) return <WorkspaceLoading error={error} retry={refresh} />;

  if (state.authenticated && Workspace) {
    return <>
      <Workspace username={state.username} online={connection === "online" || connection === "lost"} onLogout={async () => {
        await webAuth.logout();
        leave({ initialized: true, authenticated: false });
        setError("");
      }} />
      {connection !== "online" && <div className="cy-web-realtime" role="status" aria-live="polite">
        {connection === "lost" ? <>部分实时进度已丢失。工作区任务仍可能在后台执行，重连后请查看原会话。
          <button type="button" onClick={() => setConnection("online")}>知道了</button></>
          : connection === "offline" ? "网络已断开，恢复后将自动重连…" : "正在重新连接，尝试补收遗漏的消息…"}
      </div>}
    </>;
  }

  const initializing = !state.initialized;
  const insecure = window.location.protocol !== "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (insecure || busy) return;
    setBusy(true);
    setError("");
    try {
      if (initializing) {
        await webAuth.bootstrap(username, password, setupToken);
        setSetupToken("");
        setState({ initialized: true, authenticated: false });
      }
      const name = await webAuth.login(username, password, challenge ? { challengeId: challenge.challengeId, captcha } : undefined);
      await enter({ initialized: true, authenticated: true, username: name });
    } catch (cause) {
      setError(authErrorMessage(cause));
      if (cause instanceof Error && cause.message === "ALREADY_INITIALIZED") {
        leave({ initialized: true, authenticated: false });
      } else if (!initializing) void renew();
    } finally { setBusy(false); }
  };

  return <main className="cy-web-auth"><section className="cy-web-auth__card" aria-labelledby="web-auth-title">
    <div className="cy-web-auth__portrait">
      <img src={resolveAsset("avatars/cyrene-avatar.webp")} width={76} height={76} alt="昔涟" />
    </div>
    <h1 id="web-auth-title">{initializing ? "初始化 Cyrene" : "登录 Cyrene"}</h1>
    <p>{initializing ? "首次启动，请创建唯一的管理员账号。" : "使用管理员账号进入工作区。"}</p>
    {insecure && <p className="cy-web-auth__transport-warning" role="alert">远程 HTTP 连接不安全，请改用 HTTPS 地址。</p>}
    <form className="cy-web-auth__form" onSubmit={submit} aria-busy={busy}>
      <label>账号<span className="cy-web-auth__field"><Icon name="account" />
        <input autoComplete="username" maxLength={64} placeholder="请输入管理员账号" value={username}
          onChange={event => setUsername(event.target.value)} required /></span></label>
      <div><label htmlFor="web-password">密码</label><div className="cy-web-auth__field"><Icon name="lock" />
        <input id="web-password" type={visible ? "text" : "password"} autoComplete={initializing ? "new-password" : "current-password"}
          maxLength={512} placeholder={initializing ? "设置管理员密码" : "请输入密码"} value={password}
          onChange={event => setPassword(event.target.value)} required />
        <button type="button" aria-label={visible ? "隐藏密码" : "显示密码"} aria-controls="web-password"
          onClick={() => setVisible(value => !value)}><Icon name={visible ? "hide" : "show"} /></button>
      </div></div>
      {initializing && <label>一次性初始化令牌<span className="cy-web-auth__field"><Icon name="key" />
        <input type="password" placeholder="粘贴服务启动日志中的令牌" autoComplete="off" value={setupToken}
          onChange={event => setSetupToken(event.target.value)} required /></span></label>}
      {!initializing && challenge?.captchaRequired && <div>
        <label htmlFor="web-captcha">验证码</label><div className="cy-web-auth__captcha">
          <input id="web-captcha" placeholder="输入验证码" autoComplete="off" value={captcha}
            onChange={event => setCaptcha(event.target.value.toUpperCase())} required />
          <img src={challenge.captchaImage} alt="登录验证码" />
          <button type="button" onClick={() => void renew()} aria-label="换一张验证码"><Icon name="refresh" /></button>
        </div>
      </div>}
      {error && <p className="cy-web-auth__error" role="alert">{error}</p>}
      <button className="cy-web-auth__submit" type="submit" disabled={busy || insecure}>
        {busy ? "处理中…" : initializing ? "创建并登录" : "登录"}<Icon name="enter" />
      </button>
    </form>
    {initializing && <p className="cy-web-auth__hint">账号创建后，初始化令牌立即失效。</p>}
  </section></main>;
}
