import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChannelDispatcher, type DispatcherDeps } from "./dispatcher";
import { DurableChannelInbox } from "./durable-inbox";
import { ChannelRecoveryStore, type ChannelInboxRecord } from "./recovery-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { ConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { createChannelContext, makeSessionId } from "./channel-context";
import { createKeyedQueue } from "./keyed-queue";
import { createOutgoingComposer } from "./outgoing-composer";
import { createChannelDeliveryService } from "./delivery-service";
import type { IncomingMessage } from "./types";
import type { ChannelsSettings } from "./settings-store";
import { OwnerIdentityStore } from "./owner-identity-store";
const identity = vi.hoisted(() => ({ revision: 1, store: undefined as OwnerIdentityStore | undefined }));
vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd() } }));
vi.mock("./message-log", () => ({ appendLog: vi.fn() }));
vi.mock("./owner-identity-links", () => ({
  resolveIdentitySharing: (sourceScope: string) => identity.store?.resolve(sourceScope) ?? ({ sourceScope, revision: identity.revision, scopes: { facts: [sourceScope, "owner"], relationship: [sourceScope], addressing: [sourceScope], expression: [sourceScope] } }),
  isIdentitySharingCurrent: (snapshot: import("../../shared/channel-identity").IdentitySharingResolution) => identity.store ? identity.store.isCurrent(snapshot) : snapshot.revision === identity.revision,
  requiresIdentityRecipientIsolation: (scope: string) => identity.store?.requiresRecipientIsolation(scope) ?? true,
  watchIdentitySharing: (snapshot: import("../../shared/channel-identity").IdentitySharingResolution, invalidated: () => void) => {
    const check = () => { if (identity.store && !identity.store.isCurrent(snapshot)) invalidated(); };
    const unsubscribe = identity.store?.subscribe(check) ?? (() => {}); check(); return unsubscribe;
  },
}));
const directories: string[] = [];
afterEach(async () => { identity.store = undefined; await closeConversationDatabases(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const message = (text: string, messageId: string, extra: Partial<IncomingMessage> = {}): IncomingMessage => ({ channel: "wechat", accountId: "bot", senderId: "self", chatId: "self", chatType: "private", text, messageId, at: new Date(1), ...extra });
const gate = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };
function fixture(options: { pure?: boolean; run?: DispatcherDeps["buildAndRunAgent"]; guarded?: boolean } = {}) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "cyrene-burst-")); directories.push(directory);
  const recovery = new ChannelRecoveryStore(path.join(directory, "receipts"));
  const transcript = new ConversationTranscriptStore(directory);
  const journal = new ConversationJournalService(transcript);
  const send = vi.fn(async () => ({ ok: true }));
  const manager = { getAdapter: () => ({ getStatus: () => ({ enabled: true, phase: "running" }), send }) } as any;
  const run = vi.fn<DispatcherDeps["buildAndRunAgent"]>(options.run ?? (async (msg, input) => {
    const text = `回复：${msg.text}`;
    await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: text } });
    return { text, sticker: null };
  }));
  const dispatcher: ChannelDispatcher = new ChannelDispatcher({ queue: createKeyedQueue(), limiter: { reconfigure() {}, tryConsume: () => true },
    context: createChannelContext({ migrateHistory() {} }), journal, composer: createOutgoingComposer(), delivery: createChannelDeliveryService(manager, recovery), buildAndRunAgent: run,
    loadSettings: () => ({ ttsEnabled: false, stickerEnabled: false, mirrorToDesktop: false, rateLimitPerUser: 100, rateLimitPerChannel: 100 } as ChannelsSettings),
    loadGeneralSettings: () => ({}), isControlAllowed: () => true, cancelPending: (msg, includeRunning) => inbox.cancelPending(msg, includeRunning),
    ...(options.guarded ? { resolveTrustedRecipientScope: () => `peer:${"a".repeat(64)}` } : {}),
  });
  const inbox: DurableChannelInbox = new DurableChannelInbox({ store: recovery, isEnabled: () => true, isPureChat: () => options.pure !== false, chatDebounceMs: 10,
    captureContext: msg => dispatcher.captureDispatchContext(msg), process: (msg, context, onFailure, canContinue, batch) => dispatcher.handleIncoming(msg, { context, onFailure, canContinue, batch }),
  });
  return { directory, inbox, recovery, journal, transcript, run, send };
}
it("merges a short burst into one understanding while preserving each journal source and transport receipt", async () => {
  const f = fixture();
  await Promise.all([f.inbox.handleIncoming(message("今天有点累", "a")), f.inbox.handleIncoming(message("想和你待一会儿", "b"))]);
  expect(f.run).toHaveBeenCalledOnce(); expect(f.run.mock.calls[0][0].text).toBe("今天有点累\n想和你待一会儿"); expect(f.send).toHaveBeenCalledOnce();
  const projection = await f.journal.readProjection(makeSessionId("wechat", "self"));
  expect(projection.messages.filter(item => item.role === "user").map(item => item.content)).toEqual(["今天有点累", "想和你待一会儿"]);
  const records = f.recovery.list().filter((item): item is ChannelInboxRecord => item.kind === "inbox");
  expect(records).toHaveLength(2); expect(records.every(item => item.status === "completed")).toBe(true);
  await f.inbox.handleIncoming(message("今天有点累", "a")); await f.inbox.handleIncoming(message("想和你待一会儿", "b"));
  expect(f.run).toHaveBeenCalledOnce(); expect(f.send).toHaveBeenCalledOnce();
});
it("replaces an unsent pure Chat draft after a correction and keeps old output only in the audit", async () => {
  const started = gate(), release = gate(); let calls = 0;
  const f = fixture({ run: async (msg, input) => {
    if (++calls === 1) { started.resolve(); await release.promise; }
    const text = calls === 1 ? "旧草稿" : `更新：${msg.text}`;
    await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: text } });
    return { text, sticker: null };
  } });
  const first = f.inbox.handleIncoming(message("明天见", "a")); await started.promise;
  const second = f.inbox.handleIncoming(message("不对，后天见", "b")); await new Promise(resolve => setTimeout(resolve, 2)); release.resolve();
  await Promise.all([first, second]);
  expect(f.run).toHaveBeenCalledTimes(2); expect(f.send).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[1][0].text).toBe("明天见\n不对，后天见");
  expect(JSON.stringify(f.run.mock.calls[1][1].modelContext.messages)).not.toContain("旧草稿");
  const projection = await f.journal.readProjection(makeSessionId("wechat", "self"));
  expect(projection.messages.filter(item => item.role === "model")).toHaveLength(1);
  expect((await f.transcript.readAuditEntries(makeSessionId("wechat", "self"))).some(item => item.kind === "turn_rewind")).toBe(true);
});
it.each(["work", "tool-start"])("does not automatically repeat %s when another message arrives", async mode => {
  const started = gate(), release = gate(); let calls = 0;
  const f = fixture({ pure: mode !== "work", run: async (msg, input) => {
    if (++calls === 1) { if (mode === "tool-start") input.onExecutionStarted?.(); started.resolve(); await release.promise; }
    await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: msg.text } }); return { text: msg.text, sticker: null };
  } });
  const first = f.inbox.handleIncoming(message("处理这份文件", "a")); await started.promise;
  const second = f.inbox.handleIncoming(message("再看下一份", "b")); release.resolve(); await Promise.all([first, second]);
  expect(f.run.mock.calls.map(call => call[0].text)).toEqual(["处理这份文件", "再看下一份"]); expect(f.send).toHaveBeenCalledTimes(2);
  expect((await f.transcript.readAuditEntries(makeSessionId("wechat", "self"))).some(item => item.kind === "turn_rewind")).toBe(false);
});
it("handles stop immediately through the durable entry while an actual model run is waiting", async () => {
  const started = gate(), release = gate(); let aborted = false;
  const f = fixture({ pure: false, run: async (_msg, input) => { input.signal?.addEventListener("abort", () => { aborted = true; }); started.resolve(); await release.promise; return { text: "已停止", sticker: null }; } });
  const first = f.inbox.handleIncoming(message("执行任务", "a")); await started.promise;
  await f.inbox.handleIncoming(message("/stop", "stop")); expect(aborted).toBe(true);
  expect(f.send).toHaveBeenCalledOnce(); release.resolve(); await first;
});
it("does not resume an interrupted batch via a queued follower after a crash", async () => {
  const f = fixture(); const context = { sessionId: makeSessionId("wechat", "self"), boundConversationId: null };
  const a = f.recovery.accept(message("第一句", "a"), context).record; const b = f.recovery.accept(message("第二句", "b"), context).record;
  f.recovery.claimChatBatch(a.id, [a.id, b.id]); f.recovery.setInboxStatus(a.id, "running");
  f.recovery.recoverInterrupted(); await f.inbox.recoverQueued(); await new Promise(resolve => setTimeout(resolve, 20));
  expect(f.run).not.toHaveBeenCalled(); expect(f.recovery.get(a.id)).toMatchObject({ status: "unknown" });
  await expect(f.inbox.retry(b.id, true)).rejects.toThrow("首条");
});
it("blocks old shared context from delivery when self sharing is revoked during generation", async () => {
  const f = fixture({ guarded: true, run: async (_msg, input) => { identity.revision++; await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: "shared fact" } }); return { text: "shared fact", sticker: null }; } });
  await f.inbox.handleIncoming(message("还记得吗", "a")); expect(f.send).not.toHaveBeenCalled();
  expect(f.recovery.list().filter(item => item.kind === "inbox")[0]).toMatchObject({ status: "failed", error: "channel_context_or_identity_sharing_changed" });
});
it("retains delivered peer replies but excludes revoked unsent Work output and tool details from the next model view", async () => {
  let round = 0;
  const f = fixture({ pure: false, guarded: true, run: async (_msg, input) => {
    if (++round === 1) {
      await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: "已送达的本联系人回复" } });
      return { text: "已送达的本联系人回复", sticker: null };
    }
    if (round === 2) {
      input.onExecutionStarted!();
      const assistantEntryId = await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: "UNSENT_PRIVATE_DRAFT", toolCalls: [{ id: "effect", name: "write_file", arguments: '{"private":"PRIVATE_TOOL_ARGS"}' }] } });
      await input.transcriptSink!.appendToolStarted!({ assistantEntryId, toolCallId: "effect", toolName: "write_file", sideEffect: "idempotent_mutation", fingerprint: "fixture-effect" });
      await input.transcriptSink!.appendToolResult({ assistantEntryId, message: { role: "tool", toolCallId: "effect", name: "write_file", content: "PRIVATE_TOOL_RESULT" }, outcome: "success" });
      identity.store!.revoke("self-link");
      return { text: "UNSENT_PRIVATE_DRAFT", sticker: null };
    }
    const context = JSON.stringify(input.modelContext.messages);
    expect(context).toContain("已送达的本联系人回复");
    expect(context).not.toContain("UNSENT_PRIVATE_DRAFT"); expect(context).not.toContain("PRIVATE_TOOL_ARGS"); expect(context).not.toContain("PRIVATE_TOOL_RESULT");
    expect(context).toContain("未投递不等于未执行");
    await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: "已隔离旧上下文" } });
    return { text: "已隔离旧上下文", sticker: null };
  } });
  identity.store = new OwnerIdentityStore(path.join(f.directory, "owner-links.json"));
  identity.store.save({ sessionId: "self-link", peerScope: `peer:${"a".repeat(64)}`, channel: "wechat", accountId: "bot", chatId: "self", label: "本人", sharing: { facts: true, relationship: true, addressing: false, expression: false }, updatedAt: 1 });
  await f.inbox.handleIncoming(message("先聊一句", "a"));
  await f.inbox.handleIncoming(message("执行一次已授权操作", "b"));
  expect(f.send).toHaveBeenCalledOnce();
  identity.store = new OwnerIdentityStore(path.join(f.directory, "owner-links.json"));
  await f.inbox.handleIncoming(message("接着聊", "c"));
  expect(f.send).toHaveBeenCalledTimes(2); expect(f.run).toHaveBeenCalledTimes(3);
  const audit = await f.transcript.readAuditEntries(makeSessionId("wechat", "self"));
  expect(audit.some(entry => entry.kind === "tool_started")).toBe(true); expect(audit.some(entry => entry.kind === "turn_rewind")).toBe(false);
});
