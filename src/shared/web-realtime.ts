import { IPC } from "./ipc-channels";

/** Only browsers opting into this WebSocket subprotocol keep an in-memory event cursor. */
export const REALTIME_PROTOCOL = "cyrene.realtime.v1";
export const RESUME_WINDOW_MS = 90_000;
export const HEARTBEAT_MS = 15_000;

// Store the original acknowledgement, never a copy of a command to execute on reconnection.
const TURN_CHANNELS = new Set<string>([
  IPC.AGUI_RUN, IPC.CHATS_PENDING_ENQUEUE, IPC.CHATS_PENDING_CLAIM, IPC.CHATS_PENDING_COMPLETE_DISPATCH,
  IPC.CHATS_PENDING_ADJUST,
]);

export function hasTurnReceipt(operation: string, channel?: string): boolean {
  return operation === "invoke" && typeof channel === "string" && TURN_CHANNELS.has(channel);
}
