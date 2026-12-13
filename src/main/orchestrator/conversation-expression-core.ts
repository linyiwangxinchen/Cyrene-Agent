import type { ConversationMode } from "../../shared/chat-types";
import type { CompanionReplyMode } from "../../shared/companion";
import type { RelationshipChannel } from "../relationship/relationship-log-core";
import type { SpeakingMessage } from "./conversation-evidence-core";
import { buildChannelSystem, buildCompanionSpeakingContext, PRIVATE_CHAT_EXPRESSION, SHARED_CHAT_EXPRESSION, TASK_EXPRESSION } from "./expression-context-core";
import { buildVoiceReferenceContext } from "./voice-reference-core";
import { privateConversationAttention, type ConversationAttention } from "./conversation-attention";

/** Production and offline/live synthetic evaluation share exactly this expression layer. */
export function buildConversationExpressionLayers(input: {
  mode: ConversationMode;
  basePrompt: string;
  privateContext: boolean;
  hasCurrentUser: boolean;
  companionChannelChat?: boolean;
  channel?: RelationshipChannel;
  text?: string;
  messages: readonly SpeakingMessage[];
  owner: boolean;
  nickname?: string;
  replyMode?: CompanionReplyMode;
  /** Evaluation ablation only; production uses the default true. */
  voiceReferences?: boolean;
}): { stablePersona: string; speakingContext: string; attention: (options?: ConversationAttention) => string } {
  const chat = input.mode === "chat" || input.companionChannelChat;
  const expression = chat
    ? input.privateContext && input.hasCurrentUser ? PRIVATE_CHAT_EXPRESSION : input.channel && !input.privateContext ? SHARED_CHAT_EXPRESSION : ""
    : "";
  const channel = buildChannelSystem(input.channel);
  const stablePersona = (channel ? channel + "\n\n" : "") + input.basePrompt
    + (expression ? `\n\n${expression}` : "")
    + (expression === PRIVATE_CHAT_EXPRESSION && input.voiceReferences !== false
      ? `\n\n${buildVoiceReferenceContext({ mode: "chat", privateContext: true })}` : "")
    + ((input.mode === "work" || input.mode === "code") && !input.companionChannelChat ? `\n\n${TASK_EXPRESSION}` : "");
  const speakingContext = expression === PRIVATE_CHAT_EXPRESSION && input.text
    ? buildCompanionSpeakingContext({ text: input.text, messages: input.messages, owner: input.owner,
      nickname: input.nickname, channel: input.channel, mode: input.replyMode }) : "";
  const attention = (options?: ConversationAttention) => expression === PRIVATE_CHAT_EXPRESSION && input.text
    ? privateConversationAttention({ text:input.text, messages:input.messages, replyMode:input.replyMode }, options) : "";
  return { stablePersona, speakingContext, attention };
}
