import type { VendorConfig } from "./types";

/** Allow-list the active chat profile's text settings. No image key, secondary profile, vision key or hidden overrides. */
export function textVendorConfig(settings: VendorConfig): VendorConfig {
  return {
    provider: settings.provider, baseUrl: settings.baseUrl, model: settings.model, apiKey: settings.apiKey,
    explicitTransport: settings.explicitTransport, responsesNative: settings.responsesNative, responsesClient: settings.responsesClient,
    reasoning: settings.reasoning, manualReasoning: settings.manualReasoning,
    contextWindowTokens: settings.contextWindowTokens, thinkingOverride: settings.thinkingOverride,
    disableMaxToken: settings.disableMaxToken,
  };
}
