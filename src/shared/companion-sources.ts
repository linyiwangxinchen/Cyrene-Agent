/** Host-supplied provenance; model-generated identifiers are never accepted as authority. */
export interface CompanionSourceRef {
  conversationId: string;
  userTurnId: string;
  userEntryId?: string;
  userRevision?: number;
}
export interface CompanionSourceState {
  state: "active" | "retracted" | "unknown";
  userEntryId?: string;
  userRevision?: number;
}
export interface CompanionPairRef extends Required<CompanionSourceRef> {
  assistantEntryId: string;
  /** Untruncated log text. Both utterances must still match their source. */
  userText: string;
  assistantText: string;
  webRunId?: string;
}
/** Only local source coordinates and a content digest. Never the older utterances themselves. */
export interface LifeSourceRef extends Required<CompanionSourceRef> {
  channel: "desktop" | "web";
  assistantEntryId: string;
  at: number;
  key: string;
}
/** Ordinal among *all* user turns in this conversation, before personal-memory
 * filters. Dropping an exchange cannot make its neighbours consecutive. */
export type CompanionPairState = false | { position: number };
export type WebPairCheck = (source: CompanionPairRef) => CompanionPairState;
export function sameCompanionLine(raw: unknown, logged: string) {
  return typeof raw === "string" && typeof logged === "string" && logged.length > 0 && logged.length <= 500
    && raw.replace(/\s+/gu, " ").trim() === logged;
}
export interface CompanionSourceAuthority {
  /** Results preserve input order; implementations inspect each conversation only once per batch. */
  checkMany(sources: readonly CompanionSourceRef[]): Promise<CompanionSourceState[]>;
  /** Rewinding only the assistant must invalidate a shared experience, even if feedback survives. */
  checkPairs?(sources: readonly CompanionPairRef[], web?: WebPairCheck): Promise<CompanionPairState[]>;
  /** Verify an already saved work after its conversation has left the short recall window. */
  checkLifeSources?(sources: readonly LifeSourceRef[]): Promise<boolean[]>;
}
export function companionSourceKey(source: CompanionSourceRef): string {
  return JSON.stringify([source.conversationId, source.userTurnId, source.userEntryId ?? null, source.userRevision ?? null]);
}
