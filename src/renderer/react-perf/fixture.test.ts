import { describe, expect, it } from "vitest";
import { buildPerfSession, buildStreamingScript, perfSessionMeta } from "./fixture";

describe("Work renderer performance replay", () => {
  it.each(["work", "work-math"] as const)("replays a single committed answer after the %s preview", (dataset) => {
    const options = { dataset, seed: 42, count: 20, durationMs: 12_000 };
    const session = buildPerfSession(options);
    expect(session.messages).toHaveLength(options.count);
    expect(perfSessionMeta(session)).toMatchObject({ mode: "work", workspaceRoot: session.workspaceBinding?.workspaceRoot });
    const { events, streamLength, deltaCount } = buildStreamingScript(options);
    const preview = events.filter(({ event }) => event.name === "cyrene.candidate_text");
    expect(preview).toHaveLength(deltaCount);
    const answer = preview.map(({ event }) => (event.value as { delta: string }).delta).join("");
    expect(answer).toHaveLength(streamLength);
    expect(events.slice(-4).map(({ event }) => event.type))
      .toEqual(["TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "RUN_FINISHED"]);
    expect(events.at(-3)?.event.delta).toBe(answer);
    expect(events.at(-1)?.event).toMatchObject({ result: { status: "success" } });
    if (dataset === "work-math") {
      expect(answer).toContain("### 比较 \\[");
      expect(answer).toContain("\n=\n");
    }
  });
});
