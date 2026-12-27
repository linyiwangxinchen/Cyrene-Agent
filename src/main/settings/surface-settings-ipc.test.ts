import { expect, it, vi } from "vitest";
import { IPC } from "../../shared/ipc-channels";
import { normalizeModelSettings, resolveSelectedModel } from "./model-settings";
import { registerSurfaceSettingsIpc } from "./surface-settings-ipc";

vi.mock("electron", () => ({ app: { getPath: () => "/tmp/cyrene-test" } }));

const profile = { id: "text", displayName: "独处", provider: "custom", apiKey: "test-private",
  baseUrl: "https://provider.example/v1", model: "small", models: ["large", "small"],
  multimodal: true, modelOptions: { small: { multimodal: false } }, explicitTransport: "openai" as const };
const settings = normalizeModelSettings({ modelProfiles: [profile], defaultModelProfileId: "text" });

it("选择器只取得档案标识和可选模型信息，原编辑接口不变", () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  registerSurfaceSettingsIpc({
    handle: (name, fn) => handlers.set(name, fn), on: vi.fn(), removeHandler: vi.fn(), dispose: vi.fn(),
  }, { getGeneralSettings: vi.fn(), getModelSettings: () => settings });
  const list = handlers.get(IPC.SETTINGS_MODEL_PROFILES_LIST)!;
  expect(list({}, "selection")).toEqual({ profiles: [{
    id: "text", displayName: "独处", provider: "custom", model: "small", models: ["large", "small"],
    textOnlyModels: ["small"], explicitTransport: "openai", configured: true,
  }] });
  expect(list({})).toMatchObject({ defaultModelProfileId: "text", profiles: [{ id: "text", baseUrl: profile.baseUrl }] });
});

it("只允许在指定档案内取默认值，未选、被删、缺密钥均不可用", () => {
  expect(resolveSelectedModel(settings, {profileId:"text"}).settings?.model).toBe("small");
  expect(resolveSelectedModel(settings, {profileId:"text", modelId:"large"}).settings?.multimodal).toBe(true);
  for (const selected of [{}, {profileId:"removed"}, {profileId:"text",modelId:"removed"}]) {
    expect(resolveSelectedModel(settings, selected).settings).toBeUndefined();
  }
  expect(resolveSelectedModel({ ...settings, modelProfiles: [{ ...profile, apiKey:"" }] },
    {profileId:"text"}).error).toContain("密钥");
});
