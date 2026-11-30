import { isDesktopBrowserTool } from "../../../browser/browser-tool-policy";
import { estimateMessageTokens, estimateSingleMessageTokens } from "../../context-manager";
import type { ToolContext } from "../../tools/registry/tool-context";
import type { ChatMessage, ModelMessageOrigin } from "../../vendors/types";
import { savedObservation, type SavedObservation, TOOL_RESULT_PRUNE_MARKER } from "./model-observation";
import type { ToolOutputRef, ToolOutputStore } from "./types";

/** 只初筛宿主写入的结果格式，实际可读性和归属在预算吃紧时再查。 */
export function hasToolOutputRef(message: ChatMessage): boolean {
  return savedObservation(message) !== undefined;
}

/** 调用方已确认 read_tool_result 可用；按其权限验证历史记录的原文。 */
export async function resolveReadableToolOutputRefs(
  messages: ChatMessage[], knownRefs: readonly ToolOutputRef[], store: ToolOutputStore | undefined,
  toolContext: Pick<ToolContext, "conversationId" | "runId" | "channelContext"> | undefined, signal?: AbortSignal,
): Promise<ToolOutputRef[]> {
  const conversationId = toolContext?.conversationId;
  if (!store || !conversationId) return [];
  const canReadTool = toolContext.channelContext ? (name: string) => !isDesktopBrowserTool(name) : undefined;
  const known = new Map(knownRefs.filter(ref => ref.runId === toolContext.runId).map(ref => [ref.resultRef, ref]));
  const resolved = new Map<string, ToolOutputRef>();
  for (const message of messages) {
    signal?.throwIfAborted();
    const item = savedObservation(message);
    if (!item || (canReadTool && !canReadTool(message.name!))) continue;
    const lookup = { conversationId, resultRef: item.fullOutputRef, canReadTool };
    try {
      let ref: ToolOutputRef | null | undefined;
      if (store.resolveRef) {
        const body = item.output ?? item.message;
        if (typeof body !== "string") continue;
        const marker = body.indexOf(TOOL_RESULT_PRUNE_MARKER);
        ref = await store.resolveRef({ ...lookup, matchesOutput: full => body === full || (item.truncated === true && marker >= 0
          && full.startsWith(body.slice(0, marker)) && full.endsWith(body.slice(marker + TOOL_RESULT_PRUNE_MARKER.length))) });
      } else {
        ref = known.get(item.fullOutputRef);
        if (ref) {
          const read = await store.read({ ...lookup, offset: 0, length: 1 });
          if (read?.toolName !== ref.toolName || read?.resultRef !== ref.resultRef) continue;
        }
      }
      if (ref?.resultRef === item.fullOutputRef && ref.toolCallId === message.toolCallId && ref.toolName === message.name) {
        resolved.set(item.fullOutputRef, ref);
      }
    } catch { /* 完整输出丢失或损坏时仍保留内联正文。 */ }
    signal?.throwIfAborted();
  }
  return [...resolved.values()];
}

interface Candidate {
  index: number;
  message: ChatMessage;
  observation: SavedObservation;
  field: "message" | "output";
  head: string[];
  tail: string[];
  visibleLength: number;
  tokens: number;
}

function previewMessage(candidate: Candidate, limit: number): ChatMessage {
  const { head, tail, observation, field, message } = candidate;
  // 出错时至少保留一段可阅读的首尾，避免只剩一个失败状态。
  const keep = field === "message" ? Math.max(96, limit) : limit;
  if (candidate.visibleLength <= keep) return message;
  const headCount = Math.min(head.length, Math.max(Math.ceil(keep * 0.6), keep - tail.length));
  const tailCount = Math.min(tail.length, keep - headCount);
  const preview = head.slice(0, headCount).join("") + TOOL_RESULT_PRUNE_MARKER + tail.slice(tail.length - tailCount).join("");
  return { ...message, content: JSON.stringify({ ...observation, [field]: preview, truncated: true }) };
}

/**
 * 只改发给模型的工具正文。调用顺序、图片、原始轨迹和持久化全文均保留。
 * 如果所有可回读的结果都缩到最短仍超预算，返回该视图让调用方继续压缩历史或停止请求。
 */
export function fitToolResultPreviews(messages: ChatMessage[], options: {
  maxMessageTokens: number;
  messageOrigin?: ModelMessageOrigin;
  readableRefs: readonly ToolOutputRef[];
}): ChatMessage[] {
  const { maxMessageTokens, messageOrigin, readableRefs } = options;
  if (!readableRefs.length) return messages;
  const total = estimateMessageTokens(messages, messageOrigin);
  if (total <= maxMessageTokens) return messages;
  const refs = new Map(readableRefs.map(ref => [ref.resultRef, ref]));
  const candidates: Candidate[] = [];
  const seenRefs = new Set<string>();
  let longest = 0;
  for (const [index, message] of messages.entries()) {
    const observation = savedObservation(message);
    if (!observation) continue;
    const ref = refs.get(observation.fullOutputRef);
    if (!ref || ref.toolName !== message.name || ref.toolCallId !== message.toolCallId) continue;
    // 同一轮重复使用调用 ID 时，两个不同结果可能指向同一文件，无法确定两者都可完整恢复。
    if (seenRefs.has(ref.resultRef)) refs.delete(ref.resultRef);
    seenRefs.add(ref.resultRef);
    const field = typeof observation.output === "string" ? "output" : "message";
    const body = observation[field];
    if (typeof body !== "string" || (field === "message" && observation.outcome === "success")) continue;
    const marker = observation.truncated === true ? body.indexOf(TOOL_RESULT_PRUNE_MARKER) : -1;
    const head = Array.from(marker < 0 ? body : body.slice(0, marker));
    const tail = marker < 0 ? head : Array.from(body.slice(marker + TOOL_RESULT_PRUNE_MARKER.length));
    const visibleLength = marker < 0 ? head.length : head.length + tail.length;
    candidates.push({ index, message, observation, field, head, tail, visibleLength, tokens: estimateSingleMessageTokens(message, messageOrigin) });
    longest = Math.max(longest, visibleLength);
  }
  if (!candidates.length || !refs.size) return messages;

  function applyLimit(limit: number) {
    let tokens = total;
    const result = messages.slice();
    for (const candidate of candidates) {
      if (!refs.has(candidate.observation.fullOutputRef)) continue;
      const preview = previewMessage(candidate, limit);
      if (preview === candidate.message) continue;
      const cost = estimateSingleMessageTokens(preview, messageOrigin);
      if (cost >= candidate.tokens) continue;
      tokens -= candidate.tokens - cost;
      result[candidate.index] = preview;
    }
    return { tokens, messages: tokens === total ? messages : result };
  }

  let best = applyLimit(0);
  if (best.tokens >= maxMessageTokens) return best.messages;
  // 并行工具共用预览长度上限，让每项结果都有首尾内容，较短的结果原样保留。
  let low = 1;
  let high = longest - 1;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const attempt = applyLimit(mid);
    if (attempt.tokens <= maxMessageTokens) {
      best = attempt;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best.messages;
}
