import { DEFAULT_RESPONSES_CLIENT_VERSION, type ResponsesVersionInfo } from "../../../shared/responses-client";

const REGISTRY = "https://registry.npmjs.org/@openai%2fcodex/latest";
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const REFRESH_LIMIT_MS = 10_000;

async function readRelease(): Promise<unknown> {
  // This is a public metadata lookup. Never inherit the model URL, credentials or request body.
  const response = await fetch(REGISTRY, {
    signal: AbortSignal.timeout(3_000), redirect: "error", credentials: "omit",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Codex release metadata unavailable");
  }
  return response.json();
}

function stableVersion(input: unknown, floor: string): string | undefined {
  const record = input as { name?: unknown; version?: unknown } | null;
  if (record?.name !== "@openai/codex" || typeof record.version !== "string") return;
  const version = record.version;
  if (!/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version)) return;
  const previous = floor.split(".").map(Number);
  for (const [i, value] of version.split(".").map(Number).entries()) {
    if (value !== previous[i]) return value > previous[i] ? version : undefined;
  }
  return version;
}

/** One request per process on first use / expiry, even during concurrent tool calls. */
export class ResponsesVersionResolver {
  private current: ResponsesVersionInfo = { version: DEFAULT_RESPONSES_CLIENT_VERSION, source: "bundled" };
  private attemptedAt = -Infinity;
  private pending?: Promise<ResponsesVersionInfo>;

  constructor(private readonly read: () => Promise<unknown> = readRelease, private readonly now = Date.now) {}

  peek(): ResponsesVersionInfo { return this.current; }

  async get(force = false): Promise<ResponsesVersionInfo> {
    if (this.pending) return this.pending;
    const age = this.now() - this.attemptedAt;
    const ttl = force ? REFRESH_LIMIT_MS : this.current.source === "registry" ? CACHE_MS : RETRY_MS;
    if (age >= 0 && age < ttl) return this.current;
    this.pending = this.update().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async update(): Promise<ResponsesVersionInfo> {
    try {
      const version = stableVersion(await this.read(), this.current.version);
      if (version) {
        this.current = { version, source: "registry", checkedAt: this.now() };
        return this.current;
      }
    } catch { /* Keep the last verified release when offline or behind a proxy. */ }
    finally { this.attemptedAt = this.now(); }
    if (this.current.source === "registry") this.current = { ...this.current, source: "cache" };
    return this.current;
  }
}

export const responsesVersion = new ResponsesVersionResolver();
