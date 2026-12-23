import { describe, expect, it } from "vitest";
import { assertValidPresentationPatch } from "./conversation-transcript-types";

describe("terminal output presentation persistence", () => {
  it("accepts a bounded shell output record for reload", () => {
    expect(() => assertValidPresentationPatch({ toolExecutions: [{
      id: "shell-1", name: "run_shell", status: "success",
      terminalOutput: "编译成功\n", terminalOutputTruncated: false,
    }] })).not.toThrow();
  });

  it("only accepts normalized counters and check enums in persisted execution summaries", () => {
    const progress = {
      calls: 4, rounds: 2, changed: 1, readBack: 0, corrections: 0, failures: 1, skipped: 0, uncertain: 1,
      overflow: false, checks: [{ kind: "test", state: "stale" }],
    };
    expect(() => assertValidPresentationPatch({ workProgress: progress })).not.toThrow();
    for (const extra of [{ raw: "unsafe" }, { calls: -1 }, { readBack: 2 }, { checks: [{ ...progress.checks[0], raw: "unsafe" }] }]) {
      expect(() => assertValidPresentationPatch({ workProgress: { ...progress, ...extra } })).toThrow("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
    }
  });

  it("rejects malformed terminal output fields", () => {
    expect(() => assertValidPresentationPatch({ toolExecutions: [{
      id: "shell-1", name: "run_shell", status: "success", terminalOutput: 123,
    }] })).toThrow("TRANSCRIPT_INVALID_PRESENTATION_PATCH");
  });
});
