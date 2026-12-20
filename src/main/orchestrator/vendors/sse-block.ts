import type { StreamEvent } from "./types";

/**
 * 把一个 SSE event 块（一组行，可能是 `data: ...` 单行，也可能是 `event: ...\ndata: ...` 两行）
 * 解析成 StreamEvent。返回 null 表示这一块是注释（OpenAI 心跳 `: ...`）或空块。
 */
export function parseSseBlock(block: string): StreamEvent | null {
  let eventType = "data"; // OpenAI 默认
  const dataLines: string[] = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line || line.startsWith(":")) continue; // 空行 / 注释行
    if (line.startsWith("event:")) {
      eventType = line.slice(6).trim();
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).replace(/^ /, ""));
    }
    // 其他字段（id: / retry:）当前用不到，忽略
  }
  if (dataLines.length === 0) return null;
  return { eventType, data: dataLines.join("\n") };
}
