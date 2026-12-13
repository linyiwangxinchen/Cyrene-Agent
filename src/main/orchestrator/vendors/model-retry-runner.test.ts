import { describe, expect, it, vi } from "vitest";
import { AgentRuntimeError } from "../agent-runtime-error";

async function loadRunner() {
  const runner = await import("./model-retry-runner").catch(() => undefined);
  expect(runner).toBeDefined();
  return runner!;
}

function transientError(retryAfterMs = 0) {
  const error = new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "模型暂不可用。", {
    modelFailure: { provider: "test", model: "m", category: "SERVER_ERROR", retryable: true },
  }) as AgentRuntimeError & { retryAfterMs?: number };
  error.retryAfterMs = retryAfterMs;
  return error;
}

describe("runModelRequestWithRetry", () => {
  it("在预算内重试各类请求错误，包括 MiniMax 风格 529、鉴权失败和未知异常", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const errors = [
      new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "HTTP 529 server_error", {
        modelFailure: { provider: "minimax", model: "MiniMax-M3", category: "UNKNOWN", status: 529, vendorCode: "server_error" },
      }),
      new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "API key invalid", {
        modelFailure: { provider: "minimax", model: "MiniMax-M3", category: "AUTH", retryable: false },
      }),
      new Error("unclassified request failure"),
    ];

    for (const error of errors) {
      Object.assign(error, { retryAfterMs: 0 });
      let calls = 0;
      await expect(runModelRequestWithRetry(async () => {
        calls += 1;
        if (calls === 1) throw error;
        return "recovered";
      }, { provider: "minimax", model: "MiniMax-M3", maxRetries: 1, idleTimeoutMs: 1_000 })).resolves.toBe("recovered");
      expect(calls).toBe(2);
    }
  });

  it.each([
    { category: "CONTEXT_LIMIT", status: 400 }, { category: "PAYLOAD_TOO_LARGE", status: 400 },
    { category: "UNKNOWN", status: 413 },
  ] as const)("容量拒绝 $category / $status 时保留原错误且不重复同一请求", async ({ category, status }) => {
    const { runModelRequestWithRetry } = await loadRunner();
    const error = new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "size", {
      modelFailure: { provider: "test", model: "m", category, status }, retryAfterMs: 0,
    });
    let attempts = 0;
    await expect(runModelRequestWithRetry(async () => { attempts++; throw error; },
      { provider: "test", model: "m", maxRetries: 5, idleTimeoutMs: 1000 })).rejects.toBe(error);
    expect(attempts).toBe(1);
  });

  it("未分类的 SDK HTTP 413 也不会重发", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const error = new Error("request failed", { cause: { statusCode: 413 } });
    let attempts = 0;
    await expect(runModelRequestWithRetry(async () => { attempts++; throw error; },
      { provider: "test", model: "m", maxRetries: 2, idleTimeoutMs: 1000 })).rejects.toBe(error);
    expect(attempts).toBe(1);
  });

  it("上游已接受但正文协议损坏，无可见增量时也不重试", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const error = new AgentRuntimeError("E_MODEL_RESPONSE_PARSE_FAILED", "无效的响应帧", {
      modelFailure: { provider: "test", model: "m", category: "UNKNOWN", status: 200, retryable: false }, retryAfterMs: 0,
    });
    let attempts = 0;
    await expect(runModelRequestWithRetry(async () => { attempts++; throw error; },
      { provider: "test", model: "m", maxRetries: 2, idleTimeoutMs: 1000 })).rejects.toBe(error);
    expect(attempts).toBe(1);
  });

  it("最多执行首次请求加用户配置的额外次数", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    let calls = 0;
    await expect(runModelRequestWithRetry(async () => {
      calls += 1;
      throw transientError();
    }, { provider: "test", model: "m", maxRetries: 2, idleTimeoutMs: 1_000 })).rejects.toThrow("模型暂不可用");
    expect(calls).toBe(3);
  });

  it("成图一旦开始就不重发，独立等待图片时仍可取消", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const caller = new AbortController();
    let count = 0;
    vi.useFakeTimers();
    try {
      await expect(runModelRequestWithRetry(async ({ onImageStart, signal }) => {
        count += 1;
        onImageStart();
        await vi.advanceTimersByTimeAsync(75_000);
        expect(signal.aborted).toBe(false);
        throw transientError();
      }, { provider: "test", model: "m", maxRetries: 5, idleTimeoutMs: 60_000 })).rejects.toThrow("模型暂不可用");
      expect(count).toBe(1);
      await expect(runModelRequestWithRetry(async ({ onImageStart, signal }) => {
        onImageStart();
        caller.abort();
        signal.throwIfAborted();
      }, { provider: "test", model: "m", maxRetries: 5, idleTimeoutMs: 60_000, signal: caller.signal }))
        .rejects.toMatchObject({ name: "AbortError" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("首次请求收到可见增量后不重发", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    let calls = 0;
    await expect(runModelRequestWithRetry(async ({ onVisibleDelta }) => {
      calls += 1;
      onVisibleDelta();
      throw transientError();
    }, {
      provider: "test", model: "m", maxRetries: 5, idleTimeoutMs: 1_000,
    })).rejects.toThrow("模型暂不可用");
    expect(calls).toBe(1);
  });

  it("重试后收到可见增量时清状态并停止后续重发", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    let calls = 0;
    const statuses: string[] = [];
    await expect(runModelRequestWithRetry(async ({ onVisibleDelta }) => {
      calls += 1;
      if (calls === 1) throw transientError();
      onVisibleDelta();
      throw transientError();
    }, {
      provider: "test", model: "m", maxRetries: 5, idleTimeoutMs: 1_000,
      onStatus: (status) => statuses.push(status.phase),
    })).rejects.toThrow("模型暂不可用");
    expect(calls).toBe(2);
    expect(statuses).toEqual(["waiting", "attempting", "cleared"]);
  });

  it("取消退避等待后不发起下一次请求", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const controller = new AbortController();
    let calls = 0;
    const statuses: string[] = [];
    const pending = runModelRequestWithRetry(async () => {
      calls += 1;
      throw transientError(50_000);
    }, {
      provider: "test", model: "m", maxRetries: 2, idleTimeoutMs: 1_000,
      signal: controller.signal,
      onStatus: (status) => {
        statuses.push(status.phase);
        if (status.phase === "waiting") controller.abort();
      },
    });
    await expect(pending).rejects.toThrow();
    expect(calls).toBe(1);
    expect(statuses.at(-1)).toBe("cleared");
  });
});
