import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Keyboard, Monitor, MousePointer2, RefreshCw, Square } from "lucide-react";
import type { TargetApp } from "../../shared/freefall";

const api = window.freefall!;
export function TargetPicker({ target }: { target?: TargetApp }) {
  const [targets, list] = useState<TargetApp[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, warn] = useState("");
  async function refresh(app?: "paint" | "notepad") {
    setBusy(true);
    warn("");
    try {
      if (app) {
        const launch = await api.run({ op: "openApp", app });
        if (launch.error) {
          warn(launch.error);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      const reply = await api.run({ op: "targets" });
      if (reply.error) warn(reply.error);
      list(reply.targets ?? []);
    } catch {
      warn("未能读取程序列表");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  async function draw(reference: boolean, color = false) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.run({ op: "pencil", reference, color });
      if (r.error) warn(r.error);
    } catch {
      warn("未能打开画图");
    } finally {
      setBusy(false);
    }
  }
  async function select(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.run({ op: "selectTarget", id });
      if (r.error) warn(r.error);
    } catch {
      warn("选择失败，请刷新");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="picker">
      <header>
        <button aria-label="返回" onClick={() => void api.run({ op: "text" })}>
          <ArrowLeft />
        </button>
        <span>选择程序</span>
        <button onClick={() => void refresh()} disabled={busy}>
          <RefreshCw />
          刷新
        </button>
      </header>
      <small role="status">{error || "发送后，所选窗口或画纸与参考图会交给视觉模型。请避开敏感内容。"}</small>
      <div className="paint-options">
        <button type="button" disabled={busy} onClick={() => void draw(false)}>
          独立画图
        </button>
        <button type="button" disabled={busy} onClick={() => void draw(true)}>
          参考图素描
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void draw(true, true)}
          title="选择参考图，在 Windows 11 画图中绘制，需保持前台"
        >
          系统画图彩铅
        </button>
      </div>
      <div className="apps">
        {!targets.length && <p>{busy ? "正在读取窗口…" : "请先打开目标程序，保持窗口可见，再刷新。"}</p>}
        {targets.map((t) => (
          <button
            key={t.id}
            type="button"
            disabled={busy}
            onClick={() => void select(t.id)}
            aria-pressed={target?.id === t.id}
            title={t.title}
          >
            {target?.id === t.id ? <Check /> : <Monitor />}
            <strong>{t.name.replace(/\.exe$/i, "")}</strong>
            <span>{t.title}</span>
          </button>
        ))}
      </div>
      <div className="line">
        <button disabled={busy} onClick={() => void refresh("paint")}>
          系统画图
        </button>
        <button disabled={busy} onClick={() => void refresh("notepad")}>
          打开记事本
        </button>
        {target && (
          <button disabled={busy} onClick={() => void select("")}>
            取消选择
          </button>
        )}
        <MousePointer2 aria-hidden="true" />
      </div>
    </section>
  );
}

export function VoiceInput({ receive }: { receive: (text: string, problem?: string) => void }) {
  const [status, setStatus] = useState("正在打开麦克风…");
  const finish = useRef<() => void>(undefined);
  useEffect(() => {
    let disposed = false,
      closed = false,
      stream: MediaStream | undefined,
      ctx: AudioContext | undefined;
    let timer: number | undefined;
    function close() {
      closed = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx.state !== "closed") void ctx.close();
      finish.current = undefined;
    }
    async function record() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { sampleRate: 16000, channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (disposed) return close();
      const context = (ctx = new AudioContext({ sampleRate: 16000 }));
      await context.audioWorklet.addModule(new URL("../call/pcm-processor.js?no-inline", import.meta.url));
      if (disposed) return;
      const node = new AudioWorkletNode(context, "pcm-processor");
      const silent = context.createGain();
      silent.gain.value = 0;
      context.createMediaStreamSource(stream).connect(node).connect(silent).connect(context.destination);
      await context.resume();
      if (disposed) return;
      const pcm = new Uint8Array(960000);
      let length = 0;
      finish.current = () => {
        close();
        setStatus("正在转写…");
        void api
          .run({ op: "transcribe", pcm: pcm.slice(0, length) })
          .then((r) => {
            if (r.result) receive(r.result);
            if (r.error) receive("", r.error);
          })
          .catch(() => {
            if (!disposed) setStatus("转写失败，请切回文字");
          });
      };
      node.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (closed) return;
        if (data.byteLength + length > pcm.length) {
          finish.current?.();
          return;
        }
        pcm.set(new Uint8Array(data), length);
        length += data.byteLength;
      };
      setStatus("正在听 · 说完后请核对文字");
      timer = window.setTimeout(() => finish.current?.(), 30000);
    }
    void record().catch(() => {
      close();
      if (!disposed) setStatus("麦克风不可用，请切回文字");
    });
    return () => {
      disposed = true;
      close();
    };
  }, []);
  return (
    <>
      <span className="bars" aria-hidden="true">
        {[10, 20, 14, 29, 19, 12, 8].map((h, i) => (
          <i key={i} style={{ height: h, animationDelay: -i * 0.13 + "s" }} />
        ))}
      </span>
      <span className="copy" role="status">
        {status}
      </span>
      <button aria-label="取消录音" title="取消录音，切回文字" onClick={() => void api.run({ op: "text" })}>
        <Keyboard />
      </button>
      <button disabled={!finish.current} className="primary" onClick={() => finish.current?.()}>
        <Square />
        说完了
      </button>
    </>
  );
}
