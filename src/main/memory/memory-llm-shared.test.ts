import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ active: "primary" }));
vi.mock("../settings/model-settings", async importOriginal => ({
  ...await importOriginal<typeof import("../settings/model-settings")>(),
  loadModelSettings: () => ({
    defaultModelProfileId: state.active,
    model: "old-top-level", apiKey: "old-top-level",
    memoryProvider: "memory-only", memoryModel: "stale", memoryApiKey: "stale",
    memoryBaseUrl: "https://stale.invalid/v1", vision: { apiKey: "private-vision" },
    modelProfiles: ["primary", "changed"].map(id => ({
      id, provider: "ChatGPT（OpenAI）", baseUrl: `https://${id}.test/v1`, model: id, apiKey: `${id}-key`,
      reasoning: { mode: "on", effort: "high" }, explicitTransport: "responses",
      responsesClient: { mode: "standard" }, imageGeneration: { enabled: true, apiKey: "private-image" },
      modelOptions: { [id]: { contextWindowTokens: 100000 } },
    })),
  }),
}));
vi.mock("../timeout-manager", () => ({ getTimeoutSettings: () => ({ modelRequestTimeoutSec: 90 }) }));

import { loadMemoryModelConfig } from "./memory-llm-shared";

describe("memory model selection", () => {
  beforeEach(() => { state.active = "primary"; });

  it("follows the live chat default without exposing obsolete overrides, image credentials or other profiles", () => {
    for (const id of ["primary", "changed"]) {
      state.active = id;
      const config = loadMemoryModelConfig();
      expect(config).toMatchObject({
        model: id, apiKey: id + "-key", baseUrl: "https://" + id + ".test/v1", explicitTransport: "responses",
        responsesClient: { mode: "standard" }, reasoning: { mode: "on", effort: "high" },
        contextWindowTokens: 100000, timeoutMs: 90000, source: "inherited-main",
      });
      expect(JSON.stringify(config)).not.toMatch(/old-top-level|memory-only|stale|private-|modelProfiles|imageGeneration/);
    }
  });
});
