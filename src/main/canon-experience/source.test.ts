import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCanonExperiment } from "./source";
import type { CanonReplayManifest } from "./types";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});
function temporary(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "canon-source-"));
  directories.push(directory);
  return directory;
}
function fixture(bytes: string | Buffer = "初始知识\n先看到问题\n然后知道结果\n社区说明\n"): { root: string; manifest: CanonReplayManifest } {
  const root = temporary();
  fs.writeFileSync(path.join(root, "story.md"), bytes);
  return {
    root,
    manifest: {
      schema: 1, id: "experiment", subjectId: "subject", reviewed: true,
      documents: [{ id: "D1", relativePath: "story.md", sha256: createHash("sha256").update(bytes).digest("hex") }],
      evidence: [
        { id: "E0", source: { documentId: "D1", startLine: 1, endLine: 1 }, layer: "memory-witness", access: "inherited", visibleTo: ["subject"], phase: "P1", memoryEpoch: "K1", knownAt: 0, branchPath: {} },
        { id: "E1", source: { documentId: "D1", startLine: 2, endLine: 2 }, layer: "dialogue", access: "heard", visibleTo: ["subject"], phase: "P1", memoryEpoch: "K1", knownAt: 1, branchPath: {} },
        { id: "E2", source: { documentId: "D1", startLine: 3, endLine: 3 }, layer: "narration", access: "experienced", visibleTo: ["subject"], phase: "P1", memoryEpoch: "K1", knownAt: 1, branchPath: {} },
        { id: "E3", source: { documentId: "D1", startLine: 4, endLine: 4 }, layer: "community-description", access: "heard", visibleTo: ["other"], phase: "P2", memoryEpoch: "K2", knownAt: 9, branchPath: {} },
      ],
      seeds: [{ phase: "P1", memoryEpoch: "K1", evidenceIds: ["E0"] }],
      scenes: [{ id: "S1", order: 1, phase: "P1", memoryEpoch: "K1", requires: [], input: ["E1"], outcome: ["E2"] }],
    },
  };
}
function fails(root: string, manifest: CanonReplayManifest, code: string): void {
  expect(() => loadCanonExperiment(root, manifest)).toThrowError(code);
}

describe("canon experiment source boundary", () => {
  it("keeps legacy seeds readable and hashes explicit source-grounded Chinese self names", () => {
    const { root, manifest } = fixture("昔涟也被称为迷迷\n先看到问题\n然后知道结果\n社区说明\n");
    const legacy = loadCanonExperiment(root, manifest);
    expect(legacy.manifest.seeds[0].selfNames).toBeUndefined();
    manifest.seeds[0].selfNames = ["昔涟", "迷迷"];
    const bound = loadCanonExperiment(root, manifest);
    expect(bound.manifest.seeds[0].selfNames).toEqual(["昔涟", "迷迷"]);
    expect(Object.isFrozen(bound.manifest.seeds[0].selfNames)).toBe(true);
    expect(bound.manifestHash).not.toBe(legacy.manifestHash);
  });

  it("does not ground a self name in other scene material or invent an alias", () => {
    const { root, manifest } = fixture("名字尚未出现\n昔涟提出问题\n然后知道结果\n社区说明\n");
    manifest.seeds[0].selfNames = ["昔涟"];
    fails(root, manifest, "CANON_SEED_SELF_NAME_UNGROUNDED");
    manifest.seeds[0].selfNames = ["不存在的别名"];
    fails(root, manifest, "CANON_SEED_SELF_NAME_UNGROUNDED");
  });

  it.each(["", " 昔涟", "昔涟 ", "昔涟\n", "昔涟\u0000", "昔\t涟", "昔\u2028涟", "昔\u200D涟", "a".repeat(49)])("rejects a dirty or oversized self name: %j", name => {
    const { root, manifest } = fixture();
    manifest.seeds[0].selfNames = [name];
    fails(root, manifest, "CANON_SEED_SELF_NAME_INVALID");
  });

  it("rejects empty, duplicate and oversized self-name lists", () => {
    const { root, manifest } = fixture();
    for (const names of [[], ["昔涟", "昔涟"], ["é", "e\u0301"], Array.from({ length: 9 }, (_, index) => `name${index}`)]) {
      manifest.seeds[0].selfNames = names;
      fails(root, manifest, "CANON_SEED_SELF_NAME_INVALID");
    }
  });

  it("checks raw-byte hashes and resolves BOM/CRLF lines without changing source files", () => {
    const bytes = Buffer.from("\uFEFF初始知识\r\n先看到问题\r\n然后知道结果\r\n社区说明\r\n");
    const { root, manifest } = fixture(bytes);
    const loaded = loadCanonExperiment(root, manifest);
    expect(loaded.evidence.get("E0")?.text).toBe("初始知识");
    expect(loaded.evidence.get("E1")?.text).toBe("先看到问题");
    expect(loaded.evidence.get("E2")?.sourceHash).toBe(manifest.documents[0].sha256);
    expect(fs.readFileSync(path.join(root, "story.md"))).toEqual(bytes);
    const reordered = { ...manifest, documents: manifest.documents.map(document => ({ sha256: document.sha256, relativePath: document.relativePath, id: document.id })) };
    expect(loadCanonExperiment(root, reordered).manifestHash).toBe(loaded.manifestHash);
    manifest.evidence[1].knownAt = 99;
    expect(loaded.manifest.evidence[1].knownAt).toBe(1);
    expect(Object.isFrozen(loaded)).toBe(true);
    expect(Object.isFrozen(loaded.manifest.scenes[0].input)).toBe(true);
    expect(Object.isFrozen(loaded.evidence.get("E1")!.source)).toBe(true);
    expect(Object.isFrozen(loaded.evidence.get("E1")!.visibleTo)).toBe(true);
    expect(() => { loaded.evidence.get("E1")!.text = "forged"; }).toThrow();
    expect(loaded.evidenceTextHashes.E1).toBe(createHash("sha256").update("先看到问题").digest("hex"));
    expect(() => { (loaded.evidenceTextHashes as Record<string, string>).E1 = "forged"; }).toThrow();
    loaded.evidence.delete("E1");
    expect(loaded.evidence.has("E1")).toBe(false);
  });

  it("validates every whitelisted document, including unused ones, and rejects changed bytes", () => {
    const { root, manifest } = fixture();
    const second = Buffer.from("unused source\n");
    fs.writeFileSync(path.join(root, "second.md"), second);
    manifest.documents.push({ id: "D2", relativePath: "second.md", sha256: createHash("sha256").update(second).digest("hex") });
    fs.writeFileSync(path.join(root, "second.md"), "changed\n");
    fails(root, manifest, "CANON_SOURCE_CHANGED");
    fs.unlinkSync(path.join(root, "second.md"));
    fails(root, manifest, "CANON_SOURCE_MISSING");
  });

  it("rejects an oversized source from fstat before attempting its hash", () => {
    const { root, manifest } = fixture();
    fs.truncateSync(path.join(root, "story.md"), 8 * 1_024 * 1_024 + 1);
    fails(root, manifest, "CANON_SOURCE_LIMIT");
  });

  it("limits total source bytes even when each individual source is allowed", () => {
    const { root, manifest } = fixture();
    const bytes = Buffer.alloc(8 * 1_024 * 1_024, 0x61);
    const hash = createHash("sha256").update(bytes).digest("hex");
    const large = path.join(root, "large.md");
    fs.writeFileSync(large, bytes);
    for (let index = 0; index < 8; index += 1) {
      const relativePath = `large-${index}.md`;
      fs.linkSync(large, path.join(root, relativePath));
      manifest.documents.push({ id: `Large${index}`, relativePath, sha256: hash });
    }
    // 8 x 8 MiB plus the original small source exceeds the aggregate budget.
    fails(root, manifest, "CANON_SOURCE_LIMIT");
  });

  it.each(["../story.md", "folder/../../story.md", "C:\\outside.md", "/outside.md", "file.md:stream", "folder/./story.md"])("rejects an escaping or ambiguous source path: %s", relativePath => {
    const { root, manifest } = fixture();
    manifest.documents[0].relativePath = relativePath;
    fails(root, manifest, "CANON_SOURCE_PATH_INVALID");
  });

  it("rejects a real directory symlink that escapes the corpus", () => {
    const { root, manifest } = fixture();
    const external = temporary();
    fs.copyFileSync(path.join(root, "story.md"), path.join(external, "story.md"));
    fs.symlinkSync(external, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    manifest.documents[0].relativePath = "linked/story.md";
    fails(root, manifest, "CANON_SOURCE_PATH_INVALID");
  });

  it("does not treat a final newline as an extra source line and rejects invalid UTF-8", () => {
    const { root, manifest } = fixture();
    manifest.evidence[2].source.endLine = 5;
    fails(root, manifest, "CANON_SOURCE_BOUNDS");
    manifest.evidence[2].source.endLine = 3;
    const invalid = Buffer.from([0xff, 0xfe]);
    fs.writeFileSync(path.join(root, "story.md"), invalid);
    manifest.documents[0].sha256 = createHash("sha256").update(invalid).digest("hex");
    fails(root, manifest, "CANON_SOURCE_ENCODING_INVALID");
  });

  it("rejects future knowledge in both scene material and seeds", () => {
    const { root, manifest } = fixture();
    manifest.evidence[1].knownAt = 2;
    fails(root, manifest, "CANON_EVIDENCE_FROM_FUTURE");
    manifest.evidence[1].knownAt = 1;
    manifest.evidence[0].knownAt = 2;
    fails(root, manifest, "CANON_EVIDENCE_FROM_FUTURE");
  });

  it.each(["community-description", "unreviewed"] as const)("keeps %s out of all experienced material", layer => {
    const { root, manifest } = fixture();
    manifest.evidence[0].layer = layer;
    fails(root, manifest, "CANON_EVIDENCE_UNREVIEWED");
    manifest.evidence[0].layer = "memory-witness";
    manifest.evidence[1].layer = layer;
    fails(root, manifest, "CANON_EVIDENCE_UNREVIEWED");
    manifest.evidence[1].layer = "dialogue";
    manifest.evidence[2].layer = layer;
    fails(root, manifest, "CANON_EVIDENCE_UNREVIEWED");
  });

  it("rejects absent-subject and cross-phase/epoch evidence without inferring speakers", () => {
    const { root, manifest } = fixture();
    manifest.evidence[1].visibleTo = ["other"];
    fails(root, manifest, "CANON_EVIDENCE_NOT_VISIBLE");
    manifest.evidence[1].visibleTo = ["subject"];
    manifest.evidence[1].phase = "P2";
    fails(root, manifest, "CANON_EVIDENCE_PHASE_MISMATCH");
    manifest.evidence[1].phase = "P1";
    manifest.evidence[1].memoryEpoch = "K2";
    fails(root, manifest, "CANON_EVIDENCE_PHASE_MISMATCH");
  });

  it("rejects duplicate IDs, unresolved references, leaked outcomes and future dependencies", () => {
    const { root, manifest } = fixture();
    manifest.evidence[1].id = "E0";
    fails(root, manifest, "CANON_DUPLICATE_ID");
    manifest.evidence[1].id = "E1";
    manifest.scenes[0].input = ["missing"];
    fails(root, manifest, "CANON_EVIDENCE_MISSING");
    manifest.scenes[0].input = ["E2"];
    fails(root, manifest, "CANON_OUTCOME_LEAK");
    manifest.scenes[0].input = ["E1"];
    manifest.scenes[0].requires = ["S2"];
    fails(root, manifest, "CANON_SCENE_DEPENDENCY_INVALID");
  });

  it("rejects current-outcome source overlap under a different evidence ID", () => {
    const { root, manifest } = fixture();
    manifest.evidence[1].source = { documentId: "D1", startLine: 2, endLine: 3 };
    fails(root, manifest, "CANON_OUTCOME_LEAK");
  });

  it("rejects a seed containing a current or future first-reveal outcome", () => {
    const { root, manifest } = fixture();
    manifest.evidence[0].source = { documentId: "D1", startLine: 3, endLine: 3 };
    fails(root, manifest, "CANON_OUTCOME_LEAK");
    manifest.evidence[0].source = { documentId: "D1", startLine: 4, endLine: 4 };
    manifest.evidence.push(
      { ...structuredClone(manifest.evidence[1]), id: "E4", knownAt: 2, source: { documentId: "D1", startLine: 1, endLine: 1 } },
      { ...structuredClone(manifest.evidence[2]), id: "E5", knownAt: 2, source: { documentId: "D1", startLine: 4, endLine: 4 } },
    );
    manifest.scenes.push({ id: "S2", order: 2, phase: "P1", memoryEpoch: "K1", requires: ["S1"], input: ["E4"], outcome: ["E5"] });
    fails(root, manifest, "CANON_OUTCOME_LEAK");
  });

  it("rejects input overlapping a future outcome even if knownAt claims it is already known", () => {
    const { root, manifest } = fixture();
    manifest.evidence.push(
      { ...structuredClone(manifest.evidence[1]), id: "E4", knownAt: 2, source: { documentId: "D1", startLine: 4, endLine: 4 } },
      { ...structuredClone(manifest.evidence[2]), id: "E5", knownAt: 2, source: { documentId: "D1", startLine: 2, endLine: 2 } },
    );
    manifest.scenes.push({ id: "S2", order: 2, phase: "P1", memoryEpoch: "K1", requires: ["S1"], input: ["E4"], outcome: ["E5"] });
    fails(root, manifest, "CANON_OUTCOME_LEAK");
  });

  it("allows an already disclosed source range but rejects its still-unknown extension", () => {
    const { root, manifest } = fixture();
    manifest.evidence.push(
      { ...structuredClone(manifest.evidence[1]), id: "E4", knownAt: 2, source: { documentId: "D1", startLine: 3, endLine: 3 } },
      { ...structuredClone(manifest.evidence[2]), id: "E5", knownAt: 2, source: { documentId: "D1", startLine: 3, endLine: 3 } },
    );
    manifest.scenes.push({ id: "S2", order: 2, phase: "P1", memoryEpoch: "K1", requires: ["S1"], input: ["E4"], outcome: ["E5"] });
    expect(loadCanonExperiment(root, manifest).evidence.get("E4")?.text).toBe("然后知道结果");
    manifest.evidence.at(-2)!.source.endLine = 4;
    manifest.evidence.at(-1)!.source.endLine = 4;
    fails(root, manifest, "CANON_OUTCOME_LEAK");
  });

  it("does not use an A-branch disclosure to excuse a B-branch or underspecified reveal", () => {
    const { root, manifest } = fixture();
    manifest.evidence[2].branchPath = { route: "A", detail: "Left" };
    manifest.evidence.push(
      { ...structuredClone(manifest.evidence[1]), id: "E4", knownAt: 2, branchPath: { route: "B" }, source: { documentId: "D1", startLine: 3, endLine: 3 } },
      { ...structuredClone(manifest.evidence[2]), id: "E5", knownAt: 2, branchPath: { route: "B" }, source: { documentId: "D1", startLine: 3, endLine: 3 } },
    );
    manifest.scenes.push({ id: "S2", order: 2, phase: "P1", memoryEpoch: "K1", requires: [], input: ["E4"], outcome: ["E5"] });
    fails(root, manifest, "CANON_OUTCOME_LEAK");
    manifest.evidence.at(-2)!.branchPath = { route: "A" };
    manifest.evidence.at(-1)!.branchPath = { route: "A" };
    fails(root, manifest, "CANON_OUTCOME_LEAK");
    manifest.evidence.at(-2)!.branchPath = { route: "A", detail: "Left" };
    manifest.evidence.at(-1)!.branchPath = { route: "A", detail: "Left" };
    expect(loadCanonExperiment(root, manifest).evidence.has("E4")).toBe(true);
    // The same complete constraint can also be entailed by a required earlier scene.
    manifest.evidence.at(-2)!.branchPath = {};
    manifest.evidence.at(-1)!.branchPath = {};
    manifest.scenes[1].requires = ["S1"];
    expect(loadCanonExperiment(root, manifest).evidence.has("E4")).toBe(true);
  });

  it("rejects non-reviewed manifests and invalid metadata with stable errors only", () => {
    const { root, manifest } = fixture();
    (manifest as unknown as { reviewed: boolean }).reviewed = false;
    fails(root, manifest, "CANON_MANIFEST_INVALID");
    manifest.reviewed = true;
    manifest.evidence[1].knownAt = NaN;
    fails(root, manifest, "CANON_MANIFEST_INVALID");
    manifest.evidence[1].knownAt = 1;
    manifest.subjectId = "../profile";
    try { loadCanonExperiment(root, manifest); expect.fail("should reject"); }
    catch (error) {
      expect((error as Error).message).toBe("CANON_MANIFEST_INVALID");
      expect((error as Error).message).not.toContain(root);
    }
  });
});
