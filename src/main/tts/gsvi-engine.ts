import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import {
  DEFAULT_GSVI_SETTINGS, GSVI_LANGUAGES, GSVI_MAX_TIMEOUT_MS, GSVI_SPLIT_METHODS,
  type GsviCatalog, type GsviSynthesizeRequest,
} from "../../shared/tts-types";
import { resolveTimeoutPolicy } from "../runtime-policy/timeout-policy";

const ADDRESS_HINT = "请启动 gsvi.bat 并检查 GSVI 服务地址（默认 http://127.0.0.1:8000）";
const VOICE_HINT = "请读取角色列表，检查版本、角色、参考语言和情感是否匹配";
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// GSVI 直接用这些值查找模型目录和参考音频，过滤目录分隔符和目录跳转。
function isName(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= 255
    && !/[\\/:*?"<>|\x00-\x1f]/.test(value)
    && ![".", "..", "prototype"].includes(value.trim()) && !Object.hasOwn(Object.prototype, value);
}

function serviceRoot(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("GSVI 服务地址无效，" + ADDRESS_HINT);
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("GSVI 需要不含账号、密码或查询参数的 HTTP(S) 服务地址");
  }
  return url.href.replace(/\/+$/, "");
}

async function readBody(response: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > limit) throw new Error("GSVI 响应过大，请缩短合成文本或检查服务地址");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function parseJson(bytes: Buffer): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (isObject(value)) return value;
  } catch { /* GSVI 对不存在的路由也可能返回 HTTP 200 的网页。 */ }
  throw new Error("未收到有效的 GSVI 响应，" + ADDRESS_HINT);
}

async function request(url: string, signal: AbortSignal, body?: object): Promise<Buffer> {
  try {
    // 整段推理完成后才收到响应头。使用原生 HTTP 让设置的超时覆盖整次请求，且不跟随重定向。
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const data = body ? Buffer.from(JSON.stringify(body)) : undefined;
      const req = send(url, {
        signal, method: data ? "POST" : "GET",
        headers: data ? { "Content-Type": "application/json", "Content-Length": data.length } : {},
      }, resolve);
      req.once("error", reject);
      req.end(data);
    });
    if (response.statusCode !== 200) {
      response.destroy();
      throw new Error("GSVI HTTP " + response.statusCode + "，" + ADDRESS_HINT);
    }
    return await readBody(response, body ? 64 * 1024 * 1024 : 2 * 1024 * 1024);
  } catch (error) {
    if (signal.aborted) {
      if (signal.reason?.name === "TimeoutError") throw new Error("GSVI 请求超时，请检查服务状态或调长合成超时");
      throw signal.reason;
    }
    if (error instanceof Error && "code" in error) throw new Error("无法连接 GSVI 或连接已中断，" + ADDRESS_HINT);
    throw error;
  }
}

function deadline(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function listGsviModels(opts: {
  baseUrl: string; version?: string; signal?: AbortSignal;
}): Promise<GsviCatalog> {
  const root = serviceRoot(opts.baseUrl);
  const signal = deadline(10_000, opts.signal);
  const { support_versions } = parseJson(await request(root + "/version", signal));
  const versions = Array.isArray(support_versions) ? [...new Set(support_versions.filter(isName))] : [];
  if (!versions.length) throw new Error("GSVI 未返回可用版本，" + ADDRESS_HINT);
  const version = versions.find(v => v === opts.version)
    ?? versions.find(v => v === DEFAULT_GSVI_SETTINGS.ttsGsviVersion) ?? versions[0];
  const data = parseJson(await request(root + "/models/" + encodeURIComponent(version), signal));
  if (!isObject(data.models)) throw new Error("GSVI 模型列表格式不正确，" + ADDRESS_HINT);

  // 整合包会同时列出 .keep、压缩包和缺少参考音频的目录。
  const models: GsviCatalog["models"] = {};
  for (const [name, langs] of Object.entries(data.models)) {
    if (!isName(name) || !isObject(langs)) continue;
    for (const [lang, emotions] of Object.entries(langs)) {
      if (!GSVI_LANGUAGES.some(v => v === lang) || !Array.isArray(emotions)) continue;
      const choices = [...new Set(emotions.filter(isName))];
      if (choices.length) (models[name] ??= {})[lang] = choices;
    }
  }
  return { versions, version, models };
}

// 此包用 soundfile 输出 PCM16 WAV，接口没有音量参数。只对 data 块调节增益，保留所有元数据。
function applyWavVolume(audio: Buffer, volume = 1): void {
  const gain = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
  let pcm16 = false;
  const end = audio.readUInt32LE(4) + 8;
  for (let offset = 12; offset + 8 <= end;) {
    const type = audio.toString("ascii", offset, offset + 4);
    const length = audio.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > end) break;
    if (type === "fmt " && length >= 16) {
      pcm16 = audio.readUInt16LE(start) === 1 && audio.readUInt16LE(start + 14) === 16;
    }
    if (type === "data" && pcm16 && length > 0 && length % 2 === 0) {
      if (gain === 1) return;
      for (let i = start; i < start + length; i += 2) {
        audio.writeInt16LE(Math.round(audio.readInt16LE(i) * gain), i);
      }
      return;
    }
    offset = start + length + (length % 2);
  }
  throw new Error("GSVI 返回的 WAV 缺少有效的 PCM16 音频");
}

/** 使用 gsvi.py 的直接音频接口，避免 /infer_single 生成文件和二次下载。 */
export async function synthesize(opts: GsviSynthesizeRequest & { signal?: AbortSignal }): Promise<{
  audio: Buffer; format: "wav";
}> {
  const root = serviceRoot(opts.baseUrl);
  if (typeof opts.text !== "string" || !opts.text.trim() || opts.text.length > 50_000) {
    throw new Error("GSVI 合成文本不能为空或超过 50000 字符");
  }
  if (![opts.version, opts.modelName, opts.emotion].every(isName)
      || !GSVI_LANGUAGES.some(v => v === opts.promptLang)
      || !GSVI_LANGUAGES.some(v => v === opts.textLang)
      || !GSVI_SPLIT_METHODS.some(v => v === opts.splitMethod)) {
    throw new Error("GSVI 参数无效，" + VOICE_HINT + "，并检查合成语言和切句方式");
  }
  const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs)
    ? Math.max(1, Math.min(GSVI_MAX_TIMEOUT_MS, Math.round(opts.timeoutMs)))
    : resolveTimeoutPolicy({ stage: "tts-gsvi" }).totalMs;
  const audio = await request(root + "/v1/audio/speech", deadline(timeoutMs, opts.signal), {
    model: "GSVI-" + opts.version,
    voice: opts.modelName,
    input: opts.text,
    response_format: "wav",
    speed: typeof opts.speed === "number" && Number.isFinite(opts.speed) ? Math.min(2, Math.max(0.5, opts.speed)) : 1,
    other_params: {
      prompt_lang: opts.promptLang, emotion: opts.emotion,
      text_lang: opts.textLang, text_split_method: opts.splitMethod,
    },
  });
  // Python 推理失败时仍会返回 HTTP 200，错误 JSON 不能进入回听缓存。
  if (audio.length <= 44 || audio.toString("ascii", 0, 4) !== "RIFF"
      || audio.toString("ascii", 8, 12) !== "WAVE" || audio.readUInt32LE(4) + 8 > audio.length) {
    if (audio.toString("utf8", 0, 32).trimStart().startsWith("{")) {
      const { error, msg } = parseJson(audio);
      const message = isObject(error) ? error.message : msg;
      if (typeof message === "string" && message.trim()) {
        throw new Error("GSVI 合成失败（" + message.slice(0, 180) + "），" + VOICE_HINT);
      }
    }
    throw new Error("GSVI 未返回完整的 WAV 音频，" + ADDRESS_HINT);
  }
  applyWavVolume(audio, opts.volume);
  return { audio, format: "wav" };
}
