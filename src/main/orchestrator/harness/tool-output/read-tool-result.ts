import type { ToolCall, ToolSpec } from "../../vendors/types";
import type { ToolContext } from "../../tools/registry/tool-context";
import type { ToolObservation } from "../types";
import { parseToolCallArgs } from "../types";
import {
  ToolOutputCorruptError,
  ToolOutputInvalidInputError,
  toolOutputRecordId,
  toolOutputResultRef,
} from "./file-tool-output-store";
import type { ToolOutputStore } from "./tool-output-store";
import type { FindToolOutputResult, ReadToolOutputResult } from "./types";
import { isDesktopBrowserTool } from "../../../browser/browser-tool-policy";

export const READ_TOOL_RESULT_TOOL_ID = "read_tool_result";

export const readToolResultToolSpec: ToolSpec = {
  name: READ_TOOL_RESULT_TOOL_ID,
  description: [
    "按需读取此前工具调用保存的完整结果。",
    "仅当上一轮 preview 不足以完成当前决策时使用；不要习惯性重读全部结果。",
    "提供 result_ref 可读取当前会话中允许访问的已保存结果；只提供 tool_call_id 时只读取当前 Run 的对应结果。",
    "offset 和匹配位置按 Unicode 码点计数，每次最多 8192 个码点；窗口较小时按 nextOffset 分页，null 表示已到末尾。",
    "query 是纯文本查找，不支持正则表达式。不要提供文件系统路径。",
  ].join("\n"),
  parameters: {
    type: "object",
    properties: {
      result_ref: { type: "string", description: "上一轮 observation 中的 tool-result:// 引用" },
      tool_call_id: { type: "string", description: "当前 Run 中要读取的工具调用 ID" },
      offset: { type: "number", description: "读取起点；Unicode 码点坐标，默认 0" },
      length: { type: "number", description: "读取长度；默认 4096，最大 8192" },
      query: { type: "string", description: "可选纯文本查找词；返回匹配位置和附近片段" },
    },
  },
};

export async function executeReadToolResult(
  call: ToolCall,
  store: ToolOutputStore | undefined,
  toolContext: ToolContext | undefined,
  maxBytes = Infinity,
): Promise<ToolObservation> {
  if (!store) {
    return runtimeSafety("工具结果存储未注入，当前运行无法读取完整结果");
  }
  const args = parseToolCallArgs(call);
  const resultRef = resolveResultRef(args, toolContext);
  if ("error" in resultRef) return resultRef.error;

  const query = typeof args.query === "string" ? args.query : undefined;
  const lookup = {
    conversationId: toolContext!.conversationId!,
    resultRef: resultRef.value,
    ...(toolContext?.channelContext ? { canReadTool: (name: string) => !isDesktopBrowserTool(name) } : {}),
  };
  try {
    if (query !== undefined) {
      const found = await store.find({
        ...lookup,
        query,
      });
      if (!found) return notFound();
      return formatMatches(found, query, maxBytes);
    }

    const offset = args.offset === undefined ? 0 : args.offset;
    const length = args.length === undefined ? 4_096 : args.length;
    if (typeof offset !== "number" || typeof length !== "number") {
      return invalidArguments("offset 和 length 必须是数字");
    }
    const read = await store.read({
      ...lookup,
      offset,
      length,
    });
    if (!read) return notFound();
    return formatPage(read, maxBytes);
  } catch (error) {
    if (error instanceof ToolOutputInvalidInputError) return invalidArguments(error.message);
    if (error instanceof ToolOutputCorruptError) return runtimeSafety("工具结果记录损坏，无法安全读取");
    return runtimeSafety("工具结果读取失败");
  }
}

function success(message: string, payload: object): ToolObservation {
  return { outcome: "success", tool: READ_TOOL_RESULT_TOOL_ID, message, output: JSON.stringify(payload) };
}

/** 工具观察外层还要再编码一次，控制字符、反斜线等必须按最终模型可见的字节计算。 */
function fits(observation: ToolObservation, maxBytes: number): boolean {
  return maxBytes === Infinity || Buffer.byteLength(JSON.stringify(observation), "utf8") <= maxBytes;
}

function formatPage(read: ReadToolOutputResult, maxBytes: number): ToolObservation {
  const points = Array.from(read.content);
  const page = (count: number, compact = false) => {
    const end = read.offset + count;
    const nextOffset = end < read.totalCodePoints ? end : null;
    return success(nextOffset === null ? "已读至末尾。" : "按 nextOffset 续读。", {
      toolName: read.toolName, ...(!compact ? { resultRef: read.resultRef } : {}),
      offset: read.offset, totalCodePoints: read.totalCodePoints, nextOffset,
      content: count === points.length ? read.content : points.slice(0, count).join(""),
    });
  };
  const full = page(points.length);
  if (fits(full, maxBytes)) return full;
  const compact = !fits(page(Math.min(1, points.length)), maxBytes);
  if (compact && fits(page(points.length, true), maxBytes)) return page(points.length, true);
  // 只返回连续原文。每次成功读取非空页都要向前推进至少一个完整码点。
  let low = 1;
  let high = points.length - 1;
  let best: ToolObservation | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = page(middle, compact);
    if (fits(candidate, maxBytes)) {
      best = candidate;
      low = middle + 1;
    } else high = middle - 1;
  }
  return best ?? runtimeSafety("本轮没有足够的回读空间，请在下一轮按原 offset 单独读取。");
}

function formatMatches(found: FindToolOutputResult, query: string, maxBytes: number): ToolObservation {
  const count = found.matches.length;
  const full = success(count ? `在完整工具结果中找到 ${count} 处匹配` : "完整工具结果中没有匹配内容", found);
  if (fits(full, maxBytes)) return full;
  if (!count) return { outcome: "success", tool: READ_TOOL_RESULT_TOOL_ID, message: "完整工具结果中没有匹配内容" };
  // 多处命中同一 query 时共享一次匹配文本，舍弃大段相邻预览。仍保留每一个真实命中坐标。
  const index = {
    matches: found.matches.map(({ offset }) => ({ offset })), matchCodePoints: Array.from(query).length,
    toolName: found.toolName, totalCodePoints: found.totalCodePoints,
  };
  const guide = "按匹配 offset 分页读取原文，或用更精确的 query 缩小范围。";
  const matchedText = success(guide, { ...index, matchedText: query });
  if (fits(matchedText, maxBytes)) return matchedText;
  const offsets = success(guide, index);
  if (fits(offsets, maxBytes)) return offsets;
  return { outcome: "success", tool: READ_TOOL_RESULT_TOOL_ID, message: `本页找到 ${count} 处匹配，首处 offset=${found.matches[0]!.offset}。请从该位置分页读取。` };
}

function resolveResultRef(
  args: Record<string, unknown>,
  toolContext: ToolContext | undefined,
): { value: string } | { error: ToolObservation } {
  const explicit = typeof args.result_ref === "string" ? args.result_ref.trim() : "";
  if (explicit) {
    if (!toolContext?.conversationId) return { error: runtimeSafety("读取工具结果缺少当前会话标识") };
    return { value: explicit };
  }

  const toolCallId = typeof args.tool_call_id === "string" ? args.tool_call_id.trim() : "";
  if (!toolCallId) return { error: invalidArguments("result_ref 与 tool_call_id 至少提供一个") };
  if (!toolContext?.conversationId || !toolContext.runId) {
    return { error: runtimeSafety("按 tool_call_id 读取需要当前会话和运行标识") };
  }
  return { value: toolOutputResultRef(toolOutputRecordId(toolContext.conversationId, toolContext.runId, toolCallId)) };
}

function invalidArguments(message: string): ToolObservation {
  return { outcome: "failure", category: "invalid_arguments", tool: READ_TOOL_RESULT_TOOL_ID, message };
}

function notFound(): ToolObservation {
  return { outcome: "failure", category: "not_found", tool: READ_TOOL_RESULT_TOOL_ID, message: "未找到可读取的工具结果" };
}

function runtimeSafety(message: string): ToolObservation {
  return { outcome: "failure", category: "runtime_safety", tool: READ_TOOL_RESULT_TOOL_ID, message };
}
