const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;
export const MAX_RETRY_AFTER_MS = 5 * 60_000;

export function nextModelRetryDelayMs(
  retryNumber: number,
  retryAfterMs?: number,
  random: () => number = Math.random,
): number | undefined {
  if (retryAfterMs !== undefined) {
    if (!Number.isFinite(retryAfterMs) || retryAfterMs < 0) return undefined;
    return Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  }
  const exponent = Math.max(0, Math.trunc(retryNumber) - 1);
  const baseDelay = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * (2 ** exponent));
  const jitter = 0.5 + Math.max(0, Math.min(1, random())) * 0.5;
  return Math.round(baseDelay * jitter);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : undefined;
}

function readHeader(source: unknown, name: string): string | undefined {
  if (typeof source !== "object" || source === null) return undefined;
  const candidate = source as { get?: (name: string) => unknown };
  if (typeof candidate.get === "function") {
    try {
      const value = candidate.get(name);
      if (typeof value === "string" && value.trim()) return value.trim();
    } catch { /* 非标准 SDK headers 可能不接受未知字段 */ }
  }
  const record = asRecord(source);
  if (!record) return undefined;
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === name && (typeof value === "string" || typeof value === "number")) {
      return String(value).trim();
    }
  }
  return undefined;
}

function parseRetryAfter(value: string, nowMs: number): number | undefined {
  if (!value) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.round(Number(value) * 1_000);
  if (!/[a-z]/i.test(value)) return undefined;
  const dateMs = Date.parse(value);
  return Number.isFinite(dateMs) ? Math.max(0, dateMs - nowMs) : undefined;
}

export function readRetryAfterMs(headersOrError: unknown, nowMs = Date.now()): number | undefined {
  const queue: unknown[] = [headersOrError];
  const visited = new Set<object>();
  for (let depth = 0; queue.length && depth < 8; depth += 1) {
    const current = queue.shift();
    const record = asRecord(current);
    if (!record) continue;
    if (visited.has(record)) continue;
    visited.add(record);

    const directMs = record.retryAfterMs;
    if (typeof directMs === "number" && Number.isFinite(directMs) && directMs >= 0) return directMs;
    for (const headers of [record.headers, record.responseHeaders, record]) {
      const ms = readHeader(headers, "retry-after-ms") ?? readHeader(headers, "x-ms-retry-after-ms");
      if (ms && /^\d+(?:\.\d+)?$/.test(ms) && Number.isFinite(Number(ms))) return Math.ceil(Number(ms));
      const value = readHeader(headers, "retry-after");
      if (value) {
        const parsed = parseRetryAfter(value, nowMs);
        if (parsed !== undefined) return parsed;
      }
    }
    if (record.headers) queue.push(record.headers);
    if (record.response) queue.push(record.response);
    if (record.cause) queue.push(record.cause);
  }
  return undefined;
}
