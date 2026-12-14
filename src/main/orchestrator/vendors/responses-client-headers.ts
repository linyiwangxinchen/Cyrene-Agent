import { randomUUID } from "node:crypto";
import os from "node:os";
import { responsesVersion } from "./responses-version";
import { normalizeResponsesClient, usesCodexResponsesClient } from "../../../shared/responses-client";
import type { VendorConfig } from "./types";

// Keep the host identity stable across retries, helper calls and concurrent turns.
const windowId = randomUUID();

export function buildResponsesClientHeaders(config: Pick<VendorConfig, "baseUrl" | "responsesClient">): Record<string, string> {
  const client = normalizeResponsesClient(config.responsesClient);
  if (!usesCodexResponsesClient(config.baseUrl, client)) return {};
  const version = client?.version ?? responsesVersion.peek().version;
  const platform = `${os.type()} ${os.release()}; ${os.arch()}`.replace(/[^\x20-\x7e]/g, "_");
  return {
    "User-Agent": `Cyrene (Codex compatibility/${version}; ${platform})`,
    Originator: "cyrene",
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
