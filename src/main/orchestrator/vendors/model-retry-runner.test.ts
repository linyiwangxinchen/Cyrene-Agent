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
  it("在预算内重试 MiniMax 风格 529 和未输出的未知请求异常", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const errors = [
      new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "HTTP 529 server_error", {
        modelFailure: { provider: "minimax", model: "MiniMax-M3", category: "UNKNOWN", status: 529, vendorCode: "server_error" },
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
    { category: "UNKNOWN", status: 413 }, { category: "AUTH", status: 401 },
    { category: "QUOTA", status: 429 }, { category: "PERMISSION", status: 403 },
    { category: "CONTENT_POLICY", status: 200 }, { category: "OUTPUT_LIMIT", status: 200 },
    { category: "CANCELLED", status: 499 }, { category: "BILLING", status: 402 },
  ] as const)("不可恢复的 $category / $status 时保留原错误且不重复同一请求", async ({ category, status }) => {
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

  it.each(["ECONNRESET", "ENETUNREACH", "EAI_AGAIN", "UND_ERR_SOCKET", "EPIPE", "UND_ERR_HEADERS_TIMEOUT"])(
    "识别 SDK 嵌套网络中断 %s，撤回草稿，忽略迟到的旧流",
    async code => {
      const { runModelRequestWithRetry } = await loadRunner();
      const statuses: unknown[] = [];
      let old: import("./model-retry-runner").ModelRetryAttemptInput | undefined;
      const result = await runModelRequestWithRetry(async input => {
        if (!input.retryNumber) {
          old = input;
          input.onVisibleDelta();
          throw Object.assign(new Error("wrapper", { cause: new AggregateError([{ code }]) }), { retryAfterMs: 0 });
        }
        expect(old?.signal.aborted).toBe(true);
        old?.onVisibleDelta();
        expect(() => old?.onImageStart()).toThrow();
        expect(statuses).toHaveLength(2);
        return "complete";
      }, { provider: "test", model: "m", maxRetries: 1, idleTimeoutMs: 1_000, recoverDraft: true,
        onStatus: status => statuses.push(status) });
      expect(result).toBe("complete");
      expect(statuses).toMatchObject([
        { phase: "waiting", category: code.includes("TIMEOUT") ? "TIMEOUT" : "NETWORK", discardDraft: true },
        { phase: "attempting" }, { phase: "cleared" },
      ]);
    },
  );

  it.each(["missing_terminal", "reasoning_only", "invalid_response_schema", "invalid_tool_input"] as const)(
    "临时中断和协议修复分别限次，工具参数交由 Harness 纠正 %s", async responseIssue => {
      const { runModelRequestWithRetry } = await loadRunner();
      const error = new AgentRuntimeError("E_MODEL_RESPONSE_PARSE_FAILED", "未完成", {
        modelFailure: { provider: "test", model: "m", category: "RESPONSE_FORMAT", status: 200, retryable: false, responseIssue },
        retryAfterMs: 0,
      });
      const attempt = vi.fn(async () => { throw error; });
      await expect(runModelRequestWithRetry(attempt, {
        provider: "test", model: "m", maxRetries: 3, idleTimeoutMs: 500, recoverDraft: true,
      })).rejects.toBe(error);
      expect(attempt).toHaveBeenCalledTimes(responseIssue === "invalid_tool_input" ? 1 : responseIssue === "reasoning_only" ? 2 : 4);
    },
  );

  it("不遵守取消信号的请求也受空闲计时与绝对预算限制", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    vi.useFakeTimers();
    try {
      for (const idle of [20, 0]) {
        const pending = runModelRequestWithRetry(async () => new Promise(() => {}), {
          provider: "test", model: "m", maxRetries: 0, idleTimeoutMs: idle, getRemainingBudgetMs: () => 50,
        });
        const assertion = expect(pending).rejects.toThrow(idle ? "模型响应超时" : "本轮剩余时间");
        await vi.advanceTimersByTimeAsync(idle || 50);
        await assertion;
        expect(vi.getTimerCount()).toBe(0);
      }
    } finally { vi.useRealTimers(); }
  });

  it("重试不得越过预算、服务端等待要求、成图或取消边界", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    for (const reason of ["budget", "cooldown", "image", "abort", "disabled"]) {
      const controller = new AbortController();
      let calls = 0;
      await expect(runModelRequestWithRetry(async input => {
        calls++;
        if (reason === "image") input.onImageStart();
        if (reason === "abort") { controller.abort(); return new Promise(() => {}); }
        throw transientError(reason === "cooldown" ? 600_000 : reason === "budget" ? 10_000 : 0);
      }, { provider: "test", model: "m", maxRetries: reason === "disabled" ? 0 : 3, recoverDraft: true,
        signal: controller.signal, idleTimeoutMs: 0, getRemainingBudgetMs: () => reason === "budget" ? 100 : Infinity,
      })).rejects.toThrow();
      expect(calls).toBe(1);
    }
  });

  it("桌面离线时暂留重试预算，联网立即唤醒且仅重发一次", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const { reportDesktopNetwork, networkRetryDelay } = await import("./network-recovery");
    vi.useFakeTimers();
    try {
      reportDesktopNetwork(false);
      expect(networkRetryDelay(1000, 6000)).toBe(5000);
      const statuses: unknown[] = [];
      const attempt = vi.fn().mockRejectedValueOnce(Object.assign(new Error("offline"), { code: "ENETDOWN" })).mockResolvedValueOnce("online");
      const pending = runModelRequestWithRetry(attempt, { provider: "test", model: "m", maxRetries: 2,
        idleTimeoutMs: 1_000, onStatus: status => statuses.push(status) });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(attempt).toHaveBeenCalledOnce();
      expect(statuses[0]).toMatchObject({ category: "NETWORK", phase: "waiting", offline: true, delayMs: 90_000 });
      reportDesktopNetwork(true);
      reportDesktopNetwork(true);
      await expect(pending).resolves.toBe("online");
      expect(attempt).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally { reportDesktopNetwork(true); vi.useRealTimers(); }
  });

  it("关闭离线等候后联网不再发起请求", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const { reportDesktopNetwork } = await import("./network-recovery");
    const controller = new AbortController();
    reportDesktopNetwork(false);
    try {
      const attempt = vi.fn().mockRejectedValue(Object.assign(new TypeError("fetch failed"), { code: "ENETUNREACH" }));
      await expect(runModelRequestWithRetry(attempt, { provider: "test", model: "m", maxRetries: 2,
        idleTimeoutMs: 1_000, signal: controller.signal, onStatus: status => {
          if (status.phase === "waiting") controller.abort();
        },
      })).rejects.toThrow("CANCELLED");
      reportDesktopNetwork(true);
      expect(attempt).toHaveBeenCalledOnce();
    } finally { reportDesktopNetwork(true); }
  });

  it("空保活不能无限拖住模型，真实增量会延长进展期限", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    vi.useFakeTimers();
    try {
      let calls = 0;
      const pending = runModelRequestWithRetry(async input => {
        const timer = setInterval(() => input.onStreamActivity(), 1000);
        input.signal.addEventListener("abort", () => clearInterval(timer));
        setTimeout(() => { calls++; input.onProgress(); }, 10_000);
        return new Promise(() => {});
      }, { provider: "test", model: "m", maxRetries: 0, idleTimeoutMs: 2500, recoverDraft: true });
      let finished = false;
      const check = expect(pending.finally(() => { finished = true; })).rejects.toThrow("模型响应超时");
      await vi.advanceTimersByTimeAsync(300_001);
      expect(finished).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      await check;
      expect(calls).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("推理增量使用较长空闲窗口，正文到达后恢复普通窗口", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    vi.useFakeTimers();
    try {
      const pending = runModelRequestWithRetry(async input => new Promise<string>(resolve => {
        setTimeout(() => input.onReasoningDelta?.(), 0);
        setTimeout(() => input.onTextDelta?.(), 100);
        setTimeout(() => resolve("正文"), 110);
      }), {
        provider: "deepseek", model: "deepseek-v4.1-flash", maxRetries: 0,
        idleTimeoutMs: 20, reasoningIdleTimeoutMs: 200,
      });
      await vi.advanceTimersByTimeAsync(90);
      await vi.advanceTimersByTimeAsync(20);
      await expect(pending).resolves.toBe("正文");
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it("可撤回草稿时，半截输出后的 retryable=false 服务端错误仍重试", async () => {
    const { runModelRequestWithRetry } = await loadRunner();
    const error = new AgentRuntimeError("E_MODEL_REQUEST_FAILED", "上游中断", {
      modelFailure: { provider: "test", model: "m", category: "SERVER_ERROR", retryable: false },
      retryAfterMs: 0,
    });
    let calls = 0;
    vi.useFakeTimers();
    try {
      const pending = runModelRequestWithRetry(async input => {
        calls += 1;
        if (calls === 1) {
          input.onVisibleDelta();
          throw error;
        }
        return "recovered";
      }, { provider: "test", model: "m", maxRetries: 1, idleTimeoutMs: 1_000, recoverDraft: true });
      await vi.runAllTimersAsync();
      await expect(pending).resolves.toBe("recovered");
      expect(calls).toBe(2);
    } finally { vi.useRealTimers(); }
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
