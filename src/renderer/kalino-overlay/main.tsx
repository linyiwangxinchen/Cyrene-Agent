import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleStop,
  Clock3,
  Copy,
  Keyboard,
  MessageCirclePlus,
  Mic,
  Pause,
  Play,
  SendHorizontal,
  ShieldAlert,
  X,
} from "lucide-react";
import { resolveAsset } from "../../shared/renderer-base";
import type { KalinoAction, KalinoDesktopReply, KalinoState } from "../../shared/kalino";
import "../ui/theme";
import "./style.css";

const titles = { send: "发送", delete: "删除", pay: "付款" };
const api = window.kalino!;
const avatar = <img src={resolveAsset("avatars/cyrene-avatar.webp")} aria-hidden="true" alt="" />;
const replyTitles = { done: "已完成", error: "未完成", stopped: "已停止" };

function DesktopReply({ reply, above }: { reply: KalinoDesktopReply; above?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const Status = reply.kind === "done" ? CircleCheck : reply.kind === "error" ? CircleAlert : CircleStop;
  const send = (action: KalinoAction) => api.run(action).catch(() => undefined);
  useLayoutEffect(() => {
    const el = wrap.current!;
    const measure = () => void send({ op: "replyHeight", height: el.offsetHeight + 18 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (el.matches(":hover")) void send({ op: "replyHover", inside: true });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!copied && !failed) return;
    const timer = setTimeout(() => {
      setCopied(false);
      setFailed(false);
    }, 1600);
    return () => clearTimeout(timer);
  }, [copied, failed]);
  async function copy(selection?: string) {
    const result = await send({ op: "copyReply", selection });
    const ok = !!result && !result.error;
    setCopied(ok);
    setFailed(!ok);
  }
  return (
    <div
      ref={wrap}
      className={"reply-wrap" + (above ? " is-above" : "")}
      onPointerEnter={() => void send({ op: "replyHover", inside: true })}
      onPointerLeave={() => void send({ op: "replyHover", inside: false })}
    >
      <section className="pill reply-pill">
        {avatar}
        <span className={"reply-state " + reply.kind} role="status">
          <Status aria-hidden="true" />
          {replyTitles[reply.kind]}
          {reply.steps ? " · 执行 " + reply.steps + " 步" : ""}
        </span>
        <button onClick={() => void send({ op: "followUp" })}>
          <MessageCirclePlus />
          再说一句
        </button>
        <button title="收起" aria-label="收起" onClick={() => void send({ op: "hide" })}>
          <X />
        </button>
      </section>
      <section className="reply-card" aria-label="桌面回复">
        <div
          className="reply-body"
          onContextMenu={(e) => {
            e.preventDefault();
            const selected = window.getSelection()?.toString();
            if (selected) void copy(selected);
          }}
        >
          {reply.text}
        </div>
        {!!reply.steps && (
          <span className="reply-steps" title={reply.summary}>
            步骤回顾 · {reply.summary || "已执行 " + reply.steps + " 步"}
          </span>
        )}
        <footer>
          <small aria-live="polite">
            <Clock3 />
            {failed ? "复制失败，请重试" : copied ? "已复制" : "悬停保持 · 自动收起"}
          </small>
          <button
            aria-label="复制回复"
            title="复制回复，划词后右键可复制选中内容"
            onClick={() => void copy()}
          >
            {copied ? <Check /> : <Copy />}
          </button>
        </footer>
      </section>
    </div>
  );
}

function Capsule() {
  const [s, set] = useState<KalinoState>();
  const [text, write] = useState("");
  const [error, warn] = useState("");
  const sending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let changed = false;
    const off = api.subscribe((next) => {
      changed = true;
      set(next);
    });
    void api.run({ op: "status" }).then((r) => {
      if (!changed) set(r.state);
    });
    return off;
  }, []);
  useEffect(() => {
    if (s?.phase !== "text") write("");
    warn("");
  }, [s?.phase]);
  useLayoutEffect(() => {
    if (s?.phase !== "text" || s.approval) return;
    // Native focus and the first state snapshot can arrive in either order.
    const focus = () => input.current?.focus();
    window.addEventListener("focus", focus);
    if (document.hasFocus()) focus();
    return () => window.removeEventListener("focus", focus);
  }, [s?.phase, s?.approval]);
  async function run(action: KalinoAction) {
    try {
      const r = await api.run(action);
      if (r.error) warn(r.error);
      return r;
    } catch {
      warn("连接已中断，请停止后重试");
    }
  }
  if (!s) return null;
  const close = (
    <button title="收起" aria-label="收起" onClick={() => void run({ op: "hide" })}>
      <X />
    </button>
  );
  const keyboard = (
    <button aria-label="切换到文字输入" title="切换到文字输入" onClick={() => void run({ op: "text" })}>
      <Keyboard />
    </button>
  );
  const take = (
    <button className="primary" onClick={() => void run({ op: "stop" })}>
      接管
    </button>
  );
  const a = s.approval;
  if (a)
    return (
      <section className="approval" role="alertdialog" aria-label="操作前确认">
        <header>
          <ShieldAlert />
          操作前确认 · {a.kinds.map((k) => titles[k]).join("、") || "请核对操作"}
        </header>
        <div className="details">
          <strong>{s.message}</strong>
          <p>{a.target}</p>
          <p>{a.why}</p>
        </div>
        <footer>
          <button onClick={() => void run({ op: "approve", id: a.id, allow: false })}>取消</button>
          <button className="primary" onClick={() => void run({ op: "approve", id: a.id, allow: true })}>
            允许这一次
          </button>
        </footer>
      </section>
    );
  if (s.phase === "voice_prompt")
    return (
      <section className="download">
        <header>
          <Mic />
          语音对话
        </header>
        <div className="line">
          <span>
            {s.installing ? s.logs.at(-1) || "正在准备…" : "首次使用需下载约 1 GB 语音模型"}
            {!s.installing && !!s.logs.length && s.logs.at(-1) !== "安装完成" && (
              <small> · {s.logs.at(-1)}</small>
            )}
          </span>
          {s.installing ? (
            <button onClick={() => void run({ op: "cancelInstall" })}>取消下载</button>
          ) : (
            <>
              <button onClick={() => void run({ op: "text" })}>用文字</button>
              <button className="primary" onClick={() => void run({ op: "install", what: "voice" })}>
                下载
              </button>
            </>
          )}
        </div>
      </section>
    );
  if (s.reply) return <DesktopReply reply={s.reply} above={s.replyAbove} />;
  const listen = s.phase === "listening";
  return (
    <section className="pill">
      {avatar}
      {s.phase === "text" ? (
        <>
          <input
            aria-label="桌面指令"
            ref={input}
            value={text}
            maxLength={2000}
            onChange={(e) => write(e.target.value)}
            placeholder={error || s.message || "输入指令，例如打开计算器"}
            onPointerDown={() => {
              if (!document.hasFocus()) void run({ op: "edit" });
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                write("");
                void run({ op: "hide" });
              }
              if (e.key === "Enter" && !e.repeat && text.trim() && !sending.current) {
                e.preventDefault();
                sending.current = true;
                void run({ op: "task", task: text.trim() }).finally(() => {
                  sending.current = false;
                });
              }
            }}
          />
          <button title="语音对话" aria-label="语音对话" onClick={() => void run({ op: "voice" })}>
            <Mic />
          </button>
          <button
            aria-label="发送指令"
            className="primary"
            disabled={!text.trim()}
            onClick={() => {
              if (sending.current) return;
              sending.current = true;
              void run({ op: "task", task: text.trim() }).finally(() => {
                sending.current = false;
              });
            }}
          >
            <SendHorizontal />
          </button>
          {close}
        </>
      ) : listen ? (
        <>
          <span className="bars" aria-hidden="true">
            {[10, 20, 14, 29, 19, 12, 8].map((h, i) => (
              <i key={i} style={{ height: h, animationDelay: -i * 0.13 + "s" }} />
            ))}
          </span>
          <span className="copy">正在听 · 说「等一下」可随时停手</span>
          {keyboard}
          <button onClick={() => void run({ op: "pause" })}>
            <Pause />
            暂停
          </button>
        </>
      ) : s.phase === "acting" || s.phase === "starting" ? (
        <>
          <span className="copy" title={s.message}>
            {s.phase === "acting" ? "操作中 · " : ""}
            {s.message}
          </span>
          <button onClick={() => void run({ op: "text" })}>改口</button>
          {take}
          {!s.voice && close}
        </>
      ) : s.phase === "paused" ? (
        <>
          <span className="copy">已暂停</span>
          {keyboard}
          <button onClick={() => void run({ op: "voice" })}>
            <Play />
            继续聆听
          </button>
          {take}
        </>
      ) : (
        <>
          <span className="copy" role="status" title={s.message}>
            {error || s.message}
          </span>
          {keyboard}
          {close}
        </>
      )}
    </section>
  );
}
createRoot(document.getElementById("root")!).render(<Capsule />);
