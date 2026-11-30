// @vitest-environment jsdom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MemoryPanelPayload } from "../../../settings/shared/types";
import { MemorySettingsPanel } from "./MemorySettingsPanel";

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});
const getComputedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = (element) => getComputedStyle(element);

let root: Root | undefined;

function snapshot(label: string): MemoryPanelPayload {
  return {
    l0: { preferredName: label, occupation: "学生", longTermInterests: "音乐", language: "中文", permanentNote: "" },
    l1: { recentGoals: label, recentPreferences: "", currentProject: "" },
    l2: [{ id: "episode", content: `事件 ${label}`, triggerText: "原文", status: "active", weight: 1, createdAt: 1 }],
    reflections: [{ id: "reflection", title: "回顾", body: `回顾 ${label}`, meta: "" }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function renderPanel(getData: () => Promise<MemoryPanelPayload>) {
  Object.assign(window, {
    settings: { getConfig: async () => ({ memoryMode: "vector" }) },
    memoryPanel: {
      getData,
      getVaultConfig: async () => ({ vaultPath: "", autoSync: false, lastSyncAt: 0 }),
      getSummaryMemory: async () => null,
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(createElement(MemorySettingsPanel)); });
  return host;
}

function profileField(host: ParentNode, tier: "l0" | "l1") {
  return host.querySelectorAll(".cy-memory-fields")[tier === "l0" ? 0 : 1]
    .querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
}

function buttonByText(host: ParentNode, text: string) {
  return Array.from(host.querySelectorAll("button")).find(button => button.textContent?.replace(/\s/g, "") === text)!;
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = undefined;
  document.body.innerHTML = "";
  delete (window as Window & { memoryPanel?: unknown }).memoryPanel;
  delete (window as Window & { settings?: unknown }).settings;
  vi.useRealTimers();
});

it("shows background extraction results without reopening the memory panel", async () => {
  const getData = vi.fn().mockResolvedValueOnce(snapshot("旧内容")).mockResolvedValue(snapshot("新内容"));
  const host = await renderPanel(getData);
  expect(profileField(host, "l0").value).toBe("旧内容");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(profileField(host, "l0").value).toBe("新内容");
  expect(profileField(host, "l1").value).toBe("新内容");
  expect(host.textContent).toContain("事件 新内容");
  expect(host.textContent).toContain("回顾 新内容");
});

it.each(["l0", "l1"] as const)("preserves the %s draft when editing begins during an in-flight refresh", async (tier) => {
  const pending = deferred<MemoryPanelPayload>();
  const getData = vi.fn().mockResolvedValueOnce(snapshot("旧内容")).mockReturnValueOnce(pending.promise);
  const host = await renderPanel(getData);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  const field = profileField(host, tier);
  const card = field.closest(".cy-memory-card")!;
  await act(async () => { buttonByText(card, "编辑").click(); });
  await act(async () => {
    const prototype = tier === "l0" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, "未保存草稿");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { pending.resolve(snapshot("后台更新")); });
  expect(field.value).toBe("未保存草稿");
  expect(profileField(host, tier === "l0" ? "l1" : "l0").value).toBe("后台更新");
  expect(host.textContent).toContain("事件 后台更新");
  expect(host.textContent).toContain("回顾 后台更新");
  await act(async () => { buttonByText(card, "取消").click(); });
  expect(field.value).toBe("后台更新");
});

it("waits for slow reads and stops refreshing after the panel closes", async () => {
  const pending = deferred<MemoryPanelPayload>();
  const getData = vi.fn().mockResolvedValueOnce(snapshot("旧内容")).mockReturnValueOnce(pending.promise);
  await renderPanel(getData);
  await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
  expect(getData).toHaveBeenCalledTimes(2);
  await act(async () => { root!.unmount(); });
  root = undefined;
  await act(async () => {
    pending.resolve(snapshot("后台更新"));
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(getData).toHaveBeenCalledTimes(2);
});

it("reads the saved snapshot after an older refresh without overlapping requests", async () => {
  const pending = deferred<MemoryPanelPayload>();
  const getData = vi.fn().mockResolvedValueOnce(snapshot("旧内容"))
    .mockReturnValueOnce(pending.promise).mockResolvedValue(snapshot("已保存"));
  const host = await renderPanel(getData);
  const saveL0 = vi.fn(async () => ({ ok: true }));
  Object.assign(window.memoryPanel, { saveL0 });
  const field = profileField(host, "l0");
  const card = field.closest(".cy-memory-card")!;
  await act(async () => { buttonByText(card, "编辑").click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  await act(async () => { buttonByText(card, "保存").click(); });
  expect(saveL0).toHaveBeenCalledTimes(1);
  expect(getData).toHaveBeenCalledTimes(2);
  await act(async () => { pending.resolve(snapshot("旧快照")); });
  expect(getData).toHaveBeenCalledTimes(3);
  expect(host.textContent).toContain("事件 已保存");
});

it("keeps the visible snapshot on a failed refresh and retries later", async () => {
  const getData = vi.fn().mockResolvedValueOnce(snapshot("旧内容"))
    .mockRejectedValueOnce(new Error("temporary read failure")).mockResolvedValue(snapshot("已恢复"));
  const host = await renderPanel(getData);
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(profileField(host, "l0").value).toBe("旧内容");
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(profileField(host, "l0").value).toBe("已恢复");
});
