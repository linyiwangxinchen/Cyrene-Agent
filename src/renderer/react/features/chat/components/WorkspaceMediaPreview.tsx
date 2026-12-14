import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "antd";
import { Expand, Maximize, Minus, Plus, RotateCw, RefreshCw } from "lucide-react";
import { useTranslation } from "../../../i18n";
import type { WorkspaceMediaMime } from "../../../../../shared/workspace-files-types";
import "./WorkspaceMediaPreview.css";

export function ReloadFile({ onReload }: { onReload: () => void }) {
  const { t } = useTranslation();
  return <button type="button" className="cy-file-preview__reload" onClick={onReload}
    title={t("fileTree.reload")} aria-label={t("fileTree.reload")}>
    <RefreshCw size={15} aria-hidden="true" />
  </button>;
}

export function PreviewError({ message, onReload }: { message: string; onReload: () => void }) {
  const { t } = useTranslation();
  return <div className="cy-file-preview is-state" role="status">
    <span>{message}</span>
    <button type="button" className="cy-file-preview__retry" onClick={onReload}>
      <RefreshCw size={14} aria-hidden="true" />{t("fileTree.retry")}
    </button>
  </div>;
}

type ImageProps = { src: string; name: string; onReload: () => void; onExpand?: () => void };

function ImageCanvas({ src, name, onReload, onExpand }: ImageProps) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [scale, setScale] = useState<number>();
  const [rotation, setRotation] = useState(0);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ x: number; y: number; pointer: number } | null>(null);
  const center = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => setBox({ width: node.clientWidth, height: node.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [failed]);

  const rotated = rotation % 180 !== 0;
  const width = rotated ? size.height : size.width;
  const height = rotated ? size.width : size.height;
  const fit = width && height && box.width && box.height
    ? Math.min(1, Math.max(1, box.width - 32) / width, Math.max(1, box.height - 32) / height) : 1;
  const zoom = scale ?? fit;
  const minZoom = Math.min(0.05, fit);
  const scrollable = width * zoom > box.width || height * zoom > box.height;
  const changeZoom = (factor?: number) => {
    const node = viewport.current;
    if (node) center.current = {
      x: (node.scrollLeft + node.clientWidth / 2) / Math.max(node.scrollWidth, 1),
      y: (node.scrollTop + node.clientHeight / 2) / Math.max(node.scrollHeight, 1),
    };
    setScale(factor === undefined ? undefined : Math.max(minZoom, Math.min(8, factor)));
  };
  const rotate = () => {
    center.current = { x: 0.5, y: 0.5 };
    setRotation(angle => (angle + 90) % 360);
  };
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !center.current) return;
    node.scrollLeft = node.scrollWidth * center.current.x - node.clientWidth / 2;
    node.scrollTop = node.scrollHeight * center.current.y - node.clientHeight / 2;
    center.current = null;
  }, [zoom, rotation]);

  if (failed) return <PreviewError message={t("fileTree.errMedia")} onReload={onReload} />;
  return <section className="cy-media-image" aria-label={name}>
    <div className="cy-media-image__stage" ref={viewport} tabIndex={0}
      aria-label={t("fileTree.imageKeys")} data-scrollable={scrollable}
      onDoubleClick={() => changeZoom(scale === undefined ? 1 : undefined)}
      onKeyDown={event => {
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        switch (event.key) {
          case "+": case "=": changeZoom(zoom * 1.25); break;
          case "-": changeZoom(zoom / 1.25); break;
          case "0": changeZoom(); break;
          case "1": changeZoom(1); break;
          case "r": case "R": rotate(); break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={event => {
        if (!scrollable || event.button !== 0 || event.pointerType !== "mouse") return;
        const node = event.currentTarget;
        node.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX + node.scrollLeft, y: event.clientY + node.scrollTop, pointer: event.pointerId };
      }}
      onPointerMove={event => {
        const pointer = drag.current;
        if (!pointer || event.pointerId !== pointer.pointer) return;
        event.currentTarget.scrollLeft = pointer.x - event.clientX;
        event.currentTarget.scrollTop = pointer.y - event.clientY;
      }}
      onLostPointerCapture={() => { drag.current = null; }}>
      <div className="cy-media-image__surface">
        {!width && <span role="status">{t("fileTree.previewLoading")}</span>}
        <div className="cy-media-image__frame" style={{ width: width * zoom, height: height * zoom }}>
          <img src={src} alt={name} draggable={false} decoding="async"
            style={{ width: size.width * zoom, height: size.height * zoom, transform: `translate(-50%, -50%) rotate(${rotation}deg)` }}
            onError={() => setFailed(true)}
            onLoad={event => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (!naturalWidth || !naturalHeight) { setFailed(true); return; }
              setSize({ width: naturalWidth, height: naturalHeight });
            }} />
        </div>
      </div>
    </div>
    {!!width && <div className="cy-media-image__toolbar" role="group" aria-label={t("fileTree.imageTools")}>
      <span className="cy-media-image__dimensions">{size.width} × {size.height} px</span>
      <div className="cy-media-image__actions">
        <button type="button" onClick={() => changeZoom(zoom / 1.25)} disabled={zoom <= minZoom}
          title={t("fileTree.zoomOut")} aria-label={t("fileTree.zoomOut")}><Minus size={16} /></button>
        <button type="button" onClick={() => changeZoom(1)} className="cy-media-image__scale"
          title={t("fileTree.actualSize")} aria-label={t("fileTree.actualSize")}>{Math.max(1, Math.round(100 * zoom))}%</button>
        <button type="button" onClick={() => changeZoom(zoom * 1.25)} disabled={zoom >= 8}
          title={t("fileTree.zoomIn")} aria-label={t("fileTree.zoomIn")}><Plus size={16} /></button>
        <button type="button" onClick={() => changeZoom()} aria-pressed={scale === undefined}
          title={t("fileTree.fit")} aria-label={t("fileTree.fit")}><Maximize size={16} /></button>
        <button type="button" onClick={rotate} title={t("fileTree.rotate")} aria-label={t("fileTree.rotate")}><RotateCw size={16} /></button>
        {onExpand && <button type="button" onClick={onExpand} title={t("fileTree.expand")} aria-label={t("fileTree.expand")}>
          <Expand size={16} />
        </button>}
      </div>
    </div>}
  </section>;
}

export function WorkspaceMediaPreview({ src, name, mime, active, onReload }: ImageProps & {
  mime: WorkspaceMediaMime | "image/svg+xml"; active: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => { if (!active) setExpanded(false); }, [active]);
  if (!active) return null;
  if (!src || failed) return <PreviewError message={t("fileTree.errMedia")} onReload={onReload} />;
  if (mime.startsWith("image/")) {
    return <>
      <ImageCanvas src={src} name={name} onReload={onReload} onExpand={() => setExpanded(true)} />
      <Modal open={expanded} centered title={<span className="cy-media-title" title={name}>{name}</span>}
        onCancel={() => setExpanded(false)} footer={null} width="min(1280px, 94vw)" destroyOnHidden>
        <div className="cy-media-dialog"><ImageCanvas src={src} name={name} onReload={onReload} /></div>
      </Modal>
    </>;
  }
  const player = { src, controls: true, preload: "metadata", "aria-label": name, onError: () => setFailed(true) };
  return <div className="cy-media-player">
    {mime.startsWith("audio/") ? <audio {...player} /> : <video {...player} playsInline />}
  </div>;
}
