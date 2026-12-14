// TTS 引擎共享类型（main / renderer 共用）。

export type TtsEngine = "off" | "minimax" | "gptsovits" | "gsvi" | "custom-cloud" | "mimo" | "mossland";

export const DEFAULT_MOSSLAND_TTS_MODEL = "moss-tts-1.5-flash";
export type MosslandSyncFormat = "mp3" | "wav";

/** AI Hobbyist 的 gsvi.bat 通过服务端角色目录选择参考音频。 */
export interface GsviSettings {
  ttsGsviBaseUrl: string;
  ttsGsviVersion: string;
  ttsGsviModelName: string;
  ttsGsviPromptLang: string;
  ttsGsviEmotion: string;
  ttsGsviTextLang: string;
  ttsGsviSplitMethod: string;
  ttsGsviTimeoutMs: number;
}

export const GSVI_MAX_TIMEOUT_MS = 3_600_000;

export const DEFAULT_GSVI_SETTINGS: GsviSettings = {
  ttsGsviBaseUrl: "http://127.0.0.1:8000",
  ttsGsviVersion: "v2ProPlus",
  ttsGsviModelName: "昔涟",
  ttsGsviPromptLang: "中文",
  ttsGsviEmotion: "开心",
  ttsGsviTextLang: "中英混合",
  ttsGsviSplitMethod: "凑四句一切",
  ttsGsviTimeoutMs: 180_000,
};

export const GSVI_LANGUAGES = [
  "中文", "英语", "日语", "粤语", "韩语", "中英混合", "日英混合", "粤英混合", "韩英混合", "多语种混合", "多语种混合(粤语)",
] as const;
export const GSVI_SPLIT_METHODS = [
  "不切", "凑四句一切", "凑50字一切", "按中文句号。切", "按英文句号.切", "按标点符号切",
] as const;

export function normalizeGsviSettings(input?: Partial<GsviSettings> | null): GsviSettings {
  const value = (key: Exclude<keyof GsviSettings, "ttsGsviTimeoutMs">) => {
    const raw = input?.[key];
    return (typeof raw === "string" && raw.trim()) || DEFAULT_GSVI_SETTINGS[key];
  };
  const timeout = input?.ttsGsviTimeoutMs;
  return {
    ttsGsviBaseUrl: value("ttsGsviBaseUrl").replace(/\/+$/, ""),
    ttsGsviVersion: value("ttsGsviVersion"),
    ttsGsviModelName: value("ttsGsviModelName"),
    ttsGsviPromptLang: value("ttsGsviPromptLang"),
    ttsGsviEmotion: value("ttsGsviEmotion"),
    ttsGsviTextLang: value("ttsGsviTextLang"),
    ttsGsviSplitMethod: value("ttsGsviSplitMethod"),
    ttsGsviTimeoutMs: typeof timeout === "number" && Number.isFinite(timeout)
      ? Math.max(10_000, Math.min(GSVI_MAX_TIMEOUT_MS, Math.round(timeout)))
      : DEFAULT_GSVI_SETTINGS.ttsGsviTimeoutMs,
  };
}

export interface GsviSynthesizeRequest {
  baseUrl: string;
  version: string;
  modelName: string;
  promptLang: string;
  emotion: string;
  textLang: string;
  splitMethod: string;
  text: string;
  speed?: number;
  volume?: number;
  timeoutMs?: number;
}

export function gsviRequest(
  settings: Partial<GsviSettings> & { ttsSpeed?: number; ttsVolume?: number },
  text: string,
): GsviSynthesizeRequest {
  const s = normalizeGsviSettings(settings);
  return {
    baseUrl: s.ttsGsviBaseUrl,
    version: s.ttsGsviVersion,
    modelName: s.ttsGsviModelName,
    promptLang: s.ttsGsviPromptLang,
    emotion: s.ttsGsviEmotion,
    textLang: s.ttsGsviTextLang,
    splitMethod: s.ttsGsviSplitMethod,
    timeoutMs: s.ttsGsviTimeoutMs,
    text, speed: settings.ttsSpeed ?? 1, volume: settings.ttsVolume ?? 1,
  };
}

export interface GsviCatalog {
  versions: string[];
  version: string;
  /** 角色 → 参考语言 → 可用情感 */
  models: Record<string, Record<string, string[]>>;
}

/** GPT-SoVITS 合成请求（渲染端 → 主进程 IPC payload）。 */
export interface GptsovitsSynthesizeRequest {
  baseUrl: string;             // 形如 "http://localhost:9880"，不含路径
  refAudioPath: string;        // 参考音频绝对路径
  promptText: string;          // 参考音频对应的文本
  text: string;                // 待合成文本
  speed?: number;              // 0.5~2，默认 1
  format?: "wav" | "mp3";      // 默认 wav
}

/** 自定义云端 TTS 合成请求（渲染端 → 主进程 IPC payload）。 */
export interface CustomCloudSynthesizeRequest {
  endpointUrl: string;          // 用户自建云端 TTS endpoint
  apiKey?: string;              // 可选；为空时不发送 Authorization
  voiceId?: string;             // 可选音色 ID，透传给用户云端网关
  text: string;                 // 待合成文本
  speed?: number;               // 0.5~2，默认 1
  volume?: number;              // 0~1，默认 1
  format?: "wav" | "mp3";       // 默认 mp3
  timeoutMs?: number;           // 默认 30000
}

/** 小米 MiMo TTS 合成请求（渲染端 → 主进程 IPC payload）。 */
export interface MimoSynthesizeRequest {
  apiKey: string;               // 小米 MiMo API Key，走 api-key header
  text: string;                 // 待合成文本
  voiceAudioPath?: string;      // 昔涟克隆参考音频路径，合成时转 data URL
  stylePrompt?: string;         // 可选风格提示，作为 user message
}

/** Mossland TTS 合成请求（渲染端 → 主进程 IPC payload）。
 *  Base URL 固定 https://api.mosi.cn/v1，引擎在 main 进程硬编码；
 *  用户只需提供 apiKey + 已克隆的 voiceId + 文本。 */
export interface MosslandSynthesizeRequest {
  apiKey: string;               // Bearer token
  voiceId: string;              // 必填：clone 得到的 voice_id
  text: string;                 // 待合成文本
  model?: string;               // 默认 moss-tts-1.5-flash；也允许官方快照模型 ID
  format?: MosslandSyncFormat;  // 当前客户端的同步播放链路使用 mp3 / wav
}

/** Mossland 音色克隆请求（multipart/form-data 上传到 POST /v1/audio/voices）。 */
export interface MosslandCloneRequest {
  apiKey: string;
  filePath: string;             // 本地音频绝对路径，main 进程读取后 multipart
  name?: string;                // 可选，给音色起名
  description?: string;         // 可选，描述音色
}

/** Mossland 克隆返回。 */
export interface MosslandCloneResult {
  voiceId: string;              // 服务端返回的 id
  name?: string;
  createdAt?: number;           // Unix 秒
}

/** Mossland 音色列表里的一条。 */
export interface MosslandVoiceInfo {
  id: string;                   // voice_id
  name: string;
  createdAt: number;            // Unix 秒
}

/** Mossland 拉取音色列表返回。 */
export interface MosslandListVoicesResult {
  voices: MosslandVoiceInfo[];
  hasMore: boolean;
  nextCursor?: string;
}

/** TTS 合成返回（主进程 → 渲染端 IPC 返回）。minimax 和 gptsovits 共用。 */
export interface TtsSynthesizeResult {
  base64: string;              // 音频字节 base64
  cacheKey: string;            // 缓存 key（用于回听）
  cached: boolean;             // 是否命中缓存
  format: "wav" | "mp3" | "pcm"; // 实际返回的音频格式；mossland 可能是 pcm
}
