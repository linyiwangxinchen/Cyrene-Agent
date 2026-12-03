import type { ConversationMode } from "../../shared/chat-types";
import type { ChannelId } from "../channels/types";

export type BridgeStatus = "idle" | "running" | "waiting_user" | "completed" | "failed" | "cancelled" | "interrupted";
export interface BridgeSnapshot {
  conversationId: string;
  title: string;
  mode: ConversationMode;
  runId?: string;
  status: BridgeStatus;
  updatedAt: number;
  summary: string;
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
