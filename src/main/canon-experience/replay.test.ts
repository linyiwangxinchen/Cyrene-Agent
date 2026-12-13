import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { CANON_REPLAY_DEFAULT_MAX_OUTPUT_TOKENS, CANON_REPLAY_POLICY_HASH, CANON_REPLAY_POLICY_VERSION, runCanonReplay } from "./replay";
import type { CanonReplayStore } from "./replay";
import type { CanonExperimentData } from "./recall";
import type { CanonGenerate, CanonGenerationRequest, CanonReplayState, ResolvedCanonEvidence } from "./types";
import { CanonExperienceError } from "./types";

function fixture(): CanonExperimentData {
  const make = (id: string, text: string, knownAt: number): ResolvedCanonEvidence => ({
    id, text, knownAt, source: { documentId: "doc", startLine: knownAt, endLine: knownAt }, sourceHash: "abc",
    phase: "mimi", memoryEpoch: "first", layer: "dialogue", access: "experienced", visibleTo: ["cyrene"], branchPath: {},
  });
  const evidence = [make("before", "她面前有一扇尚未打开的门。", 1), make("after", "门后不是故乡，是一片陌生的海。", 1),
    make("later", "她决定问问海边的人。", 2), make("later-result", "对方只告诉她潮汐的方向。", 2)];
  return { manifestHash: "manifest-v1", evidence: new Map(evidence.map(item => [item.id, item])),
    evidenceTextHashes: Object.fromEntries(evidence.map(item => [item.id, createHash("sha256").update(item.text).digest("hex")])), manifest: {
    schema: 1, id: "experiment", reviewed: true, subjectId: "cyrene",
    documents: [{ id: "doc", relativePath: "DONT_LEAK_FUTURE_TITLE.md", sha256: "abc" }], evidence, seeds: [],
    scenes: [{ id: "SECRET_SCENE_TITLE", order: 1, phase: "mimi", memoryEpoch: "first", requires: [], input: ["before"], outcome: ["after"] },
      { id: "second", order: 2, phase: "mimi", memoryEpoch: "first", requires: ["SECRET_SCENE_TITLE"], input: ["later"], outcome: ["later-result"] }],
  } };
}
function store(initial?: CanonReplayState) {
  let state = initial && structuredClone(initial);
  const implementation: CanonReplayStore = { load: () => state && structuredClone(state), commit: vi.fn((expected, next) => {
    expect(expected).toBe(state?.revision ?? 0);
    expect(next.revision).toBe(expected + 1);
    state = structuredClone(next);
  }) };
  return implementation;
}
function generate(seen: CanonGenerationRequest[] = []): CanonGenerate {
  return async request => {
    seen.push(request);
    const input = JSON.parse(request.material).input[0].evidenceId as string;
    return { text: JSON.stringify(request.stage === "react" ? { text: "先看看这是什么。", evidenceIds: [input] }
      : { kind: "interpretation", impressions: [{ text: "我还不知道这片海通向哪里。", evidenceIds: [input] }], openQuestions: ["接下来该问谁？"], tendencies: [] }) };
  };
}

function longFixture(count: number): CanonExperimentData {
  const experiment = fixture();
  experiment.manifest.scenes = [];
  experiment.manifest.evidence = [];
  experiment.evidence.clear();
  const hashes: Record<string, string> = {};
  for (let order = 1; order <= count; order++) {
    for (const stage of ["input", "outcome"] as const) {
      const evidence: ResolvedCanonEvidence = { id: `${stage}-${order}`, source: { documentId: "doc", startLine: order * 2 + (stage === "input" ? 0 : 1), endLine: order * 2 + (stage === "input" ? 0 : 1) },
        sourceHash: "abc", knownAt: order, phase: "mimi", memoryEpoch: "first", layer: "dialogue", access: "experienced", visibleTo: ["cyrene"], branchPath: {},
        text: `${stage === "input" ? "场景开始" : "场景结果"}${order}：${"砖".repeat(1000)}` };
      experiment.manifest.evidence.push(evidence); experiment.evidence.set(evidence.id, evidence);
      hashes[evidence.id] = createHash("sha256").update(evidence.text).digest("hex");
    }
    experiment.manifest.scenes.push({ id: `scene-${order}`, order, phase: "mimi", memoryEpoch: "first", requires: order === 1 ? [] : [`scene-${order - 1}`], input: [`input-${order}`], outcome: [`outcome-${order}`] });
  }
  experiment.evidenceTextHashes = hashes;
  return experiment;
}

describe("independent canon replay", () => {
  it("fingerprints the exact subjective policy sent to both stages without adding policy metadata to character material", async () => {
    const seen: CanonGenerationRequest[] = [];
    await runCanonReplay({ experiment: fixture(), store: store(), generate: generate(seen), branchSelections: {}, maxScenes: 1 });
    expect(CANON_REPLAY_POLICY_VERSION).toBe("subjective-4");
    const base = seen[0].system.slice(0, seen[0].system.indexOf("\n现在只看到本场input"));
    expect(base.length).toBeGreaterThan(0);
    expect(seen[1].system.startsWith(base)).toBe(true);
    expect(CANON_REPLAY_POLICY_HASH).toBe(createHash("sha256").update(JSON.stringify({ BASE: base, REACT: seen[0].system, ASSIMILATE: seen[1].system,
      CANON_HISTORY_POLICY: { recent: 2, related: 2, minScore: 4, extraChars: 8_000 },
      defaultMaxOutputTokens: CANON_REPLAY_DEFAULT_MAX_OUTPUT_TOKENS })).digest("hex"));
    expect(seen.every(request => request.maxOutputTokens === 8192)).toBe(true);
    for (const request of seen) {
      expect(request.system).toContain("你就是材料中selfIdentity绑定的当事人");
      expect(request.system).toContain("用自然第一人称");
      expect(request.system).toContain("不要每场重讲");
      expect(request.material).not.toContain(CANON_REPLAY_POLICY_VERSION);
      expect(request.material).not.toContain(CANON_REPLAY_POLICY_HASH);
    }
    expect(seen[0].system).toContain("不知道outcome");
    expect(seen[1].system).toContain("本场outcome已经发生");
    expect(seen[1].system).toContain("旧认识没有变化就不重记");
    expect(seen[1].system).toContain("这是建议上限，不是要填满的配额");
    expect(JSON.parse(seen[0].material)).not.toHaveProperty("outcome");
    expect(JSON.parse(seen[1].material).outcome[0].evidenceId).toBe("after");
  });

  it("binds current self to reviewed source speaker names while preserving other speakers and remembered names verbatim", async () => {
    const experiment = fixture();
    const addSeed = (id: string, name: string, knownAt: number, memoryEpoch: string) => {
      const evidence: ResolvedCanonEvidence = { ...experiment.evidence.get("before")!, id, text: `${name}：我只记得自己眼前的事。`, access: "inherited", knownAt, memoryEpoch };
      experiment.manifest.evidence.push(evidence); experiment.evidence.set(id, evidence);
      experiment.evidenceTextHashes = { ...experiment.evidenceTextHashes, [id]: createHash("sha256").update(evidence.text).digest("hex") };
      experiment.manifest.seeds.push({ phase: "mimi", memoryEpoch, evidenceIds: [id], selfNames: [name] });
    };
    addSeed("self-now", "昔涟", 1, "first");
    addSeed("self-future", "另一个阶段的名字", 3, "first");
    addSeed("self-new-epoch", "迷迷", 2, "new");
    experiment.evidence.get("before")!.text = "昔涟：不是遥不可及的神。\n开拓者：你说的她是谁？";
    experiment.evidence.get("after")!.text = "昔涟：我记得过去的昔涟，她没有告诉我全部。";
    for (const id of ["before", "after"]) experiment.evidenceTextHashes = { ...experiment.evidenceTextHashes,
      [id]: createHash("sha256").update(experiment.evidence.get(id)!.text).digest("hex") };
    experiment.manifest.scenes[1].memoryEpoch = "new";
    for (const id of ["later", "later-result"]) experiment.evidence.get(id)!.memoryEpoch = "new";
    const seen: CanonGenerationRequest[] = [];
    const result = await runCanonReplay({ experiment, store: store(), generate: generate(seen), branchSelections: {} });
    expect(result.status).toBe("completed");
    const first = JSON.parse(seen[0].material), after = JSON.parse(seen[1].material), next = JSON.parse(seen[2].material);
    expect(first.selfIdentity).toEqual({ subjectId: "cyrene", sourceSpeakerNames: ["昔涟"] });
    expect(after.selfIdentity).toEqual(first.selfIdentity);
    expect(first.input[0].text).toBe("昔涟：不是遥不可及的神。\n开拓者：你说的她是谁？");
    expect(after.outcome[0].text).toBe("昔涟：我记得过去的昔涟，她没有告诉我全部。");
    expect(next.selfIdentity).toEqual({ subjectId: "cyrene", sourceSpeakerNames: ["迷迷"] });
    expect(next.inheritedSeed.map((item: { evidenceId: string }) => item.evidenceId)).toEqual(["self-new-epoch"]);
    expect(seen[0].system).toContain("开拓者不是默认的我");
    expect(seen[0].system).toContain("说话者与一句话内部提到的人要分开");
    expect(seen[0].material).not.toContain("另一个阶段的名字");
  });

  it("keeps legacy unbound seeds explicit rather than guessing a source identity from dialogue names", async () => {
    const seen: CanonGenerationRequest[] = [];
    const result = await runCanonReplay({ experiment: fixture(), store: store(), generate: generate(seen), branchSelections: {}, maxScenes: 1 });
    expect(result.status).toBe("limited");
    expect(JSON.parse(seen[0].material).selfIdentity).toEqual({ subjectId: "cyrene", sourceSpeakerNames: [] });
    expect(seen[0].system).toContain("不自行补绑定");
  });

  it.each([1, 8192, 16384, 32768])("forwards the configured %i-token budget unchanged to both stages", async maxOutputTokens => {
    const seen: CanonGenerationRequest[] = [];
    const result = await runCanonReplay({ experiment: fixture(), store: store(), generate: generate(seen), branchSelections: {}, maxScenes: 1, maxOutputTokens });
    expect(result).toMatchObject({ status: "limited", completedScenes: 1, calls: 2 });
    expect(seen.map(request => request.maxOutputTokens)).toEqual([maxOutputTokens, maxOutputTokens]);
  });

  it.each([0, -1, 32769, 1.5, NaN, Infinity])("rejects invalid output budget %s without contacting a model", async maxOutputTokens => {
    const archive = store(), invoke = vi.fn();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, generate: invoke, branchSelections: {}, maxOutputTokens });
    expect(result).toMatchObject({ status: "failed", calls: 0, errorCode: "E_CANON_LIMIT_INVALID" });
    expect(invoke).not.toHaveBeenCalled();
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("keeps the previous eight-item archive format readable without rewriting old observations", async () => {
    const archive = store(), good = generate();
    const first = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, maxScenes: 1,
      generate: async request => request.stage === "react" ? good(request) : { text: JSON.stringify({ kind: "interpretation",
        impressions: Array.from({ length: 8 }, (_, i) => ({ text: `她先前记下的第${i + 1}项。`, evidenceIds: ["before"] })),
        openQuestions: Array.from({ length: 8 }, (_, i) => `原来的问题${i + 1}？`),
        tendencies: Array.from({ length: 8 }, (_, i) => ({ text: `她先前的暂时倾向${i + 1}。`, evidenceIds: ["after"] })) }) } });
    expect(first.status).toBe("limited");
    const oldEntry = structuredClone(first.state.entries[0]);
    const resumed = await runCanonReplay({ experiment: fixture(), store: archive, generate: good, branchSelections: {} });
    expect(resumed.status).toBe("completed");
    expect(resumed.state.entries[0]).toEqual(oldEntry);
    expect(resumed.state.entries[0].interpretation.impressions).toHaveLength(8);
  });

  it("withholds outcomes, future scenes and titles before reacting; commits complete scenes only", async () => {
    const seen: CanonGenerationRequest[] = [], archive = store();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, generate: generate(seen), branchSelections: {} });
    expect(result).toMatchObject({ status: "completed", calls: 4, completedScenes: 2 });
    expect(seen[0].material).toContain("尚未打开");
    expect(seen[0].material).not.toContain("陌生的海");
    expect(seen[0].material).not.toContain("问问海边");
    expect(seen[0].material).not.toContain("DONT_LEAK_FUTURE_TITLE");
    expect(seen[0].material).not.toContain("SECRET_SCENE_TITLE");
    expect(seen[1].material).toContain("陌生的海");
    expect(seen[2].material).toContain("陌生的海");
    expect(result.state.entries[0].evidenceIds).toEqual(["before", "after"]);
    expect(archive.commit).toHaveBeenCalledTimes(2);
    expect(result.state.entries.every(item => item.interpretation.kind === "interpretation")).toBe(true);
  });

  it("replays over twenty scenes with deduplicated bounded history and no future material", async () => {
    const seen: CanonGenerationRequest[] = [], archive = store();
    const result = await runCanonReplay({ experiment: longFixture(30), store: archive, generate: generate(seen), branchSelections: {}, maxScenes: 30, maxCalls: 60 });
    expect(result).toMatchObject({ status: "completed", completedScenes: 30, calls: 60 });
    for (let index = 0; index < seen.length; index += 2) {
      const request = seen[index], material = JSON.parse(request.material), order = index / 2 + 1;
      expect(request.material.length).toBeLessThan(20_000);
      expect(material.priorExperiences.length).toBeLessThanOrEqual(12);
      expect(material.priorExperiences.every((entry: Record<string, unknown>) => Object.keys(entry).sort().join(",") === "interpretation,order")).toBe(true);
      const sourceIds = [...material.inheritedSeed, ...material.priorEvidence, ...material.input].map(item => item.evidenceId);
      expect(new Set(sourceIds).size).toBe(sourceIds.length);
      expect(sourceIds).not.toContain(`outcome-${order}`);
      expect(sourceIds).not.toContain(`input-${order + 1}`);
      expect(request.material).not.toContain(`场景结果${order}：`);
    }
    expect(JSON.parse(seen[58].material).priorEvidence.length).toBeLessThanOrEqual(12);
  });

  it("rejects an old but unpresented history ID rather than trusting every completed source", async () => {
    const good = generate(), archive = store();
    const result = await runCanonReplay({ experiment: longFixture(24), store: archive, branchSelections: {}, maxScenes: 24, maxCalls: 48,
      generate: async request => {
        if (request.stage === "react" && JSON.parse(request.material).input[0].evidenceId === "input-24") {
          expect(request.material).not.toContain('"evidenceId":"input-1"');
          return { text: JSON.stringify({ text: "引用没有展示的旧资料。", evidenceIds: ["input-1"] }) };
        }
        return good(request);
      } });
    expect(result).toMatchObject({ status: "failed", completedScenes: 23, calls: 47, errorCode: "E_CANON_MODEL_INVALID" });
    expect(archive.commit).toHaveBeenCalledTimes(23);
  });

  it("rejects substituted source text with unchanged provenance metadata before generating", async () => {
    const experiment = fixture(), archive = store();
    experiment.evidence.set("before", { ...experiment.evidence.get("before")!, text: "冒充原著的新文字" });
    const result = await runCanonReplay({ experiment, store: archive, branchSelections: {}, generate: vi.fn() });
    expect(result).toMatchObject({ status: "failed", calls: 0, errorCode: "E_CANON_SOURCE_STALE" });
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("resumes without repeating a completed scene or rewriting the archive", async () => {
    const experiment = fixture(), archive = store();
    const first = await runCanonReplay({ experiment, store: archive, generate: generate(), branchSelections: {}, maxScenes: 1 });
    expect(first).toMatchObject({ status: "limited", calls: 2, completedScenes: 1 });
    const second = await runCanonReplay({ experiment, store: archive, generate: generate(), branchSelections: {} });
    expect(second).toMatchObject({ status: "completed", calls: 2, completedScenes: 1 });
    const last = await runCanonReplay({ experiment, store: archive, generate: vi.fn(), branchSelections: {} });
    expect(last).toMatchObject({ status: "completed", calls: 0, completedScenes: 0 });
    expect(archive.commit).toHaveBeenCalledTimes(2);
    expect(last.state.entries).toEqual(second.state.entries);
  });

  it.each(["manifest", "subject", "phase", "order", "evidence", "prefix"])("rejects tampered resume %s before a model call", async kind => {
    const experiment = fixture(), first = await runCanonReplay({ experiment, store: store(), generate: generate(), branchSelections: {}, maxScenes: 1 });
    const state = structuredClone(first.state);
    if (kind === "manifest") state.manifestHash = "other";
    if (kind === "subject") state.subjectId = "other";
    if (kind === "phase") state.entries[0].phase = "final";
    if (kind === "order") state.entries[0].order = 2;
    if (kind === "evidence") state.entries[0].evidenceIds.push("later");
    if (kind === "prefix") state.entries[0].sceneId = "second";
    const invoke = vi.fn(), archive = store(state);
    const result = await runCanonReplay({ experiment, store: archive, generate: invoke, branchSelections: {} });
    expect(result.status).toBe("failed");
    expect(result.calls).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("rejects unresolved branches and never automatically picks the first alternative", async () => {
    const experiment = fixture();
    experiment.manifest.evidence[0].branchPath = { gate: "A" };
    const archive = store();
    const result = await runCanonReplay({ experiment, store: archive, generate: vi.fn(), branchSelections: {} });
    expect(result).toMatchObject({ status: "failed", errorCode: "E_CANON_BRANCH_UNRESOLVED", calls: 0 });
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("skips mutually exclusive scenes and rejects branch changes on resume", async () => {
    const experiment = fixture();
    for (const evidence of experiment.manifest.evidence) evidence.branchPath = { gate: evidence.knownAt === 1 ? "A" : "B" };
    experiment.manifest.scenes[1].requires = [];
    const archive = store(), seen: CanonGenerationRequest[] = [];
    const first = await runCanonReplay({ experiment, store: archive, generate: generate(seen), branchSelections: { gate: "A" } });
    expect(first).toMatchObject({ status: "completed", completedScenes: 1, calls: 2 });
    expect(seen.every(request => !request.material.includes("问问海边"))).toBe(true);
    const result = await runCanonReplay({ experiment, store: archive, generate: vi.fn(), branchSelections: { gate: "B" } });
    expect(result).toMatchObject({ status: "failed", errorCode: "E_CANON_BRANCH_CHANGED", calls: 0 });
    expect(archive.commit).toHaveBeenCalledTimes(1);
  });

  it.each(["phase", "memoryEpoch"])("does not inherit earlier experience across %s", async field => {
    const experiment = fixture();
    for (const evidence of experiment.manifest.evidence.filter(item => item.knownAt === 2)) evidence[field] = "new";
    experiment.manifest.scenes[1][field] = "new";
    const seen: CanonGenerationRequest[] = [];
    const result = await runCanonReplay({ experiment, store: store(), generate: generate(seen), branchSelections: {} });
    expect(result.status).toBe("completed");
    expect(seen[2].material).not.toContain("陌生的海");
    expect(seen[2].material).not.toContain("尚未打开");
    expect(JSON.parse(seen[2].material).priorExperiences).toEqual([]);
  });

  it("inherits only an explicit seed labelled inherited in the new memory epoch", async () => {
    const experiment = fixture(), second = experiment.manifest.scenes[1];
    second.memoryEpoch = "new";
    for (const evidence of experiment.manifest.evidence.filter(item => item.knownAt === 2)) evidence.memoryEpoch = "new";
    const seed: ResolvedCanonEvidence = { ...experiment.evidence.get("before")!, id: "inherited", knownAt: 2,
      text: "仅继承：她曾听过潮汐。", access: "inherited", memoryEpoch: "new" };
    experiment.manifest.evidence.push(seed); experiment.evidence.set(seed.id, seed);
    experiment.evidenceTextHashes = { ...experiment.evidenceTextHashes, [seed.id]: createHash("sha256").update(seed.text).digest("hex") };
    experiment.manifest.seeds = [{ phase: "mimi", memoryEpoch: "new", evidenceIds: [seed.id] }];
    const seen: CanonGenerationRequest[] = [];
    const result = await runCanonReplay({ experiment, store: store(), generate: generate(seen), branchSelections: {} });
    expect(result.status).toBe("completed");
    expect(seen[2].material).toContain("仅继承");
    expect(seen[2].material).not.toContain("尚未打开");
    expect(result.state.entries[1].evidenceIds).toEqual(["inherited", "later", "later-result"]);
  });

  it("rejects a withdrawn inherited premise instead of starting with an incomplete identity", async () => {
    const experiment = fixture();
    const seed: ResolvedCanonEvidence = { ...experiment.evidence.get("before")!, id: "seed", access: "inherited" };
    experiment.manifest.evidence.push(seed);
    experiment.manifest.seeds = [{ phase: "mimi", memoryEpoch: "first", evidenceIds: [seed.id] }];
    const archive = store(), invoke = vi.fn();
    const result = await runCanonReplay({ experiment, store: archive, generate: invoke, branchSelections: {} });
    expect(result).toMatchObject({ status: "failed", calls: 0, errorCode: "E_CANON_SOURCE_MISSING" });
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it.each(["subject", "time", "hash", "requirement"])("rejects unavailable %s evidence before generation", async kind => {
    const experiment = fixture();
    if (kind === "subject") experiment.manifest.evidence[0].visibleTo = ["phainon"];
    if (kind === "time") experiment.manifest.evidence[0].knownAt = 9;
    if (kind === "hash") experiment.evidence.get("before")!.sourceHash = "stale";
    if (kind === "requirement") experiment.manifest.scenes[0].requires = ["second"];
    const invoke = vi.fn(), result = await runCanonReplay({ experiment, store: store(), generate: invoke, branchSelections: {} });
    expect(result.status).toBe("failed");
    expect(result.calls).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each(["bad-json", "unknown-id", "fact-kind", "huge", "extra-key"])("rejects %s assimilation atomically", async kind => {
    const archive = store(), good = generate();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, generate: async request => {
      if (request.stage === "react") return good(request);
      const value = JSON.parse((await good(request)).text);
      if (kind === "bad-json") return { text: "{bad" };
      if (kind === "unknown-id") value.impressions[0].evidenceIds = ["future-secret"];
      if (kind === "fact-kind") value.kind = "official_fact";
      if (kind === "huge") value.impressions[0].text = "字".repeat(601);
      if (kind === "extra-key") value.rawThinking = "do not persist";
      return { text: JSON.stringify(value) };
    } });
    expect(result).toMatchObject({ status: "failed", calls: 2, completedScenes: 0, errorCode: "E_CANON_MODEL_INVALID" });
    expect(result.state.entries).toEqual([]);
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("rejects a reaction referring to the still-hidden outcome", async () => {
    const archive = store();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {},
      generate: async () => ({ text: JSON.stringify({ text: "我已经知道门后的事。", evidenceIds: ["after"] }) }) });
    expect(result).toMatchObject({ status: "failed", calls: 1, completedScenes: 0, errorCode: "E_CANON_MODEL_INVALID" });
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("keeps previously committed scenes after a later model failure without leaking its error", async () => {
    const good = generate(), archive = store();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, generate: async request => {
      if (JSON.parse(request.material).input[0].evidenceId === "later") throw new Error("sk-private provider payload");
      return good(request);
    } });
    expect(result).toMatchObject({ status: "failed", completedScenes: 1, calls: 3, errorCode: "E_CANON_REPLAY_FAILED" });
    expect(result.state.entries).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain("sk-private");
    expect(archive.commit).toHaveBeenCalledTimes(1);
  });

  it("does not trust a provider's custom exception as a public error code", async () => {
    const archive = store();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {},
      generate: async () => { throw new CanonExperienceError("sk-private-provider-key"); } });
    expect(result).toMatchObject({ status: "failed", calls: 1, errorCode: "E_CANON_REPLAY_FAILED" });
    expect(JSON.stringify(result)).not.toContain("sk-private");
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("returns promptly on wall-clock timeout even if the provider ignores abort", async () => {
    const archive = store(), started = Date.now();
    let signal: AbortSignal | undefined;
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, timeoutMs: 20,
      generate: request => { signal = request.signal; return new Promise(() => {}); } });
    expect(result).toMatchObject({ status: "failed", errorCode: "E_CANON_TIMEOUT", completedScenes: 0 });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it.each(["before", "react", "assimilate"])("cancels at %s without writing a half-scene", async stage => {
    const cancellation = new AbortController(), archive = store(), good = generate();
    if (stage === "before") cancellation.abort();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, signal: cancellation.signal,
      generate: async request => {
        if (request.stage === stage) { cancellation.abort(); return new Promise(() => {}); }
        return good(request);
      } });
    expect(result).toMatchObject({ status: "cancelled", errorCode: "E_CANON_CANCELLED", completedScenes: 0 });
    expect(archive.commit).not.toHaveBeenCalled();
  });

  it("reserves both calls before starting a scene", async () => {
    const archive = store(), invoke = vi.fn();
    const result = await runCanonReplay({ experiment: fixture(), store: archive, branchSelections: {}, maxCalls: 1, generate: invoke });
    expect(result).toMatchObject({ status: "limited", calls: 0, completedScenes: 0 });
    expect(invoke).not.toHaveBeenCalled();
    expect(archive.commit).not.toHaveBeenCalled();
  });
});
