import type { IncomingMessage } from "./types";

/** In-memory controller over individually durable inbox receipts. Never a second inbox. */
export interface ChannelChatBatch {
  messages(): IncomingMessage[];
  refresh(): void;
  hasPending(): boolean;
  /** Synchronous handoff to delivery. A newly arrived correction prevents sealing. */
  seal(): boolean;
  /** Work/tool execution makes automatic reply revision unavailable for this batch. */
  disableRevision(): void;
}
export function isShortChatMessage(message: IncomingMessage): boolean {
  return (message.chatType ?? "private") === "private" && Boolean(message.text.trim())
    && message.text.length <= 800 && !message.attachments?.length && !message.reply && !message.mentions?.length;
}
export function combineChatMessages(messages: IncomingMessage[]): IncomingMessage {
  const latest = messages[messages.length - 1];
  return messages.length === 1 ? latest : { ...latest, text: messages.map(message => message.text).join("\n") };
}
