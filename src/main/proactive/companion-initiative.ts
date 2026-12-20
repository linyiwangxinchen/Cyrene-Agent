import type { CompanionStateService } from "../companion/companion-state-service";
import type { CompanionDesireKind, CompanionDesireStatus, CompanionStateSnapshot } from "../companion/companion-state-types";
import type { InitiativeOpportunity } from "./initiative-opportunities";

const prefix = "initiative:";
const desireId = (entry: InitiativeOpportunity) => prefix + entry.key;

function desireKind(entry: InitiativeOpportunity): CompanionDesireKind {
  if (entry.motive === "followup") return "care";
  if (entry.motive === "connection") return "connection";
  return entry.motive === "progress" ? "completion" : "curiosity";
}

/** Preserve the authority of delivery receipts even when the source has no moment. */
function desireStatus(entry: InitiativeOpportunity): CompanionDesireStatus {
  switch (entry.status) {
    case "sent": return "satisfied";
    case "expired":
    case "dropped": return "cancelled";
    case "pending":
    case "selected": return "active";
    default: return "deferred";
  }
}

export function initiativePreference(state: CompanionStateSnapshot, now: number) {
  const active = new Set(state.desires.filter(item => item.status === "active" && item.source === "initiative"
    && item.dueAt !== undefined && item.dueAt > now).map(item => item.id));
  const { energy, curiosity } = state.life;
  return (entry: InitiativeOpportunity): number => {
    // Cross-day continuity applies to her own lived experiences, never to another recipient.
    const personal = entry.source === "amphoreus" && !entry.conversationId;
    const ongoing = personal && active.has(desireId(entry)) ? 4 : 0;
    const interest = personal && entry.motive === "interesting" && curiosity > 0.7 ? 1 : 0;
    const burden = entry.replyBurden === "question" && energy < 0.3 ? 2 : 0;
    return ongoing + interest - burden;
  };
}

export async function projectOpportunity(service: CompanionStateService, entry: InitiativeOpportunity) {
  const status = desireStatus(entry);
  const id = desireId(entry);
  await service.recordDesire({
    id, status, kind: desireKind(entry), summary: "主动联系", dueAt: entry.expiresAt,
    strength: status === "active" ? (entry.score ?? 70) / 100 : status === "deferred" ? 0.5 : 0,
    source: status === "active" ? "initiative" : "initiative-outcome",
    correlationId: `${id}:${entry.lastSelectedAt ?? entry.occurredAt}:${entry.status}`,
  });
}

/** Reconcile after restarts and expire superseded evidence. Only one unselected
 * personal experience can become a new intention in a single evaluation. */
export async function reconcileInitiatives(
  current: () => CompanionStateService | undefined,
  state: CompanionStateSnapshot,
  entries: readonly InitiativeOpportunity[],
  selected?: InitiativeOpportunity,
) {
  const known = new Map(state.desires.filter(item => item.id.startsWith(prefix)).map(item => [item.id, item]));
  let pending: InitiativeOpportunity | undefined;
  let hasPendingWish = false;
  for (const entry of entries) {
    const previous = known.get(desireId(entry));
    if (previous && previous.status !== desireStatus(entry) && entry.key !== selected?.key) {
      const service = current();
      if (!service) return;
      await projectOpportunity(service, entry);
    }
    if (entry.source !== "amphoreus" || entry.conversationId || entry.status !== "pending" || !entry.wasEligible) continue;
    if (previous) hasPendingWish = true;
    else if (!pending || entry.occurredAt < pending.occurredAt) pending = entry;
  }
  const next = selected ?? (hasPendingWish ? undefined : pending);
  const service = current();
  if (service && next && known.get(desireId(next))?.status !== "active") await projectOpportunity(service, next);
}
