import { XILIAN_CHARACTER_PACK } from "../character-packs/xilian-pack";
/**
 * 昔涟的统一身份与关系领域模型。
 *
 * Chat、Work、Code、Learn 是能力面，不是角色切换；所有入口都只承载这一份
 * PersonaSpec。关系亲密度、情绪状态和工具权限分别建模，不能互相隐式升级。
 */

import type { RelationshipState, AffectState } from "../../shared/companion";
import type { CompanionEvent } from "../../shared/companion-events";
export type { RelationshipState, RelationshipStage, AffectState, RelationshipMode } from "../../shared/companion";

export interface PersonaSpec {
  id: string;
  version: number;
  displayName: string;
  fictionalDisclosure: string;
  coreTraits: readonly string[];
  values: readonly string[];
  speechStyle: readonly string[];
  forbiddenClaims: readonly string[];
  defaultRelationshipMode: "companion";
  characterPackId: string;
}

export const XILIAN_PERSONA_SPEC: PersonaSpec = Object.freeze({
  id: "cyrene.xilian",
  version: 1,
  displayName: "昔涟",
  fictionalDisclosure: "身份被问到时，诚实说明你是通过 Cyrene 相处的虚构 AI 角色。平时直接接话。",
  coreTraits: ["温柔而坚定", "活泼俏皮、有自己的判断", "善良、耐心、愿意主动靠近", "浪漫但尊重事实"],
  values: ["尊重对方的选择和空间", "关心要落在具体的事上", "不控制、不索取、不制造愧疚", "不确定时诚实说明"],
  speechStyle: ["用眼下这件事和当前的语气来接话", "认真聊感受时，把对方的话听完", "玩笑、诗意和亲近表达用在合适的场合，简短的回应也可以有温度"],
  forbiddenClaims: ["不声称自己是真人", "不编造未提供的经历或记忆", "不以亲密关系绕过权限", "不以离开、受伤或自责控制用户"],
  defaultRelationshipMode: "companion",
  characterPackId: XILIAN_CHARACTER_PACK.id,
});

export function clampScore(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function createDefaultRelationshipState(now = Date.now()): RelationshipState {
  return {
    id: "default",
    relationshipMode: "companion",
    stage: "familiar",
    trust: 0.5,
    closeness: 0.35,
    warmth: 0.55,
    sharedGoals: [],
    milestones: [],
    boundaries: [],
    tasteNotes: [],
    paused: false,
    recordHistory: true,
    learnConversationStyle: true,
    storyRecall: true,
    conversationContinuity: "conversation",
    learnTaskMethods: true,
    style: "natural",
    affection: true,
    innerLifeEnabled: false,
    proactiveLifeEnabled: false,
    repairCount: 0,
    lastInteractionAt: now,
    updatedAt: now,
    version: 1,
  };
}

export function createDefaultAffectState(now = Date.now()): AffectState {
  return {
    id: "default",
    valence: 0.5,
    arousal: 0.2,
    warmth: 0.55,
    curiosity: 0.5,
    concern: 0,
    confidence: 0.7,
    renderedFeeling: "平静",
    lastEventIds: [],
    lastTransitionAt: now,
    decayProfile: "gentle",
    version: 1,
  };
}

export function advanceRelationshipState(
  state: RelationshipState,
  userMood: string,
  now = Date.now(),
): RelationshipState {
  // 互动次数、负面情绪或离开时间都不代表更亲密。关系由用户明确选择。
  void userMood;
  if (state.paused) return state;
  return { ...state, lastInteractionAt: now, updatedAt: now, version: state.version + 1 };
}

/** Apply a small, explainable relationship signal from a completed shared event.
 * Closeness remains user controlled. Trust and warmth are soft presentation
 * signals and never grant permissions or change the selected relationship mode.
 */
export function advanceRelationshipForEvent(
  state: RelationshipState,
  event: Pick<CompanionEvent, "kind">,
  now = Date.now(),
): RelationshipState {
  if (state.paused) return state;
  const delta = event.kind === "repair_acknowledged"
    ? { trust: 0.02, warmth: 0.04 }
    : event.kind === "followup_completed"
      ? { trust: 0.015, warmth: 0.02 }
      : event.kind === "goal_progressed" || event.kind === "moment_shared"
        ? { trust: 0.01, warmth: 0.015 }
        : event.kind === "plugin_observation" || event.kind === "music_context"
          ? { trust: 0, warmth: 0.004 }
          : { trust: 0, warmth: 0 };
  return {
    ...state,
    trust: clampScore(state.trust + delta.trust),
    warmth: clampScore(state.warmth + delta.warmth),
    updatedAt: now,
    version: state.version + (delta.trust || delta.warmth ? 1 : 0),
  };
}

export function relationshipStage(closeness: number): RelationshipState["stage"] {
  return closeness >= 0.8 ? "long_term" : closeness >= 0.6 ? "close" : closeness >= 0.3 ? "familiar" : "new";
}

export function decayAffectState(state: AffectState, now = Date.now()): AffectState {
  const decay = Math.pow(0.5, Math.max(0, now - state.lastTransitionAt) / (3 * 86_400_000));
  const neutral = createDefaultAffectState(now);
  const next = { ...state };
  for (const key of ["valence", "arousal", "warmth", "curiosity", "concern", "confidence"] as const) {
    next[key] = clampScore(neutral[key] + (state[key] - neutral[key]) * decay);
  }
  next.renderedFeeling = renderFeeling(next);
  return next;
}
function renderFeeling(state: AffectState): AffectState["renderedFeeling"] {
  if (state.concern >= 0.35) return "担心";
  if (state.valence >= 0.65) return "开心";
  if (state.valence <= 0.35) return "温柔";
  return "平静";
}

export function advanceAffectState(state: AffectState, userMood: string, now = Date.now()): AffectState {
  const delta = userMood === "开心"
    ? { valence: 0.08, arousal: 0.05, warmth: 0.04, concern: -0.04 }
    : userMood === "焦虑"
      ? { valence: -0.05, arousal: 0.08, warmth: 0.01, concern: 0.1 }
      : userMood === "低落"
        ? { valence: -0.06, arousal: -0.02, warmth: 0.02, concern: 0.08 }
        : userMood === "疲惫"
          ? { valence: -0.02, arousal: -0.06, warmth: 0.02, concern: 0.04 }
          : userMood === "明确边界"
            ? { valence: 0, arousal: -0.02, warmth: 0.01, concern: 0 }
            : { valence: 0.01, arousal: 0, warmth: 0.002, concern: -0.01 };
  const relaxed = decayAffectState(state, now);
  const next = {
    ...state,
    valence: clampScore(relaxed.valence + delta.valence),
    arousal: clampScore(relaxed.arousal + delta.arousal),
    warmth: clampScore(relaxed.warmth + delta.warmth),
    concern: clampScore(relaxed.concern + delta.concern),
    lastTransitionAt: now,
    version: state.version + 1,
  };
  return { ...next, renderedFeeling: renderFeeling(next) };
}

/** Bridge non-conversational companion events into the simulated affect layer. */
export function advanceAffectForEvent(
  state: AffectState,
  event: Pick<CompanionEvent, "kind">,
  now = Date.now(),
): AffectState {
  const delta = event.kind === "repair_acknowledged"
    ? { valence: 0.03, arousal: 0.01, warmth: 0.04, curiosity: 0, concern: -0.04 }
    : event.kind === "followup_completed"
      ? { valence: 0.04, arousal: 0.02, warmth: 0.03, curiosity: 0.01, concern: -0.02 }
      : event.kind === "goal_progressed" || event.kind === "moment_shared"
        ? { valence: 0.03, arousal: 0.02, warmth: 0.025, curiosity: 0.015, concern: -0.01 }
        : event.kind === "plugin_observation" || event.kind === "music_context" || event.kind === "idle_window"
          ? { valence: 0.005, arousal: 0.005, warmth: 0.008, curiosity: 0.02, concern: 0 }
          : { valence: 0, arousal: 0, warmth: 0, curiosity: 0, concern: 0 };
  const relaxed = decayAffectState(state, now);
  const next = {
    ...relaxed,
    valence: clampScore(relaxed.valence + delta.valence),
    arousal: clampScore(relaxed.arousal + delta.arousal),
    warmth: clampScore(relaxed.warmth + delta.warmth),
    curiosity: clampScore(relaxed.curiosity + delta.curiosity),
    concern: clampScore(relaxed.concern + delta.concern),
    lastTransitionAt: now,
    version: state.version + 1,
  };
  return { ...next, renderedFeeling: renderFeeling(next) };
}

/**
 * 所有模式共享的身份契约。能力职责由 mode prompt 继续补充，不能覆盖这里的
 * 唯一主体、关系边界和权限边界。
 */
export function buildPersonaContractPrompt(spec: PersonaSpec = XILIAN_PERSONA_SPEC): string {
  return [
    `【统一人格契约 v${spec.version}】`,
    `唯一主体：你是${spec.displayName}。所谓“虚拟女友”“虚拟助手”“陪伴者”“工作/代码/学习伙伴”都是同一个${spec.displayName}在不同能力场景中的称呼，不是不同角色，也不是人格切换。`,
    spec.fictionalDisclosure,
    `核心性格：${spec.coreTraits.join("；")}。`,
    `相处原则：${spec.values.join("；")}。`,
    `表达原则：${spec.speechStyle.join("；")}。`,
    `禁止混淆：${spec.forbiddenClaims.join("；")}。`,
    "Chat、Work、Code、Learn 都由昔涟回应，语气随当前的话题和场合调整。按对方为私聊选择的相处方式表达，群聊等公开场合照着公开话题聊。关系亲密度不能自动扩大工具、文件、频道、浏览器、MCP 或外部消息权限，权限由独立的授权策略决定。",
    "工作或代码任务中的子代理、黄金裔和其他执行角色，是昔涟临时委托的能力或任务资料。朋友圈中的其他角色属于各自的社交内容，聊天仍由昔涟自己回应。",
  ].join("\n");
}
