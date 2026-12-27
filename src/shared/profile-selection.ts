import { getProfileSelectableModels } from "./session-model";

/** Only these identifiers are persisted by features with their own model choice. */
export interface ProfileSelection {
  profileId?: string;
  modelId?: string;
}

/** A picker never needs credentials, endpoints or the editable provider configuration. */
export interface ModelChoiceProfile {
  id: string;
  displayName?: string;
  provider: string;
  model: string;
  models?: string[];
  explicitTransport?: string;
  textOnlyModels: string[];
  configured: boolean;
}

export function isSelectionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
}

export function isProfileSelection(value: unknown): value is ProfileSelection {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  const keys = Object.keys(value);
  const { profileId, modelId } = value as ProfileSelection;
  if (keys.length === 0) return true;
  return keys.every(key => key === "profileId" || key === "modelId") &&
    isSelectionId(profileId) && (!keys.includes("modelId") || isSelectionId(modelId));
}

export function profileModels(profile: Pick<ModelChoiceProfile, "model" | "models">) {
  const models = getProfileSelectableModels(profile).filter(isSelectionId);
  return { models, defaultModel: models.includes(profile.model) ? profile.model : models[0] };
}

/** Explicit choices must never fall through to the chat default if they go stale. */
export function findSelectedModel<T extends Pick<ModelChoiceProfile, "id" | "model" | "models">>(
  profiles: T[], { profileId, modelId }: ProfileSelection,
) {
  if (!profileId) return { error: "请先选择模型档案" } as const;
  const profile = profiles.find(item => item.id === profileId);
  if (!profile) return { error: "所选模型档案已不存在，请重新选择" } as const;
  const { models, defaultModel } = profileModels(profile);
  if (!defaultModel) return { error: "所选档案没有可用模型，请在模型设置中添加" } as const;
  if (modelId !== undefined && !models.includes(modelId))
    return { error: "所选模型已不在档案中，请重新选择" } as const;
  return { profile, model: modelId ?? defaultModel } as const;
}
