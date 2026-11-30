import { enqueueLLMTask } from "../llm-queue"
import { runReflectionAndCompression } from "./memory-compressor"
import { entityGraph } from "./entity-graph"
import type { ExtractedEntity } from "./entity-graph"
import { memoryJudge } from "./memory-judge"
import { memoryManager } from "./memory-manager"
import { runResolverQueueOnce } from "./memory-resolver"
import { memoryStore } from "./memory-store"
import type { MemoryJudgeResult } from "./memory-schemas"
import type { L1Profile, MemoryCandidate, MemoryJudgeTurn } from "./memory-types"
import { getMemoryModeVersion, isMemoryEnabled } from "./memory-mode"
import { memoryPendingTurns } from "./memory-pending-turns"
import type { MemoryPendingStore, MemoryTurnSource, PendingMemoryTurn } from "./memory-pending-types"
import { attachCandidateSources, isForgottenSource } from "./memory-source-policy"

type MaintenancePhase = "resolver" | "reflection" | "decay"

export interface MemorySchedulerDeps {
  enqueueTask: <T>(label: string, task: () => Promise<T>) => Promise<T>
  judgeMemory: (turns: MemoryJudgeTurn[], conversationId: string) => Promise<MemoryJudgeResult>
  writeMemory: (candidates: MemoryCandidate[], assertSourceCurrent: () => Promise<void>) => Promise<void>
  pending: MemoryPendingStore
  filterSources?: (turns: PendingMemoryTurn[]) => Promise<PendingMemoryTurn[]>
  /** 把 judge 顺手抽取的命名实体入库（零额外 LLM 调用） */
  ingestEntities: (entities: ExtractedEntity[]) => void
  getL1: () => Promise<L1Profile>
  replaceL1Field: (field: "roundCount", value: number) => Promise<void>
  runReflectionAndCompression: () => Promise<void>
  runResolverQueueOnce: () => Promise<unknown>
  runDecay: () => Promise<void>
}

export class MemoryScheduler {
  private persistence = Promise.resolve()

  constructor(private readonly deps: MemorySchedulerDeps) {}

  /** Resume durable full batches without manufacturing a new conversational round. */
  async resumePending(): Promise<void> {
    if (!isMemoryEnabled()) return
    const version = getMemoryModeVersion()
    await this.persistence
    const ready = await this.deps.pending.listReady()
    if (!isMemoryEnabled() || getMemoryModeVersion() !== version) return
    await Promise.all(ready.map(({ conversationId, throughSeq }) =>
      this.enqueueMemoryWrite(conversationId, { roundCount: 0, added: false, seq: throughSeq }, version)))
  }

  private enqueueMemoryWrite(conversationId: string, recorded: { roundCount: number; added: boolean; seq?: number }, version: number): Promise<void> {
    const completedMaintenance = new Set<MaintenancePhase>()
    return this.deps.enqueueTask("MemoryMaintenance", () => this.runQueuedMemoryWrite(conversationId, recorded, version, completedMaintenance))
      .catch(e => console.error("[PMRS/Scheduler] 记忆维护失败", e))
  }

  async scheduleMemoryWrite(userInput: string, assistantReply: string, conversationId?: string, source?: MemoryTurnSource): Promise<void> {
    if (!isMemoryEnabled()) return;
    const version = getMemoryModeVersion()
    if (!conversationId || !source?.userTurnId || !source.assistantEntryId) {
      console.warn("[PMRS/Scheduler] 缺少消息来源，跳过无法校验的记忆轮次")
      return
    }
    // Persist outside the LLM queue: a busy judge must not delay durability of new replies.
    this.persistence = this.persistence.then(async () => {
      if (!isMemoryEnabled() || getMemoryModeVersion() !== version) return
      const l1 = await this.deps.getL1()
      if (getMemoryModeVersion() !== version) return
      const recorded = await this.deps.pending.record({ userInput, assistantReply, conversationId, ...source }, l1.roundCount || 0)
      void this.enqueueMemoryWrite(conversationId, recorded, version)
    }).catch((e) => {
      console.error("[PMRS/Scheduler] 记忆写入失败，不影响主流程", e)
    })
    await this.persistence
  }

  private async runQueuedMemoryWrite(conversationId: string, recorded: { roundCount: number; added: boolean; seq?: number }, version: number, completedMaintenance: Set<MaintenancePhase>): Promise<void> {
    const isCurrent = () => isMemoryEnabled() && getMemoryModeVersion() === version;
    if (!isCurrent()) return;
    let batchFailure: { error: unknown } | undefined
    // Six pending live user turns per conversation, plus two processed context turns.
    while (recorded.seq !== undefined && isCurrent()) {
      const batch = await this.deps.pending.batch(conversationId, recorded.seq)
      if (!batch) break
      const usable = await this.deps.filterSources?.(batch.turns) ?? batch.turns
      const assertSourceCurrent = async () => {
        if (!isCurrent() || !await this.deps.pending.current(batch.turns)) throw new Error("MEMORY_SOURCE_CHANGED")
        if (this.deps.filterSources && (await this.deps.filterSources(usable)).length !== usable.length) throw new Error("MEMORY_SOURCE_CHANGED")
        if (!isCurrent()) throw new Error("MEMORY_SOURCE_CHANGED")
      }
      try {
        await assertSourceCurrent()
        if (!usable.length) { if (!await this.deps.pending.consume(batch)) break; continue }
        const turns = usable.map(({ userInput, assistantReply }) => ({ userInput, assistantReply }))
        const { candidates, entities } = await this.deps.judgeMemory(turns, conversationId)
        await assertSourceCurrent()
        if (candidates.length > 0) {
          await this.deps.writeMemory(candidates.map(candidate => attachCandidateSources(candidate, conversationId, usable)), assertSourceCurrent)
        }
        await assertSourceCurrent()
        if (entities.length > 0) {
          this.deps.ingestEntities(entities)
        }
        if (!await this.deps.pending.consume(batch)) break
      } catch (err) {
        console.error("[PMRS/Scheduler] Judge/Manager 失败或来源失效，保留有效待处理轮次", err)
        batchFailure = { error: err }
        break
      }
    }
    // Regeneration/replayed completions must not repeat periodic maintenance.
    if (!isCurrent()) return
    const newCount = await this.deps.pending.count()
    if (!isCurrent()) return
    await this.deps.replaceL1Field("roundCount", newCount)
    const needsMaintenance = recorded.added && newCount >= recorded.roundCount
    // A queue retry resumes the failed phase without repeating completed maintenance.
    if (needsMaintenance) await this.runPeriodicMaintenance(recorded.roundCount, version, completedMaintenance)
    recorded.added = false
    // Keep the durable count current, but let the queue see rate limits and apply its bounded retry.
    if (batchFailure) throw batchFailure.error
  }

  private async runPeriodicMaintenance(maintenanceCount: number, version: number, completed: Set<MaintenancePhase>): Promise<void> {
    const isCurrent = () => isMemoryEnabled() && getMemoryModeVersion() === version;
    if (maintenanceCount % 5 === 0 && !completed.has("resolver")) {
      if (!isCurrent()) return;
      try {
        await this.deps.runResolverQueueOnce()
      } catch (err) {
        console.warn("[PMRS/Scheduler] Resolver 队列处理失败，不影响主流程", err)
      }
      completed.add("resolver")
    }

    if (maintenanceCount % 20 === 0 && !completed.has("reflection")) {
      if (!isCurrent()) return;
      console.log("[PMRS/Scheduler] 达到 20 轮，触发回顾 + 片段压缩")
      await this.deps.runReflectionAndCompression()
      completed.add("reflection")
    }

    if (maintenanceCount % 50 === 0 && !completed.has("decay")) {
      if (!isCurrent()) return;
      try {
        await this.deps.runDecay()
      } catch (err) {
        console.warn("[PMRS/Scheduler] L2 权重衰减失败，不影响主流程", err)
      }
      completed.add("decay")
    }
  }
}

export const memoryScheduler = new MemoryScheduler({
  enqueueTask: enqueueLLMTask,
  judgeMemory: (turns, conversationId) => memoryJudge.judgeRecentTurns(turns, conversationId),
  writeMemory: async (candidates, assertSourceCurrent) => { await memoryManager.writeMemory(candidates, assertSourceCurrent) },
  pending: memoryPendingTurns,
  filterSources: async turns => {
    const store = await memoryStore.load()
    return turns.filter(turn => !isForgottenSource(store, { conversationId: turn.conversationId, messageId: turn.userEntryId }))
  },
  ingestEntities: (entities) => entityGraph.ingestEntities(entities),
  getL1: () => memoryStore.getL1(),
  replaceL1Field: (field, value) => memoryStore.replaceL1Field(field, value),
  runReflectionAndCompression,
  runResolverQueueOnce,
  runDecay: () => memoryManager.runDecay(),
})
