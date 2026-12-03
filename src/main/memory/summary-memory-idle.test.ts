import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionRecord, SummaryMemoryPendingTurn } from "../../shared/chat-types";
import { SummaryMemoryScheduler } from "./summary-memory-scheduler";
import { summarizeMemory } from "./summary-memory-llm";

vi.mock("./memory-mode", () => ({ isSummaryMemoryEnabled: () => true }));
vi.mock("./summary-memory-llm", () => ({ summarizeMemory: vi.fn() }));
vi.mock("./summary-memory-store", () => ({ MAX_SUMMARY_SOURCES: 256,
  readSummaryFile: async () => ({ content: "", truncated: false }), writeSummaryFileAtomic: vi.fn(async () => undefined),
}));
let scheduler: SummaryMemoryScheduler;
beforeEach(() => { vi.useFakeTimers(); vi.clearAllMocks(); vi.mocked(summarizeMemory).mockResolvedValue({ sessionSummary: "记下新约定", workspaceSummary: "" }); });
afterEach(() => { scheduler?.dispose(); vi.useRealTimers(); });

function setup(initial: Record<string, number>, options: { batchTurnLimit?: number; recoverySessionLimit?: number } = {}) {
  const pending = new Map(Object.entries(initial).map(([id, count]) => [id, Array.from({ length: count }, (_, index) => ({
    assistantEntryId: `${id}-${index}`, userText: `合成${index}`, assistantText: "收到",
  }))]));
  const sessions = {
    getSessionRecord: async (id: string) => pending.has(id) ? { id, mode: "chat" } as ChatSessionRecord : null,
    getSummaryMemoryProgress: async (id: string) => ({ pendingTurns: pending.get(id) ?? [] }),
    appendSummaryMemoryTurn: async (id: string, turn: SummaryMemoryPendingTurn) => { pending.get(id)!.push(turn); return true; },
    markSummaryMemoryProcessed: async (id: string, turns: Array<{ assistantEntryId: string }>) => {
      const ids = new Set(turns.map(turn => turn.assistantEntryId));
      pending.set(id, pending.get(id)!.filter(turn => !ids.has(turn.assistantEntryId))); return true;
    },
    listSessions: async () => [...pending.keys()].map(id => ({ id })),
  };
  const errors = vi.fn();
  scheduler = new SummaryMemoryScheduler({ userDataRoot: path.resolve("synthetic-summary-idle"), sessions,
    idleMs: 1000, retryDelayMs: 5000, onError: errors, ...options });
  scheduler.setEnabled(true);
  return { pending, errors };
}

describe("idle summary consolidation", () => {
  it("drains 1–9 pending turns after restart without another user message", async () => {
    const { pending } = setup({ one: 1, nine: 9 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    expect(pending.get("one")).toHaveLength(0);
    expect(pending.get("nine")).toHaveLength(0);
  });
  it("bounds a recovery pass and rotates through sessions, preserving unprocessed backlog", async () => {
    const { pending } = setup({ a: 70, b: 1, c: 1 }, { batchTurnLimit: 32, recoverySessionLimit: 2 });
    await scheduler.resumePending();
    expect(pending.get("a")).toHaveLength(38);
    expect(pending.get("b")).toHaveLength(0);
    expect(pending.get("c")).toHaveLength(1);
    await scheduler.resumePending();
    expect(pending.get("c")).toHaveLength(0);
    expect(pending.get("a")).toHaveLength(6);
    expect(vi.mocked(summarizeMemory).mock.calls[0][0].turns[0].userText).toBe("合成0");
    expect(vi.mocked(summarizeMemory).mock.calls[3][0].turns[0].userText).toBe("合成32");
  });
  it("cools down failed work, retains it durably and retries when the cooldown expires", async () => {
    const { pending, errors } = setup({ a: 1 });
    vi.mocked(summarizeMemory).mockRejectedValueOnce(new Error("synthetic provider unavailable"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(errors).toHaveBeenCalledOnce();
    expect(pending.get("a")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4000);
    expect(summarizeMemory).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1000);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    expect(pending.get("a")).toHaveLength(0);
  });
  it("does not consolidate deleted or disabled sessions and drops late results", async () => {
    const { pending } = setup({ a: 1, b: 1 });
    await scheduler.cancelSession("a");
    await vi.advanceTimersByTimeAsync(1000);
    expect(pending.get("a")).toHaveLength(1);
    expect(pending.get("b")).toHaveLength(0);
    scheduler.setEnabled(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(summarizeMemory).toHaveBeenCalledOnce();
  });
  it("parks recurring failures after two attempts until new evidence or an explicit retry", async () => {
    const { pending } = setup({ a: 1 });
    vi.mocked(summarizeMemory).mockRejectedValue(new Error("persistent synthetic outage"));
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    expect(pending.get("a")).toHaveLength(1);
    vi.mocked(summarizeMemory).mockResolvedValue({ sessionSummary: "恢复后有效", workspaceSummary: "" });
    await scheduler.scheduleSummaryTurn({ conversationId: "a", assistantEntryId: "fresh", userText: "新约定", assistantText: "好" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(summarizeMemory).toHaveBeenCalledTimes(3);
    expect(pending.get("a")).toHaveLength(0);
  });
  it("fresh evidence does not bypass the cooldown after the second failure", async () => {
    setup({ a: 1 });
    vi.mocked(summarizeMemory).mockRejectedValue(new Error("persistent synthetic outage"));
    await vi.advanceTimersByTimeAsync(6000);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    await scheduler.scheduleSummaryTurn({ conversationId: "a", assistantEntryId: "fresh", userText: "新约定", assistantText: "好" });
    await vi.advanceTimersByTimeAsync(4000);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    vi.mocked(summarizeMemory).mockResolvedValue({ sessionSummary: "恢复后有效", workspaceSummary: "" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(summarizeMemory).toHaveBeenCalledTimes(3);
  });
  it("does not let an old generation's late failure park a re-enabled scheduler", async () => {
    const { pending } = setup({ a: 1 });
    const old = Promise.withResolvers<{ sessionSummary: string; workspaceSummary: string }>();
    vi.mocked(summarizeMemory).mockReturnValueOnce(old.promise);
    const first = scheduler.resumePending();
    await vi.advanceTimersByTimeAsync(0);
    expect(summarizeMemory).toHaveBeenCalledOnce();
    scheduler.setEnabled(false);
    scheduler.setEnabled(true);
    const fresh = scheduler.resumePending();
    old.reject(new Error("late rejected old generation"));
    await Promise.all([first, fresh]);
    expect(summarizeMemory).toHaveBeenCalledTimes(2);
    expect(pending.get("a")).toHaveLength(0);
  });
});
