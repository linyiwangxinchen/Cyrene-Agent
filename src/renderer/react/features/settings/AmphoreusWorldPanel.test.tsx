// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AmphoreusWorldPanel } from "./AmphoreusWorldPanel";
import type { StoryTask } from "../../../../shared/amphoreus-story";
import { createDefaultXilianWorldData, type XilianWorldView } from "../../../../shared/xilian-world";
import { AMPHOREUS_LOCATIONS } from "../../../../shared/amphoreus-canon";
import { amphoreusView, createAmphoreusState } from "../../../../main/amphoreus-world/engine";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
Object.defineProperty(window, "matchMedia", { writable: true, value: vi.fn(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) });
const computedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = (element) => computedStyle(element);
let root: Root | undefined;
let host: HTMLDivElement;
let view: XilianWorldView;
const getWorld = vi.fn();
const configureWorld = vi.fn();
const getWorldHistory = vi.fn();
beforeEach(() => {
  const now = Date.parse("2026-11-10T12:30:00Z");
  view = { ...createDefaultXilianWorldData("2026-11-10", now), locations: AMPHOREUS_LOCATIONS, amphoreus: amphoreusView(createAmphoreusState(now), now, "UTC") };
  getWorld.mockReset().mockImplementation(async () => structuredClone(view));
  configureWorld.mockReset().mockImplementation(async ({ narrativeEnabled }) => { view.amphoreus!.narrativeEnabled = narrativeEnabled; });
  getWorldHistory.mockReset().mockResolvedValue({ entries: [] });
  localStorage.clear();
  Object.assign(window, { companion: { getWorld, configureWorld, getWorldHistory } });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; document.body.innerHTML = ""; vi.useRealTimers(); });
async function render() { await act(async () => { root!.render(createElement(AmphoreusWorldPanel)); }); }
const button = (text: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.replace(/\s/g, "") === text)!;
const tab = (text: string) => Array.from(host.querySelectorAll<HTMLElement>('[role="tab"]')).find((b) => b.textContent === text)!;

function withStory(focusPage?: number) {
  const task: StoryTask = {
    page: 1, title: "银辇", summary: "第一段梗概", sha256: "test", tags: ["丹恒"], lines: [[2, 3]], episodes: [],
  };
  view.amphoreus!.story = {
    revision: "test", focusPage,
    chapters: [
      { version: "3.0", title: "初至", tasks: [task] },
      { version: "3.5", title: "归来", tasks: [{
        ...task, page: 48, title: "回到村子", summary: "第二段梗概", tags: ["昔涟", "哀丽秘榭"],
        episodes: [{ id: "fragments", title: "湖畔", perspective: "同行", fact: "湖边的秋千", limit: "只剩零星片段", lines: [[4, 5]] }],
      }] },
      { version: "补录", title: "如我所书", tasks: [{ ...task, page: 81, title: "《如我所书》", summary: "补录内容" }] },
    ],
  };
  const setWorldStoryFocus = vi.fn().mockResolvedValue(undefined);
  const getWorldStoryPage = vi.fn().mockResolvedValue(null);
  Object.assign(window.companion, { setWorldStoryFocus, getWorldStoryPage });
  return { setWorldStoryFocus, getWorldStoryPage };
}

it("有剧情时不运行世界模拟，按目录跨卷阅读并只在本机记录书签", async () => {
  vi.useFakeTimers();
  const { setWorldStoryFocus, getWorldStoryPage } = withStory();
  await render();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(host.textContent).not.toContain("续写");
  expect(host.textContent).not.toContain("第二段梗概");
  expect(button("上一篇").disabled).toBe(true);
  expect(host.textContent).toContain("本篇没有收录昔涟的视角笔记");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(getWorld).toHaveBeenCalledTimes(1);
  await act(async () => button("下一篇").click());
  expect(host.querySelector("h2")?.textContent).toBe("回到村子");
  expect(host.textContent).toContain("湖边的秋千");
  expect(host.textContent).toContain("只剩零星片段");
  await act(async () => root!.unmount());
  root = createRoot(host);
  await render();
  expect(host.querySelector("select")?.value).toBe("3.5");
  await act(async () => button("下一篇").click());
  expect(host.textContent).toContain("补录梗概");
  expect(button("下一篇").disabled).toBe(true);
  await act(async () => button("上一篇").click());
  expect(host.querySelector("h2")?.textContent).toBe("回到村子");
  expect(setWorldStoryFocus).not.toHaveBeenCalled();
  expect(getWorldStoryPage).not.toHaveBeenCalled();
  expect(configureWorld).not.toHaveBeenCalled();
  expect(getWorldHistory).not.toHaveBeenCalled();
});

it("按角色、地点和视角关键词跨卷查找，不因搜索改动共读篇目", async () => {
  const { setWorldStoryFocus } = withStory(81);
  await render();
  const input = host.querySelector("input")!;
  async function search(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await search("哀丽秘榭  昔涟 秋千");
  const results = host.querySelectorAll<HTMLButtonElement>("ol button");
  expect(results).toHaveLength(1);
  expect(results[0].textContent).toContain("回到村子");
  await act(async () => results[0].click());
  expect(host.querySelector("select")?.value).toBe("3.5");
  await search("无匹配");
  expect(host.textContent).toContain("没有匹配的篇目");
  await act(async () => button("昔涟").click());
  expect(input.value).toBe("昔涟");
  await act(async () => {
    const select = host.querySelector("select")!;
    select.value = "补录";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(input.value).toBe("");
  expect(button("取消共读").getAttribute("aria-pressed")).toBe("true");
  expect(setWorldStoryFocus).not.toHaveBeenCalled();
});

it("明确点选才写入私聊共读，翻页后仍可撤销，失败保留原状态", async () => {
  const { setWorldStoryFocus } = withStory();
  await render();
  await act(async () => button("与昔涟共读").click());
  expect(setWorldStoryFocus).toHaveBeenCalledExactlyOnceWith(1);
  expect(host.textContent).toContain("不会自动发消息");
  await act(async () => button("下一篇").click());
  expect(button("与昔涟共读").getAttribute("aria-pressed")).toBe("false");
  expect(setWorldStoryFocus).toHaveBeenCalledTimes(1);
  setWorldStoryFocus.mockRejectedValueOnce(new Error("secret-path"));
  await act(async () => button("取消共读").click());
  expect(host.textContent).not.toContain("secret-path");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("共读设置未更改");
  await act(async () => button("取消共读").click());
  expect(setWorldStoryFocus).toHaveBeenLastCalledWith(null);
  expect(button("取消共读")).toBeUndefined();
});

it("原文使用一基行号，保留空行，按视角证据定位且不执行其中的标签", async () => {
  const { getWorldStoryPage } = withStory();
  getWorldStoryPage.mockResolvedValue({ page: 48, text: "# 标题\r\n\r\n普通一行\r\n<img src=bad>\r\n第五行" });
  await render();
  await act(async () => button("下一篇").click());
  expect(getWorldStoryPage).not.toHaveBeenCalled();
  await act(async () => button("4–5").click());
  expect(getWorldStoryPage).toHaveBeenCalledExactlyOnceWith(48);
  const source = document.querySelector(".cy-story-source__text")!;
  expect(source.querySelector("img")).toBeNull();
  expect(source.children).toHaveLength(5);
  expect([...source.querySelectorAll('[data-highlight="true"]')].map(node => node.textContent)).toEqual(["4<img src=bad>", "5第五行"]);
});

it("拒绝显示不匹配的原文，缺少共读接口时仍可读剧情", async () => {
  const { getWorldStoryPage } = withStory();
  Object.assign(window.companion, { setWorldStoryFocus: undefined });
  getWorldStoryPage.mockResolvedValue({ page: 48, text: "错误页面内容" });
  await render();
  expect(button("与昔涟共读").disabled).toBe(true);
  expect(host.textContent).toContain("第一段梗概");
  await act(async () => button("查看原文").click());
  expect(document.body.textContent).toContain("未找到与此篇匹配的本地原文");
  expect(document.body.textContent).not.toContain("错误页面内容");
});

it("支持剧情接口的宿主缺少目录时不回退到虚构模拟，也不启动轮询", async () => {
  vi.useFakeTimers();
  const getWorldUpdate = vi.fn().mockResolvedValue({ view, cursor: "incomplete" });
  Object.assign(window.companion, { getWorldUpdate, getWorldStoryPage: vi.fn() });
  await render();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  expect(host.textContent).not.toContain("续写");
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(getWorldUpdate).toHaveBeenCalledTimes(1);
  expect(getWorld).not.toHaveBeenCalled();
});

it("shows model availability separately from residents’ independent meals and allows a daily-generation toggle", async () => {
  await render();
  expect(host.textContent).toContain("翁法罗斯");
  expect(host.textContent).toContain("等待今日续写");
  await act(async () => tab("居民").click());
  expect(host.querySelectorAll("article").length).toBeGreaterThanOrEqual(19);
  expect(host.textContent).toContain("德墨忒尔");
  expect(host.textContent).toContain("吃午餐");
  await act(async () => (host.querySelector('[role="switch"]') as HTMLElement).click());
  expect(configureWorld).toHaveBeenCalledWith({ narrativeEnabled: false });
  expect(host.textContent).toContain("仅按日常作息运行");
});

it("pauses background polling, refreshes when visible, and cleans up on unmount", async () => {
  vi.useFakeTimers(); await render();
  expect(getWorld).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
  expect(getWorld).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(getWorld).toHaveBeenCalledTimes(2);
  await act(async () => root!.unmount()); root = undefined;
  await vi.advanceTimersByTimeAsync(120_000);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(getWorld).toHaveBeenCalledTimes(2);
});

it("offers a retry and keeps provider errors out of the page", async () => {
  getWorld.mockRejectedValueOnce(new Error("secret-provider-url"));
  await render();
  expect(host.textContent).toContain("暂时无法读取世界");
  expect(host.textContent).not.toContain("secret-provider-url");
  await act(async () => button("重试").click());
  expect(host.textContent).toContain("12:30");
  expect(host.textContent).not.toContain("暂时无法读取世界");
});

function failedNarrative(count = 3) {
  view.amphoreus!.narrative = { date: "2026-11-10", timezone: "UTC", status: "failed", count, attemptedAt: Date.parse("2026-11-10T12:00:00Z"), retryAt: Date.parse("2026-11-10T13:00:00Z"), error: "request_failed" };
  view.amphoreus!.budget = { used: count, limit: 8 };
  view.amphoreus!.narrativeRecovery = { canRetry: true, blockedBy: "attempt_limit" };
}

it("explains the automatic limit and retries with remaining budget without resetting the attempt count", async () => {
  failedNarrative();
  configureWorld.mockImplementation(async () => {
    view.amphoreus!.narrative = { ...view.amphoreus!.narrative!, count: 4, status: "generating", error: undefined };
    view.amphoreus!.budget.used = 4;
    view.amphoreus!.narrativeRecovery = { canRetry: false, blockedBy: "generating" };
  });
  await render();
  expect(host.textContent).toContain("本项自动尝试已达 3 次，今天不再自动重试");
  expect(host.textContent).toContain("本项尝试次数 3");
  expect(host.textContent).toContain("今日世界推演 3/8");
  expect(host.textContent).not.toContain("将按每日额度稍后重试");
  expect(host.textContent).not.toContain("下次自动重试时间");
  expect(host.textContent).toContain("手动重试会继续使用今日剩余额度");
  await act(async () => button("重试本次续写").click());
  expect(configureWorld).toHaveBeenCalledExactlyOnceWith({ narrativeEnabled: true, retryNarrative: true });
  expect(getWorld).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("本项尝试次数 4");
  expect(host.textContent).toContain("今日世界推演 4/8");
  expect(host.textContent).not.toContain("4/3");
  expect(host.textContent).toContain("正在续写");
  expect(button("重试本次续写")).toBeUndefined();
});

it("shows exhausted daily budget without offering or promising another retry", async () => {
  failedNarrative();
  view.amphoreus!.budget.used = 8;
  view.amphoreus!.narrativeRecovery = { canRetry: false, blockedBy: "daily_budget" };
  await render();
  expect(host.textContent).toContain("今日世界推演 8/8");
  expect(host.textContent).toContain("将于当地时间明天恢复");
  expect(host.textContent).not.toContain("下次自动重试时间");
  expect(button("重试本次续写")).toBeUndefined();
  expect(configureWorld).not.toHaveBeenCalled();
});

it("shows a scheduled retry in local time and distinguishes safe model failure categories", async () => {
  failedNarrative(1);
  view.amphoreus!.narrative!.failure = { category: "AUTH", status: 401 };
  Object.assign(view.amphoreus!.narrative!.failure, { message: "private-provider-url-and-key", responseBody: "private-error-body" });
  view.amphoreus!.narrativeRecovery = { canRetry: true, automaticRetryAt: Date.parse("2026-11-10T13:00:00Z") };
  await render();
  expect(host.textContent).toContain("模型认证失败，请检查供应商密钥");
  expect(host.textContent).toContain("HTTP 401");
  expect(host.textContent).toContain("下次自动重试时间");
  expect(host.textContent).toContain("13:00");
  expect(host.textContent).not.toContain("private-");
});

it("keeps an unclassified historical failure honest and hides retry actions while disabled", async () => {
  failedNarrative();
  await render();
  expect(host.textContent).toContain("具体原因尚未确定");
  expect(host.textContent).not.toContain("超时");
  view.amphoreus!.narrativeEnabled = false;
  await act(async () => button("刷新").click());
  expect(host.textContent).toContain("仅按日常作息运行");
  expect(host.textContent).not.toContain("具体原因尚未确定");
  expect(button("重试本次续写")).toBeUndefined();
});

it("reports retry start failures without exposing provider details or promising a scheduled retry", async () => {
  failedNarrative();
  configureWorld.mockRejectedValueOnce(new Error("private-provider-retry-error"));
  await render();
  await act(async () => button("重试本次续写").click());
  expect(host.textContent).toContain("未能启动重试，请刷新状态后再试");
  expect(host.textContent).not.toContain("private-provider");
  expect(host.textContent).not.toContain("下次自动重试时间");
});

it("loads history only when opened and applies resident and location filters", async () => {
  await render(); expect(getWorldHistory).not.toHaveBeenCalled();
  await act(async () => tab("居民").click());
  await act(async () => button("查看此人的完整经历").click());
  expect(getWorldHistory).toHaveBeenLastCalledWith(expect.objectContaining({ residentId: "aglaea", limit: 30 }));
  await act(async () => tab("地点").click());
  await act(async () => button("查看此地历史").click());
  expect(getWorldHistory).toHaveBeenLastCalledWith(expect.objectContaining({ locationId: "okhema", residentId: undefined }));
});

it("shows Cyrene's personal projects and known moments without presenting planned outcomes as facts", async () => {
  const now = Date.parse("2026-11-10T12:30:00Z");
  view.amphoreus!.personal = {
    residentId: "cyrene", energy: 77, mood: "想把手边的小事做完", attention: "还想补完那张清单",
    goals: [{ id: "project", title: "整理有趣的街角见闻", progress: 20, status: "active", updatedAt: now, reason: "今天记下了第一处", stage: "收集线索", nextStep: "有空再去看看另一条街" }],
    actions: [
      { id: "future", residentId: "cyrene", goalId: "project", title: "打算整理第二页", intent: "把已经记下的内容分一分类", activity: "study", startsAt: now + 3600_000, endsAt: now + 7200_000, locationId: "okhema", status: "planned", version: 1, stage: "起意", outcome: "不应出现的未来成功", artifact: "不应出现的未来成果" },
      { id: "past", residentId: "cyrene", goalId: "project", title: "整理第一页", intent: "留下今天的小发现", activity: "study", startsAt: now - 3600_000, endsAt: now - 1800_000, locationId: "okhema", status: "completed", version: 2, stage: "整理", outcome: "整理好了一段记录", artifact: "一张写到一半的清单" },
    ],
    experiences: [{ id: "heard", eventId: "news", at: now - 1200_000, kind: "heard", text: "午餐时听到一段有趣的故事", source: "午餐时的交谈", locationId: "okhema" }], changes: [],
  };
  await render();
  const personal = host.querySelector('[aria-label="昔涟的此刻"]')!;
  expect(personal.textContent).toContain("整理有趣的街角见闻");
  expect(personal.textContent).toContain("收集线索");
  expect(personal.textContent).toContain("还想补完那张清单");
  expect(personal.textContent).toContain("午餐时听到一段有趣的故事");
  expect(personal.textContent).toContain("一张写到一半的清单");
  expect(personal.textContent).not.toContain("不应出现的未来");
  expect(personal.textContent).not.toContain("77");
  expect(getWorldHistory).not.toHaveBeenCalled();
  await act(async () => button("查看昔涟的完整经历").click());
  expect(getWorldHistory).toHaveBeenCalledWith(expect.objectContaining({ residentId: "cyrene", limit: 30 }));
});

it("does not let a late history response replace a newer filter", async () => {
  let resolve!: (value: unknown) => void;
  getWorldHistory.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
  await render(); await act(async () => tab("世界编年史").click());
  const select = host.querySelector("select")!;
  getWorldHistory.mockResolvedValue({ entries: [{ id: "new", at: Date.now(), kind: "memory", title: "新筛选的经历", text: "新内容", residentIds: ["cyrene"] }] });
  await act(async () => { select.value = "cyrene"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => resolve({ entries: [{ id: "old", at: Date.now(), kind: "memory", title: "旧筛选的经历", text: "旧内容", residentIds: ["aglaea"] }] }));
  expect(host.textContent).toContain("新筛选的经历"); expect(host.textContent).not.toContain("旧筛选的经历");
});
