// @vitest-environment jsdom
import * as React from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { emptyCodeGitStatus, type CodeGitState, type CodeGitStatus } from "../../../../../shared/code-git-types";
import { CodeGitPanel } from "./CodeGitPanel";

vi.mock("../../../i18n", () => {
  const t = (key: string) => key;
  return { t, useTranslation: () => ({ t }) };
});
vi.mock("./PlanReviewPanel", () => ({ PlanReviewEntry: () => null }));
// 此测试只检查会话状态；真实 Modal 退出动画另由 Electron 隔离测试覆盖。
vi.mock("antd", () => ({
  Modal: ({ open, children }: any) => open ? createElement("div", { role: "dialog" }, children) : null,
  Input: ({ onPressEnter: _, ...props }: any) => createElement("input", props),
}));

it("closes the old Git dialog when the active session changes", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  (window as any).codeGit = {
    getStatus: async (sessionId: string) => ({
      sessionId, state: "ready", branch: { current: "main", branches: ["main", "topic"] },
      files: [], ahead: 0, lines: { insertions: 0, deletions: 0 },
      summary: { added: 0, modified: 0, deleted: 0, renamed: 0, conflicted: 0 },
    }),
    watch: async () => {}, unwatch: async () => {}, onChanged: () => () => {},
  };
  try {
    const render = (sessionId: string) => act(async () => {
      root.render(createElement(CodeGitPanel, { sessionId, todoState: null }));
    });
    await render("session-a");
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-code-git__git-actions > button")!.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await render("session-b");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>(".cy-code-git__git-actions > button")!.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    delete (window as any).codeGit;
    vi.unstubAllGlobals();
  }
});

it("watches only the current ready repository and releases a late subscription once", async () => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let state: CodeGitState = "no_workspace";
  let notify!: (payload: { sessionId: string }) => void;
  let finishWatch!: () => void;
  const watch = vi.fn(() => new Promise<void>(resolve => { finishWatch = resolve; }));
  const unwatch = vi.fn(async () => {});
  const getStatus = vi.fn(async (sessionId: string): Promise<CodeGitStatus> => ({
    ...emptyCodeGitStatus(sessionId, "no_workspace", "test"),
    state,
  }));
  Object.defineProperty(window, "codeGit", { configurable: true, value: {
    getStatus, watch, unwatch, onChanged: (fn: typeof notify) => { notify = fn; return () => {}; },
  } });
  const render = async (sessionId: string) => act(async () => {
    root.render(createElement(CodeGitPanel, { sessionId, todoState: null }));
  });
  const update = async (next: CodeGitState) => act(async () => {
    state = next;
    notify({ sessionId: "a" });
  });
  try {
    await render("a");
    for (const invalid of ["git_unavailable", "not_repository", "error"] as const) await update(invalid);
    expect(getStatus).toHaveBeenCalledTimes(4);
    expect(watch).not.toHaveBeenCalled();
    await update("ready");
    await update("ready");
    expect(watch).toHaveBeenCalledExactlyOnceWith("a");
    state = "no_workspace";
    await render("b");
    expect(watch).toHaveBeenCalledTimes(1);
    expect(unwatch).not.toHaveBeenCalled();
    await act(async () => finishWatch());
    expect(unwatch).toHaveBeenCalledExactlyOnceWith("a");

    await render("a");
    watch.mockRejectedValueOnce(new Error("repository disappeared"));
    await update("ready");
    await update("not_repository");
    expect(unwatch).toHaveBeenCalledTimes(1);
    await update("ready");
    await act(async () => finishWatch());
    await update("no_workspace");
    expect(watch).toHaveBeenCalledTimes(3);
    expect(unwatch).toHaveBeenCalledTimes(2);
    expect(unwatch).toHaveBeenLastCalledWith("a");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, "codeGit");
    vi.unstubAllGlobals();
  }
});
