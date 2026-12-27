import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import type { MemoryPanelPayload } from "../../../settings/shared/types";

type Row = MemoryPanelPayload["l2"][number];
export function collection(m: Row) {
  if (m.status === "archived") return "已收存";
  if (m.status !== "active" && m.status !== "aging") return;
  return m.recall?.visibility === "faded" ? "放淡的" : "记着的";
}
export function FadedRecord({ item }: { item: Row }) {
  const [detail, set] = useState<{ content: string; sourceQuote?: string }>();
  const [error, fail] = useState(false),
    [busy, wait] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const close = () => {
      ++seq.current;
      set(undefined);
      wait(false);
    };
    document.addEventListener("visibilitychange", close);
    return () => {
      ++seq.current;
      document.removeEventListener("visibilitychange", close);
    };
  }, [item.id]);
  async function read() {
    if (detail) {
      set(undefined);
      return;
    }
    const n = ++seq.current;
    wait(true);
    fail(false);
    try {
      const current = await window.memoryGovernance.explain(item.id);
      if (n === seq.current && current.id === item.id)
        set({ content: current.content, sourceQuote: current.sourceQuote });
    } catch {
      if (n === seq.current) fail(true);
    } finally {
      if (n === seq.current) wait(false);
    }
  }
  return (
    <div className="cy-faded-event">
      <span>
        {new Date(item.createdAt).toLocaleDateString("zh-CN", { year: "numeric", month: "short" })} ·{" "}
        {[item.recall?.tone, ...(item.recall?.cues ?? [])].filter(Boolean).join(" · ") || "旧事"}
      </span>
      <Button size="small" loading={busy} aria-expanded={!!detail} onClick={read}>
        {detail ? "收起" : "翻出来看看"}
      </Button>
      {detail && (
        <div>
          {detail.content}
          {detail.sourceQuote && <blockquote>{detail.sourceQuote}</blockquote>}
        </div>
      )}
      {error && <span role="alert">记录已变化，请刷新。</span>}
    </div>
  );
}
