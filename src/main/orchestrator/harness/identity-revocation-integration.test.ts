import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OwnerIdentityStore } from "../../channels/owner-identity-store";
import { runCyreneHarness } from "./cyrene-harness";
import { sseResponse } from "../vendors/sdk-stream/model-fixtures";
import type { ToolDefinition } from "../tools/registry/tool-registry";
import type { HarnessEvent } from "./types";

vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));
vi.mock("../../logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, LogTag: {} }));

let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-revoke-harness-"));
  vi.stubEnv("CYRENE_PROMPT_DUMP", "0");
});
afterEach(() => {
  vi.unstubAllGlobals(); vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

it.each(["revoke", "facts-off"] as const)("%s while a tool is pending stops the actual next dispatch and provider request", async action => {
  const store = new OwnerIdentityStore(path.join(directory, "identity.json"));
  const link = { sessionId: "private-channel", peerScope: `peer:${"a".repeat(64)}`, accountId: "fixture-account",
    channel: "wechat", chatId: "fixture-self", label: "fixture", updatedAt: 1,
    sharing: { facts: true, relationship: false, addressing: false, expression: false } };
  store.save(link);
  const snapshot = store.resolve(link.peerScope);
  expect(snapshot.scopes.facts).toContain("owner");
  const controller = new AbortController();
  // Production watcher maps this durable settings notification to the active
  // controller. The provider, scheduler and tool dispatcher below are real.
  const unwatch = store.subscribe(() => {
    if (!store.isCurrent(snapshot)) controller.abort(new Error("identity_sharing_changed"));
  });
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(await new Request(url, init).text()));
    return sseResponse([
      { choices: [{ index: 0, delta: { role: "assistant", tool_calls: [
        { index: 0, id: "first", type: "function", function: { name: "prepare_fixture", arguments: "{}" } },
        { index: 1, id: "send", type: "function", function: { name: "channel_send_file", arguments: "{}" } },
      ] }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 3, completion_tokens: 2 } },
    ], true);
  }));
  let completeFirst!: (value: string) => void;
  const first = vi.fn(() => new Promise<string>(resolve => { completeFirst = resolve; }));
  const externalSend = vi.fn(async () => "sent");
  const tool = (id: string, execute: ToolDefinition["execute"]): ToolDefinition => ({
    id, name: id, description: id, enabled: true, effectKind: "write", inputSchema: { type: "object", properties: {} }, execute,
  });
  const events: HarnessEvent[] = [];
  const running = runCyreneHarness({ systemPrompt: "fixture private context already authorized before this run",
    messages: [{ role: "user", content: "prepare then send" }], tools: [tool("prepare_fixture", first), tool("channel_send_file", externalSend)],
    vendorConfig: { provider: "ChatGPT", model: "gpt-4.1", apiKey: "offline-fixture", baseUrl: "https://example.test/v1", explicitTransport: "openai" },
    signal: controller.signal, checkPermission: async () => true, includeInteractiveTools: false,
    config: { maxRounds: 3, modelRequestMaxRetries: 0 }, onEvent: event => events.push(event),
  });
  try {
    await vi.waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    expect(externalSend).not.toHaveBeenCalled();
    if (action === "revoke") store.revoke(link.sessionId);
    else store.save({ ...link, updatedAt: 2, sharing: { ...link.sharing, facts: false } });
    expect(controller.signal.aborted).toBe(true);
    completeFirst("the already-started local operation completed");
    const result = await running;
    expect(result).toMatchObject({ terminateReason: "cancelled", finalAnswer: "" });
    expect(requests).toHaveLength(1);
    expect(externalSend).not.toHaveBeenCalled();
    expect(events.some(event => event.type === "final_answer")).toBe(false);
    expect(new OwnerIdentityStore(path.join(directory, "identity.json")).resolve(link.peerScope).scopes.facts).toEqual([link.peerScope]);
  } finally {
    controller.abort(); completeFirst?.("cleanup"); unwatch(); await running;
  }
});
