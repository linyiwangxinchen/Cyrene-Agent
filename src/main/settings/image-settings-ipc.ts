import { maskImageKey, mergeImageGeneration } from "../../shared/image-generation";
import type { ModelSettings, ProviderProfile } from "./model-settings";

export function maskImageSettings(settings: ModelSettings): ModelSettings {
  return { ...maskImageKey(settings),
    ...(settings.modelProfiles ? { modelProfiles: settings.modelProfiles.map(maskImageKey) } : {}),
    ...(settings.perProvider ? { perProvider: Object.fromEntries(Object.entries(settings.perProvider)
      .map(([name, profile]) => [name, maskImageKey(profile)])) } : {}),
  };
}

function mergeProfile<T extends Partial<ProviderProfile>>(input: T, current?: Partial<ProviderProfile>): T {
  if (!input.imageGeneration) return input;
  return { ...input, imageGeneration: mergeImageGeneration(input.imageGeneration, current?.imageGeneration) };
}

export function mergeImageSettings(input: Partial<ModelSettings>, current: ModelSettings): Partial<ModelSettings> {
  return { ...mergeProfile(input, current),
    ...(input.modelProfiles ? { modelProfiles: input.modelProfiles.map(profile =>
      mergeProfile(profile, current.modelProfiles?.find(old => old.id === profile.id))) } : {}),
    ...(input.perProvider ? { perProvider: Object.fromEntries(Object.entries(input.perProvider)
      .map(([name, profile]) => [name, mergeProfile(profile, current.perProvider?.[name])])) } : {}),
  };
}
