export const IDENTITY_SHARING_DIMENSIONS = ["facts", "relationship", "addressing", "expression"] as const;
export type IdentitySharingDimension = typeof IDENTITY_SHARING_DIMENSIONS[number];
export type IdentitySharingPreferences = Record<IdentitySharingDimension, boolean>;
export interface OwnerIdentityLink {
  sessionId: string;
  peerScope: string;
  channel: string;
  accountId: string;
  chatId: string;
  label: string;
  sharing: IdentitySharingPreferences;
  updatedAt: number;
}
export interface OwnerIdentityCandidate { sessionId: string; channel: string; label: string }
export interface OwnerIdentitySnapshot { revision: number; links: OwnerIdentityLink[]; candidates: OwnerIdentityCandidate[] }
/** Reads may join explicitly selected scopes; writes always retain their source scope. */
export interface IdentitySharingResolution {
  revision: number;
  sourceScope: string;
  scopes: Record<IdentitySharingDimension, string[]>;
}
export interface ChannelIdentityApi {
  list(): Promise<OwnerIdentitySnapshot>;
  save(input: { sessionId: string; confirmSelf: true; sharing: IdentitySharingPreferences }): Promise<{ ok: boolean; error?: string }>;
  revoke(sessionId: string): Promise<{ ok: boolean; error?: string }>;
}
