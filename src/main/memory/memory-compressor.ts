// 片段压缩 + 回顾引擎
//
// 每 20 轮触发一次：
//   阶段 A — 片段压缩：聚类相似片段条目，合并为一条总结
//   阶段 B — 回顾：审视当前画像/近况，建议更新
//
// 通过 enqueueLLMTask 在后台执行，不影响主对话流程。

import { memoryStore } from "./memory-store";
import { addL2MemoryVector, deleteUserMemoryVectors, getEntriesBySource } from "../rag/index";
import { cosineSimilarity } from "../rag/vectorstore";
import type { L2Memory } from "./memory-types";
import { commitMemoryCompression } from "./memory-compression-transaction";
import { invokeMemoryLlm } from "./memory-llm-client";
import { runMemoryReflection } from "./memory-reflection";
import { captureConsolidationSources, memoryConsolidationGeneration } from "./memory-consolidation-sources";
import { selectOwnerL2Memories } from "./memory-owner-recall";
import { candidateSources } from "./memory-source-policy";

// ── 阶段 A：片段压缩（纯文本总结，不需要结构化输出） ──

const SIMILARITY_THRESHOLD = 0.85;
const MIN_GROUP_SIZE = 3;

interface GroupedEntry {
  l2: L2Memory;
  embedding: number[];
}

async function compressMemories(assertGeneration: () => void): Promise<number> {
  const allL2 = structuredClone(await selectOwnerL2Memories(await memoryStore.load()));
  const activeL2 = allL2.filter((m) => m.status === "active" && !m.isSummary && m.ragId);

  if (activeL2.length < MIN_GROUP_SIZE) {
    console.log("[PMRS/Compressor] 活跃 L2 条目不足，跳过压缩");
    return 0;
  }

  // 从 RAG 库获取 user_memory 条目，建立 ragId → embedding 映射
  const ragEntries = getEntriesBySource("user_memory");

  // 分组
  const groups: GroupedEntry[][] = [];
  const used = new Set<string>();

  for (const l2 of activeL2) {
    if (used.has(l2.id)) continue;
    const ragEntry = ragEntries.find((e) => e.id === l2.ragId);
    if (!ragEntry) continue;

    const group: GroupedEntry[] = [{ l2, embedding: ragEntry.embedding }];
    used.add(l2.id);

    for (const other of activeL2) {
      if (used.has(other.id)) continue;
      const otherRag = ragEntries.find((e) => e.id === other.ragId);
      if (!otherRag) continue;

      const sim = cosineSimilarity(ragEntry.embedding, otherRag.embedding);
      if (sim >= SIMILARITY_THRESHOLD) {
        group.push({ l2: other, embedding: otherRag.embedding });
        used.add(other.id);
      }
    }

    if (group.length >= MIN_GROUP_SIZE) groups.push(group);
  }

  if (groups.length === 0) {
    console.log("[PMRS/Compressor] 无需压缩的组");
    return 0;
  }

  // 对每组调 LLM 生成总结
  let totalCompressed = 0;
  for (const group of groups) {
    try {
      const parents = group.map(entry => entry.l2);
      const guard = await captureConsolidationSources(parents.flatMap(candidateSources), parents, assertGeneration);
      const texts = group.map((g) => `- ${g.l2.content}`);
      const prompt = [
        "你是一个记忆总结助手。以下是一组相似的用户记忆条目，请将它们合并成一条简洁的总结。",
        "要求：",
        "- 保留所有关键信息，去重",
        "- 用中文自然语言",
        "- 控制在 100 字以内",
        "- 直接输出总结文本，不要额外解释",
        "",
        "记忆条目：",
        ...texts,
      ].join("\n");

      const result = await invokeMemoryLlm({
        operation: "compress",
        messages: [
          { role: "system", content: "你是一个简洁的记忆总结助手。" },
          { role: "user", content: prompt },
        ],
        maxOutputTokens: 300,
      });

      const cleanSummary = result.text.replace(/^["「『]|["」』]$/g, "").trim();
      if (!cleanSummary || cleanSummary.length < 5) continue;

      const subEntryIds = group.map((g) => g.l2.id);
      await commitMemoryCompression({
        content: cleanSummary,
        triggerText: group[0].l2.triggerText,
        sourceConversationId: group[0].l2.sourceConversationId,
        sourceLocators: guard.sources,
        sources: group.map((entry) => ({
          id: entry.l2.id,
          ragId: entry.l2.ragId,
          status: entry.l2.status,
        })),
      }, {
        createSummary: (input) => memoryStore.addL2Memory(input, guard.assertCurrent),
        assertSourcesCurrent: guard.assertCurrent,
        addSummaryVector: addL2MemoryVector,
        markSummarySynced: async (l2Id, ragId) => Boolean(await memoryStore.markL2SyncStatus(l2Id, "synced", ragId)),
        archiveSources: (_ids, summaryId) => memoryStore.commitL2Consolidation(summaryId, parents, guard.assertCurrent),
        // Atomic commit cannot partially archive parents. Never undo a concurrent owner edit.
        restoreSources: async () => {},
        deactivateSummary: (id) => memoryStore.updateL2Status([id], "archived"),
        deleteSummary: (id) => memoryStore.deleteL2(id),
        deleteVectors: (ids) => deleteUserMemoryVectors(ids),
        warn: (message, error) => console.warn(`[PMRS/Compressor] ${message}:`, error),
      });

      // 记录日志
      await memoryStore.appendReflectionLog({
        type: "compression",
        summary: `压缩 ${subEntryIds.length} 条记忆为一条总结`,
        details: `原条目：${texts.join(" | ")}\n总结：${cleanSummary}`,
      });

      totalCompressed += subEntryIds.length;
      console.log(`[PMRS/Compressor] 压缩了 ${subEntryIds.length} 条 → "${cleanSummary.slice(0, 40)}"`);
    } catch (err) {
      console.warn("[PMRS/Compressor] 组压缩失败:", err);
    }
  }

  return totalCompressed;
}

// ── 公开入口 ──

/**
 * 运行片段压缩 + 回顾。
 * 由 scheduleMemoryWrite 在每 20 轮时触发。
 */
export async function runMemoryCompression(assertRunCurrent: () => void = () => {}): Promise<void> {
  console.log("[PMRS/Compressor] 达到 20 轮，触发回顾 + 片段压缩");
  const assertMode = memoryConsolidationGeneration();
  const assertGeneration = () => { assertRunCurrent(); assertMode(); };
  assertGeneration();
  // A crash before the atomic publication leaves a hidden draft; clean only those drafts.
  for (const memory of (await memoryStore.getAllL2()).filter(item => item.consolidationPending)) {
    assertGeneration();
    const vectors = [...new Set([...(memory.ragId ? [memory.ragId] : []),
      ...getEntriesBySource("user_memory").filter(entry => entry.metadata?.l2Id === memory.id).map(entry => entry.id)])];
    if (vectors.length) await deleteUserMemoryVectors(vectors);
    await memoryStore.deleteL2(memory.id);
  }
  try { await runMemoryReflection(assertGeneration); }
  catch (error) { console.warn("[PMRS/Recap] 来源核验或更新失败，保留原画像:", error); }
  assertGeneration();
  await compressMemories(assertGeneration);
}

/** @deprecated Use runMemoryCompression instead. */
export const runReflectionAndCompression = runMemoryCompression;
