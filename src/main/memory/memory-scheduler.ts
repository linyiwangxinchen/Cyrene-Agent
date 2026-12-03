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
  runReflectionAndCompression: (assertCurrent?: () => void) => Promise<void>
  runResolverQueueOnce: (assertCurrent?: () => void) => Promise<unknown>
  runDecay: () => Promise<void>
}

export class MemoryScheduler {
  private persistence = Promise.resolve()
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false
  private generation = 0
  private recovery?: Promise<void>
  private failures = new Map<string, { count: number; until: number }>()

  constructor(private readonly deps: MemorySchedulerDeps, private readonly options: {
    idleMs?: number; retryCooldownMs?: number; recoveryLimit?: number
  } = {}) {}

  dispose(): void {
    this.disposed = true
    this.generation++
    this.recovery = undefined
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  private current(version: number, generation: number): boolean {
    return !this.disposed && this.generation === generation && isMemoryEnabled() && getMemoryModeVersion() === version
  }

  private armIdle(delay = this.options.idleMs ?? 120_000): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (this.disposed || !isMemoryEnabled()) return
    const version = getMemoryModeVersion(), generation = this.generation
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.current(version, generation)) void this.resumePending().catch(error => console.warn("[PMRS/Scheduler] 空闲恢复失败", error))
    }, Math.max(1, delay))
    this.timer.unref?.()
  }

  /** A bounded recovery pass also accepts short sessions, without inventing a new round. */
  async resumePending(): Promise<void> {
    if (!isMemoryEnabled()) return
    if (this.disposed) { this.disposed = false; this.failures.clear() }
    if (this.recovery) return this.recovery
    const version = getMemoryModeVersion()
    const generation = this.generation
    const operation = this.recoverPending(version, generation)
    this.recovery = operation
    try { await operation } finally { if (this.recovery === operation) this.recovery = undefined }
  }

  private async recoverPending(version: number, generation: number): Promise<void> {
    await this.persistence
    if (!this.current(version, generation)) return
    const excluded = [...this.failures].filter(([, failure]) => failure.until > Date.now()).map(([id]) => id)
    const limit = Math.max(1, Math.min(16, this.options.recoveryLimit ?? 4))
    const ready = await this.deps.pending.listReady({ includePartial: true, limit, excludeConversationIds: excluded })
    if (!this.current(version, generation)) return
    for (const { conversationId, throughSeq } of ready) {
      if (!this.current(version, generation)) return
      await this.enqueueMemoryWrite(conversationId, { roundCount: 0, added: false, seq: throughSeq }, version, generation, true)
    }
    if (!this.current(version, generation)) return
    const retryAt = Math.min(...[...this.failures.values()].map(failure => failure.until).filter(until => Number.isFinite(until) && until > Date.now()))
    if (ready.length) this.armIdle()
    else if (Number.isFinite(retryAt)) this.armIdle(Math.max(this.options.idleMs ?? 120_000, retryAt - Date.now()))
  }

  private enqueueMemoryWrite(conversationId: string, recorded: { roundCount: number; added: boolean; seq?: number }, version: number, generation: number, includePartial = false): Promise<void> {
    const completedMaintenance = new Set<MaintenancePhase>()
    return this.deps.enqueueTask("MemoryMaintenance", () => this.runQueuedMemoryWrite(conversationId, recorded, version, generation, completedMaintenance, includePartial))
      .catch(e => {
        if (!this.current(version, generation)) return
        // CTA edits are retried from current evidence; provider/storage failures cool down.
        if (!(e instanceof Error && e.message === "MEMORY_SOURCE_CHANGED")) {
          const count = (this.failures.get(conversationId)?.count ?? 0) + 1
          this.failures.set(conversationId, { count, until: count >= 2 ? Infinity : Date.now() + (this.options.retryCooldownMs ?? 300_000) })
        }
        console.error("[PMRS/Scheduler] 记忆维护失败，保留待处理来源", e)
      })
  }

  async scheduleMemoryWrite(userInput: string, assistantReply: string, conversationId?: string, source?: MemoryTurnSource): Promise<void> {
    if (this.disposed || !isMemoryEnabled()) return;
    const version = getMemoryModeVersion()
    const generation = this.generation
    if (!conversationId || !source?.userTurnId || !source.assistantEntryId) {
      console.warn("[PMRS/Scheduler] 缺少消息来源，跳过无法校验的记忆轮次")
      return
    }
    // Persist outside the LLM queue: a busy judge must not delay durability of new replies.
    this.persistence = this.persistence.then(async () => {
      if (!this.current(version, generation)) return
      const l1 = await this.deps.getL1()
      if (!this.current(version, generation)) return
      const recorded = await this.deps.pending.record({ userInput, assistantReply, conversationId, ...source }, l1.roundCount || 0)
      if (!this.current(version, generation)) return
      // New evidence may wake an exhausted retry, but never bypasses its cooldown.
      if (recorded.added && this.failures.get(conversationId)?.until === Infinity) {
        this.failures.set(conversationId, { count: 0, until: Date.now() + (this.options.retryCooldownMs ?? 300_000) })
      }
      this.armIdle()
      void this.enqueueMemoryWrite(conversationId, recorded, version, generation)
    }).catch((e) => {
      console.error("[PMRS/Scheduler] 记忆写入失败，不影响主流程", e)
    })
    await this.persistence
  }

  private async runQueuedMemoryWrite(conversationId: string, recorded: { roundCount: number; added: boolean; seq?: number }, version: number, generation: number, completedMaintenance: Set<MaintenancePhase>, includePartial: boolean): Promise<void> {
    const isCurrent = () => this.current(version, generation);
    if (!isCurrent()) return;
    let batchFailure: { error: unknown } | undefined
    // Six pending live user turns per conversation, plus two processed context turns.
    for (let batchIndex = 0; batchIndex < 1 && recorded.seq !== undefined && isCurrent()
      && (this.failures.get(conversationId)?.until ?? 0) <= Date.now(); batchIndex++) {
      const batch = await this.deps.pending.batch(conversationId, recorded.seq, { includePartial })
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
        this.failures.delete(conversationId)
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
    if (needsMaintenance) await this.runPeriodicMaintenance(recorded.roundCount, isCurrent, completedMaintenance)
    recorded.added = false
    // Keep the durable count current, but let the queue see rate limits and apply its bounded retry.
    if (batchFailure) throw batchFailure.error
  }

  private async runPeriodicMaintenance(maintenanceCount: number, isCurrent: () => boolean, completed: Set<MaintenancePhase>): Promise<void> {
    const assertCurrent = () => { if (!isCurrent()) throw new Error("MEMORY_SOURCE_CHANGED") }
    if (maintenanceCount % 5 === 0 && !completed.has("resolver")) {
      if (!isCurrent()) return;
      try {
        await this.deps.runResolverQueueOnce(assertCurrent)
      } catch (err) {
        console.warn("[PMRS/Scheduler] Resolver 队列处理失败，不影响主流程", err)
      }
      completed.add("resolver")
    }

    if (maintenanceCount % 20 === 0 && !completed.has("reflection")) {
      if (!isCurrent()) return;
      console.log("[PMRS/Scheduler] 达到 20 轮，触发回顾 + 片段压缩")
      await this.deps.runReflectionAndCompression(assertCurrent)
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
  runResolverQueueOnce: assertCurrent => runResolverQueueOnce({ assertCurrent }),
  runDecay: () => memoryManager.runDecay(),
})
