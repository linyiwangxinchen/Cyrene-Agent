import { L0_FIELD_DESCRIPTIONS } from "./memory-types";
import { memoryStore, type L0WritableField } from "./memory-store";
import { selectOwnerL2Memories, selectOwnerProfileFields } from "./memory-owner-recall";
import { candidateSources, memorySourceKey, normalizeMemorySources } from "./memory-source-policy";
import { captureConsolidationSources } from "./memory-consolidation-sources";
import { invokeMemoryStructuredOutput, getDefaultMaxOutputTokens } from "./memory-llm-client";
import { parseMemoryReflectionResult, validateMemoryReflectionBusiness, type MemoryReflectionItem } from "./memory-schemas";

const L1_FIELDS = new Set(["recentGoals", "recentPreferences", "currentProject"]);

/** Reflection can reorganize verified user evidence, never turn the current profile into new evidence. */
export async function runMemoryReflection(assertGeneration: () => void): Promise<void> {
  const initial = structuredClone(await memoryStore.load());
  const validProfiles = await selectOwnerProfileFields(initial);
  const memories = (await selectOwnerL2Memories(initial)).filter(memory => !memory.isSummary && !memory.subEntryIds?.length)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 24);
  const sources = normalizeMemorySources([
    ...Object.entries(initial.profileSources ?? {}).flatMap(([key, value]) => validProfiles.has(key) && !value.ownerManaged ? value.sources : []),
    ...memories.flatMap(candidateSources),
  ]).slice(0, 32);
  if (!sources.length) return;
  const guard = await captureConsolidationSources(sources, [], assertGeneration);
  // Bounded original text, with no invented quotation or model-generated source locator.
  let budget = 12_000;
  const evidence = guard.sources.flatMap((source, i) => {
    const text = guard.facts[i].text.slice(0, Math.min(1000, budget));
    budget -= text.length;
    return text.length >= 2 ? [{ id: `s${i + 1}`, source, text }] : [];
  });
  if (!evidence.length) return;
  const profile = Object.fromEntries(Object.entries(initial.profileSources ?? {})
    .filter(([key]) => validProfiles.has(key)).map(([key, record]) => [key, {
      content: record.content, ownerManaged: record.ownerManaged === true,
    }]));
  const items = await invokeMemoryStructuredOutput<MemoryReflectionItem[]>({
    operation: "reflect",
    systemPrompt: [
      "你是谨慎的用户画像整理助手，只输出 JSON 对象 {\"updates\":[] }。",
      "原画像只是待核对的旧结论，不能当成新证据。仅依据下列用户原话；引语、假设、角色台词、临时心情不能升级为长期事实。",
      "没有新的充分依据或原值已经准确时，不更新；ownerManaged 的手工字段不可修改。",
      "每个更新必须有 layer、field、content、confidence 和 evidence；evidence 是 [{sourceId,quote}]，quote 必须逐字引用对应原话。",
      "多个事实合并时逐项保留证据，不得用只支持其中一个事实的引文支持整个新画像。",
      "L0 仅明确、稳定的用户事实；近期变化写入 L1，当前原话优先于旧结论。",
    ].join("\n"),
    userPrompt: JSON.stringify({
      currentProfile: profile,
      fields: { L0: L0_FIELD_DESCRIPTIONS, L1: [...L1_FIELDS] },
      evidence: evidence.map(({ id, text }) => ({ sourceId: id, text })),
    }),
    maxOutputTokens: getDefaultMaxOutputTokens("reflect"),
    parseSchema: parseMemoryReflectionResult,
    validateBusiness: validateMemoryReflectionBusiness,
  });
  await guard.assertCurrent();
  const updated = new Set<string>();
  for (const item of items) {
    if (!item.field || !item.content?.trim() || item.confidence < 0.6 || item.confidence > 1) continue;
    if (item.layer === "L0" ? !Object.hasOwn(L0_FIELD_DESCRIPTIONS, item.field) : !L1_FIELDS.has(item.field)) continue;
    const key = `${item.layer}.${item.field}`;
    const oldValue = Reflect.get(item.layer === "L0" ? initial.l0 : initial.l1, item.field);
    const oldSource = initial.profileSources?.[key];
    const content = item.content.trim();
    if (updated.has(key) || oldSource?.ownerManaged || oldValue === content || (item.layer === "L0" && initial.l0.isPinned)) continue;
    const selections = item.evidence?.map(reference => {
      const source = evidence.find(entry => entry.id === reference.sourceId);
      return typeof reference.quote === "string" && reference.quote.trim().length >= 2
        && source?.text.includes(reference.quote) ? source : undefined;
    }) ?? [];
    if (!selections.length || selections.some(source => !source)) continue;
    const selectedSources = normalizeMemorySources(selections.map(source => source!.source));
    // Keep the exact baseline until this update commits, including owner edits and pin changes.
    const assertCurrent = async () => {
      await guard.assertCurrent();
      const current = await memoryStore.load();
      if (Reflect.get(item.layer === "L0" ? current.l0 : current.l1, item.field!) !== oldValue
        || JSON.stringify(current.profileSources?.[key]) !== JSON.stringify(oldSource)
        || (item.layer === "L0" && current.l0.isPinned)) throw new Error("MEMORY_PROFILE_CHANGED");
    };
    if (item.layer === "L0") await memoryStore.upsertL0Field(item.field as L0WritableField, content, assertCurrent, selectedSources);
    else await memoryStore.replaceL1Field(item.field as "recentGoals" | "recentPreferences" | "currentProject", content, assertCurrent, selectedSources);
    updated.add(key);
    await memoryStore.appendReflectionLog({
      type: item.layer === "L0" ? "l0_update" : "l1_update",
      summary: `${key} 依据 ${selectedSources.length} 条现存用户来源更新`,
      details: JSON.stringify(selectedSources.map(memorySourceKey)),
    });
  }
}
