import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildVoiceReferenceContext, VOICE_REFERENCES } from "./voice-reference-core";

describe("bounded original voice references", () => {
  it("keeps every excerpt attributable to the shipped corpus", () => {
    expect(VOICE_REFERENCES).toHaveLength(4);
    for (const item of VOICE_REFERENCES) {
      expect(fs.readFileSync(path.resolve(item.source), "utf8")).toContain(item.text);
    }
    expect(buildVoiceReferenceContext({ mode: "chat", privateContext: true }).length).toBeLessThan(1100);
  });
  it("isolates public and task output while preserving private chat character", () => {
    expect(buildVoiceReferenceContext({ mode: "chat", privateContext: false })).toBe("");
    for (const mode of ["work", "code", "learn"] as const) expect(buildVoiceReferenceContext({ mode, privateContext: true })).toBe("");
    const prompt = buildVoiceReferenceContext({ mode: "chat", privateContext: true });
    expect(prompt).toContain("恋人关系");
    expect(prompt).toContain("JSON");
    expect(prompt).toContain("不替你判断");
  });
});
