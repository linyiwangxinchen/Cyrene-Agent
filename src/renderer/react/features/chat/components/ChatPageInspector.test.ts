// @vitest-environment jsdom

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./PlanReviewPanel", () => ({
  PlanContent: () => null,
  planTabDotClass: () => "is-review",
  planTabLabel: () => "计划 · 待审批",
}));
vi.mock("./ReviewInspector", () => ({
  ReviewDiffContent: () => null,
  ExecutionTrace: ({ messageId }: { messageId: string }) => "trace-" + messageId,
}));
// FileTreePanel 会引入 ChatMessageList 的 MarkdownContent（MD 预览用），
// 正文渲染涉及浏览器样式与插件链；该结构测试只需轻量替身。
vi.mock("./ChatMessageList", () => ({
  MarkdownContent: ({ content }: { content: string }) => createElement("div", null, content),
}));

import { ChatPageInspector } from "./ChatPageInspector";

describe("ChatPageInspector", () => {
  it("keeps a closeable trace bound to its session", () => {
    const render = (sessionId?: string) => renderToStaticMarkup(createElement(ChatPageInspector, {
      sessionId, trace: { messageId: "msg1", tools: [{ id: "a", name: "list_dir", status: "running" }], interrupted: false },
      filesTabOpen: false, filesTabPinned: false, browserTabOpen: false, fileTabs: [], diffTabs: [],
      activePlan: null, planDrawerOpen: false, planTabId: "plan:session", activeTabId: "trace",
      onTabChange: vi.fn(), onCloseTab: vi.fn(), onOpenFile: vi.fn(),
    }));
    expect(render("one")).toContain("trace-msg1");
    expect(render("one")).toContain("关闭 执行追踪");
    expect(render()).toBe("");
  });

  it("renders nothing when no inspector tab is available", () => {
    const html = renderToStaticMarkup(createElement(ChatPageInspector, {
      sessionId: undefined,
      browserTabOpen: false,
      workspaceRoot: undefined,
      filesTabOpen: false,
      filesTabPinned: false,
      fileTabs: [],
      diffTabs: [],
      activePlan: null,
      planDrawerOpen: false,
      planTabId: "plan:session",
      activeTabId: null,
      onTabChange: () => undefined,
      onCloseTab: () => undefined,
      onOpenFile: () => undefined,
    }));

    expect(html).toBe("");
  });
});
