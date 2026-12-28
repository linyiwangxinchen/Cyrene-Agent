import { useId, useMemo, useRef, useState } from "react";
import { Crosshair, Minus, Plus } from "lucide-react";
import type { MemoryGraphNode } from "../../../../shared/memory-graph";
import { constellation, type GraphIndex } from "./memory-graph-layout";

const home = { x: 0, y: 0, zoom: 1 };
const tones = ["rose", "iris", "honey"] as const;
function tone(node: MemoryGraphNode, center: MemoryGraphNode) {
  if (node === center || node.category === "人物") return "rose";
  if (node.kind === "出处" || node.category === "项目") return "iris";
  if (node.kind === "主题" || node.category === "偏好") return "honey";
  let hash = 0;
  for (const c of node.id) hash = (31 * hash + c.charCodeAt(0)) | 0;
  return tones[Math.abs(hash) % tones.length];
}

export function MemoryConstellation({
  current,
  rows,
  index,
  select,
  reset,
}: {
  current: MemoryGraphNode;
  rows: MemoryGraphNode[];
  index: GraphIndex;
  select: (id: string) => void;
  reset: () => void;
}) {
  const id = useId().replace(/:/g, "");
  const { points, curves } = useMemo(() => constellation(current, rows, index), [current, rows, index]);
  const [view, setView] = useState(home);
  const [hint, setHint] = useState("");
  const drag = useRef<{ x: number; y: number } | null>(null);
  const zoom = (delta: number) =>
    setView((v) => ({ ...v, zoom: Math.min(2.4, Math.max(0.6, v.zoom + delta)) }));
  function choose(node: MemoryGraphNode) {
    setView(home);
    setHint("");
    select(node.id);
  }
  return (
    <div className="cy-stars">
      <svg
        className="cy-stars__sky"
        viewBox="0 0 560 336"
        aria-label="记忆关联图，拖动平移，选择记忆点查看详情"
        onWheel={(e) => zoom(e.deltaY < 0 ? 0.1 : -0.1)}
        onPointerDown={(e) => {
          if (e.target !== e.currentTarget || e.button !== 0) return;
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const scale = e.currentTarget.getScreenCTM()?.a || 1;
          const dx = (e.clientX - drag.current.x) / scale,
            dy = (e.clientY - drag.current.y) / scale;
          drag.current = { x: e.clientX, y: e.clientY };
          setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
        }}
      >
        <defs>
          {tones.map((color) => (
            <g key={color} className={`cy-star--${color}`}>
              <radialGradient id={id + color} cx="34%" cy="26%" r="84%">
                <stop stopColor="color-mix(in srgb, currentColor 57%, var(--star-light))" />
                <stop offset=".64" stopColor="currentColor" />
                <stop offset="1" stopColor="color-mix(in srgb, currentColor 84%, var(--rb-rose-ink))" />
              </radialGradient>
              <radialGradient id={id + color + "-halo"}>
                <stop stopColor="currentColor" stopOpacity=".64" />
                <stop offset=".38" stopColor="currentColor" stopOpacity=".27" />
                <stop offset=".66" stopColor="currentColor" stopOpacity=".1" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </radialGradient>
            </g>
          ))}
          <path id={id + "-star"} d="M0-10Q1-1 8 0Q1 1 0 10Q-1 1-8 0Q-1-1 0-10Z" />
        </defs>
        <g transform={`translate(${280 + view.x} ${168 + view.y}) scale(${view.zoom}) translate(-280 -168)`}>
          <g pointerEvents="none">
            {curves.map(({ source, dest, edge, d, starX, starY }, i) => (
              <g
                key={i}
                className={`cy-star--${tone(dest.node, current)}`}
                opacity={source.node === current ? 1 : 0.62}
              >
                <path d={d} className="cy-stars__arc" strokeDasharray={edge.weak ? "4 6" : undefined} />
                <path d={d} className="cy-stars__arc is-glow" />
                {source.node === current && (
                  <use href={"#" + id + "-star"} transform={`translate(${starX} ${starY}) scale(.78)`} className="cy-stars__glint" />
                )}
              </g>
            ))}
            {[
              [69, 196, 1.1],
              [171, 124, 0.55],
              [183, 112, 0.86],
              [190, 126, 0.42],
              [469, 219, 0.86],
              [479, 204, 0.54],
              [456, 215, 0.45],
              [302, 56, 0.56],
            ]
              .filter(
                ([x, y]) =>
                  points.every((p) => Math.hypot(x - p.x, y - p.y) > p.r + 19) &&
                  curves.every((c) => Math.hypot(x - c.starX, y - c.starY) > 23),
              )
              .map(([x, y, s], i) => (
                <use
                  key={i}
                  href={"#" + id + "-star"}
                  transform={`translate(${x} ${y}) scale(${s})`}
                  className={`cy-stars__glint cy-star--${i === 0 || i === 7 ? "iris" : "honey"}`}
                />
              ))}
          </g>
          {points.map(({ node, x, y, r }) => {
            const color = tone(node, current);
            const label = node.kind + " · " + node.label;
            return (
              <g
                key={node.id}
                transform={`translate(${x} ${y})`}
                tabIndex={0}
                className={`cy-stars__point cy-star--${color}`}
                role="button"
                aria-pressed={node === current}
                aria-label={label}
                onClick={() => choose(node)}
                onMouseEnter={() => setHint(label)}
                onMouseLeave={() => setHint("")}
                onFocus={() => setHint(label)}
                onBlur={() => setHint("")}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    choose(node);
                  }
                }}
              >
                <circle r={r * 3.2} fill={`url(#${id + color}-halo)`} pointerEvents="none" />
                <circle r={r} className="cy-stars__pearl" fill={`url(#${id + color})`} />
                <circle r={r + 5} className="cy-stars__ring" />
                <circle r={Math.max(28, r + 5)} fill="transparent" />
              </g>
            );
          })}
        </g>
      </svg>
      {hint && <span className="cy-stars__hint">{hint}</span>}
      <div className="cy-graph-segment cy-stars__controls">
        <button type="button" aria-label="放大" disabled={view.zoom >= 2.4} onClick={() => zoom(0.2)}>
          <Plus size={16} />
        </button>
        <button type="button" aria-label="缩小" disabled={view.zoom <= 0.6} onClick={() => zoom(-0.2)}>
          <Minus size={16} />
        </button>
        <span>{Math.round(view.zoom * 100)}%</span>
        <button
          type="button"
          onClick={() => {
            setView(home);
            reset();
          }}
        >
          <Crosshair size={15} />
          重置
        </button>
      </div>
    </div>
  );
}
