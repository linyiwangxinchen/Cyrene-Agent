// @vitest-environment jsdom

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppearanceSettingsPage } from "./AppearanceSettingsPage";

vi.mock("./ModelSettingsPanel", () => ({ ModelSettingsPanel: () => null }));
vi.mock("./McpSettingsPanel", () => ({ McpSettingsPanel: () => null }));
vi.mock("@lobehub/icons", () => ({ MCP: () => null }));
// ChannelsSettingsPanel 的飞书品牌图标来自 @lobehub/ui/icons，
// 其入口会连带加载浏览器端图标资产（同 @lobehub/icons）；
// 桩组件保留 aria-label，图标标注类断言才能找到飞书条目
vi.mock("@lobehub/ui/icons", () => ({
  Lark: { Color: (props: { "aria-label"?: string }) => createElement("span", { role: "img", "aria-label": props["aria-label"] }) },
}));

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});

const roots: Root[] = [];

async function renderSettings() {
  function Harness() {
    const [section, setSection] = useState("appearance");
    return createElement(AppearanceSettingsPage, {
      section: section as never,
      onSelectSection: setSection as never,
      onBackToWorkspace: () => {},
    });
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(createElement(Harness)); });
  return host;
}

function buttonByText(host: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.trim() === text);
}

afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.length = 0;
  document.body.innerHTML = "";
  delete (window as Window & { settings?: unknown }).settings;
  vi.restoreAllMocks();
});

describe("external channel settings migration", () => {
  it("places phone connection in its own external channels sidebar group", async () => {
    Object.assign(window, { settings: { getGeneral: async () => ({}) } });
    const host = await renderSettings();

    expect(host.textContent).toContain("外部渠道");
    expect(buttonByText(host, "连接手机")).toBeDefined();
  });

  it("shows global context bindings before the reused channel message log, with logs collapsed by default", async () => {
    Object.assign(window, {
      settings: {
        getGeneral: async () => ({}),
        channelsGetConfig: async () => ({
          wechat: { enabled: true }, feishu: {}, qq: {}, qqbot: {},
          rateLimitPerUser: 10, rateLimitPerChannel: 100,
          ttsEnabled: true, stickerEnabled: true, mirrorToDesktop: true, toolSandbox: "all",
        }),
        channelsGetStatus: async () => ({ wechat: { phase: "running" } }),
        channelsLogGet: async () => [{ at: new Date().toISOString(), dir: "incoming", channel: "wechat", senderId: "u1", chatId: "c1", text: "你好" }],
        channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
        onChannelsStatusChanged: () => () => {},
        onChannelsWechatQrcode: () => () => {},
        onChannelsWechatLoginDone: () => () => {},
      },
    });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });

    const headings = Array.from(host.querySelectorAll("h1, h2")).map((heading) => heading.textContent?.trim());
    expect(headings.indexOf("上下文绑定")).toBeLessThan(headings.indexOf("最近收发记录"));
    const logsToggle = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.trim() === "展开");
    expect(logsToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).not.toContain("你好");
    await act(async () => { logsToggle!.click(); });
    expect(host.textContent).toContain("你好");
    expect(host.textContent).toContain("微信");

    const toolPermissionRow = Array.from(host.querySelectorAll(".cy-settings-row")).find((row) => row.textContent?.includes("手机端工具权限"));
    expect(toolPermissionRow?.querySelector(".cy-channels-global-select .cy-control-select")).not.toBeNull();
  });

  it("uses labeled provider icons instead of one generic phone icon", async () => {
    Object.assign(window, {
      settings: {
        getGeneral: async () => ({}),
        channelsGetConfig: async () => ({}),
        channelsGetStatus: async () => ({}),
        channelsLogGet: async () => [],
        channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
        onChannelsStatusChanged: () => () => {},
        onChannelsWechatQrcode: () => () => {},
        onChannelsWechatLoginDone: () => () => {},
      },
    });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });

    const iconLabels = Array.from(host.querySelectorAll(".cy-channels-provider__icon [role='img']"))
      .map((icon) => icon.getAttribute("aria-label"));
    expect(iconLabels).toEqual(["微信", "飞书", "QQ（NapCat）", "QQ 机器人"]);
  });

  it("does not send the saved Feishu secret back when saving the channel without replacing it", async () => {
    const saveConfig = vi.fn().mockResolvedValue({});
    Object.assign(window, {
      settings: {
        getGeneral: async () => ({}),
        channelsGetConfig: async () => ({ feishu: { enabled: false, appId: "cli_demo", appSecret: "must-not-be-echoed" } }),
        channelsGetStatus: async () => ({}),
        channelsLogGet: async () => [],
        channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
        channelsSaveConfig: saveConfig,
        channelsRestart: async () => ({}),
        onChannelsStatusChanged: () => () => {},
        onChannelsWechatQrcode: () => () => {},
        onChannelsWechatLoginDone: () => () => {},
      },
    });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });
    const feishuCard = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("飞书"));
    await act(async () => { feishuCard!.click(); });
    const saveButton = Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "保存并连接");
    await act(async () => { saveButton!.click(); await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(saveConfig).toHaveBeenCalledWith({ feishu: { enabled: false, appId: "cli_demo" } });
    expect(document.body.textContent).not.toContain("must-not-be-echoed");
  });

  it("tests QQ Bot form values and reports a saved config separately from authentication failure", async () => {
    const qqbot = { enabled: true, appId: "saved-id", hasAppSecret: true };
    const error = "QQ Bot 鉴权失败（10004 机器人不存在）";
    const saveConfig = vi.fn().mockResolvedValue({ qqbot });
    const testConnection = vi.fn().mockResolvedValue({ ok: false, error });
    const restart = vi.fn();
    Object.assign(window, { settings: {
      getGeneral: async () => ({}),
      channelsGetConfig: async () => ({ qqbot }),
      channelsGetStatus: async () => saveConfig.mock.calls.length ? { qqbot: { enabled: true, phase: "error", message: error } } : {},
      channelsLogGet: async () => [],
      channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
      channelsSaveConfig: saveConfig,
      channelsQqBotTestConnection: testConnection,
      channelsRestart: restart,
      onChannelsStatusChanged: () => () => {},
      onChannelsWechatQrcode: () => () => {},
      onChannelsWechatLoginDone: () => () => {},
    } });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });
    const card = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("QQ 机器人"));
    await act(async () => { card!.click(); });
    const appId = document.querySelector<HTMLInputElement>('input[value="saved-id"]')!;
    const secret = document.querySelector<HTMLInputElement>('input[autocomplete="new-password"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(appId, " draft-id ");
      appId.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(secret, " draft-secret ");
      secret.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const sandbox = document.querySelector<HTMLButtonElement>('button[aria-label="使用 QQ 沙箱"]')!;
    await act(async () => { sandbox.click(); });
    await act(async () => { buttonByText(document, "测试连接")!.click(); });
    expect(testConnection).toHaveBeenCalledExactlyOnceWith({ appId: "draft-id", appSecret: "draft-secret", sandbox: true });
    expect(saveConfig).not.toHaveBeenCalled();
    expect(document.querySelector(".cy-channels-feedback")?.textContent).toContain(error);

    await act(async () => { buttonByText(document, "保存并连接")!.click(); });
    expect(saveConfig).toHaveBeenCalledExactlyOnceWith({ qqbot: expect.objectContaining({ appId: "draft-id", appSecret: "draft-secret", sandbox: true }) });
    expect(restart).not.toHaveBeenCalled();
    expect(document.querySelector(".cy-channels-feedback")?.textContent).toContain("配置已保存");
    expect(document.querySelector(".cy-channels-feedback")?.textContent).toContain(error);
    expect(secret.value).toBe("");
    expect(secret.placeholder).toContain("已保存");
  });

  it("shows a rejected QQ OpenID for the connected bot and saves it with the private allowlist", async () => {
    const qqbot = { enabled: true, appId: "fixture-app", hasAppSecret: true, allowAnyPrivate: false, allowedUserOpenids: ["1234567890"] };
    const openid = "QQTEST_OPENID_9876543210";
    const status = {
      qqbot: {
        phase: "running",
        message: "网关已连接",
        detail: { appId: qqbot.appId, lastRejectedOpenid: openid, lastRejectedChatType: "private" },
      },
    };
    const saveConfig = vi.fn().mockResolvedValue({ qqbot });
    let emitStatus: ((snapshot: unknown) => void) | undefined;
    Object.assign(window, { settings: {
      getGeneral: async () => ({}),
      channelsGetConfig: async () => ({ qqbot }),
      channelsGetStatus: async () => ({ qqbot: { ...status.qqbot, detail: { ...status.qqbot.detail, appId: "different-app" } } }),
      channelsLogGet: async () => [],
      channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
      channelsSaveConfig: saveConfig,
      onChannelsStatusChanged: (listener: (snapshot: unknown) => void) => {
        emitStatus = listener;
        return () => { emitStatus = undefined; };
      },
      onChannelsWechatQrcode: () => () => {},
      onChannelsWechatLoginDone: () => () => {},
    } });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });
    const card = Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("QQ 机器人"));
    await act(async () => { card!.click(); });
    expect(document.body.textContent).toContain("白名单里有疑似 QQ 号或群号");
    expect(document.body.textContent).not.toContain(openid);

    await act(async () => { emitStatus!(status); });
    expect(document.body.textContent).toContain(openid);
    await act(async () => { buttonByText(document, "填入白名单")!.click(); });
    expect(saveConfig).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("保存后请对方再发一条消息");

    await act(async () => { buttonByText(document, "保存并连接")!.click(); });
    expect(saveConfig).toHaveBeenCalledExactlyOnceWith({ qqbot: expect.objectContaining({
      allowAnyPrivate: false, allowedUserOpenids: ["1234567890", openid], allowedGroupOpenids: [],
    }) });
  });

  it("shows the current Feishu outcome after saving trimmed credentials and after recovery", async () => {
    const saveConfig = vi.fn().mockResolvedValue({});
    const restart = vi.fn().mockResolvedValue({});
    const message = "获取飞书租户访问凭证失败（飞书错误码 10014）";
    let emitStatus: ((snapshot: unknown) => void) | undefined;
    Object.assign(window, {
      settings: {
        getGeneral: async () => ({}),
        channelsGetConfig: async () => ({ feishu: { enabled: true, appId: "cli_demo" } }),
        channelsGetStatus: async () => saveConfig.mock.calls.length
          ? { feishu: { enabled: true, phase: "error", message } }
          : {},
        channelsLogGet: async () => [],
        channelsContextBindingsGet: async () => ({ externalChats: [], bindings: [], conversations: [] }),
        channelsSaveConfig: saveConfig,
        channelsRestart: restart,
        onChannelsStatusChanged: (onStatus: (snapshot: unknown) => void) => {
          emitStatus = onStatus;
          return () => { emitStatus = undefined; };
        },
        onChannelsWechatQrcode: () => () => {},
        onChannelsWechatLoginDone: () => () => {},
      },
    });
    const host = await renderSettings();
    await act(async () => { buttonByText(host, "连接手机")!.click(); });
    const feishuCard = Array.from(host.querySelectorAll("button")).find((button) => button.textContent?.includes("飞书"));
    await act(async () => { feishuCard!.click(); });
    const secretInput = document.querySelector<HTMLInputElement>('input[autocomplete="new-password"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(secretInput, "  fixture-secret  ");
      secretInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { buttonByText(document, "保存并连接")!.click(); });

    expect(saveConfig).toHaveBeenCalledWith({ feishu: { enabled: true, appId: "cli_demo", appSecret: "fixture-secret" } });
    expect(restart).not.toHaveBeenCalled();
    expect(document.querySelector(".cy-channels-feedback")?.textContent).toContain(message);

    await act(async () => {
      emitStatus!({ feishu: { enabled: true, phase: "running", message: "长连接已建立" } });
    });
    expect(document.body.textContent).toContain("长连接已建立");
    expect(document.body.textContent).not.toContain(message);
  });
});
