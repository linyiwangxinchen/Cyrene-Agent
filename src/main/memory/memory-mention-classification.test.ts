import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { parseMemoryJudgeResult, MEMORY_JUDGE_JSON_SCHEMA } from "./memory-schemas";
import { parseAndValidateSocialExtraction, SOCIAL_EXTRACTION_SCHEMA } from "../social-context/extractor";
import { createSocialAtomStore } from "../social-context/store";

it("keeps classification optional and conservative in the existing memory-judge output", () => {
  const candidate = { layer: "L2", content: "今晚的海边旅馆已经订好了带窗的房间", confidence: 0.9, triggerText: "旅馆" };
  for (const [input, expected] of [["fact", "fact"], ["expression", "expression"], ["unknown", "unknown"], ["guess", "unknown"], [undefined, undefined]] as const) {
    const parsed = parseMemoryJudgeResult({ candidates: [{ ...candidate, ...(input ? { mentionKind: input } : {}) }], entities: [] });
    expect(parsed.candidates[0].mentionKind).toBe(expected);
    expect(parsed.candidates[0].content).toBe(candidate.content);
  }
  const properties = (MEMORY_JUDGE_JSON_SCHEMA as any).properties.candidates.items;
  expect(properties.properties.mentionKind.enum).toEqual(["fact", "expression", "unknown"]);
  expect(properties.required).not.toContain("mentionKind");
});

it("persists typed facts and affection through the real social extractor/store while leaving old records unclassified", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-social-mention-kind-"));
  try {
    const text = "周末的露营地点订在松林水库旁边。亲爱的我只想这样安安静静靠在你身边♪。这段旧话没有类别。";
    const input = { conversationId: "fixture", memoryScope: "owner", now: 1000, retrievedAtoms: [],
      userTurn: { id: "u", role: "user" as const, text }, assistantTurn: { id: "a", role: "assistant" as const, text: "嗯♪" } };
    const snippets = ["周末的露营地点订在松林水库旁边", "亲爱的我只想这样安安静静靠在你身边♪", "这段旧话没有类别"];
    let sequence = 0;
    const raw = JSON.stringify({ operations: snippets.map((content, index) => ({ operation: "add", type: "long_term", content,
      evidenceTurnId: "u", evidenceQuote: content, supersedesAtomId: null, expiresAt: null,
      ...(index < 2 ? { mentionKind: index === 0 ? "fact" : "expression" } : {}) })) });
    const parsed = parseAndValidateSocialExtraction(raw, input, () => `a${++sequence}`);
    expect(parsed.rejectedCount).toBe(0);
    const file = path.join(root, "atoms.json");
    createSocialAtomStore(file).applyOperations("fixture", parsed.operations, 1000, "owner");
    const restored = createSocialAtomStore(file).listActive("fixture", 1000, "owner");
    expect(restored.map(atom => atom.mentionKind)).toEqual(["fact", "expression", undefined]);
    expect(restored.map(atom => atom.content)).toEqual(snippets);
    expect(SOCIAL_EXTRACTION_SCHEMA.properties.operations.items.required).not.toContain("mentionKind");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
