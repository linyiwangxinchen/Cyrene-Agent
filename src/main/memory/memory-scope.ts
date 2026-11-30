const OWNER_SCOPE = "owner";
const PEER_SCOPE_PATTERN = /^peer:[a-z0-9_-]{8,96}$/i;
const GLOBAL_VECTOR_WRITE_CHANNELS = new Set(["feishu", "wechat", "qq", "qqbot"]);

export function resolvePersonalMemoryScope(input: {
  privateRelationshipContext?: boolean;
  promptSource?: string;
  channel?: string;
  memoryScope?: string;
}): string | undefined {
  if (input.privateRelationshipContext === false || input.promptSource === "plugin-agent") return undefined;
  if (!input.channel) return OWNER_SCOPE;
  const scope = input.memoryScope;
  return typeof scope === "string" && PEER_SCOPE_PATTERN.test(scope) ? scope : undefined;
}

export function isOwnerMemoryScope(scope?: string): boolean {
  return scope === OWNER_SCOPE;
}

/** 由渠道入口核验私聊身份后授予三层写入资格；对端的读取、社交作用域仍独立判断。 */
export function canWriteGlobalVectorMemoryFromChannel(input: {
  source?: string;
  channel?: string;
  globalVectorMemoryScope?: string;
}): boolean {
  return input.source === "channel" && GLOBAL_VECTOR_WRITE_CHANNELS.has(input.channel ?? "")
    && typeof input.globalVectorMemoryScope === "string" && PEER_SCOPE_PATTERN.test(input.globalVectorMemoryScope);
}

export const PERSON_MEMORY_TOOL_IDS = new Set(["memory_remember", "memory_recall", "memory_forget"]);
export const CHAT_HISTORY_TOOL_IDS = new Set(["search_chat_history", "read_chat_history"]);
export const OWNER_MEMORY_TOOL_IDS = new Set([
  "user_memory", "read_memory", "write_memory", "recall_history", "wiki_search", "wiki_read_page", ...CHAT_HISTORY_TOOL_IDS,
]);
