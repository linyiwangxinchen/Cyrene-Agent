// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompanionSettingsPanel } from "./CompanionSettingsPanel";
import { COMPANION_SETTINGS_REFRESH_MS } from "./use-companion-settings";
import { createDefaultAffectState, createDefaultRelationshipState } from "../../../../main/persona/persona-spec";
import type { CompanionCommand, CompanionSnapshot } from "../../../../shared/companion";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
let root: Root | undefined;
let host: HTMLDivElement;
let saved: CompanionSnapshot;
let get: ReturnType<typeof vi.fn<() => Promise<CompanionSnapshot>>>;
let update: ReturnType<typeof vi.fn<(command: CompanionCommand) => Promise<CompanionSnapshot>>>;
const clone = <T,>(value: T): T => structuredClone(value);
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function input(label: string) { return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; }
function button(label: string) {
  const found = [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent?.replace(/\s/g, "") === label.replace(/\s/g, ""));
  expect(found, label).toBeDefined();
  return found!;
}
async function click(label: string) { await act(async () => { button(label).click(); }); }
async function enter(label: string, value: string) {
  await act(async () => {
    const node = input(label);
    expect(node, label).not.toBeNull();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function tab(label: string) {
  await act(async () => { [...host.querySelectorAll<HTMLElement>("[role=tab]")].find(item => item.textContent === label)!.click(); });
}
async function poll() { await act(async () => { vi.advanceTimersByTime(COMPANION_SETTINGS_REFRESH_MS); }); }
async function mount() {
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => { root!.render(createElement(CompanionSettingsPanel)); });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  Object.assign(window, { matchMedia: vi.fn((query: string) => ({ matches: query.includes("min-width"), media: query,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation(element => computed(element));
  saved = { revision: 4, relationship: { ...createDefaultRelationshipState(), userLabel: "原来的称呼", relationshipMode: "partner", affection: true, desireEnabled: true },
    affect: createDefaultAffectState(), permissions: { preset: "inherit", paused: false, deniedTools: [], confirmTools: [] }, records: [],
    desireState: { version: 1, mode: "auto", value: 24, growthPerHour: 2, ceiling: 60, frozen: false, updatedAt: 1 },
    desireHistory: [{ conversationId: "old-chat", turnId: "old-turn", at: 1, value: 99, reason: "warm" }] };
  get = vi.fn(async () => clone(saved));
  update = vi.fn(async command => {
    if (command.expectedRevision !== saved.revision) throw new Error("设置已更新，请刷新后重试");
    if (command.type === "preferences") saved.relationship = { ...saved.relationship, ...command.patch };
    if (command.type === "permissions") saved.permissions = { ...saved.permissions, ...command.patch };
    if (command.type === "desire_set_value") saved.desireState = { ...saved.desireState!, value: command.value, mode: "locked" };
    if (command.type === "desire_unlock") saved.desireState = { ...saved.desireState!, mode: "auto" };
    if (command.type === "desire_configure") saved.desireState = { ...saved.desireState!, growthPerHour: command.growthPerHour, ceiling: command.ceiling };
    saved.revision += 1;
    return clone(saved);
  });
  Object.assign(window, { companion: { get, update, export: async () => "{}" }, settings: { getToolCatalog: async () => [] },
    chatStore: { list: async () => [{ id: "old-chat", title: "较早的桌面会话" }, { id: "new-chat", title: "新的微信会话" }] } });
});
afterEach(async () => {
  await act(async () => { root?.unmount(); }); root = undefined;
  document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks();
});

it("renders the unified backend value, polls new interactions, and preserves a manual value draft", async () => {
  await mount();
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("24/100");
  expect(host.textContent).toContain("旧版记录（非当前值）");
  await enter("手动性欲值", "76");
  saved.desireState!.value = 29;
  saved.desireHistory = [...saved.desireHistory!, { conversationId: "new-chat", turnId: "new-turn", at: 2, value: 29, reason: "interest", numeric: true }];
  await poll();
  expect(get).toHaveBeenCalledTimes(2);
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("29/100");
  expect(input("手动性欲值").value).toBe("76");
  expect(host.textContent).toContain("新的微信会话");
  expect(host.textContent).toContain("按有效记录重算");
  expect(update).not.toHaveBeenCalled();
});

it("sets and locks a value even while paused, and unlocks only through the explicit action", async () => {
  saved.desireState = { ...saved.desireState!, frozen: true, frozenReason: "paused" };
  await mount();
  expect(host.textContent).toContain("暂停 · 关系模拟已暂停");
  await enter("手动性欲值", "82");
  await click("设置并锁定");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_set_value", value: 82, expectedRevision: 4 });
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("82/100");
  expect(host.textContent).toContain("已锁定");
  await poll();
  expect(input("手动性欲值").value).toBe("82");
  await click("解除锁定，恢复自然变化");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_unlock", expectedRevision: 5 });
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("82/100");
  expect(host.textContent).toContain("暂停 · 关系模拟已暂停");
  expect(button("解除锁定，恢复自然变化").disabled).toBe(true);
});

it("validates numeric bounds and leaves a lock intact when configuring automatic growth", async () => {
  saved.desireState!.mode = "locked";
  await mount();
  await enter("手动性欲值", "");
  expect(button("设置并锁定").disabled).toBe(true);
  await click("设置并锁定");
  expect(update).not.toHaveBeenCalled();
  await enter("手动性欲值", "101");
  expect(button("设置并锁定").disabled).toBe(true);
  await enter("手动性欲值", "100");
  await click("设置并锁定");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_set_value", value: 100, expectedRevision: 4 });
  await enter("自然增长速度", "3.5");
  await enter("自动模式上限", "70");
  await click("保存自然变化设置");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_configure", growthPerHour: 3.5, ceiling: 70, expectedRevision: 5 });
  expect(saved.desireState!.mode).toBe("locked");
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("100/100");
});

it("keeps the accessible slider and numeric draft synchronized without committing until requested", async () => {
  await mount();
  const slider = host.querySelector<HTMLElement>('[role="slider"][aria-label="手动性欲值滑块"]')!;
  expect(slider).not.toBeNull();
  expect(slider.getAttribute("aria-valuenow")).toBe("24");
  await act(async () => { slider.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", keyCode: 39, bubbles: true })); });
  expect(input("手动性欲值").value).toBe("25");
  expect(update).not.toHaveBeenCalled();
  await click("设置并锁定");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_set_value", value: 25, expectedRevision: 4 });
});

it("merges refreshed clean fields and saves only the dirty relationship field at the new revision", async () => {
  await mount();
  await enter("对你的称呼", "我的草稿");
  saved.revision = 8;
  saved.relationship.sharedGoals = ["另一个窗口新增的目标"];
  await click("刷新状态");
  expect(input("对你的称呼").value).toBe("我的草稿");
  expect(host.querySelector<HTMLTextAreaElement>('[aria-label="共同目标"]')?.value).toBe("另一个窗口新增的目标");
  await click("保存相处偏好");
  expect(update).toHaveBeenLastCalledWith({ type: "preferences", patch: { userLabel: "我的草稿" }, expectedRevision: 8 });
  expect(saved.relationship.sharedGoals).toEqual(["另一个窗口新增的目标"]);
});

it("独处入口和搜索均能直接到达花圃与小刊，切换分组后卸载手记", async () => {
  const desk=vi.fn(async()=>({revision:2,policy:{enabled:false},today:0,workCount:0,readingCount:0}));
  Object.assign(window.companion!, {getPersonalLife:desk,changePersonalLife:vi.fn()});
  await mount();
  expect(desk).not.toHaveBeenCalled();
  await act(async()=>host.querySelector<HTMLButtonElement>(".cy-life-entry")!.click());
  expect(host.querySelectorAll(".cy-life-cover")).toHaveLength(2);
  await tab("相处与形象");
  expect(host.querySelector(".cy-life")).toBeNull();
  await act(async()=>root!.render(createElement(CompanionSettingsPanel,{searchTarget:{id:"companionContinuity.life"}})));
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("独处时间");
  expect(desk.mock.calls).toEqual([[false],[false]]);
});
it("reopens the relationship tab for each search without losing the draft", async () => {
  await mount();
  await enter("对你的称呼", "还没保存");
  for (const id of ["companionContinuity.story", "companionContinuity.scope", "companionContinuity.scope"]) {
    await tab("能力与权限");
    await act(async () => { root!.render(createElement(CompanionSettingsPanel, { searchTarget: { id } })); });
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("相处与形象");
    expect(host.querySelector(`[data-settings-search-id="${id}"]`)).toBeTruthy();
    expect(input("对你的称呼").value).toBe("还没保存");
  }
  expect(update).not.toHaveBeenCalled();
});

it("saves the story and conversation scope independently of consent for proactive messages", async () => {
  saved.relationship.storyRecall=undefined;
  saved.relationship.conversationContinuity=undefined;
  await mount();
  const story=host.querySelector<HTMLButtonElement>('[aria-label="私聊时回想原著经历"]')!;
  expect(story.getAttribute("aria-checked")).toBe("true");
  expect(host.textContent).toContain("仅当前对话");
  await act(async()=>{story.click();});
  const list=host.querySelector<HTMLInputElement>('[aria-label="延续相处中的小事"]')!;
  await act(async()=>{list.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));});
  const recipient=[...document.querySelectorAll<HTMLElement>(".ant-select-item-option-content")]
    .find(element=>element.textContent==="同一渠道、同一人的私聊");
  expect(recipient).toBeDefined();
  await act(async()=>{recipient!.click();});
  expect(host.textContent).toContain("新记录的内容");
  saved.revision=6;
  await poll();
  await click("保存相处偏好");
  expect(update).toHaveBeenLastCalledWith({type:"preferences",expectedRevision:6,
    patch:{storyRecall:false,conversationContinuity:"recipient"}});
  expect(saved.relationship.proactiveLifeEnabled).toBe(false);
  expect(saved.relationship.learnPrivateExpressions).toBeFalsy();
});

it("preserves unsaved permission and learning switches through background polling", async () => {
  await mount();
  await tab("能力与权限");
  await act(async () => {
    host.querySelector<HTMLButtonElement>('[aria-label="暂停新工具调用"]')!.click();
    host.querySelector<HTMLButtonElement>('[aria-label="从办事结果学习"]')!.click();
  });
  saved.revision = 11; saved.permissions.deniedTools = ["run_shell"];
  await poll();
  expect(host.querySelector('[aria-label="暂停新工具调用"]')?.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector('[aria-label="从办事结果学习"]')?.getAttribute("aria-checked")).toBe("false");
  await click("保存能力限制");
  expect(update).toHaveBeenLastCalledWith({ type: "permissions", patch: { paused: true }, expectedRevision: 11 });
  await click("保存学习设置");
  expect(update).toHaveBeenLastCalledWith({ type: "preferences", patch: { learnTaskMethods: false }, expectedRevision: 12 });
  expect(saved.permissions.deniedTools).toEqual(["run_shell"]);
});

it("does not bless a conflicting draft with a newer revision and requires an explicit choice", async () => {
  await mount(); await enter("对你的称呼", "这边的称呼");
  saved.revision = 9; saved.relationship.userLabel = "另一窗口的称呼";
  await poll();
  expect(input("对你的称呼").value).toBe("这边的称呼");
  await click("保存相处偏好"); expect(update).not.toHaveBeenCalled();
  expect(host.textContent).toContain("同一设置也在其他窗口修改了");
  await click("保留我的修改"); await click("保存相处偏好");
  expect(update).toHaveBeenLastCalledWith({ type: "preferences", patch: { userLabel: "这边的称呼" }, expectedRevision: 9 });
  await enter("对你的称呼", "第二个草稿");
  saved.revision = 12; saved.relationship.userLabel = "采纳的远端称呼";
  await poll(); await click("采用其他窗口的修改");
  expect(input("对你的称呼").value).toBe("采纳的远端称呼");
  await click("保存相处偏好"); expect(update).toHaveBeenCalledTimes(1);
});

it("disables edits during a save and resumes editing after its response", async () => {
  await mount(); await enter("对你的称呼", "发送的草稿");
  const pending = deferred<CompanionSnapshot>();
  update.mockImplementationOnce(() => pending.promise);
  await click("保存相处偏好");
  expect(input("对你的称呼").disabled).toBe(true);
  expect(input("手动性欲值").disabled).toBe(true);
  expect(button("刷新状态").disabled).toBe(true);
  const reads = get.mock.calls.length; await poll(); expect(get).toHaveBeenCalledTimes(reads);
  await enter("对你的称呼", "无法在保存中输入");
  saved = { ...saved, revision: 5, relationship: { ...saved.relationship, userLabel: "发送的草稿" } };
  await act(async () => { pending.resolve(clone(saved)); });
  expect(input("对你的称呼").disabled).toBe(false);
  expect(input("对你的称呼").value).toBe("发送的草稿");
  await enter("对你的称呼", "保存后继续编辑");
  expect(input("对你的称呼").value).toBe("保存后继续编辑");
});

it("preserves drafts after a failed revision check and merges the fresh authoritative snapshot", async () => {
  await mount(); await enter("对你的称呼", "保留我");
  saved.revision = 20; saved.relationship.sharedGoals = ["远端新增"];
  await click("保存相处偏好");
  expect(host.textContent).toContain("设置已更新，请刷新后重试");
  expect(input("对你的称呼").value).toBe("保留我");
  expect(input("对你的称呼").disabled).toBe(false);
  await click("保存相处偏好");
  expect(update).toHaveBeenLastCalledWith({ type: "preferences", patch: { userLabel: "保留我" }, expectedRevision: 20 });
  expect(saved.relationship.sharedGoals).toEqual(["远端新增"]);
});

it("drops a late poll response after a mutation and stops polling after unmount", async () => {
  await mount();
  const stale = clone(saved), pending = deferred<CompanionSnapshot>();
  get.mockImplementationOnce(() => pending.promise);
  await poll();
  await enter("手动性欲值", "68"); await click("设置并锁定");
  await act(async () => { pending.resolve(stale); });
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("68/100");
  expect(host.textContent).toContain("已锁定");
  const late = deferred<CompanionSnapshot>(); get.mockImplementationOnce(() => late.promise);
  await poll();
  const calls = get.mock.calls.length;
  await act(async () => { root!.unmount(); }); root = undefined;
  await act(async () => { vi.advanceTimersByTime(COMPANION_SETTINGS_REFRESH_MS * 4); late.resolve(stale); });
  expect(get).toHaveBeenCalledTimes(calls);
  expect(host.childNodes).toHaveLength(0);
});

it("recovers from a failed background refresh without discarding a draft or leaving a stale error", async () => {
  await mount(); await enter("对你的称呼", "网络恢复前的草稿");
  get.mockRejectedValueOnce(new Error("暂时无法刷新状态"));
  await poll();
  expect(host.textContent).toContain("暂时无法刷新状态");
  expect(input("对你的称呼").value).toBe("网络恢复前的草稿");
  saved.desireState!.value = 31;
  await poll();
  expect(host.textContent).not.toContain("暂时无法刷新状态");
  expect(host.querySelector('output[aria-label="当前性欲值"]')?.textContent).toBe("31/100");
  expect(input("对你的称呼").value).toBe("网络恢复前的草稿");
});

it("merges natural setting drafts and blocks a conflicting field until resolved", async () => {
  await mount(); await enter("自然增长速度", "4");
  saved.revision = 6; saved.desireState!.ceiling = 80;
  await poll();
  expect(Number(input("自然增长速度").value)).toBe(4);
  expect(input("自动模式上限").value).toBe("80");
  saved.revision = 7; saved.desireState!.growthPerHour = 6;
  await poll();
  expect(button("保存自然变化设置").disabled).toBe(true);
  await click("保留我的自然设置"); await click("保存自然变化设置");
  expect(update).toHaveBeenLastCalledWith({ type: "desire_configure", growthPerHour: 4, ceiling: 80, expectedRevision: 7 });
});

it("does not invent a current value or controls for an older service snapshot", async () => {
  delete saved.desireState;
  await mount();
  expect(host.querySelector('output[aria-label="当前性欲值"]')).toBeNull();
  expect(input("手动性欲值")).toBeNull();
  expect(host.textContent).toContain("当前服务尚未提供统一性欲状态");
  expect(host.textContent).toContain("旧版记录（非当前值）");
  expect(update).not.toHaveBeenCalled();
});
