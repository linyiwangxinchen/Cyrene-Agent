import { describe, expect, it } from "vitest";
import { AgentRuntimeError } from "../agent-runtime-error";
import { isModelFailureInfo } from "../../../shared/model-error";
import { classifyModelFailure } from "./model-error-classifier";

describe("custom endpoint failure diagnostics", () => {
  it("separates local parsing failures from vendor codes without publishing response text", () => {
    const error = new AgentRuntimeError("E_MODEL_RESPONSE_PARSE_FAILED", "secret body and sk-sensitive");
    const info = classifyModelFailure({ provider: "unknown", model: "deepseek-v4.1-flash", status: 200, error });
    expect(info).toMatchObject({ provider: "unknown", model: "deepseek-v4.1-flash", status: 200,
      category: "RESPONSE_FORMAT", runtimeCode: "E_MODEL_RESPONSE_PARSE_FAILED" });
    expect(info).not.toHaveProperty("vendorCode");
    expect(JSON.stringify(info)).not.toMatch(/secret body|sk-sensitive/);
    expect(isModelFailureInfo(info)).toBe(true);
  });

  it.each([[401, "AUTH"], [403, "PERMISSION"], [429, "RATE_LIMIT"], [502, "UNAVAILABLE"], [529, "OVERLOADED"]])(
    "classifies HTTP %s from an unregistered provider as %s", (status, category) => {
      expect(classifyModelFailure({ provider: "unknown", model: "custom-model", status: Number(status) })).toMatchObject({ category });
    });

  it("keeps known vendor errors ahead of generic HTTP fallback", () => {
    expect(classifyModelFailure({ provider: "minimax", model: "custom-model", status: 429,
      error: { error: { code: 1008, message: "private diagnostic" } } }))
      .toMatchObject({ category: "BILLING", vendorCode: "1008" });
  });

  it("ignores credentials echoed in code, type and request ID fields too", () => {
    const key = "custom-provider-secret";
    const info = classifyModelFailure({ provider: "custom", model: "m", status: 403, secrets: [key], error: {
      requestId: "Bearer secret-value", error: { code: key, type: "sk-private-fixture" },
    } });
    expect(info).toEqual({ provider: "custom", model: "m", status: 403, category: "PERMISSION" });
  });

  it("validates only supported local diagnostic codes", () => {
    const base = { provider: "unknown", model: "custom-model", category: "OUTPUT_LIMIT", status: 200 };
    expect(isModelFailureInfo({ ...base, runtimeCode: "E_MODEL_REQUEST_FAILED" })).toBe(true);
    expect(isModelFailureInfo({ ...base, runtimeCode: "secret response text" })).toBe(false);
    expect(isModelFailureInfo({ ...base, responseIssue: "missing_terminal" })).toBe(true);
    expect(isModelFailureInfo({ ...base, responseIssue: "secret response text" })).toBe(false);
  });
});
