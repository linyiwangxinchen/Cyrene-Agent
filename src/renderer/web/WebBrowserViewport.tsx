import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../react/i18n";
import { ipcRenderer } from "./core-transport";

interface ViewportProps {
  url: string;
  tabId: string;
  kind: "web" | "exam";
  active: boolean;
}

type Frame = { src: string; width: number; height: number };

export function WebBrowserViewport({ url, tabId, kind, active }: ViewportProps) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState("");
  const blank = !url || url === "about:blank";
  const interactive = active && !blank && kind === "web";

  useEffect(() => {
    if (!interactive) return;
    let cancelled = false;
    let inflight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      if (cancelled || document.hidden || inflight) return;
      inflight = true;
      let interval = 700;
      try {
        const next = await ipcRenderer.invoke("web:browser-screenshot");
        if (!cancelled) { setFrame(next); setError(""); }
      } catch (cause) {
        if (!cancelled) setError(String(cause));
        interval = 3000;
      } finally {
        inflight = false;
        if (!cancelled && !document.hidden) timer = setTimeout(refresh, interval);
      }
    };
    const onVisibility = () => { clearTimeout(timer); void refresh(); };
    document.addEventListener("visibilitychange", onVisibility);
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [interactive, url, tabId]);

  const send = (input: Record<string, unknown>) => {
    void ipcRenderer.invoke("web:browser-input", input).catch(cause => setError(String(cause)));
  };

  // Only forward input while a server page is visible. React's delegated
  // wheel listener is passive, so cancel native scrolling on the viewport.
  const ready = interactive && Boolean(frame);
  useEffect(() => {
    const node = viewport.current;
    if (!node || !ready) return;
    const wheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      send({ type: "wheel", delta: event.deltaY });
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [ready]);

  if (blank) return null;
  if (kind === "exam") return <iframe src={url} title="学习试卷" className="cy-browser-panel__viewport" style={{ border: 0 }} />;
  return (
    <div ref={viewport} tabIndex={0} role="application" aria-label="服务器浏览器" className="cy-browser-panel__viewport"
      onKeyDown={event => {
        if (!ready || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
        if (["Enter", "Escape", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
          event.preventDefault();
          send({ type: "key", key: event.key });
        } else if (event.key.length === 1) {
          event.preventDefault();
          send({ type: "text", text: event.key });
        }
      }}>
      {error && <p role="alert">{error}</p>}
      {!frame && !error && <p role="status">{t("browserPanel.loading")}</p>}
      {frame && <img src={frame.src} draggable={false} alt="服务器网页" onClick={event => {
        if (!ready) return;
        const rect = event.currentTarget.getBoundingClientRect();
        viewport.current?.focus();
        send({ type: "click", x: (event.clientX - rect.left) / rect.width * frame.width, y: (event.clientY - rect.top) / rect.height * frame.height });
      }} />}
    </div>
  );
}
