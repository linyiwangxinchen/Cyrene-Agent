// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderLongCode } from "./long-code";

const rows = Array.from({ length: 120 }, (_, i) => ({
  children: [
    { properties: { className: ["token", "comment"] }, children: [{ value: "/* <img> " + i + " */" }] },
    { value: "\n" },
  ],
}));
const source = rows.map(row => row.children[0].children![0].value).join("\n") + "\n";

afterEach(() => vi.unstubAllGlobals());

describe("long highlighted code", () => {
  it("preserves searchable code, highlights sections once on approach and releases observers", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const observers: Observer[] = [];
    class Observer {
      constructor(readonly change: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { observers.push(this); }
      disconnect = vi.fn();
    }
    vi.stubGlobal("IntersectionObserver", Observer);
    const block = document.createElement("code");
    const root = createRoot(block);
    act(() => root.render(renderLongCode({ rows })));
    expect(observers.length).toBeGreaterThan(1);
    expect(block.textContent).toBe(source);
    expect(block.querySelector(".token")).toBeNull();
    act(() => observers[0].change([{ isIntersecting: true }]));
    expect(observers[0].disconnect).toHaveBeenCalled();
    expect(block.firstElementChild?.querySelector(".token.comment")?.textContent).toBe("/* <img> 0 */");
    expect(block.lastElementChild?.querySelector(".token")).toBeNull();
    expect(block.querySelector("img")).toBeNull();
    expect(block.textContent).toBe(source);
    act(() => root.unmount());
    expect(observers.every(observer => observer.disconnect.mock.calls.length > 0)).toBe(true);
  });
});
