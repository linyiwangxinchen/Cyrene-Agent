import { randomUUID } from "node:crypto";
import os from "node:os";
import { DEFAULT_RESPONSES_CLIENT_VERSION, normalizeResponsesClient, usesCodexResponsesClient } from "../../../shared/responses-client";
import type { VendorConfig } from "./types";

// Keep the host identity stable across retries, helper calls and concurrent turns.
const windowId = randomUUID();

export function buildResponsesClientHeaders(config: Pick<VendorConfig, "baseUrl" | "responsesClient">): Record<string, string> {
  const client = normalizeResponsesClient(config.responsesClient);
  if (!usesCodexResponsesClient(config.baseUrl, client)) return {};
  const version = client?.version ?? DEFAULT_RESPONSES_CLIENT_VERSION;
  const platform = `${os.type()} ${os.release()}; ${os.arch()}`.replace(/[^\x20-\x7e]/g, "_");
  return {
    "User-Agent": `codex-tui/${version} (${platform}) Cyrene`,
    Originator: "codex-tui",
    version,
    "x-codex-window-id": windowId,
  };
}
