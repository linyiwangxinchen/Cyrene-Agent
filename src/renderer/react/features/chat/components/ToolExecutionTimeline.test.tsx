// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolExecutionRecord } from "../../../../../shared/chat-types";
import { toolResultPresentation } from "../../../../../shared/tool-presentation";
import { ToolExecutionContent } from "./ToolExecutionTimeline";
import { FileLinkContext } from "./FileLinkContext";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls: ToolExecutionRecord[] = [
  { id: "1", name: "lookup", status: "success", durationMs: 412, result: "a".repeat(2700) + "ending",
    argsText: JSON.stringify({ note: "<img>", nested: { api_key: "never-visible" } }) },
  { id: "2", name: "read_file", status: "running", startedAt: 5000, argsText: '{"path":"foo.txt"}' },
  { id: "3", name: "lookup", status: "error", durationMs: 75, result: '{"status":"success"}' },
  { id: "4", name: "lookup", status: "error", outcome: "unknown", durationMs: 72891 },
  { id: "5", name: "lookup", status: "error", outcome: "not_executed" },
];
describe("ToolExecutionContent", () => {
  let node: HTMLElement;
  let root: Root;
  const click = (selector: string) => act(() => node.querySelector<HTMLButtonElement>(selector)!.click());
  beforeEach(() => {
    node = document.createElement("div");
    document.body.append(node);
    root = createRoot(node);
    vi.useFakeTimers();
    vi.setSystemTime(6000);
  });
  afterEach(() => {
    act(() => root.unmount());
    node.remove();
    vi.useRealTimers();
  });

  it("collapses long sequences, distinguishes every state, and limits previews to opened calls", () => {
    act(() => root.render(<ToolExecutionContent tools={calls} />));
    expect(node.querySelector(".cy-tool-executions__heading")?.getAttribute("aria-expanded")).toBe("false");
    expect(node.querySelectorAll(".cy-tool-counts [data-state]")).toHaveLength(5);
    expect(node.querySelector("li")).toBeNull();
    click(".cy-tool-executions__heading");
    expect([...node.querySelectorAll("li")].map(item => item.dataset.state))
      .toEqual(["success", "running", "failure", "unknown", "not_executed"]);
    expect([...node.querySelectorAll(".cy-tool-time")].map(item => item.textContent))
      .toEqual(["0.4s", "1.0s", "75ms", "1m 12s"]);
    act(() => vi.advanceTimersByTime(2000));
    expect(node.querySelector('[data-state="running"] .cy-tool-time')?.textContent).toBe("3.0s");
    expect(node.textContent).not.toContain("api_key");
    click(".cy-tool-row__toggle");
    expect(node.textContent).toContain("api_key");
    expect(node.textContent).not.toContain("never-visible");
    expect(node.textContent).toContain("<img>");
    expect(node.querySelector(".cy-tool-details img")).toBeNull();
    expect(node.textContent).toContain("仅显示部分输出");
    expect(node.textContent).not.toContain("ending");
    click('li[data-state="unknown"] .cy-tool-row__toggle');
    expect(node.querySelector(".cy-tool-details__warning")).not.toBeNull();
  });

  it("uses a single clock when the same call is also visible in the inspector", () => {
    const view = (extra: boolean) => <>
      <ToolExecutionContent tools={[calls[1]]} />
      {extra && <ToolExecutionContent tools={[calls[1]]} />}
    </>;
    act(() => root.render(view(false)));
    act(() => vi.advanceTimersByTime(550));
    act(() => root.render(view(true)));
    expect(vi.getTimerCount()).toBe(1);
    expect([...node.querySelectorAll(".cy-tool-time")].map(n => n.textContent)).toEqual(["1.0s", "1.0s"]);
    act(() => vi.advanceTimersByTime(450));
    expect([...node.querySelectorAll(".cy-tool-time")].map(n => n.textContent)).toEqual(["2.0s", "2.0s"]);
    act(() => root.render(null));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops timers for interrupted calls, and preserves an explicitly expanded trace", () => {
    act(() => root.render(<ToolExecutionContent tools={calls} interrupted defaultExpanded />));
    expect(node.querySelectorAll("li")).toHaveLength(5);
    expect(node.querySelectorAll('li[data-state="unknown"]')).toHaveLength(2);
    expect(node.querySelector('li[data-state="running"]')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("continues to preview workspace files without toggling details", () => {
    const openFile = vi.fn();
    act(() => root.render(<FileLinkContext.Provider value={{ openFile, workspaceRoot: "/repo" }}>
      <ToolExecutionContent tools={[calls[1]]} />
    </FileLinkContext.Provider>));
    click(".cy-tool-executions__file");
    expect(openFile).toHaveBeenCalledWith("foo.txt");
    expect(node.querySelector(".cy-tool-details")).toBeNull();
  });

  it("ignores untrusted or malformed display metadata", () => {
    expect(toolResultPresentation("failed", { outcome: "unknown", durationMs: 4 })).toEqual({ status: "error" });
    expect(toolResultPresentation("failed", { type: "tool_end", outcome: "success", durationMs: -1 }))
      .toEqual({ status: "error" });
    expect(toolResultPresentation("failed", { type: "tool_end", outcome: "not_executed", durationMs: 100 }))
      .toEqual({ status: "error", outcome: "not_executed" });
    expect(toolResultPresentation("success", null)).toEqual({ status: "success" });
  });
});
