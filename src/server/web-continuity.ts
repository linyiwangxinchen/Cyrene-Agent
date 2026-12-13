import type { ChatSession } from "../shared/chat-types";
import { sameCompanionLine, type WebPairCheck } from "../shared/companion-sources";

/** The standalone web store has editable bubbles. Trust only a host-bound run, both message
 * IDs, the current text, their order and a successful terminal snapshot, all in this chat. */
function webChat(session: ChatSession) {
  return session.mode === "chat" && session.identityId == null && !session.purpose && !session.messages.some(m => m.channelSource)
    && new Set(session.messages.map(m => m.id)).size === session.messages.length;
}

export interface WebRunSource {
  runId: string;
  assistantId: string;
}

export function pendingWebUser(session: ChatSession, run: WebRunSource, visible?: string) {
  if (!webChat(session) || !visible?.trim() || !run.runId || !run.assistantId) return;
  const assistant = session.messages.at(-1);
  const user = session.messages.at(-2);
  if (assistant?.id !== run.assistantId || assistant.role !== "model"
    || assistant.runSnapshot?.status !== "running" || assistant.runSnapshot.runId !== run.runId
    || user?.role !== "user" || !user.id || user.content.trim() !== visible.trim()
    || user.attachments?.length || (user.modelContext && user.modelContext.trim() !== visible.trim())) return;
  return user.id;
}

function matchWebPair(session: ChatSession, compare: typeof sameCompanionLine): WebPairCheck {
  if (!webChat(session)) return () => false;
  const indexes = new Map(session.messages.map((m, i) => [m.id, i]));
  const positions = new Map(session.messages.filter(m=>m.role==="user").map((m,i)=>[m.id,i]));
  return ref => {
    const index = indexes.get(ref.assistantEntryId);
    if (!index || !ref.webRunId || ref.conversationId !== session.id) return false;
    const assistant = session.messages[index];
    const user = session.messages[index - 1];
    const run = assistant.runSnapshot;
    const position = positions.get(user.id);
    return position !== undefined && user.role === "user" && user.id === ref.userEntryId && ref.userTurnId === user.id
      && !user.attachments?.length && (!user.modelContext || user.modelContext.trim() === user.content.trim())
      && assistant.role === "model" && !assistant.modelContext && !assistant.toolExecutions?.length
      && run?.status === "terminal" && run.terminalStatus === "success" && run.runId === ref.webRunId
      && compare(user.content, ref.userText) && compare(assistant.content, ref.assistantText) && {position};
  };
}

/** One verifier per request. The relationship store has already checked the recorded
 * and current sharing settings before asking about a different conversation. Resolve
 * IDs only within the host's own store, never from a client-provided list of chats. */
export function webPairVerifier(session: ChatSession, ownerSessions?: () => readonly ChatSession[]): WebPairCheck {
  if (!ownerSessions) return matchWebPair(session, sameCompanionLine);
  const checked = new Map<string, WebPairCheck>();
  let chats: Map<string, ChatSession | null> | undefined;
  return ref => {
    if (!chats) {
      chats = new Map();
      for (const chat of ownerSessions()) chats.set(chat.id, chats.has(chat.id) ? null : chat);
      const target = chats.get(session.id);
      if (!target || !webChat(session) || !webChat(target)) chats.clear();
    }
    const source = chats.get(ref.conversationId);
    if (!source) return false;
    let verify = checked.get(source.id);
    if (!verify) {
      verify = matchWebPair(source, sameCompanionLine);
      checked.set(source.id, verify);
    }
    return verify(ref);
  };
}

/** A long completed turn still belongs in the ordinary log. Only a full,
 * untruncated pair may later pass webPairVerifier as a memory source. */
export function webTurnCommitted(session: ChatSession, source: Parameters<WebPairCheck>[0]) {
  return !!matchWebPair(session, (value, line) => typeof value === "string" && line.length > 0
    && value.trim().replace(/\s+/gu," ") === line)(source);
}
