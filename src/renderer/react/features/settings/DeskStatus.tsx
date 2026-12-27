import { useEffect, useState } from "react";
import { BookOpen, Flower2, Palette } from "lucide-react";
import type { DeskStatusSnapshot } from "../../../../shared/personal-life";
import "./desk-status.css";

const key = "cyrene.showDeskCounts";
export function showDesk() {
  try {
    return localStorage.getItem(key) === "yes";
  } catch {
    return false;
  }
}
export function setShowDesk(next: boolean) {
  try {
    localStorage.setItem(key, next ? "yes" : "no");
    window.dispatchEvent(new Event("desk-visibility"));
  } catch {
    /* private storage disabled */
  }
}
export function DeskStatus({ value: s }: { value: DeskStatusSnapshot }) {
  return (
    <div className="cy-desk-counts">
      <b>
        {s.solarTerm ?? s.season} · {s.period}
      </b>
      {s.weather && <small>{s.weather}</small>}
      {(s.sketch || s.garden || s.press) && (
        <div className="cy-desk-metrics">
          {s.sketch && (
            <span>
              <Palette size={15} />
              画纸 {s.sketch.marks}/32 笔
            </span>
          )}
          {s.garden && (
            <span>
              <Flower2 size={15} />
              花圃 {s.garden.flowers} 株
              {s.garden.remaining != null &&
                " · " + (s.garden.flowers > 1 ? "最少" : "") + "余光 " + s.garden.remaining + "/6"}
            </span>
          )}
          {s.press && (
            <span>
              <BookOpen size={15} />
              小刊余 {s.press.remaining} 回
            </span>
          )}
        </div>
      )}
    </div>
  );
}
export function SidebarDesk() {
  const [value, setValue] = useState<DeskStatusSnapshot | null>(null);
  useEffect(() => {
    let request = 0;
    const read = async () => {
      const n = ++request;
      if (!showDesk() || document.hidden || !window.companion?.getDeskStatus) {
        setValue(null);
        return;
      }
      try {
        const status = await window.companion.getDeskStatus();
        if (n === request) setValue(status);
      } catch {
        if (n === request) setValue(null);
      }
    };
    void read();
    const id = setInterval(read, 45000);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("storage", read);
    window.addEventListener("desk-visibility", read);
    return () => {
      ++request;
      clearInterval(id);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("storage", read);
      window.removeEventListener("desk-visibility", read);
    };
  }, []);
  return value ? (
    <details className="cy-side-desk">
      <summary>手边近况</summary>
      <DeskStatus value={value} />
    </details>
  ) : null;
}
