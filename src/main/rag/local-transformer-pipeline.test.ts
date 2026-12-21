import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { LocalInferenceClient } from "./local-transformer-pipeline";
import { localSessionOptions } from "./local-transformer-runtime";
import type { LocalRequest } from "./local-transformer-worker";

const embedding = { id: 1, task: "feature-extraction", modelDir: "embedding" } as const;
const reranker = { id: 2, task: "text-classification", modelDir: "reranker" } as const;

// A real thread that rejects overlap. No model downloads or installed profiles.
function fixture() {
  let starts = 0;
  const client = new LocalInferenceClient(() => {
    starts++;
    return new Worker(`
      const { parentPort } = require("node:worker_threads");
      let active = false;
      parentPort.on("message", message => {
        if (active) throw Error("overlapping inferences");
        active = true;
        if (message.modelDir === "exit") process.exit(7);
        if (message.modelDir === "throw") throw Error("native load failed");
        setTimeout(() => {
          active = false;
          parentPort.postMessage({
            empty: message.op === "dispose",
            error: message.modelDir === "bad" ? "bad weights" : undefined,
            output: { data: Float32Array.of(message.id), dims: [1] }
          });
        }, 8);
      });
    `, { eval: true });
  });
  return { client, starts: () => starts };
}

describe("local CPU inference", () => {
  it("caps ONNX compute threads and cannot be raised by an oversized override", () => {
    for (const [cores, requested, threads] of [
      [1, "", 1], [4, "2", 1], [7, "", 1], [8, "", 2], [96, "900", 2], [8, "1", 1],
    ] as const) {
      expect(localSessionOptions(cores, requested)).toEqual({
        executionProviders: ["cpu"], executionMode: "sequential",
        intraOpNumThreads: threads, interOpNumThreads: 1,
      });
    }
  });

  it("shares one serial queue between both models and keeps their results separate", async () => {
    const { client, starts } = fixture();
    const batch: LocalRequest[] = [
      { ...embedding, op: "open" },
      { ...reranker, op: "open" },
      { ...embedding, op: "run", input: { texts: "one" } },
      { ...reranker, op: "run", input: { query: "two", documents: ["a", "b"] } },
      { ...embedding, op: "run", input: { texts: ["a", "b"] } },
    ];
    const outputs = await Promise.all(batch.map(x => client.request(x)));
    expect(outputs.map(x => x?.data[0])).toEqual([1, 2, 1, 2, 1]);
    expect(starts()).toBe(1);
    await client.request({ ...embedding, op: "dispose" });
    await client.request({ ...reranker, op: "dispose" });
    expect(starts()).toBe(1);
    await client.request({ ...reranker, op: "open" });
    expect(starts()).toBe(2);
    await client.request({ ...reranker, op: "dispose" });
  });

  it.each([["bad", "bad weights", 1], ["exit", "7", 2], ["throw", "native load failed", 2]] as const)(
    "recovers after %s without dropping the next queued operation", async (modelDir, reason, count) => {
      const { client, starts } = fixture();
      const rejected = client.request({ ...embedding, op: "open", modelDir });
      const subsequent = client.request({ ...reranker, op: "open" });
      await expect(rejected).rejects.toThrow(reason);
      expect((await subsequent)?.data[0]).toBe(2);
      expect(starts()).toBe(count);
      await client.request({ ...reranker, op: "dispose" });
    },
  );
});
