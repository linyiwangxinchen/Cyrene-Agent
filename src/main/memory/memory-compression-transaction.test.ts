import { describe, expect, it, vi } from "vitest";
import { commitMemoryCompression, type CompressionTransactionDeps } from "./memory-compression-transaction";

function createDeps(events: string[]): CompressionTransactionDeps {
  return {
    createSummary: vi.fn(async () => {
      events.push("create-summary");
      return { id: "l2_summary" };
    }),
    addSummaryVector: vi.fn(async (_text, _l2Id, metadata) => {
      events.push(`add-vector:${String(metadata.isSummary)}`);
      return "rag_summary";
    }),
    assertSourcesCurrent: vi.fn(async () => {}),
    markSummarySynced: vi.fn(async () => { events.push("mark-synced"); return true; }),
    archiveSources: vi.fn(async () => { events.push("archive-sources"); }),
    restoreSources: vi.fn(async () => { events.push("restore-sources"); }),
    deactivateSummary: vi.fn(async () => { events.push("deactivate-summary"); }),
    deleteSummary: vi.fn(async () => { events.push("delete-summary"); }),
    deleteVectors: vi.fn(async (ids) => { events.push(`delete-vectors:${ids.join(",")}`); }),
    warn: vi.fn(),
  };
}

const input = {
  content: "用户喜欢菌菇类食物",
  triggerText: "我喜欢香菇",
  sourceConversationId: "conv",
  sourceLocators: [{ conversationId: "conv", messageId: "user-a" }, { conversationId: "other-conv", messageId: "user-b" }],
  sources: [
    { id: "l2_a", ragId: "rag_a", status: "active" as const },
    { id: "l2_b", ragId: "rag_b", status: "active" as const },
  ],
};

describe("memory compression transaction", () => {
  it("does not create a draft when source authority changes before commit", async () => {
    const deps = createDeps([]);
    vi.mocked(deps.assertSourcesCurrent).mockRejectedValue(new Error("MEMORY_SOURCE_CHANGED"));
    await expect(commitMemoryCompression(input, deps)).rejects.toThrow("MEMORY_SOURCE_CHANGED");
    expect(deps.createSummary).not.toHaveBeenCalled();
  });

  it("does not archive parents when sync marking declines the deleted or changed draft", async () => {
    const deps = createDeps([]);
    vi.mocked(deps.markSummarySynced).mockResolvedValue(false);
    await expect(commitMemoryCompression(input, deps)).rejects.toThrow("MEMORY_SUMMARY_SYNC_REJECTED");
    expect(deps.archiveSources).not.toHaveBeenCalled();
    expect(deps.deleteVectors).toHaveBeenCalledWith(["rag_summary"]);
  });
  it("syncs the summary before archiving sources and cleaning old vectors", async () => {
    const events: string[] = [];
    const deps = createDeps(events);

    const result = await commitMemoryCompression(input, deps);

    expect(result).toEqual({ summaryId: "l2_summary", ragId: "rag_summary" });
    expect(events).toEqual([
      "create-summary",
      "add-vector:true",
      "mark-synced",
      "archive-sources",
      "delete-vectors:rag_a,rag_b",
    ]);
    expect(deps.addSummaryVector).toHaveBeenCalledWith(
      input.content,
      "l2_summary",
      expect.objectContaining({ isSummary: true, subEntryIds: ["l2_a", "l2_b"] }),
    );
  });

  it("keeps source memories active when summary vector creation fails", async () => {
    const events: string[] = [];
    const deps = createDeps(events);
    vi.mocked(deps.addSummaryVector).mockRejectedValue(new Error("embedding failed"));

    await expect(commitMemoryCompression(input, deps)).rejects.toThrow("embedding failed");

    expect(deps.archiveSources).not.toHaveBeenCalled();
    expect(events).toEqual(["create-summary", "deactivate-summary", "delete-summary"]);
  });

  it("rolls back the summary and restores sources when archiving fails", async () => {
    const events: string[] = [];
    const deps = createDeps(events);
    vi.mocked(deps.archiveSources).mockImplementation(async () => {
      events.push("archive-sources");
      throw new Error("archive failed");
    });

    await expect(commitMemoryCompression(input, deps)).rejects.toThrow("archive failed");

    expect(events).toEqual([
      "create-summary",
      "add-vector:true",
      "mark-synced",
      "archive-sources",
      "deactivate-summary",
      "restore-sources",
      "delete-vectors:rag_summary",
      "delete-summary",
    ]);
  });

  it("does not fail a completed compression when stale-vector cleanup fails", async () => {
    const events: string[] = [];
    const deps = createDeps(events);
    vi.mocked(deps.deleteVectors).mockRejectedValue(new Error("cleanup failed"));

    await expect(commitMemoryCompression(input, deps)).resolves.toEqual({
      summaryId: "l2_summary",
      ragId: "rag_summary",
    });
    expect(deps.warn).toHaveBeenCalledWith("Failed to clean archived memory vectors", expect.any(Error));
  });
});
