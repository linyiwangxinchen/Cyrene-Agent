export const SETTINGS_SEARCH_HISTORY_KEY = "cyrene.settings-search-history.v1";
export const SETTINGS_SEARCH_HISTORY_LIMIT = 30;

/** History is kept in localStorage. Never add pasted addresses, credentials,
 * config snippets or long opaque strings, even when there is no result. */
export function canRememberSettingQuery(value: string): boolean {
  return value.length <= 200 &&
    !/(?:https?:\/\/|[\\/]{2}|sk-[\w-]{6,}|gh[pousr]_[\w-]+|github_pat_|bearer\s+\S|[\w.+-]+@[\w.-]+\.\w+|\b(?:api[ _-]?key|password|token|secret|authorization)\s*["']?\s*[:=]|[A-Za-z0-9+/=_-]{28,}|密钥[：:＝=]|[\r\n])/iu.test(value);
}

export function normalizeSearchHistory(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const entries = value.filter((item): item is string => typeof item === "string" && canRememberSettingQuery(item))
    .map((item) => item.trim().slice(0, 200)).filter(Boolean);
  return [...new Set(entries)].slice(0, SETTINGS_SEARCH_HISTORY_LIMIT);
}

export function readSearchHistory(): string[] {
  try {
    return normalizeSearchHistory(JSON.parse(localStorage.getItem(SETTINGS_SEARCH_HISTORY_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

export function writeSearchHistory(history: string[]): void {
  try {
    localStorage.setItem(SETTINGS_SEARCH_HISTORY_KEY, JSON.stringify(normalizeSearchHistory(history)));
  } catch {
    // 存储被禁用或空间不足时仅放弃历史写入，不阻断搜索和跳转。
  }
}

export function rememberSearch(history: string[], query: string): string[] {
  return normalizeSearchHistory([query, ...history]);
}
