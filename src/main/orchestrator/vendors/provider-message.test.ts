import { describe, expect, it } from "vitest";
import { isModelFailureInfo, MAX_PROVIDER_MESSAGE } from "../../../shared/model-error";
import { providerMessage, readErrorBody, sdkProviderMessage } from "./provider-message";

describe("服务商原文仅用于展示", () => {
  it.each([
    [{ error: { message: "权限不足" }, prompt: "private" }, "权限不足"],
    [{ error: "denied" }, "denied"],
    [{ response: { error: { message: "missing entitlement" } } }, "missing entitlement"],
    [{ detail: [{ msg: "first" }, { msg: "second" }] }, "first\nsecond"],
    [{ error: "invalid_grant", error_description: "No permission" }, "No permission"],
    ["[Error] Model unavailable", "[Error] Model unavailable"],
    [{ errors: [{ message: "Server busy" }] }, "Server busy"],
    [{ error_description: "Document unavailable" }, "Document unavailable"],
    ['{"error":{"message":"错误"}}event: error\ndata: {"type":"error","message":"ignored"}', "错误"],
    ["Too many requests.\nTry later.", "Too many requests.\nTry later."],
  ])("仅提取已知错误字段 %#", (body, expected) => {
    expect(providerMessage(body)).toBe(expected);
  });
  it("参数、图片、凭据、URL 签名和回显的请求不会展示", () => {
    const message = providerMessage({ error: { message: [
      "权限不足", "Authorization: Bearer not-for-display", "header sk-test-fixture-012345", "custom=opaque-key",
      "https://u:p@host/path?token=SECRET&signature=SIG", '{"messages":["prompt text"]}', "data:image/png;base64,SECRET",
    ].join("\n") } }, "opaque-key");
    expect(message).toContain("权限不足");
    expect(message).not.toMatch(/not-for-display|sk-test|opaque-key|SECRET|SIG|prompt text|u:p/);
    expect(providerMessage({ request: { prompt: "private" }, stack: "secret" })).toBeUndefined();
    expect(sdkProviderMessage(Object.assign(new Error("SDK request body"), { requestBodyValues: { key: "secret" } }))).toBeUndefined();
    expect(sdkProviderMessage({ data: { message: "not an error" } })).toBeUndefined();
    expect(sdkProviderMessage({ responseBody: '{"error":{"message":"provider denied"}}' })).toBe("provider denied");
  });
  it("异常长度和无结束的 HTTP 页面均受限", async () => {
    let cancelled = false;
    const body = new ReadableStream({ pull(c) { c.enqueue(new TextEncoder().encode("请重试".repeat(5000))); },
      cancel() { cancelled = true; } });
    const text = await readErrorBody(new Response(body, { status: 502 }));
    expect(cancelled).toBe(true);
    const providerText = providerMessage(text);
    expect(providerText).toHaveLength(MAX_PROVIDER_MESSAGE);
    expect(providerText?.endsWith("…")).toBe(true);
    const info = { provider: "custom", model: "m", category: "UNKNOWN", providerMessage: providerText };
    expect(isModelFailureInfo(info)).toBe(true);
    expect(isModelFailureInfo({ ...info, providerMessage: providerText + "X" })).toBe(false);
  });
});
