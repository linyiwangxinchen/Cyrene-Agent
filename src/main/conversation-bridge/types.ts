import type { ConversationMode } from "../../shared/chat-types";
import type { ChannelId } from "../channels/types";
import type { PublicWorkStatus } from "../orchestrator/harness/work-status";

export type BridgeStatus = "idle" | "running" | "waiting_user" | "completed" | "failed" | "cancelled" | "interrupted";
export const BRIDGE_CHANNELS = ["wechat", "feishu", "qq", "qqbot"] as const;
export type BridgeChannel = typeof BRIDGE_CHANNELS[number];

export class BridgeTargetError extends Error {
  constructor(readonly code: "channel_not_linked" | "channel_target_ambiguous" | "channel_target_mismatch"
    | "source_ambiguous" | "source_unavailable" | "source_changed" | "owner_required", message: string) {
    super(message);
  }
}

export interface BridgeSnapshot {
  conversationId: string;
  title: string;
  mode: ConversationMode;
  runId?: string;
  status: BridgeStatus;
  updatedAt: number;
  summary: string;
  work?: PublicWorkStatus;
}
export interface BridgeTarget {
  id: string;
  label: string;
  kind: "conversation" | "channel";
  conversationId: string;
  channel?: ChannelId;
  sessionId?: string;
  targetId?: string;
  accountId?: string;
  recipientScope?: string;
  identityUpdatedAt?: number;
  bindingUpdatedAt?: number;
}
export type BridgeWatchEvent = "completed" | "failed" | "cancelled" | "interrupted" | "waiting_user";
export interface BridgeWatch {
  id: string;
  requesterConversationId: string;
  requesterScope: string;
  sourceConversationId: string;
  sourceRunId: string;
  target: BridgeTarget;
  events: BridgeWatchEvent[];
  state: "watching" | "pending" | "sending" | "delivered" | "cancelled" | "unknown";
  createdAt: number;
  updatedAt: number;
  event?: BridgeSnapshot;
  error?: string;
  /** Explicit report awaiting delivery; does not subscribe to a source terminal event. */
  report?: string;
}
