import { maskImageSettings } from "./image-settings-ipc";
import { maskImageKey } from "../../shared/image-generation";
import { IPC } from "../../shared/ipc-channels";
import { profileModels, type ModelChoiceProfile } from "../../shared/profile-selection";
import type { IpcScope } from "../application/ipc-scope";
import { getEffectiveUiTheme } from "../system-ui-theme";
import type { GeneralSettings } from "./general-settings";
import { getPublicModelConfig, listSavedModelProfiles, type ModelSettings } from "./model-settings";

export function registerSurfaceSettingsIpc(ipc: IpcScope, { getGeneralSettings, getModelSettings }: {
  getGeneralSettings(): GeneralSettings;
  getModelSettings(): ModelSettings;
}): void {
  ipc.handle(IPC.SETTINGS_GET_CONFIG, () => maskImageSettings(getModelSettings()));
  ipc.handle(IPC.SETTINGS_MODEL_PROFILES_LIST, (_event, mode?: "selection") => {
    const settings = getModelSettings();
    const profiles = listSavedModelProfiles(settings);
    if (mode === "selection") {
      return { profiles: profiles.map((p): ModelChoiceProfile => ({
        id: p.id, displayName: p.displayName, provider: p.provider, model: p.model, models: p.models,
        explicitTransport: p.explicitTransport,
        configured: !!p.apiKey?.trim() && !!p.baseUrl?.trim(),
        textOnlyModels: profileModels(p).models.filter(id =>
          (p.modelOptions?.[id]?.multimodal ?? p.multimodal ?? settings.multimodal) === false),
      })) };
    }
    return { profiles: profiles.map(maskImageKey), defaultModelProfileId: settings.defaultModelProfileId };
  });
  ipc.handle(IPC.SETTINGS_GET_GENERAL, () => getGeneralSettings());
  ipc.handle(IPC.UI_THEME_GET, () => getEffectiveUiTheme(getGeneralSettings().uiTheme));
  ipc.handle(IPC.UI_THEME_RADIUS_GET, () => getGeneralSettings().uiThemeRadius);
  ipc.handle(IPC.MODEL_CONFIG_GET, () => getPublicModelConfig());
}
