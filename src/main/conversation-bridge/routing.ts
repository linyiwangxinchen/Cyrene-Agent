import { app, BrowserWindow } from "electron";
import { IPC } from "../../shared/ipc-channels";
import type { ChatSessionMeta } from "../../shared/chat-types";
import type { OwnerIdentityLink } from "../../shared/channel-identity";
import type { MobileMessageSegmentationMode } from "../../shared/preferences";
import * as chats from "../chats/chats-store";
import { getChannelConversationBindingStore, type ChannelConversationBindingSnapshot } from "../channels/conversation-binding-store";
import { getOwnerIdentityStore } from "../channels/owner-identity-links";
import { channelManager, type ChannelManager } from "../channels/manager";
import { getChannelRecoveryStore, type ChannelRecoveryStore } from "../channels/recovery-store";
import { resumeChannelDelivery } from "../channels/delivery-service";
import { buildCapabilityTextParts } from "../channels/capability-text";
import type { ChannelId } from "../channels/types";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import type { ToolContext } from "../orchestrator/tools/registry/tool-context";
import { getTaskSessionStore } from "../tasks/task-session-store";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { loadGeneralSettings } from "../settings/settings-facade";
import { BRIDGE_CHANNELS, type BridgeTarget } from "./types";

type Session = Pick<ChatSessionMeta, "id" | "title" | "purpose"> & { mode?: ChatSessionMeta["mode"] };
export interface BridgeRoutingDependencies {
  listSessions(): Promise<Session[]>;
  getSession(id: string): Promise<Session | null>;
  isTaskSession(id: string): Promise<boolean>;
  taskSessionIds?(): Promise<ReadonlySet<string>>;
  bindings(): ChannelConversationBindingSnapshot;
  identities(): OwnerIdentityLink[];
  subscribeIdentity(listener: () => void): () => void;
  manager: Pick<ChannelManager, "getAdapter">;
  recovery(): ChannelRecoveryStore | undefined;
  journal(): ConversationJournalService;
  segmentation(): MobileMessageSegmentationMode;
  broadcast(): void;
}
export interface BridgeDeliveryGuard {
  signal?: AbortSignal;
  canContinue?: () => boolean | Promise<boolean>;
}

const CHANNELS: readonly string[] = BRIDGE_CHANNELS;
const MODES: readonly string[] = ["chat", "work", "code", "learn"];
const frozenFields = ["id", "kind", "conversationId", "channel", "sessionId", "targetId", "accountId", "recipientScope", "identityUpdatedAt", "bindingUpdatedAt"] as const;
const matches = (left: BridgeTarget, right: BridgeTarget) => frozenFields.every(key => left[key] === right[key]);

/** Only host-issued targets cross this boundary. A conversation binding is not owner consent. */
export function createBridgeRouting(deps: BridgeRoutingDependencies) {
  function channelTargets(snapshot = deps.bindings()): BridgeTarget[] {
    const links = deps.identities().filter(link => {
      if (!CHANNELS.includes(link.channel) || !link.sharing.facts || !link.accountId) return false;
      const chat = snapshot.externalChats.find(item => item.sessionId === link.sessionId);
      const activeAccount = deps.manager.getAdapter(link.channel as ChannelId)?.getMemoryAccountId?.();
      // The observed scope authenticates the sender. Some providers use a separate chat ID for delivery.
      // An unavailable connection does not revoke the stored grant. Delivery still requires the active account.
      return chat?.chatType === "private" && chat.channel === link.channel && chat.chatId === link.chatId
        && chat.accountId === link.accountId && chat.recipientScope === link.peerScope
        && (activeAccount === undefined || activeAccount === link.accountId);
    });
    return links.flatMap(link => {
      const binding = snapshot.bindings.find(item => item.sessionId === link.sessionId);
      // A shared transcript must never become a bridge into a third party or group.
      if (binding && snapshot.bindings.some(item => item.conversationId === binding.conversationId
        && !links.some(owner => owner.sessionId === item.sessionId))) return [];
      return [{ id: `channel:${link.sessionId}`, label: link.label, kind: "channel" as const,
        conversationId: binding?.conversationId ?? link.sessionId, channel: link.channel as ChannelId,
        sessionId: link.sessionId, targetId: link.chatId, accountId: link.accountId, recipientScope: link.peerScope,
        identityUpdatedAt: link.updatedAt, ...(binding ? { bindingUpdatedAt: binding.updatedAt } : {}) }];
    });
  }

  function isLocalSession(session: Session, snapshot: ChannelConversationBindingSnapshot): boolean {
    return !session.purpose && MODES.includes(session.mode ?? "work") && !session.id.startsWith("channel:")
      && !snapshot.externalChats.some(chat => chat.sessionId === session.id);
  }

  function isOrdinary(session: Session, snapshot = deps.bindings()): boolean {
    return isLocalSession(session, snapshot) && !snapshot.bindings.some(binding => binding.conversationId === session.id);
  }

  async function validConversation(id: string): Promise<boolean> {
    const session = await deps.getSession(id);
    return Boolean(session && !await deps.isTaskSession(id) && isOrdinary(session));
  }

  async function validateBridgeTarget(target: BridgeTarget): Promise<boolean> {
    try {
      if (target.kind === "conversation") return matches(target, {
        id: `conversation:${target.conversationId}`, kind: "conversation", conversationId: target.conversationId, label: target.label,
      }) && await validConversation(target.conversationId);
      if (target.kind !== "channel" || !channelTargets().some(current => matches(target, current))) return false;
      if (await deps.isTaskSession(target.conversationId)) return false;
      if (target.bindingUpdatedAt !== undefined) {
        const session = await deps.getSession(target.conversationId);
        if (!session || session.purpose || !MODES.includes(session.mode ?? "work")) return false;
      }
      // Consent/account/binding can change while the SQLite reads above are pending.
      return channelTargets().some(current => matches(target, current));
    } catch { return false; }
  }

  async function isBridgeContextOwner(ctx: ToolContext): Promise<boolean> {
    try {
      if (!ctx.conversationId) return false;
      if (!ctx.channelContext) {
        if (ctx.memoryScope && ctx.memoryScope !== "owner") return false;
        const session = await deps.getSession(ctx.conversationId);
        if (!session || await deps.isTaskSession(session.id)) return false;
        const snapshot = deps.bindings();
        if (!isLocalSession(session, snapshot)) return false;
        // A Work session shared only with the verified owner can request delivery.
        // It is still addressed through its channel routes.
        return isOrdinary(session, snapshot) || channelTargets(snapshot).some(target => target.conversationId === session.id);
      }
      const source = ctx.channelContext;
      if (source.chatType !== "private") return false;
      const target = channelTargets().find(item => item.channel === source.channel && item.sessionId === source.sessionId
        && item.targetId === source.targetId && item.recipientScope === ctx.memoryScope
        && item.conversationId === ctx.conversationId);
      return Boolean(target && await validateBridgeTarget(target));
    } catch { return false; }
  }

  /** Reconstruct only from current host records, never from a persisted model-supplied address. */
  async function resolveBridgeRequesterContext(conversationId: string, scope: string): Promise<ToolContext | null> {
    try {
      if (scope === "owner") {
        const ctx: ToolContext = { userQuery: "", conversationId, memoryScope: scope };
        return await isBridgeContextOwner(ctx) ? ctx : null;
      }
      const candidates = channelTargets().filter(target => target.conversationId === conversationId && target.recipientScope === scope);
      if (candidates.length !== 1) return null;
      const target = candidates[0];
      const ctx: ToolContext = { userQuery: "", conversationId, memoryScope: scope,
        channelContext: { channel: target.channel!, targetId: target.targetId!, sessionId: target.sessionId!, conversationId, chatType: "private" } };
      return await isBridgeContextOwner(ctx) ? ctx : null;
    } catch { return null; }
  }

  async function listBridgeTargets(ctx: ToolContext): Promise<BridgeTarget[]> {
    if (!await isBridgeContextOwner(ctx)) return [];
    const result: BridgeTarget[] = [];
    const [sessions, taskIds] = await Promise.all([deps.listSessions(), deps.taskSessionIds?.()]);
    const snapshot = deps.bindings();
    for (const session of sessions) {
      if (!isOrdinary(session, snapshot) || (taskIds ? taskIds.has(session.id) : await deps.isTaskSession(session.id))) continue;
      result.push({ id: `conversation:${session.id}`, kind: "conversation", conversationId: session.id, label: session.title });
    }
    for (const target of channelTargets()) if (await validateBridgeTarget(target)) result.push(target);
    // Do not return the owner's target names to a revoked/changed source.
    if (!await isBridgeContextOwner(ctx)) return [];
    const latestBindings = deps.bindings();
    return result.filter(target => target.kind === "channel"
      ? channelTargets().some(current => matches(target, current))
      : isOrdinary({ id: target.conversationId, title: target.label, mode: "chat" }, latestBindings));
  }

  async function deliverBridgeNotification(target: BridgeTarget, text: string, operationId: string, guard: BridgeDeliveryGuard = {}): Promise<"delivered" | "pending" | "unknown"> {
    if (!operationId.startsWith("bridge:") || operationId.length > 512 || /[\u0000-\u001f\u007f]/.test(operationId)) throw new Error("bridge_invalid_operation_id");
    if (!text.trim()) throw new Error("bridge_empty_notification");
    const runId = operationId;
    const assistantTurnId = `${operationId}:assistant`;
    const journal = deps.journal();
    const recovery = target.kind === "channel" ? deps.recovery() : undefined;
    const controller = new AbortController();
    const current = () => {
      try { return target.kind === "conversation"
        ? isOrdinary({ id: target.conversationId, title: target.label, mode: "chat" })
        : channelTargets().some(value => matches(value, target)); } catch { return false; }
    };
    const checkSource = async () => {
      controller.signal.throwIfAborted();
      try {
        if (guard.canContinue && !await guard.canContinue()) throw new Error("bridge_requester_changed");
      } catch { controller.abort(new Error("bridge_requester_changed")); }
      controller.signal.throwIfAborted();
    };
    const check = async () => {
      controller.signal.throwIfAborted();
      if (!await validateBridgeTarget(target)) throw new Error("bridge_target_changed");
      await checkSource();
      if (!current()) throw new Error("bridge_target_changed");
    };
    const abort = () => controller.abort(guard.signal?.reason);
    guard.signal?.addEventListener("abort", abort, { once: true });
    if (guard.signal?.aborted) abort();
    const unsubscribe = deps.subscribeIdentity(() => {
      if (!current()) controller.abort(new Error("bridge_target_changed"));
      else void checkSource().catch(() => {});
    });
    try {
      await check();
      // Never fall back to an unjournaled/untracked send during startup or shutdown.
      if (target.kind === "channel" && !recovery) return "pending";
      const existing = recovery?.get(operationId);
      if (existing && (existing.kind !== "outbox" || existing.message.targetId !== target.targetId
        || existing.channel !== target.channel || existing.conversationId !== target.conversationId
        || existing.assistantTurnId !== assistantTurnId || existing.runId !== runId
        || existing.message.parts.some(part => part.kind !== "text"))) throw new Error("bridge_operation_conflict");
      await journal.appendBridgeNotification(target.conversationId, { runId, assistantTurnId, text,
        ...(target.kind === "channel" ? { channelSource: { channel: target.channel!, chatType: "private" as const, recipientScope: target.recipientScope } } : {}),
      });
      await check();
      if (target.kind === "conversation") { deps.broadcast(); return "delivered"; }
      const channel = target.channel!;
      const adapter = deps.manager.getAdapter(channel);
      if (!adapter && !existing) return "pending";
      // The canonical append rejects changed text; retry the persisted parts even after settings change.
      recovery!.prepareOutbox(existing?.message ?? { channel, chatType: "private", targetId: target.targetId!,
        parts: buildCapabilityTextParts(text, adapter?.capability.maxTextLength, deps.segmentation()) },
      { operationId, conversationId: target.conversationId, assistantTurnId, runId }, channel === "qq" ? target.accountId : undefined);
      const guardedManager: Pick<ChannelManager, "getAdapter"> = { getAdapter(channelId) {
        const actual = deps.manager.getAdapter(channelId);
        if (!actual) return undefined;
        const accountReady = () => deps.manager.getAdapter(channelId) === actual && actual.getMemoryAccountId?.() === target.accountId;
        // The channel contract's canContinue is synchronous. Await the source authority
        // at the last boundary before each real transport call without weakening that contract.
        return {
          getStatus: () => accountReady() ? actual.getStatus() : { enabled: true, phase: "offline", message: "等待原渠道账号连接" },
          getMemoryAccountId: () => actual.getMemoryAccountId?.(),
          send: async (message, options) => {
            try { await check(); } catch {
              return { ok: false, error: "bridge_authorization_changed", deliveryState: "failed" };
            }
            if (!accountReady() || actual.getStatus().phase !== "running") {
              return { ok: false, error: "channel_offline", deliveryState: "failed" };
            }
            return actual.send(message, { ...options, canContinue: () => current() && accountReady() });
          },
        } as typeof actual;
      } };
      const result = await resumeChannelDelivery(guardedManager, recovery!, operationId, { signal: controller.signal, canContinue: current,
        operationId, conversationId: target.conversationId, assistantTurnId, runId });
      const updated = recovery!.get(operationId);
      await check();
      await journal.appendDeliveryReceipt(target.conversationId, { assistantTurnId, channel: target.channel!, runId,
        status: result.ok ? "delivered" : "failed", ...(!result.ok ? { errorCode: result.status === "unknown" ? "DELIVERY_UNCONFIRMED" : result.error } : {}),
        revision: Math.max(3, updated?.updatedAt ?? Date.now()) });
      await check();
      deps.broadcast();
      if (result.ok) return "delivered";
      if (result.status === "unknown") return "unknown";
      if (result.status === "cancelled" || !current()) throw new Error("bridge_target_changed");
      return "pending";
    } finally {
      unsubscribe();
      guard.signal?.removeEventListener("abort", abort);
      if (controller.signal.aborted && recovery?.get(operationId)) recovery.cancel(operationId);
    }
  }

  return { listBridgeTargets, isBridgeContextOwner, resolveBridgeRequesterContext, validateBridgeTarget, deliverBridgeNotification };
}

function defaultRouting() {
  const root = app.getPath("userData");
  return createBridgeRouting({
    listSessions: () => chats.listSessions(), getSession: id => chats.getSessionRecord(id),
    isTaskSession: async id => Boolean(await getTaskSessionStore(root).get(id)),
    taskSessionIds: async () => new Set(await getConversationDatabase(root).call<string[]>("tasks.ids")),
    bindings: () => getChannelConversationBindingStore().list(), identities: () => getOwnerIdentityStore().list().links,
    subscribeIdentity: listener => getOwnerIdentityStore().subscribe(listener), manager: channelManager,
    recovery: getChannelRecoveryStore,
    journal: () => new ConversationJournalService(getConversationTranscriptStore(root)),
    segmentation: () => loadGeneralSettings().mobileMessageSegmentation,
    broadcast: () => { for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) try { window.webContents.send(IPC.CHATS_CHANGED); } catch { /* Closing windows do not undo delivery. */ }
    } },
  });
}
export const listBridgeTargets = (ctx: ToolContext) => defaultRouting().listBridgeTargets(ctx);
export const isBridgeContextOwner = (ctx: ToolContext) => defaultRouting().isBridgeContextOwner(ctx);
export const resolveBridgeRequesterContext = (conversationId: string, scope: string) => defaultRouting().resolveBridgeRequesterContext(conversationId, scope);
export const validateBridgeTarget = (target: BridgeTarget) => defaultRouting().validateBridgeTarget(target);
export const deliverBridgeNotification = (target: BridgeTarget, text: string, operationId: string, guard?: BridgeDeliveryGuard) => defaultRouting().deliverBridgeNotification(target, text, operationId, guard);
