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
  Paintbrush,
  SendHorizontal,
  ShieldAlert,
  X,
} from "lucide-react";
import { resolveAsset } from "../../shared/renderer-base";
import type { FreefallAction, FreefallDesktopReply, FreefallState } from "../../shared/freefall";
import "../ui/theme";
import { DrawingOptions, VoiceInput } from "./Controls";
import "./style.css";

const titles = { send: "发送", delete: "删除", pay: "付款" };
const api = window.freefall!;
if (new URLSearchParams(location.search).has("compat")) document.documentElement.classList.add("compat");
const avatar = <img src={resolveAsset("avatars/cyrene-avatar.webp")} aria-hidden="true" alt="" />;
const replyTitles = { done: "已完成", error: "未完成", stopped: "已停止" };

function DesktopReply({ reply, above }: { reply: FreefallDesktopReply; above?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saveError, setSaveError] = useState("");
  const Status = reply.kind === "done" ? CircleCheck : reply.kind === "error" ? CircleAlert : CircleStop;
  const send = (action: FreefallAction) => api.run(action).catch(() => undefined);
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
            {saveError || (failed ? "复制失败，请重试" : copied ? "已复制" : "悬停保持 · 自动收起")}
          </small>
          {reply.retryForeground && (
            <button
              className="paint-handoff"
              title="仅本次使用系统鼠标和键盘，移动鼠标或按 Ctrl+Shift+F12 停止"
              onClick={async () => {
                const result = await send({ op: "retryForeground" });
                if (result?.error) setSaveError(result.error);
              }}
            >
              前台重试
            </button>
          )}
          {reply.drawing && (
            <button
              className="paint-handoff"
              title="另存完成时的画稿并用系统画图打开"
              onClick={async () => {
                const result = await send({ op: "openDrawing" });
                setSaveError(result ? (result.error ?? "") : "保存失败");
              }}
            >
              转到系统画图
            </button>
          )}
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
  const [s, set] = useState<FreefallState>();
  const [text, write] = useState("");
  const [error, warn] = useState("");
  const sending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const mounted = !!s;
  useEffect(() => {
    if (mounted) void api.run({ op: "overlayReady" }).catch(() => {});
  }, [mounted]);
  useEffect(() => {
    let changed = false;
    const off = api.subscribe((next) => {
      changed = true;
      set(next);
    });
    void api
      .run({ op: "status" })
      .then((r) => {
        if (!changed) set(r.state);
      })
      .catch(() => warn("悬浮窗连接失败"));
    return off;
  }, []);
  useEffect(() => {
    if (s && !["text", "choosing", "listening"].includes(s.phase)) write("");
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
  async function run(action: FreefallAction) {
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
  if (s.phase === "choosing") return <DrawingOptions />;
  if (s.reply) return <DesktopReply reply={s.reply} above={s.replyAbove} />;
  const listen = s.phase === "listening";
  function submit() {
    if (sending.current || !text.trim()) return;
    sending.current = true;
    void run({ op: "task", task: text.trim() }).finally(() => {
      sending.current = false;
    });
  }
  return (
    <section className="pill">
      {avatar}
      {s.phase === "text" ? (
        <>
          <button
            className="scope"
            aria-label="绘图"
            title="独立画图、参考图素描或系统画图彩铅"
            onClick={() => void run({ op: "drawingOptions" })}
          >
            <Paintbrush />
            <span>{s.target?.name || "绘图"}</span>
          </button>
          <div className="editor">
            {error && (
              <small role="alert" title={error}>
                {error}
              </small>
            )}
            <input
              aria-label="桌面指令"
              ref={input}
              value={text}
              maxLength={2000}
              onChange={(e) => write(e.target.value)}
              placeholder={s.target?.id === "pencil" ? "输入绘画要求，回车新建画纸" : "所有屏幕 · 输入指令"}
              title={s.target ? s.target.title : "执行时会将所有屏幕的可见画面交给视觉模型，请先收起敏感内容"}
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
                  submit();
                }
              }}
            />
          </div>
          <button
            aria-label="语音输入"
            title="使用已配置的语音识别服务"
            onClick={() => void run({ op: "voice" })}
          >
            <Mic />
          </button>
          <button
            aria-label="发送指令"
            title="发送指令"
            className="primary"
            disabled={!text.trim()}
            onClick={submit}
          >
            <SendHorizontal />
          </button>
          {close}
        </>
      ) : listen ? (
        <VoiceInput
          receive={(result, problem) => {
            write(result);
            warn(problem ?? "");
          }}
        />
      ) : s.phase === "acting" || s.phase === "starting" ? (
        <>
          <span className="copy" title={s.message}>
            {s.message}
          </span>
          <button onClick={() => void run({ op: "text" })}>改口</button>
          {take}
          {close}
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
