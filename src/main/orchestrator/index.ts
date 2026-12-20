// Orchestrator — unified entry point
// 只负责构建 always-on 上下文（世界书 + L0/L1）；工具的选择和执行由 CyreneHarness 处理
import { noStorySpoilers } from "../amphoreus-world/story-context";
import { updateWorldbookActivation, getPermanentWorldbookEntries, getActiveWorldbookEntries, getCascadeWorldbookEntries, INJECTION_HEADER, INJECTION_PREAMBLE } from "../rag";
import { memoryStore } from "../memory/memory-store";
import { recordRecentMemoryInjection } from "../memory/recent-injected-memory";
import { l2DmaeManager } from "../memory/l2-dmae-manager";
import { toolRegistry } from "./tools/registry/tool-registry";
import { isMemoryEnabled, isPersonalMemoryEnabled } from "../memory/memory-mode";
import { activeMemorySourceFacts, selectOwnerL2Memories, selectOwnerProfileFields } from "../memory/memory-owner-recall";
import { memoryTimeLabel, MEMORY_CHRONOLOGY_RULE } from "../memory/memory-time-context";
import { rankEpisodes, verifiedExcerpt } from "../memory/episode-priority";
import { readMemoryEpisodes } from "../memory/memory-episode-recall";
import { buildRecallQueryPlan, type RecallQueryPlan } from "../memory/recall-query-plan";
import type { MemoryFactObserver } from "../memory/memory-mention-types";
import { candidateSources, memorySourceKey } from "../memory/memory-source-policy";

export { ToolCallResult } from "./types";

function isDimensionMismatchError(err: unknown): boolean {
  return err instanceof Error && /dimension mismatch/i.test(err.message);
}
export { scheduleMemoryWrite } from "./context-builder";
export { buildToneInjection } from "./tone-injector";

// topicState TTL 已移除——由 DMAE Activation 状态机接管（见 rag/worldbook.ts）

/**
 * 构建相关记忆注入：返回经 V5 DMAE 排序后的 active L2 记忆，以及实体关系。
 * L2 DMAE 状态更新由调用方（call-prompt-builder.ts）在调用本函数前完成。
 */
export async function buildMemoryInjection(userInput: string, onFact?: MemoryFactObserver, timezone?: string): Promise<string> {
  if (!isMemoryEnabled()) return "";
  const parts: string[] = [];

  try {
    // V5 L2：直接读取 DMAE 引擎中 activation >= promptThreshold 的条目，按 activation 降序
    const allL2 = await selectOwnerL2Memories(await memoryStore.load());
    const activeL2 = await l2DmaeManager.getActiveL2ForPrompt(allL2, 4);
    if (!activeL2.length) recordRecentMemoryInjection([]);
    if (activeL2.length > 0) {
      const sources = [...new Map(activeL2.flatMap(candidateSources).map(source => [memorySourceKey(source), source])).values()];
      const sourceFacts = await activeMemorySourceFacts(sources);
      const facts = new Map(sources.map((source, index) => [memorySourceKey(source), sourceFacts[index]]));
      const available = activeL2.flatMap((item,index) => {
        const current = candidateSources(item).map(source => facts.get(memorySourceKey(source)));
        if (!current.length || current.some(fact => !fact)) return [];
        const live = current.filter((fact): fact is NonNullable<typeof fact> => Boolean(fact));
        return [{ item, score:2 - index * 0.1, topics:[], at:live.length === 1 ? live[0].at : undefined,
          excerpt:verifiedExcerpt(item,live) }];
      });
      if (!isMemoryEnabled()) return "";
      const ordered = rankEpisodes(available,userInput,false);
      recordRecentMemoryInjection(ordered.map(row => row.item.id));
      if (!ordered.length) return "";
      const annotated = ordered.map(({item:l2,note}) => {
        onFact?.({ text: l2.content, kind: l2.mentionKind ?? "unknown", sources: candidateSources(l2) });
        const sourceQuote = [l2.sourceQuote, l2.triggerText].find(text => text && text.length <= 500
          && candidateSources(l2).some(source => {
            const active = facts.get(memorySourceKey(source));
            return active?.role === "user" && active.text.includes(text);
          }));
        const hasConflict = !!(l2.conflictWith && l2.conflictWith.length > 0);
        const conflictSuffix = hasConflict ? " ⚠️（该信息可能存在矛盾记录）" : "";
        const quoteSuffix = sourceQuote ? `（原文：${sourceQuote}）` : "";
        return `· ${memoryTimeLabel(l2.createdAt, candidateSources(l2).map(source => facts.get(memorySourceKey(source))), timezone)} ${l2.content}${conflictSuffix}${quoteSuffix}${note ? "（"+note+"）" : ""}`;
      });
      parts.push("【相关记忆】\n以下是历史背景，仅在与当前问题相关时引用；以最新用户消息及明确纠正为准，不把旧目标当作本轮任务。\n" + MEMORY_CHRONOLOGY_RULE + "\n" + annotated.join("\n"));
    }
  } catch (err) {
    if (isDimensionMismatchError(err)) {
      console.error("[Orchestrator] user_memory search blocked: embedding dimension mismatch. Index rebuild required.", err);
      parts.push("【记忆系统】\n⚠️ 向量索引维度不一致，记忆检索已暂停。请在设置中切换 Embedding 模型以重建索引。");
    } else {
      console.warn("[Orchestrator] L2 DMAE injection failed:", err);
    }
  }

  return parts.join("\n\n");
}

/** 文字聊天使用同一份受来源约束的 L2；索引未就绪时仍可匹配可信的本地正文。 */
export async function buildVectorMemoryContext(query: string, plan?: RecallQueryPlan, timeZone?: string, onFact?: MemoryFactObserver): Promise<string> {
  if (!isMemoryEnabled() || !query.trim()) return "";
  const content = await readMemoryEpisodes({ query, plan: plan ?? buildRecallQueryPlan({ query, timeZone }), timeZone, semantic: true, onFact });
  return content.length === 0 ? "" : [
    "【相关事件记忆】",
    "这份资料来自旧的用户消息，只作背景。与本轮明确说明冲突时，以本轮用户说明为准。",
    MEMORY_CHRONOLOGY_RULE,
    ...content.map(item => `- ${item}`),
  ].join("\n");
}

function getWorldbookTriggerText(userInput: string): string {
  const contextMarkers = [
    "【本轮文件】",
    "【文档内容】",
    "【图片视觉信息】",
    "【图片附件】",
  ];
  const firstContextIndex = contextMarkers
    .map((marker) => userInput.indexOf(marker))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0];
  return (typeof firstContextIndex === "number" ? userInput.slice(0, firstContextIndex) : userInput).trim();
}

function appendWorldbook(parts: string[], trigger: string, recentMessages: Array<{ role: string; content: string }>): void {
  if (noStorySpoilers.test(trigger)) return;
  // DMAE：常驻始终注入；非常驻条目按 Activation 生命周期门控。
  // updateActivation 在调 LLM 之前跑 → 用户当轮命中的条目当轮就进 Prompt。
  try {
    const permanentWb = getPermanentWorldbookEntries();
    if (permanentWb.length > 0) {
      parts.push("【常驻背景】\n" + permanentWb.join("\n\n"));
    }

    const lastAssistant = recentMessages
      .filter(m => m.role === "assistant")
      .slice(-1)[0]?.content ?? "";
    updateWorldbookActivation(trigger, lastAssistant);  // 打分（本轮用户 + 上轮模型）
    const active = getActiveWorldbookEntries();           // 阈值门控 + 注入
    // One-Shot cascade：用户命中后连带触发的条目（不入 DMAE 状态表，只本轮有效）
    const cascade = getCascadeWorldbookEntries();
    const allInjected = active.length > 0 || cascade.length > 0;
    if (allInjected) {
      const sections: string[] = [];
      if (active.length > 0) {
        sections.push(active.join("\n\n"));
      }
      if (cascade.length > 0) {
        sections.push(cascade.join("\n\n"));
      }
      parts.push(INJECTION_HEADER + "\n" + INJECTION_PREAMBLE + "\n\n" + sections.join("\n\n"));
    }
  } catch (err) {
    console.warn("[Orchestrator] worldbook dmae failed:", err);
  }
}

/**
 * 构建 always-on 上下文：世界书 + L0/L1 画像。
 * 不涉及工具选择和执行——那些由 function calling 处理。
 */
export async function buildAlwaysOnContext(
  userInput: string,
  recentMessages: Array<{ role: string; content: string }>,
  includeProfile = true,
  useCompatibleProfile = false,
): Promise<string> {
  const parts: string[] = [];

  appendWorldbook(parts, getWorldbookTriggerText(userInput), recentMessages);

  // ── L0/L1 画像 ───────────────────────────────────────
  if (includeProfile && (useCompatibleProfile ? isPersonalMemoryEnabled() : isMemoryEnabled())) {
    try {
      const state = await memoryStore.load();
      const { l0, l1 } = state;
      const visible = await selectOwnerProfileFields(state);

      const l0Lines = [
        visible.has("L0.preferredName") && l0.preferredName && `称呼：${l0.preferredName}`,
        visible.has("L0.occupation") && l0.occupation && `职业：${l0.occupation}`,
        visible.has("L0.longTermInterests") && l0.longTermInterests && `长期兴趣：${l0.longTermInterests}`,
        visible.has("L0.permanentNote") && l0.permanentNote && `备注：${l0.permanentNote}`,
      ].filter(Boolean);

      const l1Lines = [
        visible.has("L1.recentGoals") && l1.recentGoals && `最近目标：${l1.recentGoals}`,
        visible.has("L1.recentPreferences") && l1.recentPreferences && `近期偏好：${l1.recentPreferences}`,
        visible.has("L1.currentProject") && l1.currentProject && `当前项目：${l1.currentProject}`,
      ].filter(Boolean);

      if (l0Lines.length > 0 || l1Lines.length > 0) {
        let memoryContext = "[记忆背景规则]\n以下画像与近期状态来自历史记录；仅用于理解本轮问题，不得代替用户最新请求。用户明确纠正时优先采用最新说明，旧项目不自动成为当前任务。\n\n";
        if (l0Lines.length > 0) {
          memoryContext += `[用户画像]\n${l0Lines.join("\n")}\n\n`;
        }
        if (l1Lines.length > 0) {
          memoryContext += `[近期状态]\n${l1Lines.join("\n")}\n\n`;
        }
        parts.push(memoryContext.trim());
      }
    } catch (err) {
      console.warn("[Orchestrator] memory load failed:", err);
    }
  }

  // ── 日志 ──────────────────────────────────────────────
  const enabledTools = toolRegistry.getEnabledTools();
  console.log("[Orchestrator] Always-on context built, enabled tools: " + enabledTools.map(t => t.id).join(", "));

  return parts.join("\n\n");
}
