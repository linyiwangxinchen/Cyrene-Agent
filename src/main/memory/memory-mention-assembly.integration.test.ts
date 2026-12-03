import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildAgentRunOptions, type BuildOptionsDeps } from "../orchestrator/build-options";
import { ConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { closeConversationDatabases } from "../storage/conversation-database-client";
import { prepareMemoryMentions, stageMemoryMentions } from "./memory-mention-policy";
import { buildPersonMemoryContext } from "../social-context/context";
import type { SocialAtom } from "../social-context/types";
import { setMemoryMode } from "./memory-mode";
import { buildHarnessPromptLayers } from "../orchestrator/harness/adapter/prompt-builder";

vi.mock("../chats/conversation-reference", () => ({ includesExternalConversation: () => false }));
const roots: string[] = [];
afterEach(async () => { setMemoryMode("vector"); await closeConversationDatabases(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function deps(root: string, atom: SocialAtom): BuildOptionsDeps {
  return {
    loadModelSettings: () => ({ provider: "test", baseUrl: "https://example.test", model: "m", apiKey: "fixture", memoryMode: "vector" }),
    loadGeneralSettings: () => ({ chatSocialContextEnabled: true }), loadUserProfile: () => ({}),
    buildEnvironmentContext: () => "ENV", buildSkillCatalog: () => "", buildAutoInjectedSkillContext: () => "",
    skillRegistry: { getEnabled: () => [], getEnabledForMode: () => [], getBody: () => null },
    resolveSlashActivation: () => "", buildToneInjection: () => "", buildAlwaysOnContext: async () => "",
    buildRelationshipContext: async () => "", buildSystemPrompt: () => "PERSONA", buildToolSystemPrompt: () => "TOOLS",
    buildSoulSystemBasePrompt: () => "SOUL", readStylePrompt: () => "", resolveSoulSampling: () => ({}),
    toolRegistry: { getEnabled: () => [], getEnabledToolsForMode: () => [] }, normalizeChatMessages: raw => raw as never,
    chatRequestTimeoutMs: 1000,
    buildChatSocialContext: async input => buildPersonMemoryContext(atom.memoryScope === input.memoryScope ? [atom] : [], input.query, { now: Date.now(), timezone: "Asia/Shanghai" }),
    prepareMemoryMentions: input => prepareMemoryMentions(root, input),
  };
}

it("keeps a delivered peer fact in the real prompt while moving only its unsolicited repetition to dynamic background", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-mention-assembly-")); roots.push(root);
  const scope = `peer:${"c".repeat(64)}`, other = `peer:${"d".repeat(64)}`;
  const text = "这次旅行住在松树林旁边的蓝灯旅馆";
  const store = new ConversationTranscriptStore(root), journal = new ConversationJournalService(store);
  await journal.appendUser("peer-source", { id: "channel:source", turnId: "source", revision: 1, text, at: 1000 });
  const atom: SocialAtom = { id: "a", conversationId: "peer-source", memoryScope: scope, sourceEntryId: "channel:source",
    content: text, evidenceQuote: text, evidenceTurnId: "source", type: "long_term", mentionKind: "fact", createdAt: 1000, status: "active" };
  const dependencies = deps(root, atom);
  const run = (recipientScope = scope, current = "想聊聊今天", mode: "chat" | "work" = "chat") => buildAgentRunOptions({
    sessionId: "channel:reply", channel: "wechat", memoryScope: recipientScope, speechScope: recipientScope,
    privateRelationshipContext: true, mode, executionMode: mode,
    currentUser: { turnId: "current", text: current }, modelContext: { messages: [{ role: "user", content: current }], uncertainEffects: [], throughSeq: 0 },
  }, dependencies);
  const first = await run();
  expect(first.options.memoryMentionFacts?.[0]).toMatchObject({ text, disposition: "allowed" });
  await journal.appendUser("channel:reply", { id: "channel:u", turnId: "u", text: "刚刚聊的旅馆", at: 2000 });
  const sink = journal.createRunSink({ conversationId: "channel:reply", runId: "r", assistantTurnId: "a" });
  const assistantEntryId = await sink.appendAssistant({ message: { role: "assistant", content: `${text}，窗外会是怎样的风景呢♪` } });
  await journal.appendPresentationNext("channel:reply", assistantEntryId, "visible", { channelSource: { channel: "wechat", chatType: "private", recipientScope: scope } });
  await stageMemoryMentions(root, { conversationId: "channel:reply", assistantEntryId, recipientScope: scope, facts: first.options.memoryMentionFacts! });
  const generatedOnly = await run();
  expect(generatedOnly.options.memoryMentionFacts?.[0].disposition).toBe("allowed");
  await journal.appendDeliveryReceipt("channel:reply", { assistantTurnId: "a", channel: "wechat", status: "delivered" });
  await closeConversationDatabases();
  const next = await run();
  expect(next.options.memoryMentionFacts?.[0].disposition).toBe("background");
  expect(next.options.soulRuntimeContext).toContain(text);
  expect(next.options.soulRuntimeContext).toContain("若当前原话需要它，仍可直接回应");
  const firstLayers = buildHarnessPromptLayers({ ...first.options, conversationMode: "chat" });
  const nextLayers = buildHarnessPromptLayers({ ...next.options, conversationMode: "chat" });
  expect(nextLayers.stablePrefix).toBe(firstLayers.stablePrefix);
  const explicit = await run(scope, "我现在就想继续聊蓝灯旅馆，你还记得哪些细节？", "work");
  expect(explicit.options.soulRuntimeContext).toContain(text);
  expect(explicit.options.messages.at(-1)?.content).toContain("我现在就想继续聊蓝灯旅馆");
  const unrelated = await run(other);
  expect(unrelated.options.soulRuntimeContext).not.toContain(text);
  expect(unrelated.options.memoryMentionFacts).toEqual([]);
  dependencies.memoryExpressionSourceKeys = async () => new Set([JSON.stringify([atom.conversationId, atom.sourceEntryId])]);
  const protectedExpression = await run();
  expect(protectedExpression.options.memoryMentionFacts).toEqual([]);
  expect(protectedExpression.options.soulRuntimeContext).toContain(text);
  expect(protectedExpression.options.soulRuntimeContext).not.toContain("以下事实最近几轮");
  dependencies.memoryExpressionSourceKeys = undefined;
  delete atom.mentionKind; // legacy/mixed source is not retrospectively classified
  const legacy = await run();
  expect(legacy.options.memoryMentionFacts).toEqual([]);
  expect(legacy.options.soulRuntimeContext).toContain(text);
  const affection = "亲爱的我只想这样安安静静靠在你身边♪";
  await journal.appendUser("peer-source", { id: "affection-source", turnId: "affection", text: affection, at: 4000 });
  Object.assign(atom, { content: affection, evidenceQuote: affection, sourceEntryId: "affection-source", mentionKind: "expression" });
  const affectionate = await run();
  expect(affectionate.options.memoryMentionFacts).toEqual([]);
  expect(affectionate.options.soulRuntimeContext).toContain(affection);
  delete atom.mentionKind;
  const unknownAffection = await run();
  expect(unknownAffection.options.memoryMentionFacts).toEqual([]);
  expect(unknownAffection.options.soulRuntimeContext).toContain(affection);
  setMemoryMode("off");
  const off = await run();
  expect(off.options.memoryMentionFacts).toBeUndefined();
  expect(off.options.soulRuntimeContext).not.toContain(text);
});
