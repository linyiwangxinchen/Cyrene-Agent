import { createHash } from "node:crypto";
import { prepareCanonScene, validateCanonState, type CanonExperimentData } from "../../src/main/canon-experience/recall";
import { CANON_REACTION_INSTRUCTION } from "../../src/main/canon-experience/replay";
import type { CanonReplayState } from "../../src/main/canon-experience/types";
import { validateCanonObservation } from "../../src/main/canon-experience/validation";
import { CYRENE_HOLDOUTS } from "./cyrene-journey";

const SYSTEM = CANON_REACTION_INSTRUCTION + "\n眼下 input 最后一句是眼前的人刚说的。直接回应这句话。priorChoices 只记录我过去在特定场合做过的选择，这次可以不同。";
// A separate test on the *first* exchange of previously unused scenes. No
// choices, place names, examples or scene-specific answers in this instruction.
const IMMEDIATE = CANON_REACTION_INSTRUCTION + "\n眼下 input 最后一句是眼前的人刚说的。直接回应这句话。";
const TAKE_PART = IMMEDIATE + "\n我刚才正要做什么？听到这句话，眼前谁的哪件事让我最在意？接下来我想怎么做？心里想清就好。把这一步落在我开口的那句话里。可以很短，一句说完就停。有时我有自己的主意，有时该留给对方说。只有真想知道、也适合此时问的事才问。";
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const lines = (text: string) => text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
const speaker = (line?: string) => /^([\p{Script=Han}·「」]{2,12})：\s*\S/u.exec(line ?? "")?.[1];

/**
 * A paired test of explicit first-person choices, with identical raw history on both sides.
 * Select by turn structure alone. No pilot holdouts, unanswered monologues, guessed identities,
 * synthetic predictions or judgments from a later point in the timeline enter either prompt.
 */
export function prepareChoicePairs(experiment: CanonExperimentData, state: CanonReplayState) {
  return preparePairs(experiment, state);
}

export function prepareParticipationPairs(experiment: CanonExperimentData, state: CanonReplayState) {
  const used = new Set(prepareChoicePairs(experiment, state).map(c => c.id));
  return preparePairs(experiment, state, used);
}

function preparePairs(experiment: CanonExperimentData, state: CanonReplayState, firstOnly?: ReadonlySet<string>) {
  validateCanonState(experiment, state);
  const scenes = new Map(experiment.manifest.scenes.map(s => [s.id, s]));
  const evidence = (id: string) => experiment.evidence.get(id)!;
  return state.entries.flatMap((entry, index) => {
    const scene = scenes.get(entry.sceneId)!;
    if (CYRENE_HOLDOUTS.has(scene.id) || firstOnly?.has(scene.id) || scene.outcome.length < (firstOnly ? 1 : 3)) return [];
    const preceding = state.entries.slice(0, index);
    const { base, outcome, beforeIds } = prepareCanonScene(experiment, scene, state.branchSelections, preceding);
    const self = new Set(base.selfIdentity.sourceSpeakerNames);
    const mine = (name?: string) => !!name && self.has(name);
    if (!self.size) return [];
    for (let i = firstOnly ? 0 : 2; i < (firstOnly ? 1 : outcome.length); i++) {
      const cue = i === 0 ? base.input.at(-1) : outcome[i - 1];
      const response = outcome[i];
      if (!cue || cue.layer !== "dialogue" || response.layer !== "dialogue") continue;
      const partner = speaker(lines(cue.text).at(-1));
      const answerLine = lines(response.text)[0];
      if (!partner || self.has(partner) || !mine(speaker(answerLine))) continue;
      const from = evidence(cue.evidenceId).source;
      const to = evidence(response.evidenceId).source;
      if (from.documentId !== to.documentId || to.startLine <= from.endLine || to.startLine - from.endLine > 2) continue;
      const prefix = outcome.slice(0, i);
      if (!firstOnly && !prefix.slice(0, -1).some(x => x.layer === "dialogue" && mine(speaker(lines(x.text)[0])))) continue;
      const input = [...base.input, ...prefix];
      const current = new Set(input.map(item => item.evidenceId));
      const allowed = new Set([...beforeIds, ...current]);
      const earlier = new Set(beforeIds.filter(id => !current.has(id)));
      const hidden = outcome.slice(i).map(x => evidence(x.evidenceId).source);
      // Check spans too, so an alias for the same line cannot silently unmask a reply.
      if ([...allowed].some(id => {
        const src = evidence(id).source;
        return hidden.some(h => h.documentId === src.documentId && h.startLine <= src.endLine && src.startLine <= h.endLine);
      })) throw new Error("UNMASKED_CHOICE_OUTCOME");
      const choices = firstOnly ? [] : preceding.filter(e => !CYRENE_HOLDOUTS.has(e.sceneId)
        && e.phase === scene.phase && e.memoryEpoch === scene.memoryEpoch && e.order < scene.order)
        .flatMap(e => (e.interpretation.behaviors ?? [])
          .filter(b => b.evidenceIds.length && b.evidenceIds.every(id => earlier.has(id)))
          .map(({ situation, text, evidenceIds }) => ({
            order: e.order, same: evidenceIds.some(id => lines(evidence(id).text).some(l => speaker(l) === partner)),
            choice: { situation, text, evidenceIds },
          })))
        .sort((a, b) => Number(b.same) - Number(a.same) || b.order - a.order)
        .slice(0, 3).sort((a, b) => a.order - b.order);
      if (!firstOnly && !choices.length) return [];
      const visible = { ...base, input };
      const request = (priorChoices: unknown[]) => ({ system: SYSTEM, material: JSON.stringify({ ...visible, priorChoices }) });
      const control = firstOnly ? { system: IMMEDIATE, material: JSON.stringify(visible) } : request([]);
      const trial = firstOnly ? { system: TAKE_PART, material: control.material } : request(choices.map(x => x.choice));
      if (trial.material.length > 64_000) throw new Error("OVERSIZE_CHOICE");
      return [{
        id: scene.id, phase: scene.phase, cueId: cue.evidenceId, replyId: response.evidenceId, partner,
        priorCount: choices.length, samePartner: choices.some(x => x.same),
        control, trial, controlHash: digest(control), trialHash: digest(trial),
        parse(raw: string) {
          return validateCanonObservation(JSON.parse(raw), allowed, "E_CANON_MODEL_INVALID", current);
        },
        compare(original: string, enhanced: string, controlFirst: boolean) {
          return { scene: visible, authored: [{ ...response, text: answerLine }],
            A: controlFirst ? original : enhanced, B: controlFirst ? enhanced : original };
        },
      }];
    }
    return [];
  });
}
