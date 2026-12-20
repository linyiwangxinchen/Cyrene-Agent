import {
  getXilianLocation,
  XILIAN_WORLD_ARCS,
  type XilianLifeSnapshot,
  type XilianTimelineEvent,
  type XilianWorldState,
} from "../../shared/xilian-world";
import { getXilianDateKey, getZonedDateParts, xilianStableHash } from "./schedule";
import { formatAmphoreusContext, knownPersonalMemories } from "../amphoreus-world/engine";
import { isLegacyPersonalOutcome } from "../amphoreus-world/personal-life";
import { XILIAN_APPEARANCE_ANCHORS, XILIAN_DEFAULT_OUTFIT } from "../persona/xilian-image-prompt";

export interface XilianLifeContextInput {
  state: XilianWorldState;
  timeline: readonly XilianTimelineEvent[];
  now: number;
  timezone: string;
  energy?: number;
  conversationId?: string;
  world?: import("../../shared/amphoreus-world").AmphoreusView;
}

export function isXilianSelfieRequest(text: string): boolean {
  return /自拍|合(?:个|张)?影|合(?:个|张)?照|昔涟.{0,20}(照片|图片)|拍一张.{0,20}(昔涟|照片|图片)/u.test(text);
}

function localTime(now: number, timezone: string): string {
  const parts = getZonedDateParts(new Date(now), timezone);
  return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
}

function eventLocation(event: XilianTimelineEvent | undefined): string {
  return event ? getXilianLocation(event.locationId)?.name ?? "一个还在整理中的地点" : "序页城";
}

function chooseOutfit(input: XilianLifeContextInput, event: XilianTimelineEvent | undefined): string {
  if (event?.slotId === "amphoreus" && event.activityTitle.includes("睡眠")) return "适合安静休息的柔软睡衣";
  const seed = xilianStableHash(`${getXilianDateKey(new Date(input.now), input.timezone)}:${event?.slotId ?? "idle"}`) % 3;
  if (event?.activityKind === "maintenance" || event?.activityKind === "work") return "便于行动的浅色工作外套";
  if (event?.activityKind === "game") return "袖口稍微卷起的轻便日常装";
  if (seed === 1) return "带一点柔和蓝色的小外套";
  if (seed === 2) return "适合在风里走动的轻薄长裙";
  return XILIAN_DEFAULT_OUTFIT;
}

function selfieReason(event: XilianTimelineEvent | undefined): string {
  if (event?.slotId === "amphoreus") return event.activityTitle.includes("睡眠") ? "她正在休息；这是当前休息场景的画面，不声称她刚醒来拍摄" : "记录眼下的生活片刻，不把尚未发生的计划说成已经完成";
  if (!event) return "她想把今天安静的一小段时间留存下来";
  switch (event.activityKind) {
    case "maintenance": return "灯光终于稳定下来，她想记录这次小小的完成感";
    case "work": return "桌上的记录页刚好整理完，光线也落在了她身边";
    case "study": return "她翻到了一段特别的旧记录，想把当时的表情留给用户看";
    case "game": return "她刚结束一局游戏，胜负不重要，但这一刻很想分享";
    case "rest": return "她今天有一点疲惫，想分享一张不需要解释太多的照片";
    case "explore": return "远处出现了细小变化，她想带着那片景色来找用户";
    case "social": return "刚听到一件有趣的小事，她想先拍下来再慢慢讲";
    case "travel": return "她带回了一件小物，想让自拍成为这段旅程的书签";
  }
}

function currentEvent(input: XilianLifeContextInput): XilianTimelineEvent | undefined {
  return [input.state.currentActivity, ...input.timeline]
    .find(event => event?.status === "active" && event.occurredAt <= input.now);
}

export function buildXilianLifeSnapshot(input: XilianLifeContextInput): XilianLifeSnapshot {
  if (input.state.activeArcId === "story" || input.world?.story) {
    return {
      worldDate: input.state.worldDate, localTime: localTime(input.now, input.timezone), season: "翁法罗斯",
      location: "", currentActivity: "", recentEvent: "", nextPlan: "", mood: "", energy: 0,
      outfit: XILIAN_DEFAULT_OUTFIT, selfieReason: "借一段村中的回忆取景",
      visualAnchors: [...XILIAN_APPEARANCE_ANCHORS], avoid: [], sourceEventId: "xilian:story",
    };
  }
  const restricted = (event: XilianTimelineEvent | undefined): boolean => {
    if (!event) return false;
    const action = (input.world?.personal?.actions ?? input.world?.personalActions ?? []).find((action) => action.id === event.id);
    return action ? (!!action.conversationId && action.conversationId !== input.conversationId) || action.residentId !== "cyrene"
      : event.id.startsWith("amphoreus:personal:user:");
  };
  const rawCurrent = currentEvent(input);
  const privateCurrent = restricted(rawCurrent);
  const current = privateCurrent && rawCurrent ? { ...rawCurrent, activityTitle: "留一点自己的时间，做一件私人的小事", summary: "正在照顾自己的安排" } : rawCurrent;
  const recent = input.timeline
    .filter((event) => event.status === "completed" && event.occurredAt <= input.now && event.id !== current?.id
      && !(input.world && event.slotId === "amphoreus")
      && !restricted(event) && !isLegacyPersonalOutcome(event.outcome ?? event.summary))
    .sort((a, b) => b.occurredAt - a.occurredAt)[0];
  const planned = input.state.nextPlannedEvent;
  const rawNext = planned?.status === "planned" && planned.occurredAt >= input.now ? planned : undefined;
  const next = restricted(rawNext) && rawNext ? { ...rawNext, activityTitle: "为自己的私事留一点时间" } : rawNext;
  const location = eventLocation(current);
  const arc = XILIAN_WORLD_ARCS[input.state.activeArcId];
  const personal = input.world?.personal;
  const knownExperiences = input.world && knownPersonalMemories(input.world, input.conversationId, input.now)
    .filter(memory => memory.kind !== "heard" && !personal?.actions.some(action =>
      action.id === memory.eventId && action.status !== "completed"));
  return {
    worldDate: getXilianDateKey(new Date(input.now), input.timezone),
    localTime: localTime(input.now, input.timezone),
    season: input.state.seasonId.startsWith("翁法罗斯") ? input.state.seasonId : arc?.title ?? input.state.seasonId,
    ...(input.world ? { worldContext: formatAmphoreusContext(input.world, input.conversationId, input.now) } : {}),
    location,
    currentActivity: current?.activityTitle ?? "还在决定今天先从哪一页开始",
    recentEvent: knownExperiences?.at(-1)?.text ?? recent?.outcome ?? recent?.summary ?? "今天还没有完成可以回看的生活事件",
    nextPlan: next?.activityTitle ?? "还没有定下接下来的安排",
    mood: personal?.mood ?? current?.mood ?? "平稳，带着一点期待",
    energy: Math.max(0, Math.min(100, Math.floor((personal?.energy ?? (input.world ? input.world.residentStates.find((r) => r.id === "cyrene")?.energy : input.energy)) ?? current?.energyAfter ?? 70))),
    outfit: chooseOutfit(input, current),
    selfieReason: selfieReason(current),
    visualAnchors: [...XILIAN_APPEARANCE_ANCHORS],
    avoid: [
      "不要出现第二个人物、文字水印、相机 UI 或未授权品牌",
      "不要把虚构世界地点画成现实城市，也不要添加与当前活动冲突的道具",
    ],
    sourceEventId: privateCurrent ? "xilian:none" : current?.id ?? "xilian:none",
  };
}

/** In a private conversation the project selector supplies one relevant page.
 * Keep the scene and non-project experiences without reintroducing every other
 * page, tomorrow's guess, or a duplicate of the most recent event. */
export function conversationLifeContext(input: XilianLifeContextInput): string {
  const world = input.world, personal = world?.personal;
  if (!world || !personal) return formatXilianLifeContext(buildXilianLifeSnapshot(input));
  const routine = new Set(personal.actions.filter(a => a.origin === "local" && a.status === "completed").map(a => a.id));
  const background = {
    ...personal,
    experiences: personal.experiences.filter(memory => !routine.has(memory.eventId) && !memory.eventId.startsWith("routine:")),
    actions: personal.actions.filter(action => !action.revisited || action.origin !== "local" || !!action.conversationId),
  };
  const snapshot = buildXilianLifeSnapshot({ ...input, world: { ...world, personal: background } });
  return formatXilianLifeContext({ ...snapshot, recentEvent: "" });
}

export function formatXilianLifeContext(snapshot: XilianLifeSnapshot): string {
  if (snapshot.sourceEventId === "xilian:story") return [
    "【翁法罗斯 · 主线回忆】",
    "谈到往事时按本轮任务和视角回忆，分清亲历、旁观、转述和书中留言。对话中的人不自动等同于开拓者。",
    "现实时间不会推进剧情。旧日程、模拟见闻和想象构图都不能当成今天发生的事。平常聊天跟着对方的话题走。",
  ].join("\n");
  return [
    snapshot.worldContext ?? "",
    "【昔涟虚拟生活快照】",
    "以下内容属于昔涟所在的虚构世界，只能作为连续性事实，不代表用户现实地点或真实行程。",
    `世界日期：${snapshot.worldDate} ${snapshot.localTime}`,
    `阶段：${snapshot.season}`,
    `地点：${snapshot.location}`,
    `正在做：${snapshot.currentActivity}`,
    snapshot.recentEvent && `最近亲历：${snapshot.recentEvent}`,
    `下一计划（还没做）：${snapshot.nextPlan}`,
    `心情：${snapshot.mood}`,
    `精力参考：${snapshot.energy}/100（不要直接向用户报告数值）`,
  ].filter(Boolean).join("\n");
}

export function buildXilianSelfiePrompt(snapshot: XilianLifeSnapshot): string {
  // Page 44, lines 51–69. The composition is an illustration, never a new timeline event.
  if (snapshot.sourceEventId === "xilian:story") return [
    "昔涟的自拍风格插画，取景于翁法罗斯的哀丽秘榭，村中秋千和落叶作背景。",
    "画中正在做的事是向镜头微笑，拍摄原因是借记忆重现那一幕。不要据此声称今天回到了村里。",
    snapshot.outfit, ...snapshot.visualAnchors, "单人物，竖构图，清晰自然，无文字、水印或相机界面。",
  ].join("\n");
  return [
    "生成昔涟在自己的虚构世界里拍摄的一张生活自拍。",
    `时间：${snapshot.worldDate} ${snapshot.localTime}；阶段：${snapshot.season}。`,
    `地点：${snapshot.location}；正在做：${snapshot.currentActivity}。`,
    `她的状态：${snapshot.mood}；服装：${snapshot.outfit}。`,
    `拍摄原因：${snapshot.selfieReason}。`,
    `视觉锚点：${snapshot.visualAnchors.join("；")}。`,
    `避免：${snapshot.avoid.join("；")}。`,
    "画面应自然、单人物、竖构图，像她刚刚拿起设备记录生活的一刻；不要生成文字或相机界面。",
  ].join("\n");
}

export function buildXilianPromptFingerprint(snapshot: XilianLifeSnapshot): string {
  return xilianStableHash(JSON.stringify({
    sourceEventId: snapshot.sourceEventId,
    worldDate: snapshot.worldDate,
    localTime: snapshot.localTime,
    location: snapshot.location,
    currentActivity: snapshot.currentActivity,
    outfit: snapshot.outfit,
  })).toString(16);
}
