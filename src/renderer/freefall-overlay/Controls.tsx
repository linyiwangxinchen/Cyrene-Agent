import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Keyboard, Square } from "lucide-react";

const api = window.freefall!;
export function DrawingOptions() {
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState("");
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
  return (
    <section className="picker">
      <header>
        <button disabled={busy} onClick={() => void api.run({ op: "text" })}>
          <ArrowLeft />
          返回所有屏幕
        </button>
        <span>绘图</span>
      </header>
      <small role="status">{error || "独立画图只发送画纸、指令和你选的参考图。"}</small>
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
