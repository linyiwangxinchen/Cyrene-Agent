import type { MemorySourceLocator } from "../../shared/memory-governance";
import type { L2Memory } from "./memory-types";
import { activeMemorySourceFacts, activeOwnerSourceKeys } from "./memory-owner-recall";
import { getMemoryModeVersion, isVectorMemoryEnabled } from "./memory-mode";
import { memoryStore } from "./memory-store";
import { candidateSources, isForgottenFact, isInvalidDerivedMemorySource, memorySourceKey, normalizeMemorySources } from "./memory-source-policy";

/** Excludes recall counters; a concurrent recall must not invalidate consolidation. */
export function consolidationMemoryVersion(memory: L2Memory): string {
  return JSON.stringify([memory.id, memory.content, memory.triggerText, memory.sourceQuote, memory.status,
    memory.ragId, memory.syncStatus, memory.isPinned, memory.subEntryIds, memory.evidenceIds, candidateSources(memory)]);
}

export function memoryConsolidationGeneration(): () => void {
  const version = getMemoryModeVersion();
  return () => {
    if (!isVectorMemoryEnabled() || getMemoryModeVersion() !== version) throw new Error("MEMORY_MODE_CHANGED");
  };
}

/** Exact CTA entry IDs plus current text prevent a late result from surviving edit/withdrawal. */
export async function captureConsolidationSources(
  input: readonly MemorySourceLocator[],
  memories: readonly L2Memory[] = [],
  assertGeneration = memoryConsolidationGeneration(),
) {
  const sources = normalizeMemorySources(input);
  if (!sources.length || memories.some(memory => !candidateSources(memory).length)) throw new Error("MEMORY_SOURCE_UNVERIFIED");
  const versions = new Map(memories.map(memory => [memory.id, consolidationMemoryVersion(memory)]));
  const read = async () => {
    assertGeneration();
    const [active, facts] = await Promise.all([activeOwnerSourceKeys(sources), activeMemorySourceFacts(sources)]);
    assertGeneration();
    const store = await memoryStore.load();
    if (sources.some((source, i) => !active.has(memorySourceKey(source)) || !facts[i] || facts[i]?.role !== "user"
      || isInvalidDerivedMemorySource(store, source))) throw new Error("MEMORY_SOURCE_CHANGED");
    for (const [id, version] of versions) {
      const current = store.l2.find(memory => memory.id === id);
      if (!current || consolidationMemoryVersion(current) !== version
        || candidateSources(current).some(source => isForgottenFact(store, source, current.content))) throw new Error("MEMORY_SOURCE_CHANGED");
    }
    return facts.map(fact => ({ text: fact!.text, at: fact!.at, role: fact!.role }));
  };
  const facts = await read();
  const expected = JSON.stringify(facts);
  return {
    sources, facts,
    assertCurrent: async () => {
      if (JSON.stringify(await read()) !== expected) throw new Error("MEMORY_SOURCE_CHANGED");
    },
  };
}
