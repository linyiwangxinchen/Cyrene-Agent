import { useState, useEffect, type ReactNode } from "react";
import {
  ArrowDownToLine,
  ChevronRight,
  Cpu,
  History,
  Keyboard,
  Monitor,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import {
  running,
  type KalinoAction,
  type KalinoPrefs,
  type KalinoRecord,
  type KalinoState,
} from "../../../../shared/kalino";
import { desktopApi } from "./desktop-control";
import { ProfileModelPicker } from "./ProfileModelPicker";
import "./desktop-control.css";

function useDesktop() {
  const api = desktopApi();
  const [state, setState] = useState<KalinoState>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!api) return;
    let live = true,
      changed = false;
    const off = api.subscribe((s) => {
      changed = true;
      setState(s);
    });
    void api.run({ op: "status" }).then(
      (r) => {
        if (live && !changed) setState(r.state);
      },
      () => {
        if (live) setError("桌面组件暂不可用");
      },
    );
    return () => {
      live = false;
      off();
    };
  }, [api]);
  async function run(a: KalinoAction) {
    setError("");
    try {
      const r = await api?.run(a);
      if (r?.error) setError(r.error);
      if (r) setState(r.state);
      return r;
    } catch {
      setError("桌面组件暂不可用");
    }
  }
  return { api, state, error, run };
}

export function DesktopControlEntry({ settings }: { settings: () => void }) {
  const { api, state, run } = useDesktop();
  if (!api) return null;
  const active = !!state && (running(state.phase) || state.phase === "paused");
  async function open() {
    if (active) {
      await run({ op: "stop" });
      return;
    }
    const r = await run({ op: "detect" });
    if (!r?.state.runtime.compatible || !r.state.runtime.bridge) {
      settings();
      return;
    }
    if ((await run({ op: "show" }))?.error) settings();
  }
  return (
    <button
      className={"cy-side-action cy-desktop-entry" + (active ? " is-running" : "")}
      type="button"
      onClick={() => void open()}
      title={active ? "停止操控" : "桌面操控"}
    >
      <span className="cy-side-action-icon">
        <Monitor size={18} strokeWidth={1.8} />
      </span>
      <span className="cy-side-action-label">桌面操控</span>
      {active && <small>接管</small>}
    </button>
  );
}
const choices = {
  source: [
    ["cyrene", "跟随当前模型"],
    ["profile", "指定模型"],
    ["local", "本地配置"],
  ],
  activation: [
    ["text", "文字输入"],
    ["voice", "语音对话"],
  ],
  language: [
    ["zh", "中文"],
    ["en", "English"],
  ],
} as const;
const switches = [
  ["send", "发送前询问"],
  ["delete", "删除前询问"],
  ["pay", "付款前询问"],
  ["tools", "允许 Work / Code 自动调用"],
] as const;
function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="kd-row">
      <span>{name}</span>
      {children}
    </div>
  );
}
export function DesktopControlSettingsPanel() {
  const { api, state, error, run } = useDesktop();
  const [records, setRecords] = useState<KalinoRecord[]>([]);
  const [checking, setChecking] = useState(false);
  const [capturing, capture] = useState(false);
  useEffect(() => {
    if (api) void run({ op: "detect" });
  }, [api]);
  useEffect(() => {
    if (api)
      void api
        .run({ op: "records" })
        .then((r) => setRecords(r.records ?? []))
        .catch(() => {});
  }, [api, state?.phase === "stopped"]);
  if (!api) return null;
  if (!state) return <p role="status">{error || "正在检测桌面组件…"}</p>;
  const { runtime: r, prefs: p, phase, installing } = state;
  const ready = r.compatible && r.bridge;
  const active = running(phase) || phase === "paused";
  const busy = active || !!installing;
  function configure(key: keyof KalinoPrefs, value: string | boolean) {
    void run({ op: "configure", key, value });
  }
  function options(key: keyof typeof choices, title: string) {
    return (
      <Row name={title}>
        <div className="kd-choice" role="group" aria-label={title}>
          {choices[key].map(([value, label]) => (
            <button
              key={value}
              type="button"
              disabled={busy}
              aria-pressed={p[key] === value}
              onClick={() => configure(key, value)}
            >
              {label}
            </button>
          ))}
        </div>
      </Row>
    );
  }
  return (
    <div className="cy-desktop-settings">
      <h1>桌面操控</h1>
      <section className={"kd-card kd-intro" + (ready ? " is-ready" : "")}>
        <div className="kd-top">
          <strong title={r.path}>
            <i />
            Kalino · {ready ? "已就绪" : !r.installed ? "未安装" : !r.bridge ? "缺少桌面组件" : "需要适配版本"}
            {r.version && <small>v{r.version}</small>}
          </strong>
          <div className="kd-actions">
            <button
              type="button"
              disabled={!!installing || checking}
              onClick={async () => {
                setChecking(true);
                await run({ op: "update" });
                setChecking(false);
              }}
            >
              <RefreshCw size={14} />
              {checking ? "正在检测" : "检测更新"}
            </button>
            {!r.compatible ? (
              <button
                className="kd-primary"
                type="button"
                disabled={busy}
                onClick={() => void run({ op: "install", what: "program" })}
              >
                <ArrowDownToLine size={15} />
                安装
              </button>
            ) : (
              <button
                className="kd-primary"
                type="button"
                disabled={!!installing || !ready}
                onClick={() => void run({ op: active ? "stop" : "show" })}
              >
                {active ? "停止操控" : "唤起"}
                <ChevronRight size={15} />
              </button>
            )}
          </div>
        </div>
        <div className="kd-meta">
          <span>
            <Cpu size={14} />
            {r.voice ? "语音模型已就绪" : "语音模型未下载 · 约 1 GB"}
          </span>
          {ready && !r.voice && (
            <button type="button" disabled={busy} onClick={() => void run({ op: "install", what: "voice" })}>
              下载语音模型
            </button>
          )}
          <span className="kd-wave" aria-hidden="true">
            {[6, 10, 15, 28, 14, 20, 11, 7, 18, 31, 39, 26, 10, 6, 16, 24, 11, 6, 14, 22, 10, 5].map((h, i) => (
              <i key={i} style={{ height: h }} />
            ))}
          </span>
        </div>
        <p>{ready ? "文字指令无需麦克风。" : "安装程序约 9 MB，不含语音模型。"}屏幕截图和指令会发送给所选模型。</p>
        {!r.bridge && <p className="kd-error">缺少桌面组件。开发版请先运行 pnpm run prepare:kalino。</p>}
        {state.update && <p role="status">{state.update}</p>}
        {state.logs.length > 0 &&
          (installing || !["安装完成", "语音模型已就绪"].includes(state.logs.at(-1) ?? "")) && (
            <div className="kd-progress">
              <div role="log">
                {state.logs.slice(-4).map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
              {installing && (
                <button type="button" onClick={() => void run({ op: "cancelInstall" })}>
                  取消
                </button>
              )}
            </div>
          )}
        {(error || phase === "error") && (
          <p className="kd-error" role="alert">
            {error || state.message}
          </p>
        )}
      </section>
      <section className="kd-card">
        <h2>
          <SlidersHorizontal />
          连接与快捷键
        </h2>
        {options("source", "模型来源")}
        {p.source === "profile" && (
          <ProfileModelPicker
            value={p}
            disabled={busy}
            onChange={(selection, key) => configure(key, selection[key])}
            incompatibility={(profile, model) => {
              if (profile.explicitTransport === "anthropic" || profile.explicitTransport === "responses")
                return "需兼容 Chat Completions 视觉接口";
              if (model && profile.textOnlyModels?.includes(model)) return "未启用图片输入";
            }}
          />
        )}
        {p.source === "local" && (
          <p>
            {r.configured ? (
              "已找到 Kalino 本地配置"
            ) : r.compatible && r.path ? (
              <>
                请先在 PowerShell 运行{" "}
                <code style={{ overflowWrap: "anywhere" }}>
                  {"& '" + r.path.replaceAll("'", "''") + "' login"}
                </code>{" "}
                选择模型。
              </>
            ) : (
              "请先安装 Kalino 并选择本地模型。"
            )}
          </p>
        )}
        {options("activation", "默认唤起方式")}
        {options("language", "默认语言")}
        <Row name="全局唤起快捷键">
          <button
            aria-label="设置唤起快捷键"
            type="button"
            disabled={busy}
            className="kd-key"
            onClick={() => capture(true)}
            onBlur={() => capture(false)}
            onKeyDown={(e) => {
              if (!capturing) return;
              if (e.key === "Tab" || e.key === "Escape") {
                capture(false);
                return;
              }
              e.preventDefault();
              if (!e.ctrlKey && !e.altKey) return;
              const letter = e.code.replace(/^(Key|Digit)/, "");
              if (!/^([A-Z0-9]|F[1-9]|F1[0-2])$/.test(letter)) return;
              const next = [
                e.ctrlKey ? "Ctrl" : "Alt",
                e.ctrlKey && e.altKey ? "Alt" : e.shiftKey ? "Shift" : "",
                letter,
              ]
                .filter(Boolean)
                .join("+");
              capture(false);
              configure("shortcut", next);
            }}
          >
            <Keyboard size={15} />
            {capturing ? "按下 Ctrl 或 Alt 组合键" : p.shortcut}
          </button>
        </Row>
        {state.shortcutError && <p className="kd-error">{state.shortcutError}</p>}
        <p>操控时再按唤起键或 Ctrl+Shift+F12 可立即停止。</p>
      </section>
      <section className="kd-card">
        <h2>
          <ShieldCheck />
          安全确认
        </h2>
        {switches.map(([key, label]) => (
          <Row key={key} name={label}>
            <button
              disabled={busy}
              type="button"
              className="kd-switch"
              role="switch"
              aria-checked={p[key]}
              aria-label={label}
              onClick={() => configure(key, !p[key])}
            >
              <i />
            </button>
          </Row>
        ))}
        <p>工作和代码任务仍需逐次批准。请在操作前核对屏幕内容。</p>
      </section>
      <section className="kd-card">
        <div className="kd-top">
          <h2>
            <History />
            最近记录
          </h2>
          <button
            type="button"
            disabled={busy || !records.length}
            onClick={async () => {
              const reply = await run({ op: "clear" });
              if (reply?.records) setRecords(reply.records);
            }}
          >
            <Trash2 size={14} />
            清理记录
          </button>
        </div>
        {!records.length && <p>最近 14 天暂无本机操控记录。</p>}
        {records.map((rec) => (
          <details key={rec.id}>
            <summary>
              <time>{rec.id.replace(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)$/, "$2/$3 $4:$5:$6")}</time>{" "}
              {rec.title} · {rec.status}
            </summary>
            {rec.steps.length ? (
              <ol>
                {rec.steps.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ol>
            ) : (
              <p>没有可核对的步骤。</p>
            )}
          </details>
        ))}
      </section>
    </div>
  );
}
