import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import os from "node:os";
import { responsesVersion } from "./responses-version";
import { normalizeResponsesClient, usesCodexResponsesClient } from "../../../shared/responses-client";
import type { VendorConfig } from "./types";

// Keep the host identity stable across retries, helper calls and concurrent turns.
const windowId = randomUUID();
const originator = "Codex Desktop";
let platform: string | undefined;

function systemName(): string {
  const release = os.release().match(/^\d+(?:\.\d+)*/)?.[0] ?? "unknown";
  switch (os.platform()) {
    case "win32": return "Windows " + release;
    case "darwin": return "Mac OS " + (process.getSystemVersion?.() ?? release);
    case "linux":
      try {
        // Report the distribution and release, never the host name or custom kernel suffix.
        const info = readFileSync("/etc/os-release", "utf8");
        const id = /^ID=["']?([a-z0-9_-]+)["']?$/m.exec(info)?.[1];
        const version = /^VERSION_ID=["']?(\d+(?:\.\d+)*)["']?$/m.exec(info)?.[1];
        const name = { ubuntu: "Ubuntu", centos: "CentOS", debian: "Debian", fedora: "Fedora",
          rhel: "Red Hat Linux", alpine: "Alpine Linux", rocky: "Rocky Linux" }[id ?? ""];
        if (typeof name === "string" && version) return name + " " + version;
      } catch { /* Minimal containers may omit os-release. */ }
      return "Linux " + release;
    default: return os.type() + " " + release;
  }
}

export function buildResponsesClientHeaders(config: Pick<VendorConfig, "baseUrl" | "responsesClient">): Record<string, string> {
  const client = normalizeResponsesClient(config.responsesClient);
  if (!usesCodexResponsesClient(config.baseUrl, client)) return {};
  const current = responsesVersion.peek();
  const version = client?.version ?? current.version;
  // os.machine() reports the native machine name (e.g. x86_64), unlike Node's process ABI (x64).
  platform ??= (systemName() + "; " + os.machine()).replace(/[^a-zA-Z0-9._ ;-]/g, "_");
  return {
    "User-Agent": `${originator}/${version} (${platform}) unknown (${originator}; ${current.desktop.version})`,
    Originator: originator,
    version,
    "x-codex-window-id": windowId,
  };
}

/** Resolve just before dispatch. A caller can cancel without cancelling the shared lookup. */
export async function resolveResponsesClientHeaders(
  config: Pick<VendorConfig, "baseUrl" | "responsesClient">, signal: AbortSignal,
): Promise<Record<string, string>> {
  signal.throwIfAborted();
  const client = normalizeResponsesClient(config.responsesClient);
  if (!usesCodexResponsesClient(config.baseUrl, client)) return {};
  if (!client?.version) {
    let cancel: () => void;
    const aborted = new Promise<void>((resolve) => { cancel = resolve; });
    signal.addEventListener("abort", cancel!, { once: true });
    try { await Promise.race([responsesVersion.get(), aborted]); }
    finally { signal.removeEventListener("abort", cancel!); }
    signal.throwIfAborted();
  }
  return buildResponsesClientHeaders(config);
}
