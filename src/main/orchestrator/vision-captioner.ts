// vision-captioner —— 唯一接触多模态协议的地方。
// 通用视觉服务：给图片+用户问题→调视觉模型→返回文本。
// 不关心图片来源（read_image 只是调用者之一），不碰文件系统。
// 永远走 OpenAI 兼容 image_url 格式，不分 transport。
//
// 判断全交给视觉模型：不本地判断"具体vs泛泛"，把用户原话+图片一起发，
// 用框架指令让视觉模型自己理解任务。

import { connectionHttpError, isProviderError, providerMessage, redactDiagnostic, withProviderMessage } from "./vendors/provider-message";
import { resolveTimeoutPolicy } from "../runtime-policy";
import { getAdapterForConfig } from "./vendors";
import type { ChatMessage } from "./vendors/types";
import { fitModelRequestToWindow } from "./harness/request-budget";
import { applyOutputTokenLimit } from "./vendors/output-token-limit";
import { TranscriptCompactionRequiredError } from "../../shared/transcript-compaction-error";

import type { VisionModelConfig as VisionConfig } from "../../shared/vision-model";
export type { VisionModelConfig as VisionConfig } from "../../shared/vision-model";

/** 图片来源二选一：本地数据（纯 base64）或公网 URL（厂商服务器自行拉取）。 */
export type VisionImage =
  | { base64: string; mime: string }  // 本地文件读出的数据，mime 如 "image/png"
  | { url: string };                  // 公网图片地址，http(s) 开头

const VISION_TIMEOUT_MS = resolveTimeoutPolicy({ stage: "vision-caption" }).totalMs;

/**
 * 构造框架指令。判断全交给视觉模型——它本身是语言模型，
 * 理解"几只猫"是要数数、"有没有错别字"是 OCR，比本地正则/分类都准。
 * 指令含简洁约束，防止长文本回灌撑爆主模型上下文（连续看多图时尤其关键）。
 */
function buildInstruction(userQuery: string): string {
  if (userQuery && userQuery.trim()) {
    return (
      "你是图片分析助手。用户给你一张图，用户的问题如下：\n" +
      '"' + userQuery + '"\n' +
      "请基于图片直接回答用户的问题。回答务必简洁，直接针对问题给出结论，不要过度展开无关细节。"
    );
  }
  return (
    "你是图片分析助手。用户给你一张图，但没有提出具体问题。\n" +
    "请客观描述这张图片：主要物体、场景、可见文字和重要细节，不要无依据猜测。描述控制在 200 字以内。"
  );
}

/**
 * 调视觉模型分析图片。
 * @param image 图片数据
 * @param userQuery 用户当前问题；空串表示无明确问题（走通用描述）
 * @param config 视觉模型配置
 * @returns 视觉模型的文本回答；失败返回 [错误·...] 字符串
 */
export async function captionImage(
  image: VisionImage,
  userQuery: string,
  config: VisionConfig,
  options?: { connectionTest?: boolean },
): Promise<string> {
  const instruction = buildInstruction(userQuery);
  // base64 本地数据拼 data URL；公网 URL 原样直传，厂商服务器自行拉图
  const imageUrl = "url" in image ? image.url : "data:" + image.mime + ";base64," + image.base64;

  // 永远 OpenAI 兼容格式：image_url content block
  const body = {
    model: config.model,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: instruction },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ] satisfies ChatMessage[],
    // 不传 temperature：不同模型约束不同（如 Kimi k2.6 只允许 1），
    // 传固定值会在某些模型上报错。让各家用自己的默认值，可用性优先于确定性。
    // 确定性由 buildInstruction 里的"简洁/直接"指令约束保证。
    // 视觉描述最多申请 512 token。厂商的推理与正文额度在最终编码时统一处理。
    stream: false,
  };

  const url = buildChatCompletionsUrl(config.baseUrl);

  // 进度信号（实现要求，非可选）：调用期间界面可能"卡住"30s，必须留日志
  console.log("[Vision] 调用视觉模型:", config.model, "url=" + url, "query.len=" + userQuery.length);
  const startMs = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VISION_TIMEOUT_MS);
  try {
    const vendor = { ...config, provider: "custom", explicitTransport: "openai" as const };
    const bounded = fitModelRequestToWindow(getAdapterForConfig(vendor), vendor, {
      model: body.model, messages: body.messages, maxTokens: 512, stream: false,
    });
    applyOutputTokenLimit(body, bounded, vendor, "openai", url);
    const resp = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + config.apiKey,
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      console.error("[Vision] 请求失败 HTTP " + resp.status);
      if (options?.connectionTest) return "[错误·运行时] 视觉模型请求失败：" + await connectionHttpError(resp, config.apiKey);
      void resp.body?.cancel().catch(() => {});
      return "[错误·运行时] 视觉模型请求失败：HTTP " + resp.status;
    }

    const data = await resp.json() as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    if (isProviderError(data)) {
      return withProviderMessage("[错误·运行时] 视觉模型请求失败：HTTP " + resp.status,
        options?.connectionTest ? providerMessage(data, config.apiKey) : undefined);
    }
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text) {
      console.error("[Vision] 视觉模型未返回有效内容");
      return "[错误·运行时] 视觉模型未返回有效内容";
    }

    console.log("[Vision] 完成，耗时=" + (Date.now() - startMs) + "ms，返回长度=" + text.length);
    return text;
  } catch (err) {
    if (err instanceof TranscriptCompactionRequiredError) return `[错误·运行时] ${err.displayMessage}`;
    if (err instanceof Error && err.name === "AbortError") {
      console.error("[Vision] 请求超时");
      return "[错误·运行时] 视觉模型请求超时";
    }
    const msg = redactDiagnostic(err instanceof Error ? err.message : String(err), config.apiKey) ?? "连接失败";
    console.error("[Vision] 请求异常");
    return "[错误·运行时] 视觉模型请求异常：" + msg;
  } finally {
    clearTimeout(timer);
  }
}

/** 拼接 baseUrl + /chat/completions，兼容用户填的带或不带尾斜杠。 */
function buildChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return trimmed + "/chat/completions";
}
