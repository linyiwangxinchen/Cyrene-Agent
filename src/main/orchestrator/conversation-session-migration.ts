/** 会话导入由数据库线程一次提交；此适配器仅组合元信息与投影。 */
import * as chatsStore from "../chats/chats-store";
import type { ChatMessage, ChatSession, ChatSessionRecordV2 } from "../../shared/chat-types";
import { ConversationJournalService } from "./conversation-journal-service";
import { getConversationTranscriptStore, type ConversationTranscriptStore } from "./conversation-transcript-store";
import { ConversationStoreError } from "../storage/conversation-store-error";
type MigrationSessionStore = Pick<typeof chatsStore, "getSessionRecord">;
export interface ConversationSessionMigrationOptions {
  journal: ConversationJournalService;
  store: ConversationTranscriptStore;
  sessionStore?: MigrationSessionStore;
}
export interface ComposedSessionPage {
  session: Omit<ChatSession, "messages"> & {
    messageCount: number;
  };
  messages: ChatMessage[];
  hasMore: boolean;
  nextBefore: number | null;
}
export class ConversationSessionMigration {
  private readonly sessionStore: MigrationSessionStore;
  constructor(private readonly options: ConversationSessionMigrationOptions) {
    this.sessionStore = options.sessionStore ?? chatsStore;
  }
  getJournal(): ConversationJournalService { return this.options.journal; }
  async ensureConversationMigrated(id: string): Promise<ChatSessionRecordV2 | null> {
    const record = await this.sessionStore.getSessionRecord(id);
    if (!record)
      return null;
    if (record.schemaVersion !== 2)
      throw new ConversationStoreError("CONVERSATION_STORE_INTEGRITY_ERROR", { source: "unimported_session" });
    return record;
  }
  /** 页面退出后仍由主进程结算。只校正展示快照，不重发模型请求或覆盖已提交的正文。 */
  private async restoreTaskStatus(record: ChatSessionRecordV2, messages: ChatMessage[]): Promise<void> {
    if (record.mode === "chat") return;
    const pending = messages.filter(message => message.role === "model" && !message.compaction
      && (!message.runSnapshot || message.runSnapshot.status === "running" || message.runSnapshot.status === "waiting_user"));
    if (!pending.length) return;
    const refs = pending.map(message => ({ messageId: message.id, runId: message.runSnapshot?.runId }));
    const results = await this.options.store.terminalSnapshots(record.id, refs);
    const receipts = new Map(results.map(({ messageId, ...receipt }) => [messageId, receipt]));
    for (const message of pending) {
      const receipt = receipts.get(message.id);
      if (!receipt) continue; // 进程崩溃遗留的 interrupted 仍走原有恢复流程。
      message.runSnapshot = { ...message.runSnapshot, ...receipt, status: "terminal" };
      if (message.runActivity) message.runActivity = { ...message.runActivity, completedAt: receipt.updatedAt, activeReasoningStartedAt: undefined };
    }
  }
  async loadComposedSession(id: string): Promise<ChatSession | null> {
    const record = await this.ensureConversationMigrated(id);
    if (!record)
      return null;
    const { messages } = await this.options.journal.readProjection(id);
    await this.restoreTaskStatus(record, messages);
    return chatsStore.composeSession(record, messages);
  }
  async loadComposedSessionPage(id: string, before: number | null, limit: number): Promise<ComposedSessionPage | null> {
    const record = await this.ensureConversationMigrated(id);
    if (!record)
      return null;
    const page = await this.options.journal.readProjectionPage(id, before, limit);
    await this.restoreTaskStatus(record, page.messages);
    const pageRecord = before === null ? record : { ...record,
      pendingMessages: record.pendingMessages?.filter((item) => item.adjustAcceptedAt === undefined) };
    const { messages, ...session } = chatsStore.composeSession(pageRecord, page.messages);
    return { session: { ...session, messageCount: page.messageCount }, messages, hasMore: page.hasMore, nextBefore: page.nextBefore };
  }
  reconcilePendingDispatch(id: string): Promise<boolean> { return chatsStore.reconcilePendingDispatch(id); }
  async claimPendingMessage(id: string, expectedHead?: string): Promise<chatsStore.ClaimPendingResult> {
    await this.ensureConversationMigrated(id);
    const claimed = await chatsStore.claimPendingMessage(id, expectedHead);
    if (!claimed.ok || !claimed.claimed)
      return claimed;
    const session = await this.loadComposedSession(id);
    return session ? { ...claimed, session } : claimed;
  }
}
export function createConversationSessionMigration(root: string, sessionStore: MigrationSessionStore = chatsStore): ConversationSessionMigration {
  const store = getConversationTranscriptStore(root);
  return new ConversationSessionMigration({ journal: new ConversationJournalService(store), store, sessionStore });
}
export function composeMigratedSession(record: ChatSessionRecordV2, messages: ChatSession["messages"]): ChatSession {
  return chatsStore.composeSession(record, messages);
}
