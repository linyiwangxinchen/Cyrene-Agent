import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeneralSettings } from "../settings/general-settings";
import type { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import type { ProactiveLifecycle } from "./proactive-lifecycle";
import type { ProactiveTriggerController, ProactiveTriggerDependencies } from "./proactive-trigger";
import type { InitiativeOpportunity } from "./initiative-opportunities";
import type { AmphoreusView } from "../../shared/amphoreus-world";
import type { ChatMessage, ChatMessageChannelSource } from "../../shared/chat-types";
import { createDefaultProactiveState } from "./proactive-policy";
import { amphoreusView, createAmphoreusState, reconcileAmphoreus } from "../amphoreus-world/engine";
import { createDefaultXilianWorldData } from "../../shared/xilian-world";

const mocks = vi.hoisted(() => ({
  root: "", loadState: vi.fn(), saveState: vi.fn(), runModel: vi.fn(),
  power: null as unknown as EventEmitter,
  paused: false, innerLifeEnabled: true, proactiveLifeEnabled: true, world: null as unknown as AmphoreusView,
  deps: null as unknown as ProactiveTriggerDependencies,
  controller: null as unknown as ProactiveTriggerController,
  route: { available: false, reason: "channel_offline" } as any,
  history: [] as Array<{ id?:string; role: "user" | "model"; at: number; content: string; channelSource?: ChatMessageChannelSource; runSnapshot?: ChatMessage["runSnapshot"] }>,
  continuity: vi.fn(), sendThread:vi.fn(), receiveThread:vi.fn(),
}));
vi.mock("electron", () => ({ app: { getPath: () => mocks.root }, get powerMonitor() { return mocks.power; } }));
vi.mock("../chats/chats-store", () => ({ listSessions: async () => [], getSessionRecord: async () => null, getOrCreateSessionByPurpose: async () => ({ id: "fixture-proactive" }) }));
vi.mock("../chats/chats-ipc", () => ({ broadcastChatsChanged: vi.fn() }));
vi.mock("../channels/init", () => ({ setChannelsConversationLifecycle: vi.fn() }));
vi.mock("../channels/manager", () => ({ channelManager: {} }));
vi.mock("../channels/proactive-delivery", () => ({ getProactiveChannelAvailability: () => mocks.route, sendProactiveChannelMessage: mocks.sendThread }));
vi.mock("../orchestrator", () => ({ buildAlwaysOnContext: async () => "", buildMemoryInjection: async () => "" }));
vi.mock("../prompts/prompt-loader", () => ({ loadPromptFile: () => "" }));
vi.mock("../persona/persona-spec", async original => ({
  ...await original<typeof import("../persona/persona-spec")>(), buildPersonaContractPrompt: () => "测试人格",
}));
vi.mock("../relationship/relationship-log", () => ({
  getRelationshipStore: () => ({ getControls: () => ({ revision: 1, paused: mocks.paused }), getContinuity:mocks.continuity,
    getState: async () => ({ relationshipState: { paused: mocks.paused, innerLifeEnabled: true, proactiveLifeEnabled: true, recordHistory: true } }),
    getVerifiedExpressionPolicy: async () => ({ preferences:{}, blockedExpressions:[], style:[] }),
    snapshot: async () => ({ revision: 1, relationship: { paused: mocks.paused, innerLifeEnabled: mocks.innerLifeEnabled, proactiveLifeEnabled: mocks.proactiveLifeEnabled, recordHistory:true,
      sharedGoals: [], milestones: [] }, followups: [] }) }),
  buildRelationshipContext: async () => "", recordCompanionEvent: async () => undefined,
}));
vi.mock("../settings/model-settings", async original => ({
  ...await original<typeof import("../settings/model-settings")>(),
  loadModelSettings: () => ({ apiKey: "fixture-key", provider: "fixture", baseUrl: "https://example.test/v1", model: "fixture-model" }),
}));
vi.mock("../settings-store", () => ({ loadUserProfile: () => ({ timezone: "Asia/Shanghai" }) }));
vi.mock("../xilian-world/world-store", () => ({ getSharedXilianWorldStore: () => ({
  advance: () => ({ worldDate: "2026-11-17", seasonId: "翁法罗斯", activeArcId: "fixture" }),
  queryTimeline: () => [], worldView: () => ({ amphoreus: mocks.world }),
}) }));
vi.mock("../amphoreus-world/runtime", () => ({ createAmphoreusRuntime: () => ({ start: vi.fn(), stop: vi.fn(), setNarrativeEnabled: vi.fn() }) }));
vi.mock("./proactive-state-store", () => ({ loadProactiveState: mocks.loadState, saveProactiveState: mocks.saveState }));
vi.mock("./proactive-model", () => ({ runProactiveModel: mocks.runModel }));
vi.mock("./proactive-trigger", async original => {
  const actual = await original<typeof import("./proactive-trigger")>();
  return { ...actual, createProactiveTrigger: (deps: ProactiveTriggerDependencies) => {
    mocks.deps = deps; mocks.controller = actual.createProactiveTrigger(deps); return mocks.controller;
  } };
});
import { createProactiveLifecycle } from "./proactive-lifecycle";
import { createInMemoryCompanionStateService, type CompanionStateService } from "../companion/companion-state-service";
import { InitiativeOpportunityStore } from "./initiative-opportunities";
import { relatedConversationOpportunity } from "./world-initiative";
import { normalizePluginObservation } from "./plugin-observation";
import { buildCapabilityTextParts } from "../channels/capability-text";
import { pluginPromptRegistry } from "../../plugins/prompts";
import { getConversationDatabase } from "../storage/conversation-database-client";
import type { SocialAtom } from "../social-context/types";
import { memoryFollowupOpportunities } from "./memory-initiative";
import { REPLY_FOLLOWUP_SOURCE } from "./reply-followup";
import { CONTINUITY_SOURCE } from "./continuity-opportunity";

const NOW = Date.UTC(2026, 10, 17, 2);
const minute = 60_000;
const appendAssistant = vi.fn(async () => "assistant-fixture");
const appendPresentationNext = vi.fn(async () => undefined);
let lifecycle: ProactiveLifecycle;
let random: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks(); vi.useFakeTimers(); vi.setSystemTime(NOW);
  mocks.root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-initiative-integration-"));
  mocks.power = new EventEmitter(); mocks.paused = false;
  mocks.innerLifeEnabled = true; mocks.proactiveLifeEnabled = true;
  mocks.world = amphoreusView(createAmphoreusState(NOW), NOW, "Asia/Shanghai");
  mocks.world.personal!.currentActivity = { residentId: "cyrene", activity: "study", title: "专心阅读手头的记录",
    startsAt: NOW - minute, endsAt: NOW + 6 * 3_600_000, source: "routine", eventId: "study:one", locationId: "okhema" };
  let state = createDefaultProactiveState();
  mocks.loadState.mockImplementation(() => structuredClone(state));
  mocks.saveState.mockImplementation(next => { state = structuredClone(next); });
  mocks.sendThread.mockReset();
  mocks.route = { available: false, reason: "channel_offline" };
  mocks.history = [];
  mocks.continuity.mockReset();
  mocks.runModel.mockReset().mockResolvedValue({kind:"hold",resumeOn:"evidence_change"});
  random = vi.spyOn(Math, "random").mockReturnValue(0.5);
});
afterEach(async () => {
  pluginPromptRegistry.clear();
  lifecycle?.stopProactiveTrigger(); vi.clearAllTimers(); vi.useRealTimers(); random.mockRestore();
  // Real mention preparation opens the CTA worker even when the journal is mocked.
  await getConversationDatabase(mocks.root).close();
  fs.rmSync(mocks.root, { recursive: true, force: true });
});
function setup(patch: Partial<GeneralSettings> = {}, listPersonMemory?: () => SocialAtom[], companionStateService?: CompanionStateService) {
  const settings = { proactiveChatMode: "on", proactiveDeliveryTarget: "local", proactiveDailyLimit: 20,
    proactiveDensity: "active", proactiveTargetScore: 60, ...patch } as GeneralSettings;
  lifecycle = createProactiveLifecycle({ loadGeneralSettings: () => settings, listPersonMemory, companionStateService,
    conversationJournal: {
      readProjection: async (id: string) => ({ messages: id === "bound" ? mocks.history : [] }),
      createRunSink: () => ({ appendAssistant }),
      appendDeliveryReceipt:mocks.receiveThread,
      appendPresentationNext,
    } as unknown as ConversationJournalService });
  lifecycle.initializeProactiveChatService(); lifecycle.initializeProactiveTrigger();
  return settings;
}
function addKnownStory(at = NOW) {
  const change = { id: "knowledge:cyrene:story:1", eventId: "story", version: 1, residentId: "cyrene", kind: "experienced" as const,
    occurredAt: at, knownAt: at, text: "整理书页时找到一张旧书签", source: "事件结算", locationId: "okhema" };
  mocks.world.personal!.changes = [change];
  mocks.world.personal!.experiences = [{ id: "memory:story", eventId: change.eventId, at: change.knownAt, kind: change.kind,
    text: change.text, source: change.source, locationId: change.locationId }];
}
function entries(): InitiativeOpportunity[] {
  const file = path.join(mocks.root, "initiative-opportunities.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).entries : [];
}

it.each(["hold", "drop", "send"] as const)("没有 momentId 的生活愿望按实际投递结果结算 %s", async decision => {
  const service = createInMemoryCompanionStateService();
  random.mockReturnValue(0.9999);
  addKnownStory();
  setup({}, undefined, service);
  await tick(NOW);
  const before = await service.getSnapshot();
  const wish = before.desires.find(item => item.source === "initiative");
  expect(wish?.status).toBe("active");
  expect(JSON.stringify(before)).not.toContain("旧书签");
  expect(mocks.runModel).not.toHaveBeenCalled();
  mocks.runModel.mockResolvedValue(decision === "send" ? { kind: "send", text: "翻书的时候，掉出来一张旧书签。" }
    : { kind: decision, reason: "fixture", resumeOn: "user_message" });
  await tick(NOW + minute);
  const status = decision === "hold" ? "deferred" : decision === "drop" ? "cancelled" : "satisfied";
  // The journal commits first. The optional projection is outside the delivery transaction.
  await vi.waitFor(async () => {
    const outcome = await service.getSnapshot();
    expect(outcome.desires.find(item => item.id === wish?.id)?.status).toBe(status);
    expect(outcome.initiative.pendingMomentIds).toEqual([]);
  });
  expect(appendAssistant).toHaveBeenCalledTimes(decision === "send" ? 1 : 0);
});

it("recovers a failed proactive generation after cooldown without requiring an incoming message", async () => {
  random.mockReturnValue(0.9999);
  addKnownStory();
  mocks.runModel.mockResolvedValueOnce({ kind: "error", reason: "timeout" })
    .mockResolvedValue({ kind: "hold", resumeOn: "evidence_change" });
  setup();
  await tick(NOW);
  await tick(NOW + minute);
  expect(mocks.runModel).toHaveBeenCalledOnce();
  expect(mocks.runModel.mock.calls[0][0].timeoutMs).toBe(300_000);
  expect(lifecycle.getProactiveStatus()).toMatchObject({ retryAt: NOW + 31 * minute, failureReason: "timeout" });
  expect(entries().find(entry => entry.source === "amphoreus")).toMatchObject({ status: "held", retryCount: 1 });
  await tick(NOW + 30 * minute);
  expect(mocks.runModel).toHaveBeenCalledOnce();
  await tick(NOW + 31 * minute);
  expect(mocks.runModel).toHaveBeenCalledTimes(2);
  expect(lifecycle.getProactiveStatus().failureReason).toBeUndefined();
  expect(mocks.loadState().lastProactiveAt).toBeNull();
  expect(appendAssistant).not.toHaveBeenCalled();
});
async function tick(now: number) { vi.setSystemTime(now); await mocks.controller.evaluateNow("integration"); }

describe("an older shared topic in the live proactive pipeline", () => {
  const scope = "peer:active-user";
  const source = {channel:"wechat",chatType:"private",recipientScope:scope} as const;
  const note = "我特地给你准备了个惊喜，晚点再说。";
  const turns = [
    { conversation:"bound",id:"pair1",userEntryId:"u1",at:NOW-5*60*minute,user:note,assistant:"好好奇啊，会不会是你画的？" },
    { conversation:"bound",id:"pair2",userEntryId:"u2",at:NOW-4*60*minute,user:"有只猫在看我。",assistant:"它在等你开门吗？" },
    { conversation:"bound",id:"pair3",userEntryId:"u3",at:NOW-2*60*minute,user:"它跑掉啦。",assistant:"怕你也跟着跑呢。" },
  ];
  const active = { enabled:true,allowContact:true,spontaneous:true,storyRecall:true,habits:true,tastes:[],turns };
  function prepare(){
    mocks.route = { available:true, recipient:{ conversationId:"bound",sessionId:"session-wechat",targetId:"fixture",
      updatedAt:NOW,recipientScope:scope,bindingUpdatedAt:NOW } };
    mocks.continuity.mockResolvedValue(active);
    mocks.history = turns.flatMap(t=>[
      {id:t.userEntryId,role:"user" as const,at:t.at-minute,content:t.user,channelSource:source},
      {id:t.id,role:"model" as const,at:t.at,content:t.assistant,channelSource:source},
    ]);
    random.mockReturnValue(0.9999);
    setup({proactiveDeliveryTarget:"wechat"});
  }
  it("identifies the exact conversation again and never persists the quote in its candidate",async()=>{
    prepare();
    await tick(NOW); await tick(NOW+minute);
    expect(mocks.continuity).toHaveBeenCalledWith(expect.objectContaining({scope,conversationId:"bound",channel:"wechat",memory:true,localOnly:true}));
    const row=entries().find(e=>e.source===CONTINUITY_SOURCE);
    expect(row).toMatchObject({status:"held",conversationId:"bound"});
    expect(JSON.stringify(entries())).not.toContain(note);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.runModel.mock.calls[0][0].messages)).toContain("[还惦记着的那件小事]");
    expect(appendAssistant).not.toHaveBeenCalled();
    lifecycle.stopProactiveTrigger();
    setup({proactiveDeliveryTarget:"wechat"});
    await tick(NOW+2*minute); await tick(NOW+3*minute);
    expect(mocks.runModel.mock.calls.filter(([req])=>JSON.stringify(req.messages).includes("[还惦记着的那件小事]"))).toHaveLength(1);
    expect(entries().filter(e=>e.source===CONTINUITY_SOURCE)).toHaveLength(1);
  });
  it.each(["after-plan","after-compose","changed-recipient","revocation"])("drops the question at %s, even without a lifecycle event",async phase=>{
    prepare();
    const clear = () => mocks.history.push({id:"u4",role:"user",at:Date.now(),content:"不问了。",channelSource:source});
    mocks.runModel.mockImplementationOnce(async()=>{
      if(phase==="after-plan")clear();
      if(phase==="changed-recipient")mocks.route.recipient.recipientScope="peer:other-user";
      if(phase==="revocation")mocks.continuity.mockResolvedValue({...active,turns:[]});
      return {kind:"send",text:"提提之前那个惊喜"};
    }).mockImplementationOnce(async()=>{
      if(phase==="after-compose")clear();
      return {kind:"send",text:"现在可以揭晓了吗？"};
    });
    await tick(NOW); await tick(NOW+minute);
    expect(mocks.runModel).toHaveBeenCalledTimes(phase==="after-compose"?2:1);
    if(phase==="after-compose") expect(JSON.stringify(mocks.runModel.mock.calls[1][0].messages)).toContain("[还惦记着的那件小事]");
    expect(appendAssistant).not.toHaveBeenCalled();
    expect(mocks.sendThread).not.toHaveBeenCalled();
    expect(mocks.loadState().unansweredCount).toBe(0);
  });
  it("commits at most once in the bound chat and stores no quote in the opportunity",async()=>{
    prepare();
    mocks.runModel.mockResolvedValueOnce({kind:"send",text:"想问那件没揭晓的小事。"})
      .mockResolvedValueOnce({kind:"send",text:"那个……现在可以看了吗？"});
    mocks.sendThread.mockImplementation(async input => input.canContinue()
      ? {kind:"committed",deliveredParts:1,totalParts:1} : {kind:"cancelled",reason:"stale_epoch"});
    await tick(NOW);await tick(NOW+minute);
    expect(mocks.sendThread).toHaveBeenCalledWith(expect.objectContaining({channel:"wechat",
      recipient:expect.objectContaining({conversationId:"bound"}),text:"那个……现在可以看了吗？"}));
    expect(mocks.receiveThread).toHaveBeenCalledWith("bound",expect.objectContaining({status:"delivered"}));
    expect(entries().find(e=>e.source===CONTINUITY_SOURCE)?.status).toBe("sent");
    expect(JSON.stringify(entries())).not.toContain(note);
    expect(mocks.loadState().unansweredCount).toBe(1);
    lifecycle.stopProactiveTrigger();
    setup({proactiveDeliveryTarget:"wechat"});
    await tick(NOW+2*minute);await tick(NOW+3*minute);
    expect(mocks.sendThread).toHaveBeenCalledOnce();
  });
});

describe("ordinary private reply follow-ups through the production trigger", () => {
  const source = { channel: "wechat", chatType: "private", recipientScope: "wechat:followup-owner" } as const;
  function prepare() {
    mocks.route = { available: true, recipient: { conversationId: "bound", sessionId: "channel:wechat:followup", targetId: "fixture",
      updatedAt: NOW, recipientScope: source.recipientScope, bindingUpdatedAt: NOW } };
    mocks.history = [
      { role: "user", content: "这段剧情我没看懂", at: NOW - minute, channelSource: source },
      { role: "model", content: "哪一段呀？", at: NOW, channelSource: source },
    ];
    random.mockReturnValue(0.9999);
    setup({ proactiveDeliveryTarget: "wechat" });
    lifecycle.proactiveConversationLifecycle.onConversationEnded();
  }

  it("considers a question after an ordinary answer and keeps a held gap held across a restart", async () => {
    prepare();
    await tick(NOW + 14 * minute);
    expect(entries().some(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toBe(false);
    await tick(NOW + 15 * minute);
    await tick(NOW + 16 * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.runModel.mock.calls[0][0].messages)).toContain("[本轮接话追问]");
    expect(entries().find(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toMatchObject({ status: "held", conversationId: "bound", replyBurden: "question" });
    lifecycle.stopProactiveTrigger();
    setup({ proactiveDeliveryTarget: "wechat" });
    await tick(NOW + 17 * minute); await tick(NOW + 18 * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
  });

  it.each(["我先去开会", "晚安～", "好哒♪"])("does not manufacture a follow-up after %s", content => {
    prepare(); mocks.history[0].content = content;
    return tick(NOW + 15 * minute).then(() => {
      expect(entries().some(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toBe(false);
      expect(mocks.runModel).not.toHaveBeenCalled();
    });
  });

  it.each([
    { status: "running" }, { status: "waiting_user" }, { status: "interrupted" },
    { status: "terminal", terminalStatus: "cancelled" },
    { status: "terminal", terminalStatus: "timeout" },
    { status: "terminal", terminalStatus: "runtime_error" },
  ] as const)("does not ask why the user went quiet when her own reply was unfinished: %j", async snapshot => {
    prepare();
    mocks.history[1].runSnapshot = { ...snapshot, runId: "ordinary-reply", updatedAt: NOW };
    await tick(NOW + 15 * minute); await tick(NOW + 16 * minute);
    expect(entries().some(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toBe(false);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("starts the waiting period when the ordinary reply finishes, including long tool runs", async () => {
    prepare();
    mocks.history[1].runSnapshot = { runId: "ordinary-reply", status: "terminal", terminalStatus: "success", updatedAt: NOW + 10 * minute };
    vi.setSystemTime(NOW + 10 * minute);
    lifecycle.proactiveConversationLifecycle.onConversationEnded();
    await tick(NOW + 20 * minute);
    expect(entries().some(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toBe(false);
    await tick(NOW + 25 * minute); await tick(NOW + 26 * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    expect(entries().find(entry => entry.source === REPLY_FOLLOWUP_SOURCE)?.occurredAt).toBe(NOW + 25 * minute);
  });

  it.each(["group", "other-recipient"])("does not borrow %s history for a private follow-up", scenario => {
    prepare();
    mocks.history = mocks.history.map(turn => ({ ...turn, channelSource: scenario === "group"
      ? { ...source, chatType: "group" } : { ...source, recipientScope: "wechat:someone-else" } }));
    return tick(NOW + 15 * minute).then(() => expect(entries().some(entry => entry.source === REPLY_FOLLOWUP_SOURCE)).toBe(false));
  });

  it.each(["回来了", ""])("cancels a composed question when a new user turn arrives, including media-only turns: %j", content => {
    prepare();
    mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "接着刚才的剧情问一句" }).mockImplementationOnce(async () => {
      mocks.history.push({ role: "user", content, at: Date.now(), channelSource: source });
      // Deliberately omit the lifecycle callback: the commit must reread the journal too.
      return { kind: "send", text: "突然忙起来啦？" };
    });
    return tick(NOW + 15 * minute).then(() => tick(NOW + 16 * minute)).then(() => {
      expect(mocks.runModel).toHaveBeenCalledTimes(2);
      expect(appendAssistant).not.toHaveBeenCalled();
      expect(mocks.loadState().unansweredCount).toBe(0);
      expect(lifecycle.getProactiveStatus().lastOutcome?.reason).toBe("reply_followup_changed");
    });
  });

  it("rejects a changed conversation after selection before asking the model", async () => {
    prepare();
    await tick(NOW + 15 * minute); vi.setSystemTime(NOW + 16 * minute);
    const snapshot = mocks.deps.getRuntimeSnapshot();
    const selected = await mocks.deps.getAdditionalCandidates!({ now: Date.now(), timezone: "Asia/Shanghai", localDate: "2026-11-17", localHour: 10, localMinute: 16,
      snapshot, state: mocks.loadState(), weather: null, previousIdleSec: null, activeSessionStartedAt: null, conversationLastActivity: NOW });
    expect(selected[0]?.sceneId).toBe(REPLY_FOLLOWUP_SOURCE);
    mocks.history.push({ role: "user", content: "我刚回来", at: Date.now(), channelSource: source });
    await lifecycle.getProactiveChatService()!.evaluateCandidate(selected[0]);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("delivers to the original private Chat, carries the follow-up instructions into composition, and does not repeat after restarting", async () => {
    const chats = await import("../chats/chats-store");
    const listing = vi.spyOn(chats, "listSessions").mockResolvedValue([{ id: "recent-work", mode: "work" }, { id: "bound", mode: "chat" }] as Awaited<ReturnType<typeof chats.listSessions>>);
    const record = vi.spyOn(chats, "getSessionRecord").mockResolvedValue({ id: "bound", mode: "chat" } as Awaited<ReturnType<typeof chats.getSessionRecord>>);
    try {
      prepare();
      lifecycle.stopProactiveTrigger();
      mocks.history = mocks.history.map(({ channelSource: _source, ...turn }) => turn);
      setup({ proactiveDeliveryTarget: "local" });
      mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "接着聊刚才的剧情" }).mockResolvedValueOnce({ kind: "send", text: "突然忙起来啦？" });
      await tick(NOW + 15 * minute); await tick(NOW + 16 * minute);
      expect(appendPresentationNext).toHaveBeenCalledWith("bound", "assistant-fixture", expect.any(String), expect.objectContaining({ content: "突然忙起来啦？" }));
      expect(JSON.stringify(mocks.runModel.mock.calls[1][0].messages)).toContain("[本轮接话追问]");
      expect(entries().find(entry => entry.source === REPLY_FOLLOWUP_SOURCE)?.status).toBe("sent");
      lifecycle.stopProactiveTrigger();
      setup({ proactiveDeliveryTarget: "local" });
      await tick(NOW + 17 * minute); await tick(NOW + 18 * minute);
      expect(appendAssistant).toHaveBeenCalledOnce();
    } finally { listing.mockRestore(); record.mockRestore(); }
  });
});

describe("Bilibili video shares in the shared lifecycle", () => {
  const bvid = "BV1TqCMBGExu";
  const run = "4f823177-8290-459e-a6e7-b6307f872adb";
  const source = "https://www.bilibili.com/video/" + bvid;
  const title = "一段字幕剪辑";
  const summary = "剪辑把字幕从一行拆成两行。片尾又把字幕缩成一行，接着说了配色。";
  const clip = { text: "这句停一下再出下一行。", from: 30 };
  const say = "它还特意停了一拍，像在憋包袱。";

  it("does not initiate a second share after the detail already came up in the same chat", async ()=>{
    random.mockReturnValue(0.99);
    setup({companionPluginSharingEnabled:true});
    mocks.history = [
      {role:"user",at:NOW-30*minute,content:"你有什么想说的？"},
      {role:"model",at:NOW-29*minute,content:"那条《一段字幕剪辑》里，字幕也能卖关子呀。"},
    ];
    lifecycle.enqueueCompanionMoment(normalizePluginObservation("bili-garden","interesting-item",{
      eventId:run+":"+bvid,occurredAt:NOW-40*minute,bvid,title,summary,clip,conversationId:"bound",
    })!);
    mocks.runModel.mockResolvedValue({kind:"send",text:"倒着再读一读♪"});
    for (let n=0;n<6;n++) await tick(NOW+n*minute);
    expect(mocks.runModel).not.toHaveBeenCalled();
    expect(appendAssistant).not.toHaveBeenCalled();
  });

  it.each(["current", "legacy"] as const)("composes and persists the canonical link for a %s queued video", async mode => {
    random.mockReturnValue(0.99);
    setup({ companionPluginSharingEnabled: true });
    if (mode === "legacy") {
      lifecycle.enqueueCompanionMoment({ id: "plugin:bili-garden:" + run + ":" + bvid, kind: "share", source: "plugin",
        pluginId: "bili-garden", occurredAt: NOW, summary: [title, summary, source].join("\n") });
    } else {
      const moment = normalizePluginObservation("bili-garden", "interesting-item", { eventId: run + ":" + bvid, occurredAt: NOW, bvid, title, summary, clip, say });
      expect(moment).not.toBeNull();
      lifecycle.enqueueCompanionMoment(moment!);
    }
    const plan = "聊聊字幕那处停顿，原片链接还没核实";
    const prose = "它卡着停顿才弹出下一行字幕，有点俏皮♪";
    mocks.runModel
      .mockResolvedValueOnce({ kind: "send", text: plan })
      .mockResolvedValueOnce({ kind: "send", text: prose + "，原片链接还没核实。" });
    for (let minuteIndex = 0; minuteIndex <= 5 && mocks.runModel.mock.calls.length < 2; minuteIndex++) {
      await tick(NOW + minuteIndex * minute);
    }
    expect(mocks.runModel).toHaveBeenCalledTimes(2);
    for (const [call] of mocks.runModel.mock.calls) {
      const messages = call.messages.map((message: { content: string }) => message.content).join("\n");
      expect(messages).toContain(source);
      if (mode === "legacy") expect(messages).toContain(summary);
      else expect(messages).not.toContain(summary);
      expect(messages).toContain("省去逐条复述、剧情梗概和评语");
      expect(messages).not.toContain("链接还没核实");
      if (mode === "current") {
        expect(messages).toContain(clip.text);
        const evidence = messages.split("\n").find((line: string) => line.startsWith('{"title":'));
        expect(evidence).not.toContain(say);
        expect(messages).toContain("不能作证");
        if (call.parse === "message") expect(messages).not.toContain(say);
        else expect(messages).toContain(say);
      } else {
        expect(messages).not.toContain(say);
      }
    }
    const [decisionCall, composeCall] = mocks.runModel.mock.calls.map(([call]) => call);
    expect(decisionCall.parse).toBeUndefined();
    expect(decisionCall.messages[0].content).toContain("计划只记这个分享点和你想说的感受");
    expect(composeCall.parse).toBe("message");
    expect(composeCall.messages.at(-1).content).toContain("你们上一句的语气");
    expect(composeCall.messages.at(-1).content).toContain("直接分享你的想法，别用问句收尾");
    expect(composeCall.messages.at(-1).content).not.toContain("不用回");
    const sent = prose + "\n\n" + source;
    expect(appendAssistant).toHaveBeenCalledOnce();
    expect(appendAssistant).toHaveBeenCalledWith({ message: { role: "assistant", content: sent }, roundId: "proactive" });
    expect(appendPresentationNext.mock.calls[0]).toContainEqual(expect.objectContaining({ content: sent }));
    expect(buildCapabilityTextParts(sent, 2048, "natural")).toEqual([
      { kind: "text", text: prose }, { kind: "text", text: source },
    ]);
  });

  it.each([true,false])("rewrites a digest once and only sends the personal line if present (%s)", async natural => {
    random.mockReturnValue(0.99);
    setup({ companionPluginSharingEnabled: true });
    lifecycle.enqueueCompanionMoment(normalizePluginObservation("bili-garden", "interesting-item", {
      eventId: run + ":" + bvid, occurredAt: NOW, bvid, title, summary, clip,
    })!);
    const line = "这字幕还知道停下来等我一下，怪有礼貌的♪";
    mocks.runModel.mockResolvedValueOnce({kind:"send",text:"想聊字幕停下来的那一刻"})
      .mockResolvedValueOnce({kind:"send",text:summary})
      .mockResolvedValueOnce({kind:"send",text:natural ? line : "本期介绍了字幕剪辑方法。"});
    for (let i = 0; i <= 5 && mocks.runModel.mock.calls.length < 3; i++) await tick(NOW + i * minute);
    expect(mocks.runModel).toHaveBeenCalledTimes(3);
    expect(appendAssistant).toHaveBeenCalledTimes(natural ? 1 : 0);
    if (natural) expect(appendAssistant).toHaveBeenCalledWith({message:{role:"assistant",content:line+"\n\n"+source},roundId:"proactive"});
  });
  it("does not compose or send a source link when the planning model drops the video", async () => {
    random.mockReturnValue(0.99);
    setup({ companionPluginSharingEnabled: true });
    lifecycle.enqueueCompanionMoment(normalizePluginObservation("bili-garden", "interesting-item", {
      eventId: run + ":" + bvid, occurredAt: NOW, bvid, title, summary,
    })!);
    mocks.runModel.mockResolvedValueOnce({ kind: "drop" });
    for (let minuteIndex = 0; minuteIndex <= 5 && !mocks.runModel.mock.calls.length; minuteIndex++) {
      await tick(NOW + minuteIndex * minute);
    }
    expect(mocks.runModel).toHaveBeenCalledOnce();
    expect(appendAssistant).not.toHaveBeenCalled();
  });

  it("does not send a bare source link when the composer returns only a link disclaimer", async () => {
    random.mockReturnValue(0.99);
    setup({ companionPluginSharingEnabled: true });
    lifecycle.enqueueCompanionMoment(normalizePluginObservation("bili-garden", "interesting-item", {
      eventId: run + ":" + bvid, occurredAt: NOW, bvid, title, summary,
    })!);
    mocks.runModel
      .mockResolvedValueOnce({ kind: "send", text: "聊聊字幕那处停顿" })
      .mockResolvedValueOnce({ kind: "send", text: "原片链接还没核实。" });
    for (let minuteIndex = 0; minuteIndex <= 5 && mocks.runModel.mock.calls.length < 2; minuteIndex++) {
      await tick(NOW + minuteIndex * minute);
    }
    expect(mocks.runModel).toHaveBeenCalledTimes(2);
    expect(appendAssistant).not.toHaveBeenCalled();
  });

  it.each(["disabled", "allowed", "revoked"] as const)("handles a %s expression source in the actual proactive pipeline", async mode => {
    random.mockReturnValue(0.99);
    const settings = setup({ companionPluginSharingEnabled: true, proactiveExpressionSources: mode === "disabled" ? [] : ["bili-garden"] });
    pluginPromptRegistry.register("bili-garden", {
      id: "expressions",
      provide: () => "",
      listExpressionEvidence: () => [bvid, "BV1xx411c7mD"].map((id, index) => ({
        id: `sample-${index}`, at: NOW, quote: ["先听你说完", "先说说这次进展"][index],
        strategy: "acknowledge",
        source: { kind: "video_subtitle", id: `${id}:subtitle:${index}`, unit: id, url: `https://www.bilibili.com/video/${id}` },
      })),
    }, new AbortController().signal, "builtin");
    lifecycle.enqueueCompanionMoment(normalizePluginObservation("bili-garden", "interesting-item", {
      eventId: run + ":" + bvid, occurredAt: NOW, bvid, title, summary,
    })!);
    mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "聊聊字幕那处停顿" })
      .mockImplementationOnce(async () => {
        if (mode === "revoked") settings.proactiveExpressionSources = [];
        return { kind: "send", text: "它停了一下，字幕才接上♪" };
      });
    for (let index = 0; index <= 5 && mocks.runModel.mock.calls.length < 2; index++) {
      await tick(NOW + index * minute);
    }
    const hint = "先接住对方表达的感受或进展";
    expect(mocks.runModel).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mocks.runModel.mock.calls[0][0].messages)).not.toContain(hint);
    expect(JSON.stringify(mocks.runModel.mock.calls[1][0].messages).includes(hint)).toBe(mode !== "disabled");
    expect(appendAssistant).toHaveBeenCalledTimes(mode === "revoked" ? 0 : 1);
  });
});

describe("world initiative in the shared lifecycle", () => {
  const recipientScope = `peer:${"a".repeat(64)}`;
  const channelSource = { channel: "wechat", chatType: "private", recipientScope } as const;
  const boundChannel = () => ({ available: true, recipient: { conversationId: "bound", sessionId: "channel:wechat:fixture", targetId: "fixture", updatedAt: NOW, recipientScope, bindingUpdatedAt: NOW } });

  it("does not journal or deliver a memory follow-up withdrawn during composition", async () => {
    mocks.route = boundChannel();
    const atom: SocialAtom = {
      id: "pending-care", type: "open_loop", status: "active", conversationId: "bound", memoryScope: recipientScope,
      content: "今天要去看一场展览", evidenceQuote: "今天要去看一场展览", evidenceTurnId: "care-turn",
      sourceEntryId: "channel:care-turn", createdAt: NOW - (12 * 60 + 1) * minute,
    };
    setup({ proactiveDeliveryTarget: "wechat" }, () => [atom]);
    const database = getConversationDatabase(mocks.root);
    try {
      await database.call("transcript.append", atom.conversationId, { id: atom.sourceEntryId, kind: "user", turnId: atom.evidenceTurnId,
        revision: 1, at: atom.createdAt, payload: { text: atom.evidenceQuote } });
      const opportunities = memoryFollowupOpportunities([atom], NOW, atom.conversationId);
      const store = new InitiativeOpportunityStore(path.join(mocks.root, "initiative-opportunities.json"), () => 0.99);
      store.select({ now: NOW, opportunities, eligible: true });
      const selected = store.select({ now: NOW + minute, opportunities, eligible: true })!;
      vi.setSystemTime(NOW + minute);
      mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "问问展览怎么样" })
        .mockImplementationOnce(async () => {
          await database.call("transcript.append", atom.conversationId, { id: "withdraw-care-turn", kind: "turn_tombstone", at: Date.now(),
            payload: { targetUserTurnId: atom.evidenceTurnId, reason: "pending_withdrawn" } });
          return { kind: "send", text: "今天的展览看得怎么样？" };
        });

      await lifecycle.getProactiveChatService()!.evaluateCandidate({ sceneId: selected.sceneId!, score: selected.score!, sceneCooldownMs: 0,
        opportunityId: selected.key, sourceEventId: selected.sourceEventId, evidenceVersion: String(selected.evidenceVersion),
        replyBurden: selected.replyBurden, momentSummary: selected.summary });
      expect(mocks.runModel).toHaveBeenCalledTimes(2);
      expect(appendAssistant).not.toHaveBeenCalled();
      expect(lifecycle.getProactiveStatus().lastOutcome).toMatchObject({ state: "blocked", reason: "memory_resolved" });
    } finally {
      await database.close();
    }
  });

  it("takes care from the private conversation and chooses it before equally ready world news", async () => {
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: NOW, content: "我今天有点累", channelSource }];
    random.mockReturnValue(0.99);
    setup({ proactiveDeliveryTarget: "wechat" });
    await tick(NOW);
    await tick(NOW + 19 * minute);
    expect(mocks.runModel).not.toHaveBeenCalled();
    addKnownStory(NOW + 20 * minute);
    await tick(NOW + 20 * minute);
    await tick(NOW + 21 * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    expect(entries().find(entry => entry.source === "user_care")).toMatchObject({ conversationId: "bound", status: "held", occurredAt: NOW });
    expect(entries().find(entry => entry.source === "amphoreus")).toMatchObject({ status: "pending" });
  });

  it("stays quiet for group history and does not revive a disclosure after a newer reply", async () => {
    mocks.route = boundChannel();
    const report = { role: "user" as const, at: NOW, content: "我今天有点累", channelSource };
    mocks.history = [{ ...report, channelSource: { channel: "wechat", chatType: "group" } }];
    random.mockReturnValue(0.99);
    setup({ proactiveDeliveryTarget: "wechat" });
    await tick(NOW);
    expect(entries()).toEqual([]);
    mocks.history = [report];
    await tick(NOW + minute);
    expect(entries().find(entry => entry.source === "user_care")).toMatchObject({ status: "pending" });
    mocks.history.push({ role: "user", at: NOW + 19 * minute, content: "现在好多了", channelSource });
    lifecycle.proactiveConversationLifecycle.onUserMessage();
    await tick(NOW + 20 * minute);
    await tick(NOW + 21 * minute);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it.each(["improved", "again", "interrupt", "pressure"] as const)("rechecks one conversational rewrite in the destination, outcome %s", async (mode) => {
    const chats = await import("../chats/chats-store");
    const listing = vi.spyOn(chats, "listSessions").mockResolvedValue([{ id: "bound", mode: "chat" }] as Awaited<ReturnType<typeof chats.listSessions>>);
    const record = vi.spyOn(chats, "getSessionRecord").mockResolvedValue({ id: "bound", mode: "chat" } as Awaited<ReturnType<typeof chats.getSessionRecord>>);
    const thought = "两个鼓手的话，第二个人是不是也得等四拍才进去呀？";
    try {
      mocks.history = [
        { role: "user", at: NOW - 180 * minute, content: "我最近在学爵士鼓，那首曲子居然有两个鼓手" },
        { role: "model", at: NOW - 145 * minute, content: "难怪节奏那么密。" },
      ];
      random.mockReturnValue(0.9999);
      setup();
      mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "爵士鼓合作" })
        .mockImplementationOnce(async () => {
          if (mode === "interrupt") lifecycle.proactiveConversationLifecycle.onUserMessage();
          return { kind: "send", text: mode === "pressure" ? "怎么又不理我？" : "刚想到鼓手的事，你不用回呀。" };
        })
        .mockResolvedValueOnce({ kind: "send", text: mode === "again" ? "我再想想，先不吵你。" : thought });
      await tick(NOW);
      await tick(NOW + minute);
      expect(entries().find(o => o.source === "companion_presence")?.replyBurden).toBe("question");
      expect(mocks.runModel).toHaveBeenCalledTimes(mode === "interrupt" || mode === "pressure" ? 2 : 3);
      expect(JSON.stringify(mocks.runModel.mock.calls[1][0].messages)).toContain("接着说新的那一点");
      if (mode === "improved") {
        const revision = mocks.runModel.mock.calls[2][0];
        expect(revision.parse).toBe("message");
        expect(revision.messages.at(-1).content).toContain("替对方安排的结尾");
        expect(JSON.stringify(revision.messages)).not.toContain("你不用回呀");
        expect(appendAssistant).toHaveBeenCalledOnce();
        expect(appendPresentationNext).toHaveBeenCalledWith("bound", "assistant-fixture", expect.any(String), expect.objectContaining({ content: thought }));
        expect(mocks.loadState().dailyQuestionCount).toBe(1);
      } else expect(appendAssistant).not.toHaveBeenCalled();
    } finally { listing.mockRestore(); record.mockRestore(); }
  });

  it("can initiate a grounded private conversation after two unanswered messages in active mode", async () => {
    mocks.route = boundChannel();
    mocks.history = [
      { role: "user", at: NOW - 180 * minute, content: "我最近在看星际旅行", channelSource },
      { role: "model", at: NOW - 100 * minute, content: "那个设定确实有意思", channelSource },
    ];
    mocks.saveState({ ...mocks.loadState(), unansweredCount: 2, lastProactiveAt: NOW - 100 * minute });
    random.mockReturnValue(0.9999);
    setup({ proactiveDeliveryTarget: "wechat", proactiveDensity: "active", proactiveDailyLimit: 12 });
    await tick(NOW);
    await tick(NOW + minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const request = JSON.stringify(mocks.runModel.mock.calls[0][0].messages);
    expect(request).toContain("[本轮主动亲近]");
    expect(request).toContain("星际旅行");
    expect(request).toContain("2026-11-17 07:00");
    expect(request).toContain("连续未回复次数：2");
    expect(request).not.toContain("[care_system]");
    await tick(NOW + 2 * minute);
    expect(mocks.runModel.mock.calls.filter(([call]) => JSON.stringify(call.messages).includes("候选场景：companion_presence"))).toHaveLength(1);
    expect(mocks.loadState().unansweredCount).toBe(2);
  });

  it.each(["work", "code", "group"] as const)("keeps %s history out of both associations and unrelated world shares", async scenario => {
    const chats = await import("../chats/chats-store");
    const listing = vi.spyOn(chats, "listSessions").mockResolvedValue([
      { id: "bound", mode: scenario === "group" ? "chat" : scenario },
    ] as Awaited<ReturnType<typeof chats.listSessions>>);
    try {
      const note = "我最近在读书，页边写着那份内部备忘录";
      if (scenario === "group") mocks.history.push({
        role: "user", at: NOW - 4 * minute, content: "群聊的发言", channelSource: { channel: "wechat", chatType: "group" },
      });
      mocks.history.push({ role: "user", at: NOW - 3 * minute, content: note });
      random.mockReturnValue(0.9999);
      addKnownStory(); setup();
      await tick(NOW); await tick(NOW + minute);
      expect(entries().some(entry => entry.source === "shared_interest")).toBe(false);
      expect(mocks.runModel).toHaveBeenCalledOnce();
      expect(JSON.stringify(mocks.runModel.mock.calls[0][0].messages)).not.toContain(note);
    } finally { listing.mockRestore(); }
  });

  it("uses the most recent private Chat even when a Work session was used more recently", async () => {
    const chats = await import("../chats/chats-store");
    const listing = vi.spyOn(chats, "listSessions").mockResolvedValue([
      { id: "recent-work", mode: "work" }, { id: "bound", mode: "chat" },
    ] as Awaited<ReturnType<typeof chats.listSessions>>);
    try {
      mocks.history = [{ role: "user", at: NOW - 60 * minute, content: "我最近在看星际旅行" }];
      setup({ proactiveDensity: "active", proactiveDeliveryTarget: "local" });
      await tick(NOW);
      expect(entries().find(entry => entry.source === "companion_presence")).toMatchObject({ conversationId: "bound" });
      expect(entries().some(entry => entry.conversationId === "recent-work")).toBe(false);
    } finally { listing.mockRestore(); }
  });

  it("keeps offering later contact windows after a model declines an earlier one", async () => {
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: NOW - 180 * minute, content: "我最近在看星际旅行", channelSource }];
    random.mockReturnValue(0.9999);
    mocks.runModel.mockResolvedValue({ kind: "drop" });
    setup({ proactiveDeliveryTarget: "wechat", proactiveDensity: "active", proactiveDailyLimit: 20 });
    for (const offset of [0, 1, 60, 61, 120, 121]) await tick(NOW + offset * minute);
    const attempts = mocks.runModel.mock.calls.filter(([call]) => JSON.stringify(call.messages).includes("候选场景：companion_presence"));
    expect(attempts).toHaveLength(3);
    for (const [call] of attempts) {
      expect(JSON.stringify(call.messages)).not.toContain("不要从历史里另找一个借口填补频率");
      expect(JSON.stringify(call.messages)).toContain("星际旅行");
    }
    expect(entries().filter(entry => entry.source === "companion_presence" && entry.status === "dropped")).toHaveLength(3);
    expect(mocks.loadState().dailyMessageCount ?? 0).toBe(0);
    expect(appendAssistant).not.toHaveBeenCalled();
  });

  it("considers a low-pressure check-in once the private chat has been quiet for thirty minutes", async () => {
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: NOW - 30 * minute, content: "我刚冲了杯咖啡", channelSource }];
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat" });
    await tick(NOW - minute);
    expect(entries()).toEqual([]);
    await tick(NOW);
    expect(entries().find(entry => entry.source === "standalone_care")).toMatchObject({ status: "pending" });
    expect(mocks.runModel).not.toHaveBeenCalled();
    await tick(NOW + minute);

    const checkIn = entries().find(entry => entry.source === "standalone_care");
    expect(checkIn).toMatchObject({ conversationId: "bound", sceneId: "standalone_care", replyBurden: "none", status: "held" });
    expect(String(checkIn?.evidenceVersion)).toContain("2026-11-17");
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const messages = mocks.runModel.mock.calls[0][0].messages as Array<{ role: string; content: string }>;
    expect(messages.find(message => message.role === "system")?.content).toContain("[本轮日常关心]");
    expect(messages.some(message => String(message.content).includes("我刚冲了杯咖啡"))).toBe(true);
  });

  it("keeps destination history in both phases and declines a reply-seeking check-in", async () => {
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: NOW - 30 * minute, content: "本轮私人内容：厨房里留着半杯咖啡", channelSource }];
    mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "发一句轻松问候" })
      .mockResolvedValueOnce({ kind: "send", text: "你忙完了吗？请回复我。" });
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat" });
    await tick(NOW);
    await tick(NOW + minute);
    expect(mocks.runModel).toHaveBeenCalledTimes(2);
    for (const [request] of mocks.runModel.mock.calls) expect(JSON.stringify(request.messages)).toContain("半杯咖啡");
    expect(entries().find(entry => entry.source === "standalone_care")?.status).toBe("held");
    expect(mocks.loadState().pendingCommitIntent).toBeUndefined();
  });

  it("uses only the destination's channel history and drops the draft when the binding changes between phases", async () => {
    mocks.route = boundChannel();
    mocks.history = [
      { role: "user", at: NOW - 3 * minute, content: "同一会话的桌面私聊原文", channelSource: undefined },
      { role: "user", at: NOW - 2 * minute, content: "同一会话的另一位联系人原文", channelSource: { ...channelSource, recipientScope: `peer:${"b".repeat(64)}` } },
      { role: "user", at: NOW - minute, content: "可用的本接收人普通对话", channelSource },
    ];
    mocks.runModel.mockImplementationOnce(async () => {
      mocks.route.recipient = { ...mocks.route.recipient, bindingUpdatedAt: NOW + 1 };
      return { kind: "send", text: "起草一句问候" };
    });
    setup({ proactiveDeliveryTarget: "wechat" });
    await lifecycle.getProactiveChatService()!.evaluateCandidate({ sceneId: "fixture", score: 100, sceneCooldownMs: 0 });
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const first = JSON.stringify(mocks.runModel.mock.calls[0][0].messages);
    expect(first).toContain("可用的本接收人普通对话");
    expect(first).not.toMatch(/桌面私聊原文|另一位联系人原文/u);
    expect(mocks.loadState().pendingCommitIntent).toBeUndefined();
  });

  it("keeps the previous evening's opportunity across midnight without requiring recent night activity", async () => {
    const beforeMidnight = Date.UTC(2026, 10, 17, 15, 59); // 用户当地 11 月 17 日 23:59
    vi.setSystemTime(beforeMidnight);
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: beforeMidnight - 30 * minute, content: "刚把桌子收拾好", channelSource }];
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat" });
    await tick(beforeMidnight);
    await tick(beforeMidnight + minute);

    const checkIns = entries().filter(entry => entry.source === "standalone_care");
    expect(checkIns).toHaveLength(1);
    expect(checkIns[0]).toMatchObject({ evidenceVersion: "2026-11-17", status: "held" });
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const messages = mocks.runModel.mock.calls[0][0].messages as Array<{ role: string; content: string }>;
    expect(messages.find(message => message.role === "user")?.content).toContain("2026-11-18 00:00");
  });

  it("keeps overnight check-ins quiet when the configured quiet window crosses midnight", async () => {
    const beforeMidnight = Date.UTC(2026, 10, 17, 15, 59);
    vi.setSystemTime(beforeMidnight);
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: beforeMidnight - 30 * minute, content: "刚把桌子收拾好", channelSource }];
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat", proactiveQuietStartMinute: 23 * 60, proactiveQuietEndMinute: 2 * 60 });
    await tick(beforeMidnight);
    await tick(beforeMidnight + minute);
    await tick(beforeMidnight + 2 * minute);

    expect(entries().some(entry => entry.source === "standalone_care" && entry.wasEligible)).toBe(false);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("does not generate an overnight check-in once local time reaches five", async () => {
    const beforeClosing = Date.UTC(2026, 10, 17, 20, 59); // 用户当地 11 月 18 日 04:59
    vi.setSystemTime(beforeClosing);
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: beforeClosing - 30 * minute, content: "刚把桌子收拾好", channelSource }];
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat" });
    await tick(beforeClosing);
    expect(entries().find(entry => entry.source === "standalone_care")).toMatchObject({ evidenceVersion: "2026-11-17", status: "pending" });
    await tick(beforeClosing + minute);

    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it.each(["group", "unanswered"] as const)("does not start an everyday check-in with %s context", async scenario => {
    mocks.route = boundChannel();
    mocks.history = [{ role: "user", at: NOW - 3 * 60 * minute, content: "我刚冲了杯咖啡",
      channelSource: scenario === "group" ? { channel: "wechat", chatType: "group" } : channelSource }];
    if (scenario === "unanswered") {
      mocks.saveState({ ...mocks.loadState(), unansweredCount: 1, lastProactiveAt: NOW - 60 * minute });
    }
    random.mockReturnValue(0.9999);
    setup({ proactiveDensity: "natural", proactiveDeliveryTarget: "wechat" });
    await tick(NOW);
    await tick(NOW + minute);
    expect(entries().some(entry => entry.source === "standalone_care")).toBe(false);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("has no standalone check-in at thirty minutes without a private conversation", async () => {
    setup(); lifecycle.proactiveConversationLifecycle.onUserMessage();
    lifecycle.proactiveConversationLifecycle.onConversationStarted(); lifecycle.proactiveConversationLifecycle.onConversationEnded();
    for (const elapsed of [29, 30, 31]) await tick(NOW + elapsed * minute);
    expect(mocks.deps.useEventOpportunitiesOnly).toBe(true);
    expect(mocks.runModel).not.toHaveBeenCalled(); expect(entries()).toEqual([]);
    expect(random).not.toHaveBeenCalled();
  });

  it("does not consume opportunity randomness through world/UI refreshes", async () => {
    addKnownStory(); setup();
    for (let index = 0; index < 5; index++) { lifecycle.getWorldSnapshot(); lifecycle.getWorldView(); }
    expect(entries()).toEqual([]); expect(random).not.toHaveBeenCalled();
    await tick(NOW);
    expect(random).toHaveBeenCalledOnce();
    const threshold = entries()[0].threshold;
    for (let index = 0; index < 5; index++) { lifecycle.getWorldView(); lifecycle.getWorldSnapshot(); }
    expect(random).toHaveBeenCalledOnce(); expect(entries()[0].threshold).toBe(threshold);
  });

  it.each(["change", "memory", "scope", "replacement", "channel", "innerLifeEnabled", "proactiveLifeEnabled"] as const)(
    "rejects a selected world share when its source or permission changes before generation (%s)", async reason => {
    random.mockReturnValue(0.99); addKnownStory(); const settings = setup();
    await tick(NOW);
    vi.setSystemTime(NOW + minute);
    const snapshot = mocks.deps.getRuntimeSnapshot();
    const selected = await mocks.deps.getAdditionalCandidates!({ now: Date.now(), timezone: "Asia/Shanghai", localDate: "2026-11-17",
      localHour: 10, localMinute: 1, snapshot, state: mocks.loadState(), weather: null, previousIdleSec: null,
      activeSessionStartedAt: null, conversationLastActivity: null });
    expect(selected).toHaveLength(1);
    const personal = mocks.world.personal!;
    if (reason === "change") personal.changes = [];
    if (reason === "memory") personal.experiences = [];
    if (reason === "scope") personal.experiences[0].conversationId = "another-person";
    if (reason === "replacement") personal.changes[0].text = personal.experiences[0].text = "在路上看到一只蜗牛";
    if (reason === "channel") {
      settings.proactiveDeliveryTarget = "wechat";
      mocks.route = { available: true, recipient: { conversationId: "bound", sessionId: "channel:wechat:fixture", targetId: "fixture", updatedAt: NOW } };
    }
    if (reason === "innerLifeEnabled" || reason === "proactiveLifeEnabled") mocks[reason] = false;
    await lifecycle.getProactiveChatService()!.evaluateCandidate(selected[0]);
    expect(mocks.runModel).not.toHaveBeenCalled();
    expect(appendAssistant).not.toHaveBeenCalled();
    expect(mocks.sendThread).not.toHaveBeenCalled();
    expect(entries()[0].status).toBe("dropped");
  });

  it("grounds planning and drafting in the earlier page and its verified reading without caching the extra details", async () => {
    const start = Date.parse("2026-11-17T08:00:00Z");
    const data = createDefaultXilianWorldData("2026-11-17", start);
    for (const hours of [0, 14, 24, 38, 48, 62, 72]) reconcileAmphoreus(data, start + hours * 3_600_000, "UTC");
    const now = data.amphoreus!.personalActions.find(action => action.revisited && action.status === "planned")!.endsAt;
    reconcileAmphoreus(data, now, "UTC");
    mocks.world = amphoreusView(data.amphoreus!, now, "UTC");
    vi.setSystemTime(now);
    random.mockReturnValue(0.9999); setup();
    mocks.runModel.mockResolvedValueOnce({ kind: "send", text: "说说猜讲故事的人" })
      .mockResolvedValueOnce({ kind: "send", text: "我还以为自己一猜一个准呢，第二张就猜错啦。" });
    await tick(now); await tick(now + minute);
    expect(mocks.runModel).toHaveBeenCalledTimes(2);
    for (const [call] of mocks.runModel.mock.calls) {
      const context = JSON.stringify(call.messages);
      expect(context).toContain("按讲述人分开");
      expect(context).toContain("第一张猜对了");
      expect(context).toContain("平时话最少");
      expect(context).not.toContain("草图上标了");
    }
    expect(JSON.stringify(entries())).not.toMatch(/按讲述人分开|平时话最少/);
    expect(appendAssistant).toHaveBeenCalledOnce();
  });

  it.each(["plan", "compose"])("stops a world share when its memory disappears during %s", async phase => {
    random.mockReturnValue(0.99); addKnownStory(); setup();
    const reply = { kind: "send", text: "翻书的时候，掉出来一张旧书签。" };
    if (phase === "compose") mocks.runModel.mockResolvedValueOnce(reply);
    mocks.runModel.mockImplementationOnce(async () => {
      mocks.world.personal!.experiences = [];
      return reply;
    });
    await tick(NOW); await tick(NOW + minute);
    expect(mocks.runModel).toHaveBeenCalledTimes(phase === "plan" ? 1 : 2);
    expect(appendAssistant).not.toHaveBeenCalled();
    expect(entries()[0].status).toBe("dropped");
  });

  it("rejects a local shared interest if the selected Chat becomes a Work session", async () => {
    const chats = await import("../chats/chats-store");
    const listing = vi.spyOn(chats, "listSessions").mockResolvedValue([{ id: "bound", mode: "chat" }] as Awaited<ReturnType<typeof chats.listSessions>>);
    const record = vi.spyOn(chats, "getSessionRecord").mockResolvedValue({ id: "bound", mode: "work" } as Awaited<ReturnType<typeof chats.getSessionRecord>>);
    try {
      mocks.history = [{ role: "user", at: NOW - 3 * minute, content: "我最近在读书" }];
      random.mockReturnValue(0.9999); setup();
      await tick(NOW); await tick(NOW + minute);
      expect(entries().find(entry => entry.source === "shared_interest")?.status).toBe("dropped");
      expect(mocks.runModel).not.toHaveBeenCalled();
    } finally { listing.mockRestore(); record.mockRestore(); }
  });

  it.each(["unchanged", "edit", "candidate", "recipient", "plan", "compose"] as const)(
    "rechecks the exact private turn behind a shared interest (%s)", async phase => {
    mocks.route = boundChannel();
    mocks.history = [{ id: "read", role: "user", at: NOW - 3 * minute, content: "我最近在读书，夹了一片红叶", channelSource }];
    random.mockReturnValue(0.9999);
    setup({ proactiveDeliveryTarget: "wechat" });
    await tick(NOW); vi.setSystemTime(NOW + minute);
    const selected = await mocks.deps.getAdditionalCandidates!({ now: Date.now(), timezone: "Asia/Shanghai", localDate: "2026-11-17",
      localHour: 10, localMinute: 1, snapshot: mocks.deps.getRuntimeSnapshot(), state: mocks.loadState(), weather: null,
      previousIdleSec: null, activeSessionStartedAt: null, conversationLastActivity: NOW - 3 * minute });
    expect(selected[0]?.sceneId).toMatch(/^connection:/);
    if (phase === "edit") mocks.history[0].content = "我最近在读书，夹了一片黄叶";
    if (phase === "candidate") selected[0].momentSummary = "已经过期的另一段私人原文";
    if (phase === "recipient") mocks.route.recipient.recipientScope = `peer:${"b".repeat(64)}`;
    if (phase === "plan" || phase === "compose") {
      const reply = { kind: "send", text: "翻到这里的时候，我突然想起那片红叶了。" };
      if (phase === "compose") mocks.runModel.mockResolvedValueOnce(reply);
      mocks.runModel.mockImplementationOnce(async () => { mocks.history = []; return reply; });
    }
    await lifecycle.getProactiveChatService()!.evaluateCandidate(selected[0]);
    expect(mocks.runModel).toHaveBeenCalledTimes(["edit", "candidate", "recipient"].includes(phase) ? 0 : phase === "compose" ? 2 : 1);
    expect(entries().find(entry => entry.source === "shared_interest")?.status).toBe(phase === "unchanged" ? "held" : "dropped");
    expect(mocks.sendThread).not.toHaveBeenCalled();
    expect(appendAssistant).not.toHaveBeenCalled();
  });

  it("revalidates a shared-interest association if her activity changes before generation", async () => {
    mocks.world.personal!.currentActivity!.title = "读书时整理页边笔记";
    setup();
    const opportunity = relatedConversationOpportunity(mocks.world, { content: "我最近在读书", at: NOW }, NOW)!;
    const store = new InitiativeOpportunityStore(path.join(mocks.root, "initiative-opportunities.json"), () => 0.99);
    store.select({ now: NOW, opportunities: [opportunity], eligible: true });
    const selected = store.select({ now: NOW + minute, opportunities: [opportunity], eligible: true })!;
    vi.setSystemTime(NOW + minute);
    mocks.world.personal!.currentActivity = { ...mocks.world.personal!.currentActivity!, eventId: "meal:now", title: "坐下来吃午饭", activity: "meal" };
    await lifecycle.getProactiveChatService()!.evaluateCandidate({ sceneId: selected.sceneId!, score: selected.score!, sceneCooldownMs: 0,
      opportunityId: selected.key, sourceEventId: selected.sourceEventId, evidenceVersion: String(selected.evidenceVersion),
      replyBurden: selected.replyBurden, momentSummary: selected.summary });
    expect(mocks.runModel).not.toHaveBeenCalled(); expect(entries()[0].status).toBe("dropped");
  });

  it.each(["disabled", "paused"] as const)("does not accumulate eligible time while %s", async reason => {
    addKnownStory(); const settings = setup(); await tick(NOW); await tick(NOW + minute);
    const accumulated = entries()[0].accumulated;
    if (reason === "disabled") settings.proactiveChatMode = "off"; else mocks.paused = true;
    await tick(NOW + 2 * minute);
    expect(entries()[0].wasEligible).toBe(false);
    if (reason === "disabled") settings.proactiveChatMode = "on"; else mocks.paused = false;
    await tick(NOW + 4 * minute);
    expect(entries()[0].accumulated).toBe(accumulated);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("does not accumulate disconnected route time or send to a missing recipient", async () => {
    addKnownStory(); mocks.route = { available: true, recipient: { conversationId: "bound", sessionId: "channel:wechat:fixture", targetId: "fixture", updatedAt: NOW } };
    setup({ proactiveDeliveryTarget: "wechat" }); await tick(NOW); await tick(NOW + minute);
    const accumulated = entries().find(entry => entry.conversationId === "bound")!.accumulated;
    mocks.route = { available: false, reason: "channel_offline" }; await tick(NOW + 2 * minute);
    mocks.route = { available: true, recipient: { conversationId: "bound", sessionId: "channel:wechat:fixture", targetId: "fixture", updatedAt: NOW } };
    await tick(NOW + 4 * minute);
    expect(entries().find(entry => entry.conversationId === "bound")!.accumulated).toBe(accumulated);
    expect(mocks.runModel).not.toHaveBeenCalled();
  });

  it("suspends immediately when stopping or locking, even if no polling tick observes the interruption", async () => {
    addKnownStory(); setup(); await tick(NOW); await tick(NOW + minute);
    const accumulated = entries()[0].accumulated;
    vi.setSystemTime(NOW + 2 * minute); lifecycle.stopProactiveTrigger();
    vi.setSystemTime(NOW + 3 * minute); lifecycle.initializeProactiveTrigger();
    await tick(NOW + 4 * minute);
    expect(entries()[0].accumulated).toBe(accumulated);
    vi.setSystemTime(NOW + 4.5 * minute); mocks.power.emit("lock-screen");
    vi.setSystemTime(NOW + 5 * minute); mocks.power.emit("unlock-screen");
    await tick(NOW + 6 * minute);
    expect(entries()[0].accumulated).toBe(accumulated);
  });

  it("can naturally become bored during an unoccupied rest activity and quietly drop the same mood episode", async () => {
    mocks.world.personal!.energy = 80;
    mocks.world.personal!.currentActivity = { residentId: "cyrene", activity: "rest", title: "手头的事忙完，坐着放空一会儿",
      startsAt: NOW, endsAt: NOW + 4 * 3_600_000, source: "routine", eventId: "rest:long", locationId: "okhema" };
    random.mockReturnValue(0.99); mocks.runModel.mockResolvedValue({ kind: "drop" });
    setup();
    for (let elapsed = 0; elapsed <= 120; elapsed++) await tick(NOW + elapsed * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const thought = entries().find(entry => entry.motive === "boredom");
    expect(thought).toMatchObject({ sourceEventId: "rest:long", status: "dropped" });
    for (let elapsed = 121; elapsed <= 150; elapsed++) await tick(NOW + elapsed * minute);
    expect(mocks.runModel).toHaveBeenCalledOnce();
    const life = JSON.parse(fs.readFileSync(path.join(mocks.root, "companion-life.json"), "utf8"));
    expect(life.state.lastInteractionAt).toBeNull(); // no user-absence clock is required
    expect(life.state.boredom).toBeGreaterThanOrEqual(35);
  });
});
