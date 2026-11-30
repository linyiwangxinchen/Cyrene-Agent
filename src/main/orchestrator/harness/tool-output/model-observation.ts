import type { ChatMessage } from "../../vendors/types";

/** 旧/新轨迹沿用同一头尾预览标记，核验引用时据此比对可见片段。 */
export const TOOL_RESULT_PRUNE_MARKER = "\n\n[... tool result middle pruned ...]\n\n";

/** 成功结果从 output 读取，失败或未执行的原因从 message 读取；只移除重复副本。 */
export function removeDuplicateToolOutput(observation: Record<string, unknown>): boolean {
  const output = observation.output;
  if (typeof output !== "string") return false;
  let changed = false;
  if (observation.message === output) {
    if (observation.outcome === "success") delete observation.message;
    else delete observation.output;
    changed = true;
  }
  if (observation.preview === output) {
    delete observation.preview;
    changed = true;
  }
  return changed;
}

/** Read old Harness observations without rewriting the stored conversation or arbitrary tool JSON. */
export function recoverToolObservation(message: ChatMessage): ChatMessage {
  const content = message.content;
  if (typeof content !== "string" || !content.startsWith("{") || !content.includes('"output"')
    || (!content.includes('"message"') && !content.includes('"preview"'))) return message;
  try {
    const observation = JSON.parse(content);
    if (observation && typeof observation.tool === "string" && (!message.name || observation.tool === message.name)
      && typeof observation.truncated === "boolean" && typeof observation.outcome === "string"
      && removeDuplicateToolOutput(observation)) {
      return { ...message, content: JSON.stringify(observation) };
    }
  } catch { /* Older tools may emit plain text that starts with a brace. */ }
  return message;
}

export type SavedObservation = Record<string, unknown> & { fullOutputRef: string };

export function savedObservation(message: ChatMessage): SavedObservation | undefined {
  if (message.role !== "tool" || !message.name || !message.toolCallId || typeof message.content !== "string"
    || !message.content.includes('"fullOutputRef"')) return;
  try {
    const data = JSON.parse(message.content);
    if (data && data.tool === message.name && typeof data.truncated === "boolean"
      && (data.outcome === "success" || data.outcome === "failure" || data.outcome === "unknown")
      && typeof data.fullOutputRef === "string" && /^tool-result:\/\/v1\/[0-9a-f]{64}$/.test(data.fullOutputRef)) {
      removeDuplicateToolOutput(data);
      return data;
    }
  } catch { /* 原始工具文本没有可验证的结构化引用。 */ }
}
