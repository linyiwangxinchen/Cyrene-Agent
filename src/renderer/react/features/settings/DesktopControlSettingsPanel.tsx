import { useState, useEffect, type ReactNode } from "react";
import {
  ChevronRight,
  MousePointer2,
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
  type FreefallAction,
  type FreefallPrefs,
  type FreefallRecord,
  type FreefallState,
} from "../../../../shared/freefall";
import { desktopApi } from "./desktop-control";
import { ProfileModelPicker } from "./ProfileModelPicker";
import "./desktop-control.css";

function useDesktop() {
  const api = desktopApi();
  const [state, setState] = useState<FreefallState>();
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
  async function run(a: FreefallAction) {
    setError("");
    try {
      const r = await api?.run(a);
      if (r) setError(r.error ?? "");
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
    if (!r?.state.runtime.compatible) {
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
  execution: [
    ["foreground", "前台真实操控（推荐）"],
    ["background", "后台独立指针"],
  ],
  source: [
    ["cyrene", "跟随当前模型"],
    ["profile", "指定模型"],
  ],
  activation: [
    ["text", "文字输入"],
    ["voice", "语音输入"],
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
  ["browserHelp", "遇到困难时可用默认浏览器查公开资料"],
  ["allowPaintFocus", "后台画纸无法启动时允许切到系统画图"],
  ["generateReference", "全身绘画可先生成参考图"],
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
  const [records, setRecords] = useState<FreefallRecord[]>([]);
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
  const { runtime: r, prefs: p, phase } = state;
  const ready = r.compatible;
  const active = running(phase) || phase === "paused";
  const busy = active || phase === "choosing";
  function configure(key: keyof FreefallPrefs, value: string | boolean) {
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
          <strong>
            <i />
            OpenSky · {ready ? "已就绪" : !r.installed ? "缺少组件" : "校验失败"}
            {r.version && <small>v{r.version}</small>}
          </strong>
          <div className="kd-actions">
            <button
              type="button"
              disabled={busy || checking}
              onClick={async () => {
                setChecking(true);
                await run({ op: "detect" });
                setChecking(false);
              }}
            >
              <RefreshCw size={14} />
              {checking ? "正在检测" : "重新检测"}
            </button>
            <button
              className="kd-primary"
              type="button"
              disabled={!active && !ready}
              onClick={() => void run({ op: active ? "stop" : "show" })}
            >
              {active ? "停止操控" : "唤起"}
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
        <div className="kd-meta">
          <span>
            <MousePointer2 size={15} />
            所有屏幕 · {p.execution === "foreground" ? "前台操控" : "独立指针"}
          </span>
        </div>
        {options("execution", "执行方式")}
        <p>
          {p.execution === "foreground"
            ? "会激活目标窗口，使用系统鼠标和键盘。中文输入可暂用剪贴板。移动鼠标超过 8 像素即可接管。"
            : "不移动系统鼠标，仅支持能响应后台输入的程序。打开菜单或启动应用可能改变焦点。"}
          按 Ctrl+Shift+F12 可立即停止。
        </p>
        <p>
          模型能看到所有屏幕的可见画面，请先收起敏感内容。粉色指针的尖端标记落点。新建独立素描只查看参考和画纸。
        </p>
        <p>
          悬浮条发起的桌面任务会在 Work 中单独记录，工作目录位于「文档 / Cyrene /
          桌面操控」。用「再说一句」可以接着上次的任务做。自动查资料只使用指令里的公开主题词。
        </p>
        {ready ? (
          <div className="kd-meta">
            <small>{state.windowNotice || "唤起后看不到悬浮窗时，可改用不透明小窗。"}</small>
            <button type="button" disabled={busy} onClick={() => void run({ op: "compatText" })}>
              打开兼容小窗
            </button>
          </div>
        ) : (
          <p className="kd-error">请重新安装昔涟。开发版请先运行 pnpm run prepare:freefall。</p>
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
              if (profile.explicitTransport === "anthropic")
                return "需使用 Chat Completions 或 Responses 视觉接口";
              if (model && profile.textOnlyModels?.includes(model)) return "未启用图片输入";
            }}
          />
        )}
        {options("activation", "默认唤起方式")}
        <p>语音输入使用已配置的语音识别服务。转写后请核对文字再发送。</p>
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
        <p>
          新素描优先在后台画。指定系统画图或自动切到前台时，请保持画图窗口可见。新画稿会存到图片文件夹。指令里写「仅后台」可限制本次绘制。
        </p>
        <p>
          生成参考图会调用所选档案的通用图像生成服务，每次任务最多一张，可能额外计费。也可以只在本次指令里写「先生成参考图」。只发送绘画主题和可用的官网立绘。
        </p>
        <p>
          工作和代码任务沿用当前权限。完全访问下可自动调用，设为每次审批的操作仍需确认。视觉请求沿用模型超时设置，临时中断会重试一次。
          按 Ctrl+Shift+F12 或点「接管」停止。每次最多 80 步、10 分钟。
        </p>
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
              <time>{new Date(Number(rec.id.slice(0, 13))).toLocaleString()}</time> {rec.title} · {rec.status}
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
