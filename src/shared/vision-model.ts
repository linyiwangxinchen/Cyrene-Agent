import { resolveApiEndpoint } from "./api-endpoint";

/** Independent OpenAI-compatible image captioning model. */
export interface VisionModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  contextWindowTokens?: number;
}

export function isValidContextWindowTokens(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 4096;
}

export interface VisionWindowProfile {
  baseUrl?: string;
  model?: string;
  models?: string[];
  modelOptions?: Record<string, { contextWindowTokens?: number }>;
  contextWindowTokens?: number;
}

/** When an endpoint and model are shared, respect every known cap for that model. */
export function resolveVisionWindow(vision: VisionModelConfig, profiles: readonly VisionWindowProfile[]): VisionModelConfig {
  const endpoint = resolveApiEndpoint(vision.baseUrl, "openai").url;
  let limit = vision.contextWindowTokens;
  for (const profile of profiles) {
    if (typeof profile.baseUrl !== "string" || resolveApiEndpoint(profile.baseUrl, "openai").url !== endpoint) continue;
    if (profile.model !== vision.model && !(Array.isArray(profile.models) && profile.models.includes(vision.model))) continue;
    const tokens = profile.modelOptions?.[vision.model]?.contextWindowTokens ?? profile.contextWindowTokens;
    if (isValidContextWindowTokens(tokens)) limit = Math.min(limit ?? tokens, tokens);
  }
  return limit === undefined ? vision : { ...vision, contextWindowTokens: limit };
}
