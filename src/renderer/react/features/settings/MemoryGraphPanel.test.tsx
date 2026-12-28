// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryGraph } from "../../../../shared/memory-graph";
import MemoryGraphPanel from "./MemoryGraphPanel";
import { indexGraph, constellation, initialNode } from "./memory-graph-layout";

const graph: MemoryGraph = {
  nodes: [
    { id: "e", kind: "实体", category: "人物", label: "小林" },
    { id: "c", kind: "会话", label: "原对话", conversationId: "chat-1" },
    {
      id: "m",
      kind: "记忆",
      category: "项目",
      label: "重装花架",
      detail: "一起画草图",
      wikiId: "page1",
      keywords: ["花架"],
      certainty: "explicit",
    },
    { id: "p", kind: "记忆", category: "偏好", label: "喜欢蓝色", at: 24 },
  ],
  edges: [
    { from: "m", to: "c", label: "出自会话" },
    { from: "e", to: "m", label: "参与" },
    { from: "m", to: "missing", label: "未找到" },
  ],
};
let root: Root;
let host: HTMLDivElement;
const getGraph = vi.fn(async () => graph);
const onWiki = vi.fn();
const render = (scope?: Set<string>) =>
  act(async () => root.render(<MemoryGraphPanel scope={scope} onWiki={onWiki} />));
async function click(selector: string) {
  const button = host.querySelector<HTMLElement>(selector)!;
  await act(async () => button.click());
}
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  });
  Object.assign(window, {
    memoryPanel: { getGraph },
    matchMedia: () => ({
      matches: false,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, "memoryPanel");
});
it("展开默认聚焦真实关联，光点、详情、出处与重置同步，不伪造连线", async () => {
  await render();
  expect(host.querySelectorAll(".cy-stars__point")).toHaveLength(4);
  expect(host.querySelectorAll(".cy-stars__arc:not(.is-glow)")).toHaveLength(2);
  expect(host.querySelector(".cy-graph-detail")?.textContent).toContain("明确提到");
  expect(host.querySelector(".cy-graph-detail")?.textContent).toContain("聊天记录");
  expect(host.querySelector(".cy-graph-detail h4")?.textContent).toBe("重装花架");
  await click(".cy-graph-detail > button");
  expect(onWiki).toHaveBeenCalledWith("page1");
  await act(async () => {
    host
      .querySelector('[aria-label="实体 · 小林"]')!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(host.querySelector(".cy-graph-detail h4")?.textContent).toBe("小林");
  await click('[aria-label="放大"]');
  expect(host.querySelector(".cy-stars__controls")?.textContent).toContain("120%");
  await click(".cy-stars__controls button:last-child");
  expect(host.querySelector(".cy-graph-detail h4")?.textContent).toBe("重装花架");
  await click(".cy-graph-tabs button:nth-child(3)");
  expect(host.querySelector(".cy-graph-detail h4")?.textContent).toBe("喜欢蓝色");
  await click('[aria-label="时间轴"]');
  expect(host.querySelectorAll(".cy-graph-list button")).toHaveLength(1);
  await click(".cy-graph-tabs button:first-child");
  expect(host.querySelector(".cy-graph-list button")?.textContent).toContain("喜欢蓝色");
});
it("空图没有示例记忆，保留刷新入口", async () => {
  getGraph.mockResolvedValueOnce({ nodes: [], edges: [] });
  await render();
  expect(host.textContent).toContain("还没有可展示的记忆");
  expect(host.querySelector(".cy-stars__point,.cy-graph-detail")).toBeNull();
  await click('[aria-label="刷新"]');
  expect(host.querySelector(".cy-stars__point")).toBeTruthy();
});
it("大图只绘制选中记录附近的点，保留完整检索索引，按记忆筛选不带出别组的正文", () => {
  const many: MemoryGraph = { nodes: [...graph.nodes], edges: [...graph.edges] };
  for (let i = 0; i < 260; i++) {
    many.nodes.push({ id: "s" + i, kind: "记忆", label: "别的记忆" });
    many.edges.push({ from: "m", to: "s" + i, label: "关联" });
  }
  const all = indexGraph(many);
  expect(all.byDate.length).toBe(264);
  const node = initialNode(all.byDate, all)!;
  const sky = constellation(node, all.byDate, all);
  expect(sky.points.length).toBe(12);
  expect(sky.curves.length).toBe(11);
  const filtered = indexGraph(many, new Set(["m"]));
  expect([...filtered.nodes.keys()].sort()).toEqual(["c", "e", "m"]);
  expect(filtered.links.get("m")?.length).toBe(2);
});
