// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_GSVI_SETTINGS, type GsviCatalog } from "../../../../shared/tts-types";
import { TtsSettingsPanel } from "./TtsSettingsPanel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: class { observe() {} unobserve() {} disconnect() {} } });
Object.assign(window, { matchMedia: () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }) });
HTMLElement.prototype.scrollIntoView = vi.fn();
const computedStyle = window.getComputedStyle.bind(window);
window.getComputedStyle = (element) => computedStyle(element);

const catalog: GsviCatalog = {
  versions: ["v2ProPlus", "v4"], version: "v2ProPlus",
  models: { 昔涟: { 中文: ["吃惊", "开心"], 日语: ["温柔"] }, 另一角色: { 英语: ["平静", "愉快"] } },
};
const loadSettings = vi.fn();
const saveSettings = vi.fn();
const listGsviModels = vi.fn();
const synthesizeGsvi = vi.fn();
const play = vi.fn();
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  loadSettings.mockResolvedValue({ ttsEngine: "gsvi", ttsSpeed: 1.2 });
  listGsviModels.mockResolvedValue(catalog);
  synthesizeGsvi.mockResolvedValue({ base64: "UklGRg==", format: "wav" });
  Object.assign(window, { tts: { loadSettings, saveSettings, listGsviModels, synthesizeGsvi } });
  URL.createObjectURL = vi.fn(() => "blob:preview");
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => { play(); });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const render = () => act(async () => { root.render(createElement(TtsSettingsPanel)); });
const button = (name: string) => [...host.querySelectorAll("button")].find(node => node.textContent?.replace(/\s/g, "").includes(name))!;
const input = (label: string) => [...host.querySelectorAll("label")].find(node => node.firstElementChild?.textContent === label)!.querySelector("input")!;
const select = (label: string) => host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!;
const click = (name: string) => act(async () => button(name).click());
async function edit(label: string, value: string) {
  await act(async () => {
    const field = input(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pick(label: string, choice: string) {
  await act(async () => select(label).click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent === choice);
  expect(option, choice).toBeDefined();
  await act(async () => option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}

it("keeps GPT-SoVITS settings separate and previews unsaved GSVI inputs as WAV at the current speed", async () => {
  loadSettings.mockResolvedValueOnce({ ttsEngine: "gptsovits", ttsGptsovitsBaseUrl: "http://localhost:9880", ttsSpeed: 1.2, ttsVolume: 0.75 });
  await render();
  await click("AIHobbyist");
  expect(saveSettings).toHaveBeenCalledWith({ ttsEngine: "gsvi" });
  expect(host.textContent).toContain("gsvi.bat");
  expect(host.textContent).not.toContain("选择音频");
  expect(input("服务地址").value).toBe("http://127.0.0.1:8000");
  expect(input("角色名称").value).toBe("昔涟");
  expect(listGsviModels).not.toHaveBeenCalled();
  await edit("服务地址", "http://localhost:8001/");
  await edit("情感", "生气");
  await edit("试听文本", "晚上好！");
  await pick("合成语言", "多语种混合（粤语）");
  await pick("切句方式", "按标点符号切");
  await click("试听");
  expect(synthesizeGsvi).toHaveBeenCalledWith({
    baseUrl: "http://localhost:8001", version: "v2ProPlus", modelName: "昔涟", promptLang: "中文",
    emotion: "生气", textLang: "多语种混合(粤语)", splitMethod: "按标点符号切", text: "晚上好！", speed: 1.2, volume: 0.75, timeoutMs: 180000,
  });
  expect(play).toHaveBeenCalledOnce();
  expect(URL.createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "audio/wav" }));
  expect(saveSettings).toHaveBeenCalledTimes(1);
  await click("保存设置");
  expect(saveSettings).toHaveBeenLastCalledWith({
    ...DEFAULT_GSVI_SETTINGS, ttsGsviBaseUrl: "http://localhost:8001", ttsGsviEmotion: "生气",
    ttsGsviTextLang: "多语种混合(粤语)", ttsGsviSplitMethod: "按标点符号切",
  });
  await click("GPT-SoVITS");
  expect(input("服务地址").value).toBe("http://localhost:9880");
});

it("loads roles on demand, cascades reference language and emotion, and reloads on version change", async () => {
  await render();
  await click("读取角色列表");
  expect(listGsviModels).toHaveBeenCalledWith({ baseUrl: "http://127.0.0.1:8000", version: "v2ProPlus" });
  expect(select("情感").textContent).toBe("开心");
  expect(button("保存设置").disabled).toBe(true);
  await pick("参考语言", "日语");
  expect(select("情感").textContent).toBe("温柔");
  await pick("角色名称", "另一角色");
  expect(select("参考语言").textContent).toBe("英语");
  expect(select("情感").textContent).toBe("平静");
  await pick("情感", "愉快");
  listGsviModels.mockRejectedValueOnce(new Error("offline"));
  await pick("模型版本", "v4");
  expect(host.textContent).toContain("offline");
  expect(select("模型版本").textContent).toBe("v2ProPlus");
  expect(select("情感").textContent).toBe("愉快");
  listGsviModels.mockResolvedValueOnce({ ...catalog, version: "v4", models: { 第三角色: { 韩语: ["高兴"] } } });
  await pick("模型版本", "v4");
  expect(listGsviModels).toHaveBeenLastCalledWith({ baseUrl: "http://127.0.0.1:8000", version: "v4" });
  expect(select("角色名称").textContent).toBe("第三角色");
  expect(select("参考语言").textContent).toBe("韩语");
  expect(select("情感").textContent).toBe("高兴");
  await click("手动填写");
  expect(input("模型版本").value).toBe("v4");
  expect(input("角色名称").value).toBe("第三角色");
});

it("discovers voices automatically without changing a hand-entered selection", async () => {
  loadSettings.mockResolvedValueOnce({ ttsEngine:"gsvi", ttsGsviModelName:"自有音色", ttsGsviEmotion:"闲聊" });
  vi.useFakeTimers();
  try {
    await render();
    await edit("服务地址", "http://localhost:8001/");
    await act(async()=>{await vi.advanceTimersByTimeAsync(1300);});
    expect(listGsviModels).toHaveBeenCalledTimes(1);
    expect(listGsviModels.mock.calls[0][0].baseUrl).toBe("http://localhost:8001/");
    expect(saveSettings).not.toHaveBeenCalled();
    await click("手动填写");
    expect(input("角色名称").value).toBe("自有音色");
    expect(input("情感").value).toBe("闲聊");
  } finally {
    vi.useRealTimers();
  }
});

it("retains the existing voice for an empty catalog and still allows loading another version", async () => {
  loadSettings.mockResolvedValueOnce({ ttsEngine: "gsvi", ttsGsviModelName: "手填角色", ttsGsviVersion: "v4" });
  listGsviModels.mockResolvedValueOnce({ ...catalog, version: "v4", models: {} });
  await render();
  await click("读取角色列表");
  expect(host.textContent).toContain("v4 暂时没有可用角色");
  expect(input("角色名称").value).toBe("手填角色");
  await pick("模型版本", "v2ProPlus");
  expect(select("角色名称").textContent).toBe("昔涟");
  expect(select("情感").textContent).toBe("开心");
  expect(button("保存设置").disabled).toBe(false);
});

it("discards a stale catalog after changing the service and preserves hand-entered values on failure", async () => {
  let resolve!: (value: GsviCatalog) => void;
  listGsviModels.mockReturnValueOnce(new Promise<GsviCatalog>((done) => { resolve = done; }));
  await render();
  await click("读取角色列表");
  await edit("服务地址", "http://localhost:8001");
  await edit("角色名称", "新角色");
  await act(async () => resolve(catalog));
  expect(input("角色名称").value).toBe("新角色");
  listGsviModels.mockRejectedValueOnce(new Error("offline"));
  await click("读取角色列表");
  expect(host.textContent).toContain("offline");
  expect(input("角色名称").value).toBe("新角色");
  await edit("情感", "");
  await click("试听");
  await click("保存设置");
  expect(synthesizeGsvi).not.toHaveBeenCalled();
  expect(saveSettings).not.toHaveBeenCalled();
});
