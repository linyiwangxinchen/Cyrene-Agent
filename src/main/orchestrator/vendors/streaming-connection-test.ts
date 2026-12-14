import { withProviderMessage } from "./provider-message";
import { AgentRuntimeError } from "../agent-runtime-error";
import { DEFAULT_TIMEOUT_SETTINGS } from "../../../shared/timeout-types";
import type { ChatVendorAdapter, TestConnectionResult, VendorConfig } from "./types";

/** DeepSeek Messages omits Anthropic's signed-thinking field in non-streaming replies. */
export function isDeepSeekMessagesModel(model: string): boolean {
  return /^deepseek(?:-|$)/i.test(model.trim());
}

/** A successful probe must finish the same streaming protocol used by the model runtime. */
export async function testStreamingModelConnection(adapter: ChatVendorAdapter, config: VendorConfig): Promise<TestConnectionResult> {
  const start = Date.now();
  try {
    // The runtime imports the adapter factory; resolve it only after adapter initialization.
    const { streamChatWithAiSdk } = await import("./model-runtime.js");
    const parsed = await streamChatWithAiSdk({ adapter, config, request: {
      model: config.model,
      messages: [{ role: "user", content: "ping，请只回复两个字符：ok" }],
      stream: true,
    }, timeoutMs: config.testTimeoutMs ?? DEFAULT_TIMEOUT_SETTINGS.testTimeout });
    const sample = parsed.text.trim();
    if (parsed.finishReason !== "stop" || !sample) {
      return { ok: false, latency: Date.now() - start, error: "模型未完成连接测试或未返回测试文本，请检查服务端响应和输出额度。" };
    }
    return { ok: true, latency: Date.now() - start, sample: sample.slice(0, 80) };
  } catch (error) {
    const failure = error instanceof AgentRuntimeError ? error.displayFailure : undefined;
    const message = error instanceof AgentRuntimeError && error.code === "E_MODEL_REQUEST_TIMEOUT"
      ? "模型连接测试超时，请检查网络或稍后重试。"
      : failure?.status === 401 ? "HTTP 401：模型服务认证失败，请检查 API 密钥。"
        : failure?.status === 403 ? "HTTP 403：模型服务拒绝访问，请检查账户权限或中转站客户端限制。"
          : failure?.status && (failure.status < 200 || failure.status >= 300)
            ? `HTTP ${failure.status}：模型连接测试失败，请检查服务端状态。`
            : error instanceof AgentRuntimeError && error.code === "E_MODEL_RESPONSE_PARSE_FAILED"
              ? "模型响应格式不完整或流式传输未正常结束，请检查模型服务。"
              : "模型连接测试失败，请检查服务地址、网络与模型配置。";
    return { ok: false, latency: Date.now() - start, error: withProviderMessage(message, failure?.providerMessage) };
  }
}
