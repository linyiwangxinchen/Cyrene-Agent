import { COMPANION_LEARNING_TOPICS, COMPANION_PREFERENCE_CONTEXTS, COMPANION_PREFERENCE_SITUATIONS, type CompanionLearningTopic, type CompanionPreferenceChoice } from "./companion";
import type { CompanionSourceRef } from "./companion-sources";

type ReferenceSource = { conversationId: string; userTurnId?: string };

export interface HistorySourcePointer {
  conversationId: string;
  userTurnId: string;
  userEntryId: string;
  /** Omitted when the evidence is a settled user message without a reply. */
  assistantEntryId?: string;
  /** Fingerprint of the authorized visible turn as it was provided to the model. */
  revision?: string;
}

export type HistorySourceObserver = (
  sources: readonly HistorySourcePointer[],
  usage: "search" | "read",
  incomplete?: boolean,
) => void;

export const MAX_HISTORY_SOURCE_POINTERS = 64;

export type CompanionReference =
  | import("./personal-life").LifePageReference
  | (ReferenceSource & CompanionPreferenceChoice & { kind: "preference"; topic: CompanionLearningTopic; userEntryId?: string; userRevision?: number; sources?: CompanionSourceRef[] })
  | (ReferenceSource & { kind: "expression"; quote: string; appeared?: boolean })
  | (ReferenceSource & { kind: "conversation"; title: string })
  | (HistorySourcePointer & { kind: "chat-history" });

function isReferenceId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
}

const historyPointerFields = ["conversationId", "userTurnId", "userEntryId", "assistantEntryId"] as const;

function hasHistoryPointerIds(row: Record<string, unknown>): boolean {
  return isReferenceId(row.conversationId) && isReferenceId(row.userTurnId) && isReferenceId(row.userEntryId)
    && (row.assistantEntryId === undefined || isReferenceId(row.assistantEntryId))
    && (row.revision === undefined || typeof row.revision === "string" && /^[a-f0-9]{64}$/u.test(row.revision));
}

export function isHistorySourcePointer(value: unknown): value is HistorySourcePointer {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return hasHistoryPointerIds(row) && Object.keys(row).every(key => key === "revision" || historyPointerFields.some(field => field === key));
}

function isReference(value: unknown): value is CompanionReference {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const sourceOk = typeof row.conversationId === "string" && row.conversationId.length > 0 && row.conversationId.length <= 256
    && (row.userTurnId === undefined || (typeof row.userTurnId === "string" && row.userTurnId.length > 0 && row.userTurnId.length <= 256));
  if (!sourceOk) return false;
  const fields = Object.keys(row);
  if (row.kind === "preference") {
    return COMPANION_LEARNING_TOPICS.includes(row.topic as CompanionLearningTopic)
      && (row.direction === undefined || row.direction === "more" || row.direction === "less")
      && (row.intensity === undefined || row.intensity === "gentle" || row.intensity === "strong")
      && (row.context === undefined || COMPANION_PREFERENCE_CONTEXTS.includes(row.context as any))
      && (row.situation === undefined || COMPANION_PREFERENCE_SITUATIONS.includes(row.situation as any))
      && (row.userEntryId === undefined || isReferenceId(row.userEntryId))
      && (row.userRevision === undefined || Number.isSafeInteger(row.userRevision) && Number(row.userRevision) >= 1)
      && (row.sources === undefined || Array.isArray(row.sources) && row.sources.length <= 3 && row.sources.every(source => source
        && isReferenceId(source.conversationId) && isReferenceId(source.userTurnId)
        && (source.userEntryId === undefined || isReferenceId(source.userEntryId))
        && (source.userRevision === undefined || Number.isSafeInteger(source.userRevision) && source.userRevision >= 1)
        && Object.keys(source).every(key => ["conversationId", "userTurnId", "userEntryId", "userRevision"].includes(key))))
      && fields.every(key => ["kind", "topic", "conversationId", "userTurnId", "userEntryId", "userRevision", "sources", "direction", "intensity", "context", "situation"].includes(key));
  }
  if (row.kind === "life-page") {
    return isReferenceId(row.conversationId) && typeof row.pageId==="string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(row.pageId)
      && fields.every(key=>key==="kind" || key==="conversationId" || key==="pageId");
  }
  if (row.kind === "conversation") {
    return typeof row.title === "string" && row.title.length > 0 && row.title.length <= 180
      && fields.every(key => ["kind", "title", "conversationId"].includes(key));
  }
  if (row.kind === "chat-history") {
    return hasHistoryPointerIds(row) && fields.every(key => key === "kind" || key === "revision" || historyPointerFields.some(field => field === key));
  }
  return row.kind === "expression" && typeof row.quote === "string" && row.quote.length > 0 && row.quote.length <= 64
    && (row.appeared === undefined || typeof row.appeared === "boolean")
    && fields.every(key => ["kind", "quote", "appeared", "conversationId", "userTurnId"].includes(key));
}

export function isCompanionReferenceList(value: unknown): value is CompanionReference[] {
  return Array.isArray(value) && value.length <= 6 && value.every(isReference);
}
