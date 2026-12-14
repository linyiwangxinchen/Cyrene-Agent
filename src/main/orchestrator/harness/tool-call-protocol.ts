import type { ToolCall } from "../vendors/types";

/** Do not expose provider argument text in errors or turn it into guessed input. */
export class ToolCallArgumentsError extends Error {
  readonly code = "E_TOOL_ARGUMENT_PROTOCOL";

  constructor(readonly issue: "arguments" | "identity" = "arguments") {
    super(issue === "identity" ? "工具调用缺少名称、标识或发生标识冲突，本轮工具未执行。"
      : "模型工具参数不是完整的 JSON 对象；本轮工具未执行。");
    this.name = "ToolCallArgumentsError";
  }
}

export function parseToolCallArgumentObject(call: ToolCall): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(call.arguments); }
  catch { throw new ToolCallArgumentsError(); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ToolCallArgumentsError();
  return value as Record<string, unknown>;
}

/** Validate the entire batch before persisting history or dispatching any call. */
export function validateToolCallArguments(calls: readonly ToolCall[]): void {
  const ids = new Set<string>();
  for (const call of calls) {
    if (!call || typeof call.id !== "string" || !call.id.trim() || ids.has(call.id)
      || typeof call.name !== "string" || !call.name.trim()) throw new ToolCallArgumentsError("identity");
    ids.add(call.id);
    parseToolCallArgumentObject(call);
  }
}
