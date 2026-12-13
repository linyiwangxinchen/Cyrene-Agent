import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCyreneManifest, CYRENE_HOLDOUTS } from "../../../scripts/verify/cyrene-journey";
import { prepareChoicePairs, prepareParticipationPairs } from "../../../scripts/verify/cyrene-choice-study";
import { prepareReactionStudy, readReactionScores } from "../../../scripts/verify/cyrene-reaction-study";
import { CYRENE_SOURCES } from "./sources";
import { CYRENE_EPISODES } from "./episodes";
import { CYRENE_DISPOSITIONS } from "./dispositions";
import { reviewCanonBehavior } from "./behavior-review";
import { runCanonReplay } from "./replay";
import { buildCanonRecall, validateCanonState } from "./recall";
import type { CanonExperimentData } from "./recall";
import type { CanonGenerationRequest, CanonReplayState } from "./types";

const docs = CYRENE_SOURCES.map(s => ({ id: "D" + String(s.page).padStart(3, "0"),
  relativePath: String(s.page) + ".md", sha256: s.sha256 }));
const { manifest, index } = createCyreneManifest(docs);
const blocked = [[25, 229, 321], [46, 117, 168], [60, 494, 496], [70, 285, 9999]];

describe("reviewed chronology", () => {
  it("associates each note with its entire evidence within one perspective", () => {
    for (const episode of CYRENE_EPISODES) {
      const needed = episode.lines.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
      const segments = manifest.evidence.filter(e => e.source.documentId === docs[episode.page - 1].id);
      const phases = manifest.seeds.filter(seed => needed.every(n => segments.some(e => e.phase === seed.phase
        && e.source.startLine <= n && e.source.endLine >= n)));
      expect(phases.length, episode.id).toBeGreaterThan(0);
    }
  });
  it("separates optional stories, messages, memories and resets and has no source spoilers", () => {
    expect(index).toHaveLength(163);
    expect(manifest.seeds).toHaveLength(21);
    expect(new Set(index.filter(row => row.holdout).map(row => row.scene))).toEqual(CYRENE_HOLDOUTS);
    for (const e of manifest.evidence) {
      expect(e.source.endLine).toBeGreaterThanOrEqual(e.source.startLine);
      for (const [page, low, high] of blocked) {
        if (docs[page - 1].id !== e.source.documentId) continue;
        if (page === 70 && e.source.startLine >= 404) continue;
        expect(e.source.startLine > high || e.source.endLine < low, e.id).toBe(true);
      }
    }
    const byId = new Map(manifest.evidence.map(e => [e.id, e]));
    for (const scene of manifest.scenes) {
      expect(scene.requires.every(id => manifest.scenes.some(s => s.id === id && s.phase === scene.phase && s.order < scene.order))).toBe(true);
      const first = byId.get(scene.input[0])!.source;
      const outcomes = scene.outcome.map(id => byId.get(id)!.source);
      for (const id of scene.input) {
        const source = byId.get(id)!.source;
        expect(source.documentId).toBe(first.documentId);
        expect(outcomes.every(o => source.endLine < o.startLine), scene.id).toBe(true);
      }
    }
  });
  it("keeps held-out responses out of the disposition library", () => {
    const held = new Set(manifest.scenes.filter(s => CYRENE_HOLDOUTS.has(s.id)).flatMap(s => s.outcome));
    for (const d of CYRENE_DISPOSITIONS) {
      const notes = d.supports.map(id => CYRENE_EPISODES.find(e => e.id === id)!);
      expect(new Set(notes.map(n => n.page)).size).toBeGreaterThan(1);
      for (const id of [...d.supports, ...d.counterexamples]) {
        const note = CYRENE_EPISODES.find(e => e.id === id)!;
        expect(note, id).toBeDefined();
        expect(manifest.evidence.some(e => held.has(e.id) && e.source.documentId === docs[note.page - 1].id
          && note.lines.some(([a, b]) => e.source.startLine <= b && e.source.endLine >= a)), id).toBe(false);
      }
    }
  });
});

// Use artificial source text for offline tests. Only the source coordinates exercise page identity.
function synthetic(dialogue: Record<string, string> = {}) {
  const selected = manifest.scenes.filter(s => ["S011", "S012", "S019", "S092", "S093"].includes(s.id));
  const selectedSeeds = manifest.seeds.filter(s => selected.some(row => row.phase === s.phase));
  const ids = new Set([...selected.flatMap(s => [...s.input, ...s.outcome]), ...selectedSeeds.flatMap(s => s.evidenceIds)]);
  const evidence = manifest.evidence.filter(e => ids.has(e.id)).map(e => ({ ...e, text: dialogue[e.id] ?? "合成" + e.id,
    sourceHash: docs.find(d => d.id === e.source.documentId)!.sha256 }));
  const experiment: CanonExperimentData = { manifestHash: "synthetic", manifest: { ...manifest, seeds: selectedSeeds, evidence,
    scenes: selected.map(s => ({ ...s, requires: [] })) }, evidence: new Map(evidence.map(e => [e.id, e])),
    evidenceTextHashes: Object.fromEntries(evidence.map(e => [e.id, createHash("sha256").update(e.text).digest("hex")])) };
  return experiment;
}

async function replay(experiment: CanonExperimentData, bad = false) {
  const seen: CanonGenerationRequest[] = [];
  let state: CanonReplayState | undefined;
  const result = await runCanonReplay({ experiment, branchSelections: {}, store: {
    load: () => state, commit: (_revision, next) => { state = structuredClone(next); },
  }, generate: async request => {
    seen.push(request);
    const material = JSON.parse(request.material);
    const current = material.input[0].evidenceId;
    const evidenceIds = bad ? ["invalid"] : [material.outcome?.[0].evidenceId ?? current];
    return { text: JSON.stringify(request.stage === "react" ? { text: "未证实的临时猜测", evidenceIds: [current] }
      : { kind: "interpretation", impressions: [], tendencies: [], openQuestions: [], behaviors: [
        { kind: "shown", facet: "play", situation: "对方开玩笑", text: "我也想逗他。", evidenceIds },
        { kind: seen.length === 4 ? "exception" : "change", facet: "initiative", situation: "有人回应", text: "我改了主意。", evidenceIds },
      ] }) };
  } });
  return { result, seen };
}
describe("evidence-bound behavior observations", () => {
  it("separates masked responses, available evidence and reversible grading", async () => {
    const experiment = synthetic();
    const { result } = await replay(experiment);
    const before = JSON.stringify(result.state);
    const [first, last] = prepareReactionStudy(experiment, result.state, new Set(["S092", "S093"]));
    const firstScene = experiment.manifest.scenes.find(s => s.id === first.id)!;
    const laterScene = experiment.manifest.scenes.find(s => s.id === last.id)!;
    for (const packet of [first.control, first.trial]) {
      expect(packet.material).not.toContain("未证实的临时猜测");
      for (const id of [...firstScene.outcome, ...laterScene.input, ...laterScene.outcome]) {
        expect(packet.material).not.toContain("合成" + id);
      }
    }
    expect(first.priorCount).toBe(0);
    expect(last.priorCount).toBe(0);
    expect(last.trial.material).not.toContain("未证实的临时猜测");
    expect(first.controlHash).not.toEqual(first.trialHash);
    const guess = { text: "我想了个办法。", evidenceIds: [firstScene.input[0]] };
    expect(first.parse(JSON.stringify(guess))).toEqual(guess);
    expect(() => first.parse(JSON.stringify({ ...guess, evidenceIds: firstScene.outcome }))).toThrow();
    const normal = first.compare(guess.text, true);
    const swapped = first.compare(guess.text, false);
    expect(normal.A).toEqual(swapped.B);
    expect(normal.B).toEqual(swapped.A);
    expect(normal.B).toEqual(guess.text);
    expect(JSON.stringify(normal.authored)).toContain("合成" + firstScene.outcome[0]);
    expect(JSON.stringify(result.state)).toEqual(before);
    expect(() => prepareReactionStudy(experiment, result.state, new Set(["S999"]))).toThrow("INCOMPLETE");
  });
  it("changes only visible prior choices, testing one reply after an earlier exchange per scene", async () => {
    const experiment = synthetic({
      E0046: "朋友：上次的谜语真难。\n迷迷：再来！",
      E0052: "迷迷：等我。", E0053: "朋友：这次轮到谁？", E0054: "迷迷：我先！\n迷迷：再猜一次。",
      E0055: "朋友：不怕输？", E0056: "迷迷：不怕。",
    });
    const { result } = await replay(experiment);
    const state = JSON.stringify(result.state);
    const pairs = prepareChoicePairs(experiment, result.state);
    expect(pairs).toHaveLength(1);
    const [pair] = pairs;
    expect(pair).toMatchObject({ id: "S012", cueId: "E0053", replyId: "E0054", samePartner: true });
    expect(pair.trial.system).toEqual(pair.control.system);
    const trial = JSON.parse(pair.trial.material);
    expect(trial.priorChoices.length).toBeGreaterThan(0);
    expect({ ...trial, priorChoices: [] }).toEqual(JSON.parse(pair.control.material));
    expect(trial.input.at(-1).text).toBe("朋友：这次轮到谁？");
    expect(pair.trial.material).not.toMatch(/我先|不怕|未证实的临时猜测/);
    const guess = { text: "让我猜！", evidenceIds: ["E0053"] };
    expect(pair.parse(JSON.stringify(guess))).toEqual(guess);
    for (const evidenceIds of [["E0046"], ["E0054"], ["E0053", "E0056"]]) {
      expect(() => pair.parse(JSON.stringify({ ...guess, evidenceIds }))).toThrow();
    }
    const grade = pair.compare("甲", "乙", false);
    expect(grade).toMatchObject({ A: "乙", B: "甲", authored: [{ text: "迷迷：我先！" }] });
    expect(JSON.stringify(grade)).not.toContain("再猜一次");
    expect(JSON.stringify(grade)).not.toContain("priorChoices");
    expect(JSON.stringify(result.state)).toEqual(state);
  });

  it("uses separate scenes and the identical prefix for the immediate participation test", async () => {
    const experiment = synthetic({
      E0045: "朋友：来玩吗？", E0046: "迷迷：好！",
      E0051: "朋友：谜面有点难。", E0052: "迷迷：我想听。",
      E0053: "朋友：那你先？", E0054: "迷迷：好呀。",
    });
    const { result } = await replay(experiment);
    const pairs = prepareParticipationPairs(experiment, result.state);
    expect(pairs.map(p => p.id)).toEqual(["S011"]);
    const [p] = pairs;
    expect(p.trial.material).toEqual(p.control.material);
    expect(p.trial.system).not.toEqual(p.control.system);
    expect(p.trial.material).toContain("朋友：来玩吗？");
    expect(p.trial.material).not.toMatch(/好！|朋友：谜面|未证实的临时猜测|priorChoices/);
    expect(p.compare("甲", "乙", true).authored[0].text).toBe("迷迷：好！");
    expect(() => p.parse(JSON.stringify({ text: "猜猜。", evidenceIds: [p.replyId] }))).toThrow();
  });

  it("skips anonymous cues, unbound speakers and cases without a prior personal example", async () => {
    const experiment = synthetic({
      E0046: "迷迷：等等。", E0047: "朋友：有事吗？", E0048: "迷迷：有！",
      E0052: "迷迷：早。", E0053: "？？？：早。", E0054: "迷迷：是谁？",
      E0055: "朋友：下午好。", E0056: "路人：还早呢。",
    });
    const { result } = await replay(experiment);
    expect(prepareChoicePairs(experiment, result.state)).toEqual([]);
  });

  it("rejects a partial, out-of-range or nonnumeric grade", () => {
    const score = { focus: 0, stance: 1, move: 2, grounded: 2 };
    const both = { A: score, B: score, reason: "不同的说法", unavailable: "" };
    expect(readReactionScores(JSON.stringify(both))).toEqual(both);
    for (const B of [null, { ...score, move: "2" }, { ...score, grounded: -1 }, { ...score, focus: 3 }]) {
      expect(() => readReactionScores(JSON.stringify({ ...both, B }))).toThrow("INVALID_SCORE");
    }
  });
  it("archives guesses for review without ever feeding them into an experience", async () => {
    const experiment = synthetic();
    const { result, seen } = await replay(experiment);
    expect(result.status).toBe("completed");
    expect(result.state.entries.every(e => e.firstResponse?.text === "未证实的临时猜测")).toBe(true);
    expect(seen.some(r => r.material.includes("未证实的临时猜测"))).toBe(false);
    const tampered = structuredClone(result.state);
    tampered.entries[0].firstResponse!.evidenceIds = experiment.manifest.scenes[0].outcome;
    expect(() => validateCanonState(experiment, tampered)).toThrow();
    const report = reviewCanonBehavior(experiment, result.state);
    expect(report.rows.length).toBe(10);
    expect(report.markedChanges).toHaveLength(4);
    expect(report.markedExceptions).toHaveLength(1);
    expect(report.patterns.find(p => p.id === "identity")?.repeated).toBe(false);
    const singleStage = reviewCanonBehavior(experiment, result.state, { scope: { phase: "M1", memoryEpoch: "EpochM1", order: 12 } });
    expect(singleStage.rows).toHaveLength(4);
    const excluded = reviewCanonBehavior(experiment, result.state, { exclude: new Set(["S011", "S012"]) });
    expect(excluded.rows).toHaveLength(6);
    experiment.evidence.delete(experiment.manifest.scenes[0].input[0]);
    expect(reviewCanonBehavior(experiment, result.state).rows.some(r => r.sceneId === "S011")).toBe(false);
  });
  it("rejects unsupported behavior without writing a partial entry", async () => {
    const { result } = await replay(synthetic(), true);
    expect(result.status).toBe("failed");
    expect(result.state.entries).toEqual([]);
  });
  it("only gives D a matched observation at a completed point without relaying a prediction", async () => {
    const experiment = synthetic();
    const { result } = await replay(experiment);
    const options = {phase:"J1", memoryEpoch:"EpochJ1", order:92, query:"从村子出发那次的行李", includeBehaviors:true};
    const render = (extra:Partial<Parameters<typeof buildCanonRecall>[2]>={}) =>
      buildCanonRecall(experiment, result.state, {...options, ...extra});
    expect(render()).toContain("当时的表现");
    expect(render()).not.toContain("未证实的临时猜测");
    expect(render()).not.toContain("序号=93");
    expect(render({order:93})).toContain("序号=93");
    expect(render({order:91})).toBe("");
    expect(render({query:"今晚我睡不着"})).toBe("");
    expect(render({includeBehaviors:false})).not.toContain("我也想逗他");
    expect(render({excludedScenes:new Set(["S092"])})).not.toContain("我也想逗他");
    experiment.evidence.delete(experiment.manifest.scenes.find(s=>s.id==="S092")!.input[0]);
    expect(render()).toBe("");
  });
});
