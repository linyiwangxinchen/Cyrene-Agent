// @vitest-environment jsdom

// 阶段② 验收测试：档案编辑区的模型清单组件。
// 覆盖：清单展示与编辑视图不变量（旧档案单元素）、radio 切换默认、
// 增删与"删默认顺位首项"、最后一条禁删、新建档案 presets 预填。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ModelSettingsPanel } from "./ModelSettingsPanel";
import { MODEL_PRESETS } from "../../../settings/api/presets";
import { locateSettingsSearchTarget } from "./settings-search-navigation";

// 图标库带浏览器专用资源，jsdom 里统一替换为空组件
vi.mock("@lobehub/icons", () => {
  const make = () => () => null;
  const colored = () => Object.assign(make(), { Color: make() });
  return {
    Anthropic: colored(),
    DeepSeek: colored(),
    Doubao: colored(),
    Gemini: colored(),
    Grok: colored(),
    Minimax: colored(),
    Kimi: colored(),
    OpenAI: colored(),
    Qwen: colored(),
    XiaomiMiMo: colored(),
    Zhipu: colored(),
  };
});

Object.assign(globalThis, {
  IS_REACT_ACT_ENVIRONMENT: true,
  ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
});

const PROVIDER = MODEL_PRESETS[0].providerName;

const MULTI_PROFILE = {
  id: "p-multi",
  provider: PROVIDER,
  displayName: "多模型档案",
  baseUrl: "https://example.test/v1",
  model: "glm-x",
  models: ["glm-x", "glm-flash", "glm-mini"],
  apiKey: "sk-test",
};

const LEGACY_PROFILE = {
  id: "p-legacy",
  provider: PROVIDER,
  displayName: "旧档案",
  baseUrl: "https://example.test/v1",
  model: "old-model",
  apiKey: "sk-test",
};

const roots: Root[] = [];

/** 安装 window.settings mock；saveModelProfile 捕获保存载荷供断言 */
function installSettings(profiles: unknown[], defaultId?: string) {
  const saveModelProfile = vi.fn(async () => ({ added: true, profiles: [], defaultModelProfileId: defaultId }));
  const settings = {
    listModelProfiles: vi.fn(async () => ({ profiles, defaultModelProfileId: defaultId })),
    getConfig: vi.fn(async () => ({})),
    getTimeoutSettings: vi.fn(async () => ({ userChoiceTimeout: 45000, testTimeout: 15000 })),
    getGeneral: vi.fn(async () => ({})),
    saveTimeoutSettings: vi.fn(async () => ({})),
    saveGeneral: vi.fn(async () => ({})),
    saveModelProfile,
    saveConfig: vi.fn(async () => ({})),
    deleteModelProfile: vi.fn(async () => ({})),
    setDefaultModelProfile: vi.fn(async () => ({})),
    testConnection: vi.fn(async () => ({ ok: true })),
    testVision: vi.fn(async () => ({ ok: true })),
  };
  Object.assign(window, { settings });
  return settings;
}

async function renderPanel(searchTarget?: { id: string }) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => { root.render(createElement(ModelSettingsPanel, { searchTarget })); });
  return host;
}

function listItems(host: ParentNode): HTMLElement[] {
  return Array.from(host.querySelectorAll(".cy-model-list-item"));
}

function rowText(row: HTMLElement): string {
  return row.querySelector("code")?.textContent ?? "";
}

function removeButton(row: HTMLElement): HTMLButtonElement | undefined {
  return row.querySelector<HTMLButtonElement>(".cy-model-list-item__remove");
}

function radioOf(row: HTMLElement): HTMLInputElement | undefined {
  return row.querySelector<HTMLInputElement>("input[type='radio']");
}

/** 在添加行输入模型名并完成配置弹窗（受控输入需走原型 setter 才触发 React 状态更新） */
async function addModel(host: ParentNode, value: string) {
  const input = host.querySelector<HTMLInputElement>(".cy-model-list-add input");
  if (!input) throw new Error("add-row input not found");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const addButton = Array.from(host.querySelectorAll<HTMLButtonElement>(".cy-model-list-add button"))
    .find((button) => button.getAttribute("aria-label")?.includes("添加"));
  if (!addButton) throw new Error("add button not found");
  await act(async () => { addButton.click(); });
  const dialog = document.querySelector<HTMLElement>("[role='dialog']");
  if (!dialog) throw new Error("model option dialog not found");
  const confirmButton = Array.from(dialog.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.replace(/\s/g, "") === "添加模型");
  if (!confirmButton) throw new Error("model option confirm button not found");
  await act(async () => { confirmButton.click(); });
}

async function clickSave() {
  const saveButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
    .find((button) => button.textContent?.replace(/\s/g, "") === "保存档案");
  if (!saveButton) throw new Error("save button not found");
  await act(async () => { saveButton.click(); });
}

/** 点击"保存档案"并返回 saveModelProfile 收到的载荷 */
async function saveAndGetPayload(settings: { saveModelProfile: ReturnType<typeof vi.fn> }): Promise<Record<string, unknown>> {
  await clickSave();
  const calls = settings.saveModelProfile.mock.calls;
  if (!calls.length) throw new Error("saveModelProfile was not called");
  return calls[calls.length - 1][0] as Record<string, unknown>;
}

async function selectResponsesClient(host: ParentNode, label: string) {
  const input = host.querySelector<HTMLElement>('[aria-label="中转请求兼容"]');
  if (!input) throw new Error("Responses compatibility selector not found");
  await act(async () => { input.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  const option = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown .ant-select-item-option-content"))
    .find((element) => element.textContent === label);
  if (!option) throw new Error(`Responses compatibility option not found: ${label}`);
  await act(async () => { option.click(); });
}

async function testAndGetPayload(host: ParentNode, settings: { testConnection: ReturnType<typeof vi.fn> }): Promise<Record<string, unknown>> {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>(".cy-model-editor__actions button"))
    .find((item) => item.textContent?.replace(/\s/g, "") === "测试连接");
  if (!button) throw new Error("connection test button not found");
  await act(async () => { button.click(); });
  const calls = settings.testConnection.mock.calls;
  if (!calls.length) throw new Error("testConnection was not called");
  return calls[calls.length - 1][0] as Record<string, unknown>;
}

afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.length = 0;
  document.body.innerHTML = "";
  delete (window as Window & { settings?: unknown }).settings;
  vi.restoreAllMocks();
});

describe("独立成图配置", () => {
  const edit = async (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const imageGeneration = { enabled: true, baseUrl: "https://pictures.test/custom/responses/",
    responsesModel: "image-host", model: "gpt-image-2", hasApiKey: true, apiKey: "" };

  it("任意 Responses 成图地址都启用 Codex 兼容，清空旧版固定值后可单独跟随和刷新稳定版", async () => {
    const profile = { ...MULTI_PROFILE, explicitTransport: "responses", responsesClient: { mode: "standard" },
      imageGeneration: { ...imageGeneration, responsesClient: { mode: "standard", version: "0.178.0" } } };
    const settings = installSettings([profile], profile.id);
    const lookup = vi.fn(async (force: boolean) => ({ version: force ? "0.190.0" : "0.189.0", source: "registry" }));
    Object.assign(settings, { getResponsesVersion: lookup });
    const host = await renderPanel();
    const version = host.querySelector<HTMLInputElement>('[aria-label="成图兼容版本"]')!;
    expect(version.value).toBe("0.178.0");
    expect(lookup).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="兼容版本"]')).toBeNull();
    await edit(version, "");
    expect(host.querySelector(".cy-responses-version")?.textContent).toContain("0.189.0");
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="刷新 Codex 稳定版"]')!.click(); });
    expect(host.querySelector(".cy-responses-version")?.textContent).toContain("0.190.0");
    expect(version.value).toBe("");
    const payload = await saveAndGetPayload(settings);
    expect(payload.responsesClient).toEqual({ mode: "standard" });
    expect(payload.imageGeneration).toMatchObject({ ...imageGeneration, responsesClient: { mode: "codex" } });
  });

  it("成图目录和保存使用同一个兼容版本，输入未完成时可继续编辑且不能保存", async () => {
    const profile = { ...MULTI_PROFILE, imageGeneration: { ...imageGeneration, baseUrl: "http://127.0.0.1:9000/v1/responses" } };
    const settings = installSettings([profile], profile.id);
    const discoverModels = vi.fn(async () => ({ ok: true, models: [] }));
    Object.assign(settings, { discoverModels });
    vi.useFakeTimers();
    try {
      const host = await renderPanel();
      const version = host.querySelector<HTMLInputElement>('[aria-label="成图兼容版本"]')!;
      await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
      expect(discoverModels).toHaveBeenCalledWith(expect.objectContaining({
        purpose: "image", transport: "responses", imageProfileId: profile.id,
        responsesClient: expect.objectContaining({ mode: "codex" }),
      }));
      await edit(version, "0.192.");
      await clickSave();
      expect(settings.saveModelProfile).not.toHaveBeenCalled();
      expect(host.querySelector(".cy-model-status")?.textContent).toContain("版本号");
      expect(version.value).toBe("0.192.");
      const client = { mode: "codex", version: "0.192.1-beta.1" };
      await edit(version, client.version);
      await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
      expect(discoverModels).toHaveBeenCalledWith(expect.objectContaining({ purpose: "image", responsesClient: client }));
      const payload = await saveAndGetPayload(settings);
      expect(payload.responsesClient).toBeUndefined();
      expect(payload.imageGeneration).toMatchObject({ responsesClient: client });
    } finally { vi.useRealTimers(); }
  });

  it("切换成图地址清除旧密钥，主模型连接测试不发送图片配置", async () => {
    const profile = { ...MULTI_PROFILE, imageGeneration: { ...imageGeneration, responsesClient: { mode: "codex", version: "0.185.0" } } };
    const settings = installSettings([profile], profile.id);
    const host = await renderPanel();
    const key = host.querySelector<HTMLInputElement>('input[aria-label="成图 API Key"]')!;
    const url = host.querySelector<HTMLInputElement>('[data-settings-search-id$=".imageGenerationUrl"] + input')!;
    expect(key.type).toBe("password");
    expect(key.value).toBe("");
    expect(key.placeholder).toContain("已保存");
    await edit(key, "discard-on-address-change");
    await edit(url, "https://pictures.test/v1");
    expect(host.querySelector('[aria-label="成图兼容版本"]')).toBeNull();
    expect(key.value).toBe("");
    expect(key.placeholder).not.toContain("已保存");
    const textTest = await testAndGetPayload(host, settings);
    expect(textTest).not.toHaveProperty("imageGeneration");
    expect(textTest).toMatchObject({ baseUrl: profile.baseUrl, apiKey: profile.apiKey });
    await edit(key, "new-image-key");
    const payload = await saveAndGetPayload(settings);
    expect(payload.imageGeneration).not.toHaveProperty("responsesClient.mode");
    expect(payload).toMatchObject({ apiKey: profile.apiKey,
      imageGeneration: { apiKey: "new-image-key", baseUrl: "https://pictures.test/v1", enabled: true } });
  });
});

describe("模型设置搜索定位", () => {
  it("加载、检查和保存独立视觉窗口，清空时移除覆盖值", async () => {
    const settings = installSettings([LEGACY_PROFILE], LEGACY_PROFILE.id);
    const vision = { baseUrl: "https://vision.example.test/v1", model: "vision", apiKey: "fixture-only" };
    settings.getConfig.mockResolvedValue({ vision: { ...vision, contextWindowTokens: 8192 } });
    const host = await renderPanel();
    const input = host.querySelector<HTMLInputElement>('[data-settings-search-id="settingsPage.modelSettings.visionContextWindow"] + input')!;
    const testButton = host.querySelector<HTMLButtonElement>(".cy-model-vision-action button")!;
    expect(input.value).toBe("8192");
    const editWindow = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await editWindow("2048");
    await act(async () => { testButton.click(); });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(settings.testVision).not.toHaveBeenCalled();
    await editWindow("12288");
    await act(async () => { testButton.click(); });
    expect(settings.testVision).toHaveBeenCalledWith({ ...vision, contextWindowTokens: 12288 });
    await saveAndGetPayload(settings);
    expect(settings.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ vision: { ...vision, contextWindowTokens: 12288 } }));
    await editWindow("");
    await saveAndGetPayload(settings);
    expect(settings.saveConfig).toHaveBeenLastCalledWith(expect.objectContaining({ vision }));
  });

  it("首次跳转时等待配置加载，再展开并定位运行参数", async () => {
    const settings = installSettings([], undefined);
    let finishLoading!: (catalog: { profiles: never[] }) => void;
    settings.listModelProfiles.mockImplementationOnce(() => new Promise((resolve) => { finishLoading = resolve; }));
    const id = "settingsPage.modelSettings.requestTimeout";
    const host = await renderPanel({ id });
    expect(host.querySelector(".cy-settings-loading")).not.toBeNull();
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const unavailable = vi.fn();
    const dispose = locateSettingsSearchTarget(host, id, unavailable);
    try {
      await act(async () => { finishLoading({ profiles: [] }); });
      expect(host.querySelector(".cy-model-runtime-section .ant-collapse-header")?.getAttribute("aria-expanded")).toBe("true");
      expect(host.querySelector(`[data-settings-search-id="${id}"]`)?.closest(".cy-model-field")?.classList.contains("cy-settings-search-highlight--item")).toBe(true);
      expect(unavailable).not.toHaveBeenCalled();
      expect(settings.saveTimeoutSettings).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it.each([
    ["requestTimeout", ".cy-model-runtime-section"],
    ["retryCount", ".cy-model-runtime-section"],
    ["userWait", ".cy-model-runtime-section"],
    ["parallel", ".cy-model-runtime-section"],
    ["testTimeout", ".cy-model-runtime-section"],
    ["disableMaxToken", ".cy-model-advanced"],
    ["thinkingOverride", ".cy-model-advanced"],
  ])("搜索 %s 时展开对应面板并完成定位，且不保存配置", async (name, panelSelector) => {
    const settings = installSettings([MULTI_PROFILE], "p-multi");
    const host = await renderPanel();
    const header = () => host.querySelector<HTMLElement>(`${panelSelector} .ant-collapse-header`)!;
    expect(header().getAttribute("aria-expanded")).toBe("false");
    const id = `settingsPage.modelSettings.${name}`;
    const root = roots[roots.length - 1];
    const navigate = () => act(async () => {
      root.render(createElement(ModelSettingsPanel, { searchTarget: { id } }));
    });
    await navigate();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    const otherPanel = panelSelector === ".cy-model-advanced" ? ".cy-model-runtime-section" : ".cy-model-advanced";
    expect(host.querySelector(`${otherPanel} .ant-collapse-header`)?.getAttribute("aria-expanded")).toBe("false");
    const target = host.querySelector<HTMLElement>(`[data-settings-search-id="${id}"]`)!;
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    HTMLElement.prototype.scrollIntoView = vi.fn();
    const unavailable = vi.fn();
    const dispose = locateSettingsSearchTarget(host, id, unavailable);
    expect(target.closest(".cy-model-field, .cy-model-switch-row")?.classList.contains("cy-settings-search-highlight--item")).toBe(true);
    expect(unavailable).not.toHaveBeenCalled();
    dispose();

    // 手动收起后再次选择同一搜索结果，也应重新展开。
    await act(async () => { header().click(); });
    expect(header().getAttribute("aria-expanded")).toBe("false");
    await navigate();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(settings.saveConfig).not.toHaveBeenCalled();
    expect(settings.saveGeneral).not.toHaveBeenCalled();
    expect(settings.saveTimeoutSettings).not.toHaveBeenCalled();
    expect(settings.saveModelProfile).not.toHaveBeenCalled();
  });
});

describe("Responses 兼容版本", () => {
  it("自动版本号单独显示，刷新不会把它变成手动固定值", async () => {
    const profile = { ...MULTI_PROFILE, explicitTransport: "responses", responsesClient: { mode: "codex" } };
    const settings = installSettings([profile], profile.id);
    const lookup = vi.fn(async (force: boolean) => ({ version: force ? "0.182.0" : "0.181.1", source: "registry",
      desktop: { version: force ? "27.102.123" : "27.101.456", source: force ? "registry" : "cache" } }));
    Object.assign(settings, { getResponsesVersion: lookup });
    const host = await renderPanel();
    const version = host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!;
    const source = () => host.querySelector(".cy-responses-version")?.textContent;
    expect(version.value).toBe("");
    expect(version.placeholder).toBe("自动更新");
    expect(source()).toContain("最新稳定版 0.181.1");
    expect(source()).toContain("桌面端上次获取 27.101.456");
    await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="刷新 Codex 稳定版"]')!.click(); });
    expect(lookup).toHaveBeenLastCalledWith(true);
    expect(source()).toContain("最新稳定版 0.182.0");
    expect(source()).toContain("桌面端稳定版 27.102.123");
    expect(version.value).toBe("");
    expect((await saveAndGetPayload(settings)).responsesClient).toEqual({ mode: "codex" });
  });

  it.each(["cache", "bundled"] as const)("离线时显示 %s 的版本来源，固定版本后隐藏自动提示", async source => {
    const profile = { ...MULTI_PROFILE, explicitTransport: "responses", responsesClient: { mode: "codex" } };
    const settings = installSettings([profile], profile.id);
    Object.assign(settings, { getResponsesVersion: async () => ({ version: "1.2.3", source }) });
    const host = await renderPanel();
    expect(host.querySelector(".cy-responses-version")?.textContent)
      .toContain(source === "cache" ? "上次获取 1.2.3" : "内置备用 1.2.3");
    const version = host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(version, "0.179.1");
      version.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector(".cy-responses-version")).toBeNull();
    expect(host.querySelector('[aria-label="刷新 Codex 稳定版"]')).toBeNull();
    expect((await saveAndGetPayload(settings)).responsesClient).toEqual({ mode: "codex", version: "0.179.1" });
  });
});

describe("模型清单编辑组件", () => {
  it("旧 Responses 档案默认自动兼容，编辑模式和版本后测试与保存使用同一配置", async () => {
    const profile = { ...LEGACY_PROFILE, model: "gpt-6.1-sol", explicitTransport: "responses" };
    const settings = installSettings([profile], profile.id);
    const host = await renderPanel();
    const initialMode = host.querySelector('[aria-label="中转请求兼容"]')!.closest(".ant-select")!;
    expect(initialMode.textContent).toContain("自动");
    const oldPayload = await testAndGetPayload(host, settings);
    expect(oldPayload.responsesClient).toBeUndefined();
    expect(host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!.value).toBe("");

    await selectResponsesClient(host, "Codex 请求兼容");
    const version = host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(version, "0.178.0-beta.1");
      version.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const testPayload = await testAndGetPayload(host, settings);
    expect(testPayload).toMatchObject({ explicitTransport: "responses", apiKey: "sk-test",
      responsesClient: { mode: "codex", version: "0.178.0-beta.1" } });
    const savePayload = await saveAndGetPayload(settings);
    expect(savePayload.responsesClient).toEqual(testPayload.responsesClient);
    expect(savePayload.baseUrl).toBe(testPayload.baseUrl);
    expect(savePayload.model).toBe(testPayload.model);
  });

  it("切换 Codex、标准与旧档案时兼容模式和版本互不串档", async () => {
    const profiles = [
      { ...LEGACY_PROFILE, id: "compat", displayName: "兼容档案", model: "gpt-6.1-sol", explicitTransport: "responses",
        responsesClient: { mode: "codex", version: "0.178.0" } },
      { ...LEGACY_PROFILE, id: "standard", displayName: "标准档案", model: "gpt-6.1-sol", explicitTransport: "responses",
        responsesClient: { mode: "standard" } },
      { ...LEGACY_PROFILE, id: "old", displayName: "自动旧档案", model: "gpt-6.1-sol", explicitTransport: "responses" },
    ];
    const settings = installSettings(profiles, "compat");
    const host = await renderPanel();
    expect(host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!.value).toBe("0.178.0");
    const switchProfile = async (name: string) => {
      const button = Array.from(host.querySelectorAll<HTMLButtonElement>(".cy-model-profile"))
        .find((item) => item.querySelector("strong")?.textContent === name)!;
      await act(async () => { button.click(); });
    };
    await switchProfile("标准档案");
    expect(host.querySelector('[aria-label="兼容版本"]')).toBeNull();
    expect((await testAndGetPayload(host, settings)).responsesClient).toEqual({ mode: "standard" });
    await switchProfile("自动旧档案");
    expect(host.querySelector('[aria-label="中转请求兼容"]')!.closest(".ant-select")!.textContent).toContain("自动");
    expect(host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!.value).toBe("");
    expect((await testAndGetPayload(host, settings)).responsesClient).toBeUndefined();
    await switchProfile("兼容档案");
    expect(host.querySelector<HTMLInputElement>('[aria-label="兼容版本"]')!.value).toBe("0.178.0");
    expect((await testAndGetPayload(host, settings)).responsesClient).toEqual({ mode: "codex", version: "0.178.0" });
  });

  it("选择标准请求后隐藏版本输入并将退出兼容的设置保存，重新加载仍关闭", async () => {
    const profile = { ...LEGACY_PROFILE, model: "gpt-6.1-sol", explicitTransport: "responses",
      responsesClient: { mode: "codex", version: "0.178.0" } };
    const settings = installSettings([profile], profile.id);
    const host = await renderPanel();
    await selectResponsesClient(host, "标准请求");
    expect(host.querySelector('[aria-label="兼容版本"]')).toBeNull();
    const payload = await saveAndGetPayload(settings);
    expect(payload.responsesClient).toMatchObject({ mode: "standard" });
    installSettings([{ ...profile, responsesClient: payload.responsesClient }], profile.id);
    const reloaded = await renderPanel();
    expect(reloaded.querySelector('[aria-label="中转请求兼容"]')!.closest(".ant-select")!.textContent).toContain("标准请求");
    expect(reloaded.querySelector('[aria-label="兼容版本"]')).toBeNull();
  });

  it("GPT 中转默认启用原生兼容，关闭后保存并重新加载保持关闭", async () => {
    const profile = { ...LEGACY_PROFILE, model: "gpt-6.1-sol", explicitTransport: "responses" };
    const settings = installSettings([profile], profile.id);
    const host = await renderPanel();
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"][aria-label="原生 OpenAI Responses 兼容"]');
    expect(toggle?.getAttribute("aria-checked")).toBe("true");
    await act(async () => { toggle!.click(); });
    const payload = await saveAndGetPayload(settings);
    expect(payload.responsesNative).toBe(false);
    installSettings([{ ...profile, responsesNative: false }], profile.id);
    const reloaded = await renderPanel();
    expect(reloaded.querySelector('[role="switch"][aria-label="原生 OpenAI Responses 兼容"]')?.getAttribute("aria-checked")).toBe("false");
  });
  it("在运行设置中默认显示并保存 5 次模型请求重试", async () => {
    const settings = installSettings([], undefined);
    await renderPanel();
    const runtimeHeader = document.querySelector<HTMLElement>(".cy-model-runtime-section .ant-collapse-header");
    expect(runtimeHeader).toBeTruthy();
    await act(async () => { runtimeHeader?.click(); });

    const retryLabel = Array.from(document.querySelectorAll(".cy-model-field"))
      .find((label) => label.querySelector("span")?.textContent === "模型请求重试次数");
    expect(retryLabel).toBeTruthy();
    const saveButton = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.replace(/\s/g, "") === "保存运行设置");
    expect(saveButton).toBeTruthy();
    await act(async () => { saveButton?.click(); });
    expect(settings.saveConfig).toHaveBeenCalledWith({ modelRequestMaxRetries: 5 });
  });

  it("保留未收录模型的手动推理规则并随档案保存", async () => {
    const manualReasoning = {
      style: "openai-effort",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "medium",
      supportsDisable: true,
    };
    const settings = installSettings([{
      ...LEGACY_PROFILE,
      modelOptions: { "old-model": { contextWindowTokens: 128000, multimodal: true, manualReasoning } },
    }], "p-legacy");
    await renderPanel();

    const payload = await saveAndGetPayload(settings);
    expect(payload.modelOptions).toMatchObject({ "old-model": { manualReasoning } });
  });

  it("多模型档案：清单完整渲染，默认模型行带标记且单选选中", async () => {
    installSettings([MULTI_PROFILE], "p-multi");
    const host = await renderPanel();

    const rows = listItems(host);
    expect(rows.map(rowText)).toEqual(["glm-x", "glm-flash", "glm-mini"]);
    expect(rows[0].classList.contains("is-selected")).toBe(true);
    expect(rows[1].classList.contains("is-selected")).toBe(false);
    expect(rows[0].textContent).toContain("默认");
    expect(rows[1].textContent).not.toContain("默认");
  });

  it("旧档案（无 models）：按编辑视图不变量显示为单元素清单，保存载荷回传单元素列表", async () => {
    const settings = installSettings([LEGACY_PROFILE], "p-legacy");
    const host = await renderPanel();

    const rows = listItems(host);
    expect(rows.map(rowText)).toEqual(["old-model"]);
    expect(rows[0].classList.contains("is-selected")).toBe(true);

    // 单元素清单照常传给主进程；主进程 normalize 剥除后旧档案零变化（阶段①已锁）
    const payload = await saveAndGetPayload(settings);
    expect(payload.model).toBe("old-model");
    expect(payload.models).toEqual(["old-model"]);
  });

  it.each([
    ["gemini-2.5-flash-lite", "gemini-2.5-flash"],
    ["gemini-2.5-flash", "gemini-2.5-flash-lite"],
  ])("保留 Gemini 旧型号 %s，也允许手动添加 %s", async (model, manualModel) => {
    const gemini = MODEL_PRESETS.find((preset) => preset.providerId === "gemini")!;
    const profile = {
      ...LEGACY_PROFILE,
      provider: gemini.providerName,
      baseUrl: gemini.baseUrl,
      model,
    };
    const settings = installSettings([profile], profile.id);
    const host = await renderPanel();
    expect(listItems(host).map(rowText)).toEqual([model]);

    // 不在推荐目录不等于禁止现有用户继续使用或手动配置。
    await addModel(host, manualModel);
    expect(listItems(host).map(rowText)).toEqual([model, manualModel]);
    const payload = await saveAndGetPayload(settings);
    expect(payload.model).toBe(model);
    expect(payload.models).toEqual([model, manualModel]);
  });

  it("切换默认：点击其他行的单选后保存，payload 的默认模型已切换", async () => {
    const settings = installSettings([MULTI_PROFILE], "p-multi");
    const host = await renderPanel();

    const second = listItems(host)[1];
    const radio = radioOf(second);
    if (!radio) throw new Error("radio not found");
    await act(async () => { radio.click(); });

    const payload = await saveAndGetPayload(settings);
    expect(payload.model).toBe("glm-flash");
    expect(payload.models).toEqual(["glm-x", "glm-flash", "glm-mini"]);
  });

  it("增删：添加行入列、重复被拒；删除默认模型时默认顺位首项", async () => {
    const settings = installSettings([MULTI_PROFILE], "p-multi");
    const host = await renderPanel();

    // 添加新模型
    await addModel(host, "glm-new");
    expect(listItems(host).map(rowText)).toEqual(["glm-x", "glm-flash", "glm-mini", "glm-new"]);

    // 重复添加被拒（清单不变）
    await addModel(host, "glm-new");
    expect(listItems(host)).toHaveLength(4);
    expect(document.body.textContent).toContain("该模型已在清单中");

    // 删除默认模型 glm-x → 默认顺位剩余首项 glm-flash
    const firstRow = listItems(host)[0];
    const remove = removeButton(firstRow);
    if (!remove) throw new Error("remove button not found");
    await act(async () => { remove.click(); });

    const rows = listItems(host);
    expect(rows.map(rowText)).toEqual(["glm-flash", "glm-mini", "glm-new"]);
    expect(rows[0].classList.contains("is-selected")).toBe(true);

    const payload = await saveAndGetPayload(settings);
    expect(payload.model).toBe("glm-flash");
    expect(payload.models).toEqual(["glm-flash", "glm-mini", "glm-new"]);
  });

  it("最后一条禁删：单元素清单的移除按钮 disabled", async () => {
    installSettings([LEGACY_PROFILE], "p-legacy");
    const host = await renderPanel();

    const remove = removeButton(listItems(host)[0]);
    expect(remove?.disabled).toBe(true);
  });

  it("新建档案预填：清单 = preset mainModels 去重、默认模型居首", async () => {
    const settings = installSettings([MULTI_PROFILE], "p-multi");
    const host = await renderPanel();

    const draftButton = Array.from(host.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent?.replace(/\s/g, "").includes("新建模型档案"));
    if (!draftButton) throw new Error("new-profile button not found");
    await act(async () => { draftButton.click(); });

    const preset = MODEL_PRESETS[0];
    const expected = [...new Set(preset.mainModels[0] ? [preset.mainModels[0], ...preset.mainModels] : preset.mainModels)];
    const rows = listItems(host);
    expect(rows.map(rowText)).toEqual(expected);
    expect(rows[0].classList.contains("is-selected")).toBe(true);

    // 新建档案保存时清单随载荷提交
    const payload = await saveAndGetPayload(settings);
    expect(payload.models).toEqual(expected);
    expect(payload.model).toBe(expected[0]);
  });
});
