import { activeMemorySourceEntry, activeMemorySourceFacts, selectOwnerL2Memories } from "./memory-owner-recall";
import { memoryStore } from "./memory-store";
import { candidateSources, memorySourceKey } from "./memory-source-policy";
import { getMemoryModeVersion, isVectorMemoryEnabled } from "./memory-mode";
import { cuesOf, matchEvent, observeEvents } from "./fading";
import type { MemoryFactObserver } from "./memory-mention-types";

export async function afterOwnerMessage(
  conversationId: string,
  source: { userTurnId: string; assistantEntryId: string },
  text: string
) {
  const version = getMemoryModeVersion();
  if (!isVectorMemoryEnabled() || !text || !source.userTurnId || !source.assistantEntryId) return;
  const active = await activeMemorySourceEntry(conversationId, source);
  if (!active) return;
  const sourceRef = { conversationId, messageId: active };
  const [fact] = await activeMemorySourceFacts([sourceRef]);
  if (fact?.role !== "user" || fact.text.trim() !== text.trim()) return;
  const state = await memoryStore.load();
  const now = Date.now(),
    hit = matchEvent(state.l2, text);
  const keys = new Set(
    state.l2
      .filter((m) => {
        if (m === hit) return true;
        const prior = m.recall;
        if (
          prior &&
          (prior.visibility === "faded" ||
            now - (prior.lastVerifiedMentionAt ?? prior.observedSince) < 90 * 86400000)
        )
          return false;
        return cuesOf(m).length === 2;
      })
      .map((m) => m.id)
  );
  if (!keys.size) return;
  const verified = await selectOwnerL2Memories(state, keys, true);
  if (!verified.length || state !== (await memoryStore.load()) || version !== getMemoryModeVersion()) return;
  const ids = new Set(verified.map((m) => m.id));
  const next = structuredClone(state);
  if (
    observeEvents(
      next.l2.filter((m) => ids.has(m.id)),
      now,
      hit ? text : "",
      memorySourceKey(sourceRef)
    )
  )
    await memoryStore.save(next);
}

export async function recallOldEvent(text: string, onFact: MemoryFactObserver) {
  const version = getMemoryModeVersion();
  if (!isVectorMemoryEnabled()) return "";
  const state = await memoryStore.load();
  const hit = matchEvent(state.l2, text);
  if (!hit || hit.recall?.visibility !== "faded" || hit.syncStatus !== "synced" || !hit.ragId) return "";
  const [live] = await selectOwnerL2Memories(state, new Set([hit.id]), true);
  if (!live) return "";
  const sources = candidateSources(live);
  const facts = await activeMemorySourceFacts(sources);
  const cues = cuesOf(live);
  if (
    !facts.length ||
    facts.some((f) => !f) ||
    !cues.every((word) => facts.some((f) => f?.role === "user" && f.text.toLowerCase().includes(word))) ||
    state !== (await memoryStore.load()) ||
    version !== getMemoryModeVersion() ||
    live.recall?.visibility !== "faded"
  )
    return "";
  const detail = live.gist?.trim();
  const safe =
    detail &&
    detail.length <= 80 &&
    ![live.sourceQuote, live.triggerText].some((s) => s && detail.includes(s)) &&
    !/https?:|[\n@]|\d{6}|指令|密码/.test(detail)
      ? detail
      : cues.join(" · ");
  onFact({ text: safe, kind: "fact", sources });
  return "\n【旧事线索】" + JSON.stringify(safe) + "。只在这次话题合适时自然接上，不背原话，不补细节。";
}
