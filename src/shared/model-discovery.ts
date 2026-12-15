import type { ApiTransport } from "./api-endpoint";
import type { ResponsesClientConfig } from "./responses-client";

export type ModelCatalogPurpose = "text" | "image" | "vision" | "transcription" | "speech";
export interface ModelCatalogQuery {
  purpose: ModelCatalogPurpose;
  baseUrl: string;
  apiKey?: string;
  provider?: string;
  transport?: ApiTransport;
  responsesClient?: ResponsesClientConfig;
  /** Only the image form may reference a masked key, for its unchanged endpoint. */
  imageProfileId?: string;
  allowAnonymous?: boolean;
  refresh?: boolean;
}
export interface CatalogModel {
  id: string;
  contextWindowTokens?: number;
  multimodal?: boolean;
}
export type ModelCatalogResult =
  | { ok: true; models: CatalogModel[]; truncated?: boolean }
  | { ok: false; reason: "address" | "key" | "unsupported" | "invalid" | "http" | "timeout" | "network" | "busy"; status?: number; detail?: string };

export function isLocalModelUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname;
    return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch { return false; }
}

export function isModelAddress(value: string): boolean {
  try {
    const endpoint = new URL(value.trim());
    return /^https?:$/.test(endpoint.protocol) && !endpoint.username && !endpoint.password
      && !endpoint.hash && !endpoint.search && !/[\s\\]/.test(value.trim()) && value.length <= 2048;
  } catch { return false; }
}

/** Sort likely matches first without removing private deployment names we don't recognise. */
export function orderCatalog(models: CatalogModel[], purpose: ModelCatalogPurpose): CatalogModel[] {
  const rank = (model: CatalogModel) => {
    if (purpose === "image") return /image|dall[-_]e|flux|imagen|seedream|diffusion|wanx/i.test(model.id) ? 0 : 1;
    if (purpose === "speech") return /speech|tts|voice|audio/i.test(model.id) ? 0 : 1;
    if (purpose === "transcription") return /whisper|transcrib|asr|audio/i.test(model.id) ? 0 : 1;
    if (purpose === "vision" && (model.multimodal || /vision|(?:^|[-_])vl\b|gpt-4o|gemini/i.test(model.id))) return 0;
    return /image|dall[-_]e|embedding|rerank|whisper|tts|audio|transcrib|moderation/i.test(model.id) ? 2 : 1;
  };
  return [...models].sort((a,b) => rank(a) - rank(b));
}
