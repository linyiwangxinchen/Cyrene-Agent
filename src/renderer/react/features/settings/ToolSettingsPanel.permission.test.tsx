// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfigProvider } from "antd";
import i18next from "i18next";
import { ToolSettingsPanel } from "./ToolSettingsPanel";

vi.mock("./MusicSettingsModal", () => ({ MusicSettingsModal: () => null }));
vi.mock("../../../settings/plugin-panels", () => ({ mountPluginPanels: async () => () => {} }));
let root: Root;
let host: HTMLDivElement;
let api: { getGeneral: ReturnType<typeof vi.fn>; getPermissionLevel: ReturnType<typeof vi.fn>; setPermissionLevel: ReturnType<typeof vi.fn> };
beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  await i18next.changeLanguage("zh-CN"); vi.useFakeTimers();
  api = { getGeneral: vi.fn().mockResolvedValue({}), getPermissionLevel: vi.fn().mockResolvedValue({ level: "read-only" }), setPermissionLevel: vi.fn().mockResolvedValue({ ok: true, level: "full" }) };
  (window as any).settings = api;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; delete (window as any).settings; vi.useRealTimers(); vi.restoreAllMocks(); });
async function render() { await act(async () => root.render(<ConfigProvider theme={{ token: { motion: false } }}><ToolSettingsPanel /></ConfigProvider>)); }
async function click(el: Element) { await act(async () => (el as HTMLElement).click()); }
const full = () => [...document.querySelectorAll<HTMLButtonElement>(".cy-settings-tools__levels button")].find(el => el.textContent?.replace(/\s/g, "") === "完全")!;
const scoped = () => [...document.querySelectorAll<HTMLButtonElement>(".cy-settings-tools__levels button")].find(el => el.textContent === i18next.t("settingsPage.tools.permissionLevel.scoped"))!;
const selected = () => [...document.querySelectorAll<HTMLButtonElement>('.cy-settings-tools__levels button[aria-pressed="true"]')];
const ok = () => document.querySelector<HTMLButtonElement>(".ant-modal-footer .ant-btn-dangerous")!;
async function waitFive() { for (let i = 0; i < 5; i++) await act(async () => vi.advanceTimersByTime(1000)); }
it("设置入口复用同一确认，取消不更新，确认成功后使用主进程档位", async () => {
  await render(); await click(full()); expect(ok().disabled).toBe(true); expect(api.setPermissionLevel).not.toHaveBeenCalled();
  await click(document.querySelector(".ant-modal-footer .ant-btn-default")!); expect(api.setPermissionLevel).not.toHaveBeenCalled();
  await click(full()); await waitFive(); await click(ok());
  expect(api.setPermissionLevel).toHaveBeenCalledExactlyOnceWith("full"); expect(full().getAttribute("aria-pressed")).toBe("true");
});
it("设置保存失败不标记 full，保留错误和重试入口", async () => {
  api.setPermissionLevel.mockResolvedValueOnce({ ok: false, error: "save failed" });
  await render(); await click(full()); await waitFive(); await click(ok());
  expect(full().getAttribute("aria-pressed")).toBe("false"); expect(document.querySelector('[role="alert"]')?.textContent).toContain("失败");
  await click(ok()); expect(api.setPermissionLevel).toHaveBeenCalledTimes(2); expect(full().getAttribute("aria-pressed")).toBe("true");
});

it.each(["zh-CN", "en", "ja-JP"])("%s 已保存的 scoped 独立选中，与聊天入口同名且不自动更改权限", async (language) => {
  await i18next.changeLanguage(language);
  api.getPermissionLevel.mockResolvedValue({ level: "scoped" });
  await render();
  expect(document.querySelectorAll(".cy-settings-tools__levels button")).toHaveLength(5);
  expect(selected()).toEqual([scoped()]);
  expect(scoped().textContent).toBe(i18next.t("permission.levelScoped"));
  expect(host.textContent).toContain(i18next.t("settingsPage.tools.permissionDescription.scoped"));
  expect(api.setPermissionLevel).not.toHaveBeenCalled();
});

it("选择工作区运行保存原 scoped 值，重新打开后保留选中", async () => {
  let savedLevel = "read-only";
  api.getPermissionLevel.mockImplementation(async () => ({ level: savedLevel }));
  api.setPermissionLevel.mockImplementation(async (level: string) => {
    savedLevel = level;
    return { ok: true, level: savedLevel };
  });
  await render();
  expect(selected()[0].textContent?.replace(/\s/g, "")).toBe("只读");
  expect(api.setPermissionLevel).not.toHaveBeenCalled();
  await click(scoped());
  expect(api.setPermissionLevel).toHaveBeenCalledExactlyOnceWith("scoped");
  expect(selected()).toEqual([scoped()]);
  expect(document.querySelector(".ant-modal")).toBeNull();
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  expect(api.getPermissionLevel).toHaveBeenCalledTimes(2);
  expect(selected()).toEqual([scoped()]);
  expect(api.setPermissionLevel).toHaveBeenCalledTimes(1);
});

it("scoped 保存失败保留当前只读档位", async () => {
  api.setPermissionLevel.mockResolvedValue({ ok: false, error: "save failed" });
  await render(); await click(scoped());
  expect(api.setPermissionLevel).toHaveBeenCalledExactlyOnceWith("scoped");
  expect(selected()[0].textContent?.replace(/\s/g, "")).toBe("只读");
  expect(scoped().getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("失败");
});
