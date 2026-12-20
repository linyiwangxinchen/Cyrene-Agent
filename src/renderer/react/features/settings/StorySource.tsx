import { useEffect, useRef, useState } from "react";
import { Modal, Spin } from "antd";
import type { StoryTask } from "../../../../shared/amphoreus-story";
import { useTranslation } from "../../i18n";

const label = "settingsPage.amphoreus.story.";

export function StorySource({ task, ranges, onClose }: {
  task: StoryTask;
  ranges: StoryTask["lines"];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [lines, setLines] = useState<string[] | null>();
  const [selected, setSelected] = useState<readonly [number, number]>(ranges[0] ?? [1, 1]);
  const [line, setLine] = useState(String(selected[0]));
  const reader = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function read() {
      try {
        const result = await window.companion.getWorldStoryPage?.(task.page);
        if (cancelled) return;
        setLines(result?.page === task.page && result.text ? result.text.split(/\r\n?|\n/) : null);
      } catch {
        if (!cancelled) setLines(null);
      }
    }
    void read();
    return () => { cancelled = true; };
  }, [task.page]);

  // The archive uses inclusive, one-based line numbers, including the heading and empty lines.
  useEffect(() => {
    const element = reader.current;
    const target = element?.children[selected[0] - 1] as HTMLElement | undefined;
    if (element && target) element.scrollTop = Math.max(0, target.offsetTop - 48);
  }, [lines, selected]);

  function jump(start: number, end = start) {
    setLine(String(start));
    setSelected([start, end]);
  }

  return <Modal open title={<span lang="zh-CN">{task.title}</span>} footer={null} onCancel={onClose} width={810}>
    {lines === undefined ? <Spin aria-label={t(label + "loading")} /> : !lines
      ? <p role="status">{t(label + "missing")}</p>
      : <div className="cy-story-source">
        <form onSubmit={event => {
          event.preventDefault();
          jump(Number(line));
        }}>
          <span>{t(label + "lines", { page: task.page })}</span>
          {ranges.map(([start, end]) => <button key={`${start}-${end}`} type="button" onClick={() => jump(start, end)}
            aria-pressed={start === selected[0] && end === selected[1]}>{start === end ? start : `${start}–${end}`}</button>)}
          <input type="number" min={1} max={lines.length} required value={line} aria-label={t(label + "lineNumber")}
            onChange={event => setLine(event.target.value)} />
          <button type="submit">{t(label + "go")}</button>
        </form>
        <div ref={reader} tabIndex={0} className="cy-story-source__text" role="region" aria-label={t(label + "source")} lang="zh-CN">
          {lines.map((text, index) => <div key={index} data-highlight={index + 1 >= selected[0] && index + 1 <= selected[1]}>
            <span aria-hidden>{index + 1}</span><span>{text}</span>
          </div>)}
        </div>
      </div>}
  </Modal>;
}
