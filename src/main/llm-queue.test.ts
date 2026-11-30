import { describe, expect, it, vi } from "vitest";
import { enqueueLLMTask } from "./llm-queue";
import { MemoryLlmProtocolError } from "./memory/memory-llm-errors";

describe("enqueueLLMTask", () => {
  it.each([401, 429])("uses structured HTTP %i diagnostics when the error message omits its status", async status => {
    vi.useFakeTimers();
    const failure = new MemoryLlmProtocolError("judge", "structured output failed: MODEL_HTTP_ERROR", {
      diagnostics: { httpStatus: status }, failureCode: "MODEL_HTTP_ERROR",
    });
    const task = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue("ok");
    try {
      const result = enqueueLLMTask("memory", task, { log: false });
      const outcome = result.then(value => ({ value }), error => ({ error }));
      await vi.runAllTimersAsync();
      expect(await outcome).toEqual(status === 429 ? { value: "ok" } : { error: failure });
      expect(task).toHaveBeenCalledTimes(status === 429 ? 2 : 1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("can run a background observer without adding terminal noise", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await enqueueLLMTask("心情观察器", async () => "ok", { log: false });
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it("can disable the automatic rate-limit retry for one-shot extractors", async () => {
    vi.useFakeTimers();
    const task = vi.fn().mockRejectedValue(new Error("HTTP 429 rate limit"));
    try {
      const result = enqueueLLMTask("one-shot", task, {
        log: false,
        retryRateLimit: false,
      });
      await vi.runAllTimersAsync();
      await expect(result).rejects.toThrow("429");
      expect(task).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
