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
export interface CompanionSourceAuthority {
  /** Results preserve input order; implementations inspect each conversation only once per batch. */
  checkMany(sources: readonly CompanionSourceRef[]): Promise<CompanionSourceState[]>;
}
export function companionSourceKey(source: CompanionSourceRef): string {
  return JSON.stringify([source.conversationId, source.userTurnId, source.userEntryId ?? null, source.userRevision ?? null]);
}
