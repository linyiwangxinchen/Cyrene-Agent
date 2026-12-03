// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ConfigProvider } from "antd";
import i18next from "i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SandboxStatus } from "../../../../shared/sandbox-status";
import { SandboxSettingsCard } from "./SandboxSettingsCard";

let root: Root;
let host: HTMLDivElement;
let api: { getSandboxStatus: ReturnType<typeof vi.fn>; repairSandbox: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  await i18next.changeLanguage("zh-CN");
  vi.useFakeTimers();
  api = {
    getSandboxStatus: vi.fn().mockResolvedValue({ state: "not_installed", code: "not_provisioned" }),
    repairSandbox: vi.fn().mockResolvedValue({ state: "available" }),
  };
  (window as any).settings = api;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  delete (window as any).settings;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function render() {
  await act(async () => root.render(<ConfigProvider theme={{ token: { motion: false } }}><SandboxSettingsCard /></ConfigProvider>));
}
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")]
  .find(item => item.textContent?.replace(/\s/g, "") === label.replace(/\s/g, ""))!;
const notice = () => host.querySelector('[role="status"]')?.textContent ?? "";
async function click(label: string) { await act(async () => button(label).click()); }

it("额外目录只在用户选择后增加，撤销按 id 传给主进程", async () => {
  const entry = { id: "opaque-runtime", path: "D:\\Tools\\Extra Runtime", createdAt: 1, available: true };
  const list = vi.fn().mockResolvedValue({ directories: [entry] });
  const add = vi.fn().mockResolvedValue({ ok: false, code: "cancelled", directories: [entry] });
  const remove = vi.fn().mockResolvedValue({ ok: true, directories: [] });
  Object.assign(api, { listSandboxRuntimeDirectories: list, addSandboxRuntimeDirectory: add, removeSandboxRuntimeDirectory: remove });
  await render();
  expect(host.textContent).toContain(entry.path);
  expect(add).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  await click("选择目录");
  expect(add).toHaveBeenCalledExactlyOnceWith();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await click("撤销");
  expect(remove).toHaveBeenCalledExactlyOnceWith(entry.id);
  expect(host.textContent).not.toContain(entry.path);
  expect(host.textContent).toContain("未添加额外目录");
});

it("活动命令导致撤销失败时保持列表并显示可操作原因", async () => {
  const entry = { id: "runtime", path: "D:\\runtime", createdAt: 1, available: false };
  Object.assign(api, {
    listSandboxRuntimeDirectories: vi.fn().mockResolvedValue({ directories: [entry] }),
    addSandboxRuntimeDirectory: vi.fn(),
    removeSandboxRuntimeDirectory: vi.fn().mockResolvedValue({ ok: false, code: "busy", directories: [entry] }),
  });
  await render();
  expect(host.textContent).toContain("目录不可用");
  await click("撤销");
  expect(host.textContent).toContain(entry.path);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("等待结束或停止");
});

it("目录修改并发点击只发出一个请求，等待期间禁用增删", async () => {
  let finish!: (result: unknown) => void;
  const add = vi.fn().mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  Object.assign(api, {
    listSandboxRuntimeDirectories: vi.fn().mockResolvedValue({ directories: [] }),
    addSandboxRuntimeDirectory: add, removeSandboxRuntimeDirectory: vi.fn(),
  });
  await render();
  await act(async () => { button("选择目录").click(); button("选择目录").click(); });
  expect(add).toHaveBeenCalledTimes(1);
  expect(button("选择目录").disabled).toBe(true);
  await act(async () => finish({ ok: true, directories: [] }));
  expect(button("选择目录").disabled).toBe(false);
});

it("打开设置只检测，明确安装需要管理员确认", async () => {
  await render();
  expect(api.getSandboxStatus).toHaveBeenCalledTimes(1);
  expect(api.repairSandbox).not.toHaveBeenCalled();
  expect(notice()).toContain("尚未安装");
  expect(host.textContent).toContain("Windows 管理员确认（UAC）");
  expect(host.textContent).toContain("沿用该账号既有文件权限");
  expect(host.textContent).toContain("worktree 子任务使用独立的 Windows 原生容器");
});

it("仅用户点击修复才安装，并发点击只调用一次，依赖通过不标记会话就绪", async () => {
  let finish!: (status: SandboxStatus) => void;
  api.repairSandbox.mockImplementation(() => new Promise<SandboxStatus>(resolve => { finish = resolve; }));
  await render();
  await act(async () => { button("安装 / 修复").click(); button("安装 / 修复").click(); });
  expect(api.repairSandbox).toHaveBeenCalledTimes(1);
  expect(button("安装 / 修复").disabled).toBe(true);
  expect(button("重新检测").disabled).toBe(true);
  expect(notice()).toContain("正在安装或修复");
  await act(async () => finish({ state: "available" }));
  expect(notice()).toContain("依赖检查通过");
  expect(notice()).toContain("下次执行 Shell 时验证工作目录权限");
  expect(notice()).not.toContain("会话已就绪");
  expect(button("安装 / 修复").disabled).toBe(false);
});

it("重新检测更新固定诊断，不隐式修复", async () => {
  api.getSandboxStatus.mockResolvedValueOnce({ state: "repair_required", code: "credentials_missing" })
    .mockResolvedValueOnce({ state: "available" });
  await render();
  expect(notice()).toContain("账户凭据缺失");
  await click("重新检测");
  expect(api.getSandboxStatus).toHaveBeenCalledTimes(2);
  expect(api.repairSandbox).not.toHaveBeenCalled();
  expect(notice()).toContain("依赖检查通过");
});

it("管理员取消后仍可重试，且不显示安装成功", async () => {
  api.repairSandbox.mockResolvedValueOnce({ state: "cancelled", code: "cancelled" });
  await render(); await click("安装 / 修复");
  expect(notice()).toContain("管理员确认已取消");
  expect(notice()).toContain("未完成安装");
  expect(button("安装 / 修复").disabled).toBe(false);
  await click("安装 / 修复");
  expect(api.repairSandbox).toHaveBeenCalledTimes(2);
});

it("沙箱程序或工作目录权限失败显示具体诊断，忽略额外原始异常", async () => {
  api.getSandboxStatus.mockResolvedValueOnce({ state: "failed", code: "acl_failed", raw: "private-command sk-secret" });
  await render();
  expect(notice()).toContain("沙箱程序或工作目录的访问权限");
  expect(notice()).not.toMatch(/private-command|sk-secret/);
});

it("运行任务冲突提示等待结束，不误报修复成功", async () => {
  api.repairSandbox.mockResolvedValueOnce({ state: "failed", code: "busy" });
  await render(); await click("安装 / 修复");
  expect(notice()).toContain("仍有 Shell 命令在运行");
  expect(notice()).toContain("等待其结束或停止任务");
  expect(notice()).not.toContain("依赖检查通过");
});

it("环境显式禁用时仅能重新检测，修复按钮不覆盖环境设置", async () => {
  api.getSandboxStatus.mockResolvedValue({ state: "disabled", code: "environment_disabled" });
  await render();
  expect(button("安装 / 修复").disabled).toBe(true);
  await click("安装 / 修复");
  expect(api.repairSandbox).not.toHaveBeenCalled();
  expect(notice()).toContain("CYRENE_SRT");
  expect(button("重新检测").disabled).toBe(false);
});

it("只有真正就绪状态才展示会话就绪", async () => {
  api.getSandboxStatus.mockResolvedValue({ state: "ready" });
  await render();
  expect(notice()).toContain("沙箱会话已就绪");
});

it("不支持的平台隐藏沙箱卡片", async () => {
  api.getSandboxStatus.mockResolvedValue({ state: "unsupported", code: "unsupported_platform" });
  await render();
  expect(host.textContent).toBe("");
  expect(api.repairSandbox).not.toHaveBeenCalled();
});

it("旧桥接或 Web 无修复 API 时隐藏卡片", async () => {
  (window as any).settings = { getSandboxStatus: api.getSandboxStatus };
  await render();
  expect(host.textContent).toBe("");
  expect(api.getSandboxStatus).not.toHaveBeenCalled();
});

it("桥接异常仅显示固定错误，检测失败后可以重试", async () => {
  api.getSandboxStatus.mockRejectedValueOnce(new Error("Authorization sk-secret private-body"));
  await render();
  expect(notice()).toContain("状态读取失败");
  expect(notice()).not.toMatch(/Authorization|sk-secret|private-body/);
  await click("重新检测");
  expect(notice()).toContain("尚未安装");
});

it("SRT 尚未安装与 MXC 可用独立显示，打开设置不触发安装", async () => {
  const probe = vi.fn().mockResolvedValue({ state: "available" });
  Object.assign(api, { getWorktreeSandboxStatus: probe });
  await render();
  expect(notice()).toContain("尚未安装");
  expect(host.querySelector('[data-testid="worktree-sandbox-status"]')?.textContent).toContain("原生容器能力检查通过");
  expect(host.textContent).toContain("此结果不代表任务已经运行");
  expect(probe).toHaveBeenCalledTimes(1);
  expect(api.repairSandbox).not.toHaveBeenCalled();
});
it("SRT 可用不会掩盖 MXC 缺失，独立重试也不安装 SRT", async () => {
  api.getSandboxStatus.mockResolvedValue({ state: "available" });
  const probe = vi.fn().mockResolvedValueOnce({ state: "failed", code: "helper_missing", raw: "private sk-secret" })
    .mockResolvedValueOnce({ state: "available" });
  Object.assign(api, { getWorktreeSandboxStatus: probe });
  await render();
  expect(notice()).toContain("依赖检查通过");
  expect(host.textContent).toContain("MXC 程序缺失");
  expect(host.textContent).not.toMatch(/private|sk-secret/);
  await click("检测 worktree 容器");
  expect(probe).toHaveBeenCalledTimes(2);
  expect(api.getSandboxStatus).toHaveBeenCalledTimes(1);
  expect(api.repairSandbox).not.toHaveBeenCalled();
});
it("非 Windows 平台保留明确的 worktree 支持范围", async () => {
  api.getSandboxStatus.mockResolvedValue({ state: "unsupported", code: "unsupported_platform" });
  Object.assign(api, { getWorktreeSandboxStatus: vi.fn().mockResolvedValue({ state: "unsupported", code: "unsupported_platform" }) });
  await render();
  expect(host.textContent).toContain("Worktree Shell 当前仅支持 Windows");
  expect(button("安装 / 修复")).toBeUndefined();
});
it("MXC 检测并发仅发一次，错误只显示固定文案", async () => {
  let fail!: (error: Error) => void;
  const probe = vi.fn().mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  Object.assign(api, { getWorktreeSandboxStatus: probe });
  await render();
  await act(async () => { button("检测 worktree 容器").click(); button("检测 worktree 容器").click(); });
  expect(probe).toHaveBeenCalledTimes(1);
  await act(async () => fail(new Error("private-secret")));
  expect(host.textContent).toContain("MXC 能力检测未完成");
  expect(host.textContent).not.toContain("private-secret");
  expect(button("检测 worktree 容器").disabled).toBe(false);
});
it("损坏的目录配置明确报错并禁用增删，不冒充空列表", async () => {
  const add = vi.fn(), remove = vi.fn();
  Object.assign(api, { listSandboxRuntimeDirectories: vi.fn().mockResolvedValue({ directories: [], loadError: "settings_unreadable" }),
    addSandboxRuntimeDirectory: add, removeSandboxRuntimeDirectory: remove });
  await render();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("已保留原文件并停用额外目录");
  expect(host.textContent).not.toContain("未添加额外目录");
  expect(button("选择目录").disabled).toBe(true);
  await click("选择目录");
  expect(add).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
});
