/** Per-profile request compatibility, independent from model capabilities. */
export interface ResponsesClientConfig {
  mode: "auto" | "standard" | "codex";
  version?: string;
}

/** Offline baseline. A blank profile version always follows the stable channel. */
export const DEFAULT_RESPONSES_CLIENT_VERSION = "0.179.0";
export const DEFAULT_CODEX_DESKTOP_VERSION = "26.1215.61830";

export interface ResponsesVersionInfo {
  version: string;
  source: "registry" | "cache" | "bundled";
  checkedAt?: number;
}

export interface ResponsesClientVersions extends ResponsesVersionInfo {
  desktop: ResponsesVersionInfo;
}

export function normalizeResponsesClient(value: unknown): ResponsesClientConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const input = value as Record<string, unknown>;
  if (input.mode !== "auto" && input.mode !== "standard" && input.mode !== "codex") return undefined;
  const version = typeof input.version === "string" ? input.version.trim() : "";
  return { mode: input.mode, ...(/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(version) && version.length <= 64 ? { version } : {}) };
}

export function usesCodexResponsesClient(baseUrl: string, config?: ResponsesClientConfig): boolean {
  if (config?.mode === "standard") return false;
  if (config?.mode === "codex") return true;
  try { return new URL(baseUrl).hostname.toLowerCase() === "goupiti.chendahuang.top"; }
  catch { return false; }
}
