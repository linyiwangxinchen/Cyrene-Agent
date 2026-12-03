import { app } from "electron";
import path from "node:path";
import { OwnerIdentityStore, isIdentitySharing } from "./owner-identity-store";
import { getChannelConversationBindingStore, type ExternalChannelChat } from "./conversation-binding-store";
import { channelManager } from "./manager";
import type { ChannelId } from "./types";
import type { IdentitySharingResolution, OwnerIdentitySnapshot } from "../../shared/channel-identity";

let store: OwnerIdentityStore | undefined;
export function getOwnerIdentityStore(): OwnerIdentityStore {
  return store ??= new OwnerIdentityStore(path.join(app.getPath("userData"), "channels", "owner-identity-links.json"));
}
/** Error/corrupt consent falls back to this contact only. */
export function resolveIdentitySharing(sourceScope = "owner"): IdentitySharingResolution {
  try { return getOwnerIdentityStore().resolve(sourceScope); }
  catch { return { revision: -1, sourceScope, scopes: { facts: [sourceScope], relationship: [sourceScope], addressing: [sourceScope], expression: [sourceScope] } }; }
}
export function isIdentitySharingCurrent(snapshot: IdentitySharingResolution): boolean {
  try { return getOwnerIdentityStore().isCurrent(snapshot); } catch { return false; }
}
/** Revocation keeps this privacy boundary, so an old unsent draft never becomes history again. */
export function requiresIdentityRecipientIsolation(scope: string): boolean {
  try { return getOwnerIdentityStore().requiresRecipientIsolation(scope); } catch { return true; }
}
export function watchIdentitySharing(snapshot: IdentitySharingResolution, onInvalidated: () => void): () => void {
  let invalidated = false;
  const check = () => {
    if (!invalidated && !isIdentitySharingCurrent(snapshot)) { invalidated = true; onInvalidated(); }
  };
  try {
    const unsubscribe = getOwnerIdentityStore().subscribe(check);
    check();
    return unsubscribe;
  } catch { onInvalidated(); return () => {}; }
}
export interface IdentityLinkDependencies {
  store: OwnerIdentityStore;
  chats(): ExternalChannelChat[];
  account(channel: string): string | undefined;
}
export function createOwnerIdentityApi(deps: IdentityLinkDependencies) {
  const candidates = () => deps.chats().filter(chat => chat.chatType === "private" && chat.accountId
    && /^peer:[a-f0-9]{64}$/.test(chat.recipientScope ?? "") && deps.account(chat.channel) === chat.accountId);
  return {
    list(): OwnerIdentitySnapshot {
      return { ...deps.store.list(), candidates: candidates().map(chat => ({ sessionId: chat.sessionId, channel: chat.channel, label: chat.senderName || chat.chatId })) };
    },
    save(input: unknown): { ok: boolean; error?: string } {
      try {
        const value = input as { sessionId?: unknown; confirmSelf?: unknown; sharing?: unknown };
        if (!value || value.confirmSelf !== true || !isIdentitySharing(value.sharing)) throw new Error("请明确确认这是本人，并选择共享范围");
        const chat = candidates().find(item => item.sessionId === value.sessionId);
        if (!chat) throw new Error("仅可关联当前已验证账号下实际收到消息的私聊；请先从该账号发一条消息");
        deps.store.save({ sessionId: chat.sessionId, peerScope: chat.recipientScope!, channel: chat.channel,
          accountId: chat.accountId!, chatId: chat.chatId, label: chat.senderName || chat.chatId,
          sharing: value.sharing, updatedAt: Date.now() });
        return { ok: true };
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    },
    revoke(sessionId: unknown): { ok: boolean; error?: string } {
      try {
        if (typeof sessionId !== "string" || !sessionId || sessionId.length > 128) throw new Error("关联标识无效");
        deps.store.revoke(sessionId);
        return { ok: true };
      } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
    },
  };
}
export function getOwnerIdentityApi() {
  return createOwnerIdentityApi({ store: getOwnerIdentityStore(), chats: () => getChannelConversationBindingStore().list().externalChats,
    account: channel => channelManager.getAdapter(channel as ChannelId)?.getMemoryAccountId?.() });
}
