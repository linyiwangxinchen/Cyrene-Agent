import type { ToolCall } from "../vendors/types";

/** Do not expose provider argument text in errors or turn it into guessed input. */
export class ToolCallArgumentsError extends Error {
  readonly code = "E_TOOL_ARGUMENT_PROTOCOL";

  constructor() {
    super("模型工具参数不是完整的 JSON 对象；本轮工具未执行。");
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
  for (const call of calls) parseToolCallArgumentObject(call);
}
