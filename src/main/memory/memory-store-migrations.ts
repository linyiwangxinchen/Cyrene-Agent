import { MemoryStore } from "./memory-types"
import { candidateSources, normalizeMemorySources } from "./memory-source-policy"
import type { MemorySourceLocator } from "../../shared/memory-governance"
import {
  CURRENT_MEMORY_SCHEMA_VERSION,
  DEFAULT_L1,
  createDefaultL0,
  extractMemoryKeywords,
} from "./memory-store-defaults"

export function repairMigrations(store: Partial<MemoryStore>): MemoryStore {
  const repaired: MemoryStore = {
    schemaVersion: CURRENT_MEMORY_SCHEMA_VERSION,
    l0: { ...createDefaultL0(), ...store.l0 },
    l1: { ...DEFAULT_L1, ...store.l1 },
    l2: Array.isArray(store.l2) ? store.l2.map((memory) => {
      const keywords = Array.isArray(memory.keywords) && memory.keywords.length > 0
        ? memory.keywords
        : extractMemoryKeywords(`${memory.content} ${memory.triggerText}`)
      return {
        ...memory,
        syncStatus: memory.syncStatus ?? (memory.ragId ? "synced" : "pending_sync"),
        evidenceIds: Array.isArray(memory.evidenceIds) ? memory.evidenceIds : [],
        keywords,
      }
    }) : [],
    evidence: Array.isArray(store.evidence) ? store.evidence : [],
    reflectionLogs: Array.isArray(store.reflectionLogs) ? store.reflectionLogs : [],
    conflictLogs: Array.isArray(store.conflictLogs) ? store.conflictLogs.map((log) => ({
      ...log,
      resolverStatus: log.resolverStatus ?? (log.resolverPriority && log.resolverPriority !== "none" ? "queued" : "not_queued"),
      resolverAttemptCount: typeof log.resolverAttemptCount === "number" ? log.resolverAttemptCount : 0,
    })) : [],
    l2DmaeStates: Array.isArray(store.l2DmaeStates) ? store.l2DmaeStates : [],
    profileSources: store.profileSources && typeof store.profileSources === "object" ? store.profileSources : {},
    forgetting: {
      memoryIds: Array.isArray(store.forgetting?.memoryIds) ? store.forgetting.memoryIds.filter(id => typeof id === "string") : [],
      sourceKeys: Array.isArray(store.forgetting?.sourceKeys) ? store.forgetting.sourceKeys.filter(id => typeof id === "string") : [],
      factKeys: Array.isArray(store.forgetting?.factKeys) ? store.forgetting.factKeys.filter(id => typeof id === "string") : [],
      derivedSourceKeys: Array.isArray(store.forgetting?.derivedSourceKeys) ? store.forgetting.derivedSourceKeys.filter(id => typeof id === "string") : [],
      socialFactKeys: Array.isArray(store.forgetting?.socialFactKeys) ? store.forgetting.socialFactKeys.filter(id => typeof id === "string") : [],
      wikiClaimKeys: Array.isArray(store.forgetting?.wikiClaimKeys) ? store.forgetting.wikiClaimKeys.filter(id => typeof id === "string") : [],
      profileRecords: Array.isArray(store.forgetting?.profileRecords) ? store.forgetting.profileRecords.filter(record => typeof record?.key === "string" && Array.isArray(record.sourceKeys) && record.sourceKeys.every(key => typeof key === "string")) : [],
    },
    version: typeof store.version === "number" ? store.version : 1,
  }

  // Repair only derivations whose complete parent graph is still retained. Never
  // guess conversation IDs for old resolver arrays that mixed multiple chats.
  const byId = new Map(repaired.l2.map(memory => [memory.id, memory]))
  const visiting = new Set<string>()
  const repairedSources = new Map<string, MemorySourceLocator[]>()
  const sourcesFor = (id: string): MemorySourceLocator[] => {
    if (visiting.has(id)) return []
    const memory = byId.get(id)
    if (!memory || repaired.forgetting?.memoryIds.includes(id)) return []
    if (repairedSources.has(id)) return repairedSources.get(id)!
    visiting.add(id)
    const resolver = repaired.conflictLogs?.find(log => log.resolutionMemoryId === id)
    const parents = memory.subEntryIds ?? (resolver ? [resolver.targetL2Id, resolver.sourceL2Id] : undefined)
    if (memory.sourceLocators !== undefined) memory.sourceLocators = normalizeMemorySources(memory.sourceLocators)
    else if (parents?.length) {
      const inherited = parents.map(sourcesFor)
      memory.sourceLocators = inherited.every(sources => sources.length) ? normalizeMemorySources(inherited.flat()) : []
      memory.subEntryIds = [...parents]
      // The old merged messageIds were ambiguous; canonical tuples now carry the evidence.
      delete memory.sourceMessageIds
    } else if (memory.isSummary) memory.sourceLocators = []
    const sources = candidateSources(memory)
    repairedSources.set(id, sources)
    visiting.delete(id)
    return sources
  }
  for (const memory of repaired.l2) sourcesFor(memory.id)

  // V5 DMAE：为没有 l2DmaeState 的 L2 补初始化
  const stateIds = new Set(repaired.l2DmaeStates?.map((s) => s.l2Id) ?? [])
  for (const memory of repaired.l2) {
    if (!stateIds.has(memory.id)) {
      repaired.l2DmaeStates!.push({
        l2Id: memory.id,
        activation: 0,
        intrinsicValue: 0,
        userSilence: 0,
        modelSilence: 0,
        recentUserHits: [],
        state: memory.status === "archived" ? "archived" : "archived",
      })
    }
  }

  return repaired
}
