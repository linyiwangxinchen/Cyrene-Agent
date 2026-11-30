import type { Transport, VendorConfig } from "./types";
import { DEFAULT_CONTEXT_WINDOW_TOKENS } from "../model-config/model-settings.defaults";

/** 最大可能的默认总输出，与服务在所有思考模式下都接受的显式上限可以不同。 */
export interface ModelOutputBounds {
  defaultUpper?: number;
  fieldMaximum?: number;
  automaticLimit?: number;
  contextMaximum?: number;
  inputMaximum?: number;
  defaultVisible?: number;
}

/** 一次请求的输入、输出、保留尾部和分片共同使用这个窗口。 */
export function resolveModelContextWindow(config: VendorConfig, transport: Transport,
  configuredWindow = config.contextWindowTokens ?? DEFAULT_CONTEXT_WINDOW_TOKENS): number {
  return Math.min(configuredWindow, modelOutputBounds(config, transport)?.contextMaximum ?? Infinity);
}

/** 官方服务自身已限制整个输入加输出时，无需靠正文参数约束隐式推理。 */
export function needsExplicitTotalLimit(bounds: ModelOutputBounds | undefined, configuredWindow: number, available: number,
  requested?: number, implicitUpper = bounds?.defaultUpper): boolean {
  if (bounds?.contextMaximum !== undefined && configuredWindow >= bounds.contextMaximum) return false;
  return available < (implicitUpper ?? Infinity) || (requested !== undefined && available < requested);
}

export function isDashScopeEndpoint(url: string): boolean {
  return /^(?:dashscope(?:-intl|-us)?|(?:[a-z0-9-]+\.)+maas)\.aliyuncs\.com$/.test(new URL(url).hostname);
}

export function isArkSeed2(url: string, model: string): boolean {
  return new URL(url).hostname === "ark.cn-beijing.volces.com"
    && /^(?:doubao-seed-2-1-pro-260628|doubao-seed-2-0-(?:pro-260215|(?:mini|lite)-260428))$/i.test(model);
}

// 仅精确匹配核实过的官方端点及型号；中转可能为同名模型另设输出上限。
export function modelOutputBounds(config: VendorConfig, transport: Transport): ModelOutputBounds | undefined {
  if (!URL.canParse(config.baseUrl)) return undefined;
  const host = new URL(config.baseUrl).hostname;
  const model = config.model.toLowerCase();
  const fixed = (n: number): ModelOutputBounds => ({ defaultUpper: n, fieldMaximum: n });
  // https://developers.openai.com/api/docs/models/
  if (host === "api.openai.com") {
    if (/^gpt-4o(?:-mini)?$/.test(model)) return fixed(16_384);
    if (model === "gpt-4o-2024-05-13") return fixed(4096);
    if (model === "gpt-4.1") return fixed(32_768);
    if (model === "o3") return fixed(100_000);
    if (/^gpt-(?:5|5\.6(?:-(?:sol|terra|luna))?|6-(?:astra|sol|luna)|6\.1-(?:sol|terra)|6\.2-(?:astra|sol))$/.test(model)) return fixed(128_000);
  }
  // https://api-docs.deepseek.com/api/create-chat-completion/ (Chat 默认随思考档位变动)
  if (host === "api.deepseek.com" && /^(?:deepseek-flash|deepseek-v4-(?:pro|flash|flash-vision-exp))$/.test(model)) {
    if (transport !== "openai") return fixed(393_216);
    const automaticLimit = config.reasoning?.mode === "off" ? 8192 : config.reasoning?.effort === "max" ? 131_072 : 65_536;
    return { defaultUpper: 131_072, fieldMaximum: 393_216, automaticLimit };
  }
  if (isDashScopeEndpoint(config.baseUrl)) {
    // https://www.alibabacloud.com/help/en/model-studio/qwen-max
    if (model === "qwen-max") return { ...fixed(8192), contextMaximum: 32_768, inputMaximum: 30_720 };
    // https://www.alibabacloud.com/help/en/model-studio/qwen4-max
    if (model === "qwen4-max") return { defaultUpper: 262_144, fieldMaximum: 131_072, contextMaximum: 1_000_000 };
    // https://www.alibabacloud.com/help/en/model-studio/qwen3-7-plus
    if (model === "qwen3.7-plus") return { defaultUpper: 131_072 + 262_144, fieldMaximum: 131_072, contextMaximum: 1_000_000 };
  }
  // https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
  if (host === "generativelanguage.googleapis.com" && model === "gemini-3.8-flash") return fixed(65_536);
  // https://mimo.mi.com/docs/en-US/quick-start/model
  if (host === "api.xiaomimimo.com" && model === "mimo-v2.6-pro") return fixed(131_072);
  // https://docs.z.ai/guides/llm/glm-5.2
  if (["open.bigmodel.cn", "api.z.ai"].includes(host) && model === "glm-5.2") return fixed(131_072);
  // https://docs.volcengine.com/docs/ark/model-list
  if (isArkSeed2(config.baseUrl, model)) return fixed(model === "doubao-seed-2-1-pro-260628" ? 262_144 : 131_072);
  // https://platform.kimi.com/docs/api/chat
  if (["api.moonshot.cn", "api.moonshot.ai"].includes(host) && transport === "openai") {
    if (/^kimi-k3(?:\.1-pro(?:-highspeed)?)?$/.test(model)) return { defaultUpper: 131_072, fieldMaximum: 1_048_576 };
    // K2.7 的 256 Ki-token 窗口是隐式输出的上界，官方评测使用每步 32 Ki-token。
    // https://huggingface.co/moonshotai/Kimi-K2.7-Code
    if (/^kimi-k2\.7-code(?:-highspeed)?$/.test(model)) return { contextMaximum: 262_144, automaticLimit: 32_768 };
  }
  // https://docs.x.ai/developers/grok-4-7 (模型上下文本身也约束未计入正文字段的推理)
  if (["api.x.ai", "us.api.x.ai"].includes(host) && model === "grok-4.7") {
    return { contextMaximum: 500_000, defaultVisible: 128_000, automaticLimit: 128_000 };
  }
  return undefined;
}
