import {
  DEFAULT_CODEX_DESKTOP_VERSION, DEFAULT_RESPONSES_CLIENT_VERSION,
  type ResponsesClientVersions, type ResponsesVersionInfo,
} from "../../../shared/responses-client";

const REGISTRY = "https://registry.npmjs.org/@openai%2fcodex/latest";
const DESKTOP = "https://persistent.oaistatic.com/codex-app-prod/windows-store-update.json";
const CACHE_MS = 5 * 60_000;
const RETRY_MS = 60_000;
const REFRESH_LIMIT_MS = 10_000;

async function readRelease(url: typeof REGISTRY | typeof DESKTOP): Promise<unknown> {
  // This is a public metadata lookup. Never inherit the model URL, credentials or request body.
  const response = await fetch(url, {
    signal: AbortSignal.timeout(3_000), redirect: "error", credentials: "omit",
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Codex release metadata unavailable");
  }
  return response.json();
}

type Channel = "core" | "desktop";

function stableVersion(input: unknown, floor: string, channel: Channel): string | undefined {
  if (!input || typeof input !== "object") return;
  const record = input as Record<string, unknown>;
  if (channel === "core" ? record.name !== "@openai/codex"
    : record.schemaVersion !== 1 || record.packageIdentity !== "OpenAI.Codex" || record.storeProductId !== "9PLM9XGG6VKS") return;
  // Desktop's public releaseVersion differs from the four-part store buildVersion.
  const version = channel === "core" ? record.version : record.releaseVersion;
  if (typeof version !== "string") return;
  if (!/^(?:0|[1-9]\d{0,7})(?:\.(?:0|[1-9]\d{0,7})){2}$/.test(version)) return;
  const previous = floor.split(".").map(Number);
  for (const [i, value] of version.split(".").map(Number).entries()) {
    if (value !== previous[i]) return value > previous[i] ? version : undefined;
  }
  return version;
}

/** One request per process on first use / expiry, even during concurrent tool calls. */
export class ResponsesVersionResolver {
  private current: ResponsesVersionInfo;
  private attemptedAt = -Infinity;
  private pending?: Promise<ResponsesVersionInfo>;

  constructor(private readonly read?: () => Promise<unknown>, private readonly now = Date.now,
    private readonly channel: Channel = "core") {
    const version = channel === "core" ? DEFAULT_RESPONSES_CLIENT_VERSION : DEFAULT_CODEX_DESKTOP_VERSION;
    this.current = { version, source: "bundled" };
  }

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
      const metadata = await (this.read ? this.read() : readRelease(this.channel === "core" ? REGISTRY : DESKTOP));
      const version = stableVersion(metadata, this.current.version, this.channel);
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

// Refresh in parallel. Each channel retains its own last verified release, TTL and retry budget.
const core = new ResponsesVersionResolver();
const desktop = new ResponsesVersionResolver(undefined, Date.now, "desktop");
export const responsesVersion = {
  peek(): ResponsesClientVersions {
    return { ...core.peek(), desktop: desktop.peek() };
  },
  async get(force = false): Promise<ResponsesClientVersions> {
    const [runtime, app] = await Promise.all([core.get(force), desktop.get(force)]);
    return { ...runtime, desktop: app };
  },
};
