import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalEmbeddingProvider, getEmbeddingDiagnostics, resetEmbeddingProvider } from "./embedding";
import type { LocalModelPipeline } from "./local-transformer-pipeline";

const load = vi.hoisted(() => vi.fn<() => Promise<LocalModelPipeline>>());
vi.mock("./local-transformer-pipeline", () => ({ loadLocalTransformerPipeline: load }));
vi.mock("./model-status", () => ({
  checkEmbeddingModelInstalled: () => true,
  getModelInstallStatusDetail: () => ({ matchedAt: "local-fixture" }),
}));

function fixture() {
  return {
    dispose: vi.fn(async () => undefined),
    run: vi.fn(async () => ({ dims: [1, 1024], data: new Float32Array(1024).fill(0.5) })),
  };
}

afterEach(() => { resetEmbeddingProvider(); load.mockReset(); });

describe("local embedding lifecycle", () => {
  it("disposes a stale model without replacing a newer pending load", async () => {
    const first = Promise.withResolvers<LocalModelPipeline>();
    const second = Promise.withResolvers<LocalModelPipeline>();
    const stale = fixture(), current = fixture();
    load.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const past = createLocalEmbeddingProvider()!.embed("past");
    resetEmbeddingProvider();
    const provider = createLocalEmbeddingProvider()!;
    const present = provider.embed("present");
    first.resolve(stale);
    await expect(past).rejects.toThrow("已停用");
    expect(stale.run).not.toHaveBeenCalled();
    expect(stale.dispose).toHaveBeenCalledOnce();
    expect(getEmbeddingDiagnostics().loadingPipelineKeys).toEqual(["bgem3"]);
    const next = provider.embed("next");
    second.resolve(current);
    await expect(present).resolves.toHaveLength(1024);
    await expect(next).resolves.toHaveLength(1024);
    expect(load).toHaveBeenCalledTimes(2);
    expect(current.run).toHaveBeenCalledTimes(2);
    resetEmbeddingProvider();
    expect(current.dispose).toHaveBeenCalledOnce();
  });

  it("retries failed loads and preserves the dimensions and ordering of batch results", async () => {
    const model = fixture();
    load.mockRejectedValueOnce(new Error("bad weights")).mockResolvedValueOnce(model);
    const provider = createLocalEmbeddingProvider()!;
    await expect(provider.embed("bad")).rejects.toThrow("bad weights");
    const batch = new Float32Array(2048).fill(1, 1024);
    model.run.mockResolvedValueOnce({ dims: [2, 1024], data: batch });
    const results = await provider.embedBatch(["one", "two"]);
    expect(results).toEqual([Array(1024).fill(0), Array(1024).fill(1)]);
    expect(model.run).toHaveBeenCalledWith({ texts: ["one", "two"] });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
