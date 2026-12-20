export type OwnerCapability = "owner_safe" | "owner_sensitive" | "device_elevated";

/** Server-authenticated context attached to a shared-core request. */
export interface RemoteOwnerSecurityContext {
  kind: "web-owner";
  username: string;
  sessionHash: string;
  deviceId: string;
  clientHash: string;
  issuedAt: number;
}

export interface OwnerCapabilityLease {
  leaseId: string;
  sessionHash: string;
  deviceId: string;
  capabilities: OwnerCapability[];
  issuedAt: number;
  expiresAt: number;
}

export interface OwnerSecurityState {
  authenticated: boolean;
  username?: string;
  deviceId?: string;
  capabilities: OwnerCapability[];
  lease?: Omit<OwnerCapabilityLease, "sessionHash">;
  pendingRestart?: {
    requestId: string;
    runId?: string;
    requestedAt: number;
    status: "requested" | "reconnected" | "unknown";
  };
}

export interface DeviceElevationRequest {
  reason: string;
  command?: string;
  runId?: string;
  conversationId?: string;
  signal?: AbortSignal;
}
