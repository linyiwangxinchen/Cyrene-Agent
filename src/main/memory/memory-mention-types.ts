import type { MemorySourceLocator } from "../../shared/memory-governance";
export type MemoryMentionKind = "fact" | "expression" | "unknown";
export function normalizeMemoryMentionKind(value: unknown): MemoryMentionKind {
  return value === "fact" || value === "expression" ? value : "unknown";
}
export const MEMORY_MENTION_KIND_GUIDANCE = "mentionKind只控制之后是否提醒避免无缘由重复旧事，不改变事实可信度、身份或权限。仅单独可核对的具体事件、地点、物品、任务条件或明确选择标fact；昵称、称呼、情话、恋人身份、语气习惯、调情和场景动作标expression；情绪、推测、混合内容或无法明确区分标unknown。不要为了标fact拆掉必要限定条件。";

/** Host-only recall provenance. Never accept this structure from a model/tool argument. */
export interface MemoryMentionFact {
  text: string;
  sources: readonly MemorySourceLocator[];
  /** Expressions, addressing and relationship identity are deliberately not factual cooldown items. */
  kind?: MemoryMentionKind;
}
export type MemoryFactObserver = (fact: MemoryMentionFact) => void;
export interface PreparedMemoryMentionFact {
  key: string;
  text: string;
  sources: Array<MemorySourceLocator & { fingerprint: string }>;
  disposition: "background" | "allowed" | "requested";
}
export interface MemoryMentionPreparation {
  facts: PreparedMemoryMentionFact[];
  context: string;
}
export interface MemoryMentionTurn {
  conversationId: string;
  assistantEntryId: string;
  recipientScope: string;
  facts: readonly PreparedMemoryMentionFact[];
}

/** Durable host provenance has a small strict shape; malformed legacy data stays unknown. */
export function isPreparedMemoryMentionFacts(value: unknown): value is PreparedMemoryMentionFact[] {
  return Array.isArray(value) && value.length <= 24 && value.every(item => item && typeof item === "object"
    && typeof item.key === "string" && /^[a-f0-9]{64}$/u.test(item.key)
    && typeof item.text === "string" && item.text.length >= 12 && item.text.length <= 2000
    && ["background", "allowed", "requested"].includes(item.disposition)
    && Array.isArray(item.sources) && item.sources.length > 0 && item.sources.length <= 64
    && item.sources.every((source: unknown) => {
      if (!source || typeof source !== "object") return false;
      const ref = source as Record<string, unknown>;
      return ["conversationId", "messageId"].every(key => typeof ref[key] === "string" && ref[key].length > 0 && ref[key].length <= 1000)
        && typeof ref.fingerprint === "string" && /^[a-f0-9]{64}$/u.test(ref.fingerprint);
    }));
}
