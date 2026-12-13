import { CYRENE_DISPOSITIONS } from "./dispositions";
import { CYRENE_EPISODES } from "./episodes";
import { canonSceneScope, resolveCanonEvidence, validateCanonState, type CanonExperimentData } from "./recall";
import { cyreneSourcePage } from "./topic";
import type { CanonBehavior, CanonReplayState } from "./types";

export interface ReviewedBehavior {
  sceneId: string;
  phase: string;
  memoryEpoch: string;
  kind: CanonBehavior["kind"];
  facet: CanonBehavior["facet"];
  situation: string;
  text: string;
  evidenceIds: string[];
  episodes: string[];
  pages: number[];
}

/**
 * Offline analysis only. A source can be both a usual choice and an exception within one episode.
 * Seeing the same scene twice or citing it from another scene is never independent confirmation.
 * A model label alone does not establish a disposition. Keep every row available for inspection.
 */
export function reviewCanonBehavior(experiment: CanonExperimentData, state: CanonReplayState, options: {
  exclude?: ReadonlySet<string>;
  scope?: { phase: string; memoryEpoch: string; order: number };
} = {}) {
  validateCanonState(experiment, state, true);
  const rows: ReviewedBehavior[] = [];
  const scope = options.scope;
  const scenes = new Map(experiment.manifest.scenes.map(scene => [scene.id, scene]));
  for (const entry of state.entries) {
    if (options.exclude?.has(entry.sceneId) || !entry.interpretation.behaviors?.length) continue;
    if (scope && (scope.phase !== entry.phase || scope.memoryEpoch !== entry.memoryEpoch || scope.order < entry.order)) continue;
    const scene = scenes.get(entry.sceneId)!;
    if (canonSceneScope(experiment, scene, state.branchSelections) !== "selected") continue;
    if (!entry.evidenceIds.every(id => resolveCanonEvidence(experiment, id))) continue;
    const currentIds = new Set([...scene.input, ...scene.outcome]);
    for (const behavior of entry.interpretation.behaviors) {
      const current = behavior.evidenceIds.filter(id => currentIds.has(id)).map(id => {
        const e = resolveCanonEvidence(experiment, id)!;
        return { ...e.source, page: cyreneSourcePage(e.sourceHash) };
      });
      if (!current.length) continue;
      const episodes = CYRENE_EPISODES.filter(e => current.some(c => c.page === e.page &&
        e.lines.some(([low, high]) => low <= c.endLine && c.startLine <= high))).map(e => e.id);
      rows.push({ ...behavior, evidenceIds: [...behavior.evidenceIds], sceneId: entry.sceneId,
        phase: entry.phase, memoryEpoch: entry.memoryEpoch, episodes,
        pages: Array.from(new Set(current.flatMap(c => c.page === undefined ? [] : [c.page]))) });
    }
  }
  const patterns = CYRENE_DISPOSITIONS.map(d => {
    const candidates = rows.filter(row => d.facets.includes(row.facet));
    const support = candidates.filter(r => r.kind === "shown" && r.episodes.some(id => d.supports.includes(id)));
    const contrasts = candidates.filter(r => r.episodes.some(id => d.counterexamples.includes(id)));
    const pages = [...new Set(support.flatMap(r => r.pages.filter(p =>
      CYRENE_EPISODES.some(e => e.page === p && r.episodes.includes(e.id) && d.supports.includes(e.id)))))];
    const occurrences = [...new Set(support.map(r => r.sceneId))];
    return { id: d.id, occurrences, pages, repeated: occurrences.length >= 2 && pages.length >= 2,
      contrastScenes: [...new Set(contrasts.map(r => r.sceneId))] };
  });
  return {
    rows, patterns,
    markedChanges: rows.filter(row => row.kind === "change"),
    markedExceptions: rows.filter(row => row.kind === "exception"),
    // Cover both a failure to observe and an observation; neither promotes an interpretation to canon.
    unclassified: rows.filter(row => !row.episodes.length).length,
    status: "review-candidates" as const,
  };
}
