import { resolveApiEndpoint } from "./api-endpoint";
import { normalizeResponsesClient, type ResponsesClientConfig } from "./responses-client";

/** Old profiles only stored enabled and model. An incomplete endpoint never inherits chat credentials at request time. */
export interface ImageGenerationSettings {
  enabled: boolean;
  model: string;
  baseUrl?: string;
  apiKey?: string;
  /** UI only. The persisted profile contains the key, never these flags. */
  hasApiKey?: boolean;
  clearApiKey?: boolean;
  /** Only used by image gateways that expose the Responses image tool. */
  responsesModel?: string;
  responsesClient?: ResponsesClientConfig;
}

const clean = (value: unknown) => typeof value === "string" ? value.trim() : "";

/** Responses image tools use Codex metadata on every host. A legacy profile
 * may pin the version, but its text client's address policy doesn't apply. */
export function imageResponsesClient(client?: unknown): ResponsesClientConfig {
  const version = normalizeResponsesClient(client)?.version;
  return version ? { mode: "codex", version } : { mode: "codex" };
}

export function normalizeImageGeneration(value: unknown): ImageGenerationSettings | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (typeof input.enabled !== "boolean" || typeof input.model !== "string") return undefined;
  const baseUrl = clean(input.baseUrl);
  const client = imageEndpoint(baseUrl)?.kind === "responses"
    ? imageResponsesClient(input.responsesClient)
    : normalizeResponsesClient(input.responsesClient);
  return {
    enabled: input.enabled, model: input.model.trim(), baseUrl, apiKey: clean(input.apiKey),
    ...(clean(input.responsesModel) ? { responsesModel: clean(input.responsesModel) } : {}),
    ...(client ? { responsesClient: client } : {}),
  };
}

/** Snapshot a pre-split, enabled Responses profile once, before any edits or public key masking. */
export function migrateImageGeneration(profile: {
  imageGeneration?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown;
  explicitTransport?: unknown; responsesClient?: unknown;
}): ImageGenerationSettings | undefined {
  const raw = profile.imageGeneration;
  const image = normalizeImageGeneration(raw);
  if (!image?.enabled || !raw || typeof raw !== "object" || "baseUrl" in raw || "apiKey" in raw
    || profile.explicitTransport !== "responses" || !clean(profile.baseUrl) || !clean(profile.apiKey)) return image;
  return normalizeImageGeneration({ ...image, baseUrl: resolveApiEndpoint(clean(profile.baseUrl), "responses").url,
    apiKey: profile.apiKey, responsesModel: profile.model, responsesClient: image.responsesClient ?? profile.responsesClient });
}

/** Keep endpoint preview, validation and the network request in agreement. */
export function imageEndpoint(value: string | undefined, hasReferences = false) {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) return undefined;
    const path = url.pathname.replace(/\/+$/, "");
    if (path.endsWith("/responses")) {
      url.pathname = path;
      return { kind: "responses" as const, url: url.href };
    }
    if (/\/(?:chat\/completions|messages)$/.test(path)) return undefined;
    const base = path.replace(/\/images(?:\/(?:edits|generations))?$/, "") || (path ? "" : "/v1");
    url.pathname = base + (hasReferences ? "/images/edits" : "/images/generations");
    return { kind: "images" as const, url: url.href };
  } catch {
    return undefined;
  }
}

export function imageGenerationReady<T extends ImageGenerationSettings>(image?: T): image is T & { baseUrl: string; apiKey: string } {
  const endpoint = imageEndpoint(image?.baseUrl);
  return Boolean(image?.enabled && image.model.trim() && image.apiKey?.trim() && endpoint
    && (endpoint.kind !== "responses" || image.responsesModel?.trim()));
}

export function maskImageKey<T extends { imageGeneration?: unknown }>(profile: T): T {
  const image = normalizeImageGeneration(profile.imageGeneration);
  if (!profile.imageGeneration) return profile;
  return { ...profile, imageGeneration: image && { ...image, hasApiKey: Boolean(image.apiKey), apiKey: "" } };
}

/** A masked, unchanged URL may keep its own stored key. Never carry it to another endpoint. */
export function mergeImageGeneration(value: unknown, previous: unknown): ImageGenerationSettings | undefined {
  const image = normalizeImageGeneration(value);
  if (!image || !value || typeof value !== "object") return undefined;
  const flags = value as ImageGenerationSettings;
  if (flags.clearApiKey === true) return { ...image, apiKey: "" };
  if (image.apiKey) return image;
  const old = normalizeImageGeneration(previous);
  if (old?.apiKey && old.baseUrl === image.baseUrl && flags.hasApiKey !== false) return { ...image, apiKey: old.apiKey };
  return image;
}
