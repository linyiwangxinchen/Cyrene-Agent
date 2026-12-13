import { loadModelSettings, resolveModelSettingsProfile } from "../settings/model-settings";
import { getTimeoutSettings } from "../timeout-manager";
import { resolveModelRequestTimeoutMs } from "../orchestrator/config/model-timeout";
import { textVendorConfig } from "../orchestrator/vendors/text-config";
import type { VendorConfig } from "../orchestrator/vendors/types";

export type MemoryModelConfigSource = "inherited-main";
export interface MemoryModelConfig extends Omit<VendorConfig, "imageGeneration"> {
  source: MemoryModelConfigSource;
  timeoutMs?: number;
}

/** Always resolve the live default profile. Legacy memory* fields must never redirect private history. */
export function loadMemoryModelConfig(): MemoryModelConfig {
  const settings = resolveModelSettingsProfile(loadModelSettings());
  return { source: "inherited-main", ...textVendorConfig(settings),
    timeoutMs: resolveModelRequestTimeoutMs(getTimeoutSettings()) };
}

// ── 文本处理 ──

/**
 * 去除推理模型的 <think> 块。
 * 仅用于旧链路兼容；新 Structured Output 链路由统一 Pipeline 处理。
 */
export function stripThinkBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}
