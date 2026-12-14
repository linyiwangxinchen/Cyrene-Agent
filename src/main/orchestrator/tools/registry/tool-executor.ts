import { isAbortError } from "../../../abort-utils";
import type { ToolContext } from "./tool-context";
import type { ToolDefinition } from "./tool-registry";
import { toolTransportFailure } from "./tool-transport-failure";
import { normalizeToolExecutionOutcome } from "./tool-outcome-normalizer";
import {
  ToolExecutionError,
  type ToolEffectState,
  type ToolErrorCategory,
} from "./tool-execution-error";
import type { ToolExecutionOutcome } from "../../types";

function isCategory(value: unknown): value is ToolErrorCategory {
  return typeof value === "string" && [
    "transient", "timeout", "rate_limited", "not_found", "permission_denied",
    "invalid_arguments", "semantic_failure", "partial_failure", "fatal", "runtime_safety",
  ].includes(value);
}

function effectState(value: unknown): ToolEffectState {
  return value === "unknown" ? "unknown" : "not_applied";
}

function legacyFailure(output: string, readOnly: boolean): ToolExecutionOutcome | undefined {
  const trimmed = output.trimStart();
  if (trimmed.startsWith("[错误]")) {
    return {
      status: "failed",
      output,
      errorCode: "E_LEGACY_TOOL_ERROR",
      category: "semantic_failure",
      effectState: "not_applied",
    };
  }
  if (trimmed.startsWith("[拒绝]")) {
    return {
      status: "failed",
      output,
      errorCode: "E_LEGACY_TOOL_REJECTED",
      category: "permission_denied",
      effectState: "not_applied",
    };
  }

  try {
    const parsed = JSON.parse(output) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return undefined;
    if (parsed.timedOut === true) {
      return {
        status: "failed",
        output,
        errorCode: "E_TOOL_TIMEOUT",
        category: "timeout",
        retryable: false,
        effectState: "unknown",
      };
    }
    if (parsed.success !== false) return undefined;
    const message = typeof parsed.error === "string"
      ? parsed.error
      : parsed.error === undefined ? "工具执行失败" : JSON.stringify(parsed.error);
    return {
      status: "failed",
      output: message,
      errorCode: typeof parsed.errorCode === "string" ? parsed.errorCode : "E_TOOL_BUSINESS_FAILED",
      category: isCategory(parsed.category) ? parsed.category : parsed.retryable === true ? "transient" : "semantic_failure",
      ...(typeof parsed.retryAfterMs === "number" && parsed.retryAfterMs >= 0 ? { retryAfterMs: parsed.retryAfterMs } : {}),
      retryable: parsed.retryable === true,
      effectState: !readOnly && parsed.retryable === true && parsed.effectState !== "not_applied"
        ? "unknown" : effectState(parsed.effectState),
    };
  } catch {
    return undefined;
  }
}

/**
 * Single execution boundary for registered tools.
 *
 * The legacy return-value compatibility is temporary. It recognizes only an
 * explicit `success:false` JSON payload or a leading `[错误]` / `[拒绝]` marker.
 */
export async function executeToolDefinition(
  tool: ToolDefinition,
  args: Record<string, unknown>,
  context?: ToolContext,
  readOnly = tool.effectKind === "read" && !tool.effectResolver,
): Promise<ReturnType<typeof normalizeToolExecutionOutcome>> {
  try {
    const output = await tool.execute(args, context);
    const legacy = legacyFailure(output, readOnly);
    return normalizeToolExecutionOutcome(legacy ?? {
      status: "succeeded",
      output,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error instanceof ToolExecutionError) {
      return normalizeToolExecutionOutcome({
        status: "failed",
        output: error.message,
        errorCode: error.code,
        category: error.category,
        retryable: error.retryable,
        effectState: error.effectState,
        ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      });
    }

    const failure = toolTransportFailure(error);
    if (failure) {
      const { category, code, retryAfterMs } = failure;
      return normalizeToolExecutionOutcome({
        status: "failed", category, retryable: readOnly, effectState: readOnly ? "not_applied" : "unknown",
        errorCode: code,
        output: readOnly ? "工具连接暂时不可用，未取得结果。" : "工具连接中断，无法确认操作是否生效。请先核对结果，不要自动重复操作。",
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
    }

    const message = error instanceof Error ? error.message : String(error);
    const explicitCode = typeof error === "object" && error !== null && "code" in error
      && typeof (error as { code?: unknown }).code === "string"
      ? String((error as { code: string }).code)
      : undefined;
    return normalizeToolExecutionOutcome({
      status: "failed",
      output: message,
      errorCode: explicitCode ?? "E_TOOL_EXECUTION_FAILED",
      effectState: "not_applied",
    });
  }
}
