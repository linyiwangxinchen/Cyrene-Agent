import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { ChannelDispatcher } from "../channels/dispatcher";
import { createChannelContext } from "../channels/channel-context";
import { createKeyedQueue } from "../channels/keyed-queue";
import { createChannelRateLimiter } from "../channels/rate-limiter";
import { createOutgoingComposer } from "../channels/outgoing-composer";
import type { ChannelsSettings } from "../channels/settings-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { ConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { prepareMemoryMentions, stageMemoryMentions } from "./memory-mention-policy";

const fixture = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({ app: { getPath: () => fixture.root, getAppPath: () => process.cwd(), getName: () => "Cyrene" }, safeStorage: { isEncryptionAvailable: () => false } }));
vi.mock("../channels/message-log", () => ({ appendLog: vi.fn(), reloadLogFromDisk: vi.fn() }));
vi.mock("../channels/history-log", () => ({ appendHistory: vi.fn(), migrateHistory: vi.fn() }));

it("confirms only after the real dispatcher failure is followed by a durable recovery receipt", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-mention-delivery-")); fixture.root = root;
  const scope = `peer:${"e".repeat(64)}`, text = "那趟旅行住在松树林旁边的蓝灯旅馆";
  const store = new ConversationTranscriptStore(root), journal = new ConversationJournalService(store);
  let assistantTurnId = "", runId = "";
  try {
    await journal.appendUser("source", { id: "source-user", turnId: "source-turn", text, at: 1000 });
    const facts = [{ text, kind: "fact" as const, sources: [{ conversationId: "source", messageId: "source-user" }] }];
    const prepare = () => prepareMemoryMentions(root, { recipientScope: scope, facts });
    const send = vi.fn(async () => {
      const visible = (await journal.readProjection("bound")).messages.at(-1)!;
      expect(visible.content).toBe(text);
      expect(visible.channelSource?.recipientScope).toBe(scope);
      expect((await prepare()).facts[0].disposition).toBe("allowed");
      return { ok: false as const, error: "PARTIAL_DELIVERY" };
    });
    const dispatcher = new ChannelDispatcher({
      queue: createKeyedQueue({ maxPendingPerKey: 4 }),
      limiter: createChannelRateLimiter({ limits: { perUser: 100, perChannel: 100 } }),
      context: createChannelContext({ resolveBoundConversationId: () => "bound", isConversationAvailable: async () => true, migrateHistory: async () => undefined }),
      journal, composer: createOutgoingComposer(), delivery: { send }, resolveTrustedRecipientScope: () => scope,
      loadSettings: () => ({ ttsEnabled: false, stickerEnabled: false, mirrorToDesktop: true } as ChannelsSettings),
      loadGeneralSettings: () => ({}),
      buildAndRunAgent: async (_msg, input) => {
        assistantTurnId = input.assistantTurnId; runId = input.runId;
        const prepared = await prepare();
        const assistantEntryId = await input.transcriptSink!.appendAssistant({ message: { role: "assistant", content: text } });
        await stageMemoryMentions(root, { conversationId: input.target.conversationId, assistantEntryId, recipientScope: scope, facts: prepared.facts });
        return { text, sticker: null };
      },
    });
    expect(await dispatcher.handleIncoming({ channel: "wechat", chatType: "private", senderId: "fixture", chatId: "fixture",
      accountId: "fixture-account", text: "旅馆那件事呢", messageId: "incoming", at: new Date(2000) })).toBeNull();
    expect(send).toHaveBeenCalledOnce();
    expect((await prepare()).facts[0].disposition).toBe("allowed");
    await closeConversationDatabases();
    const recovered = new ConversationJournalService(new ConversationTranscriptStore(root));
    await recovered.appendDeliveryReceipt("bound", { assistantTurnId, channel: "wechat", status: "delivered", revision: 3, runId });
    expect((await prepare()).facts[0].disposition).toBe("background");
    expect(send).toHaveBeenCalledOnce(); // a receipt does not send the payload again
  } finally {
    await closeConversationDatabases();
    fs.rmSync(root, { recursive: true, force: true }); fixture.root = "";
  }
});
