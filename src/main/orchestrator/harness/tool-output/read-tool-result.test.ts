import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchToolCall } from "../tool-dispatcher";
import { executeReadToolResult } from "./read-tool-result";
import { FileToolOutputStore } from "./file-tool-output-store";

const roots: string[] = [];

async function setup(output = "AAA😀BBB昔涟CCC", toolName = "search_code") {
  const root = await mkdtemp(path.join(tmpdir(), "cyrene-read-output-"));
  roots.push(root);
  const store = new FileToolOutputStore(root);
  const ref = await store.put({
    conversationId: "conversation-a", runId: "run-a", toolCallId: "call-a",
    toolName, outcome: "success", output, truncatedForModel: false,
  });
  return { store, ref };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("read_tool_result", () => {
  it("实际调度的小窗口分页按模型可见字节计量，连续读完罕见字符与转义日志，无递归持久化", async () => {
    const source = "日志𠮷🌲\n\\\"".repeat(250);
    const points = Array.from(source);
    const { store, ref } = await setup(source);
    const put = vi.spyOn(store, "put");
    let offset = 0;
    let collected = "";
    for (let i = 0; ; i++) {
      expect(i).toBeLessThan(100);
      const observation = await dispatchToolCall({ id: `read-${i}`, name: "read_tool_result",
        arguments: JSON.stringify({ result_ref: ref.resultRef, offset, length: 8192 }) }, {
        tools: [], state: { todoItems: [], uncertainEffects: [] },
        toolContext: { userQuery: "", conversationId: "conversation-a", runId: "pages" },
        toolOutputStore: store, getReadToolResultMaxBytes: () => 460,
      });
      expect(observation.outcome).toBe("success");
      expect(Buffer.byteLength(JSON.stringify(observation))).toBeLessThanOrEqual(460);
      const page = JSON.parse(observation.output!);
      expect(page).toMatchObject({ toolName: "search_code", totalCodePoints: points.length, offset });
      collected += page.content;
      const count = Array.from(page.content).length;
      expect(count).toBeGreaterThan(0);
      if (page.nextOffset === null) {
        expect(i).toBeGreaterThan(0);
        break;
      }
      expect(page.nextOffset).toBe(offset + count);
      offset = page.nextOffset;
    }
    expect(collected).toBe(source);
    expect(put).not.toHaveBeenCalled();
  });

  it.each([4096, 8192])("普通大窗口保留原有的 %d 码点读取能力", async length => {
    const { store, ref } = await setup("𠮷".repeat(9_000));
    const result = await executeReadToolResult({ name: "read_tool_result", id: "read",
      arguments: JSON.stringify({ result_ref: ref.resultRef, ...(length === 8192 ? { length } : {}) }) },
    store, { userQuery: "", conversationId: "conversation-a" }, 64_000);
    expect(JSON.parse(result.output!)).toMatchObject({
      resultRef: ref.resultRef, offset: 0, nextOffset: length, totalCodePoints: 9000, content: "𠮷".repeat(length),
    });
  });

  it("预算较小时只保留真实匹配及坐标，长查询仍可按命中位置分页", async () => {
    for (const query of ["核对", "匹配𠮷".repeat(200)]) {
      const source = ["甲".repeat(200), query, "乙".repeat(200), query, "丙".repeat(200)].join("");
      const { store, ref } = await setup(source);
      const result = await executeReadToolResult({ name: "read_tool_result", id: "q",
        arguments: JSON.stringify({ result_ref: ref.resultRef, query }) }, store, { conversationId: "conversation-a", userQuery: "" }, 500);
      expect(result.outcome).toBe("success");
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(500);
      const found = JSON.parse(result.output!);
      expect(found).toMatchObject({
        toolName: "search_code", matches: [{ offset: 200 }, { offset: 400 + Array.from(query).length }], matchCodePoints: Array.from(query).length,
      });
      if (query.length === 2) expect(found.matchedText).toBe(query);
      for (const match of found.matches) {
        expect(Array.from(source).slice(match.offset, match.offset + found.matchCodePoints).join("")).toBe(query);
      }
    }
  });
  it.each([{}, { query: "private" }])("isolates saved desktop browser results from a bound channel (%j)", async (args) => {
    const { store, ref } = await setup("private page", "browser_get_page_elements");
    const context = { userQuery: "", conversationId: "conversation-a", runId: "run-b" };
    const channelContext = { channel: "wechat" as const, targetId: "fixture-contact", sessionId: "fixture-session" };
    const call = { id: "read-1", name: "read_tool_result", arguments: JSON.stringify({ result_ref: ref.resultRef, ...args }) };
    const desktop = await executeReadToolResult(call, store, context);
    expect(desktop).toMatchObject({ outcome: "success", output: expect.stringContaining("private page") });
    const channel = await executeReadToolResult(call, store, { ...context, channelContext });
    expect(channel).toMatchObject({ outcome: "failure", category: "not_found" });

    const { store: otherStore, ref: otherRef } = await setup("private notes");
    const ordinaryCall = { ...call, arguments: JSON.stringify({ result_ref: otherRef.resultRef, ...args }) };
    const ordinary = await executeReadToolResult(ordinaryCall, otherStore, { ...context, channelContext });
    expect(ordinary).toMatchObject({ outcome: "success", output: expect.stringContaining("private notes") });
  });
  it("reads a bounded slice through an opaque result reference", async () => {
    const { store, ref } = await setup("0123456789");
    const result = await executeReadToolResult({ id: "read-1", name: "read_tool_result", arguments: JSON.stringify({
      result_ref: ref.resultRef, offset: 3, length: 4,
    }) }, store, { userQuery: "", conversationId: "conversation-a", runId: "run-a" });

    expect(result).toMatchObject({ outcome: "success", tool: "read_tool_result" });
    expect(JSON.parse(result.output ?? "{}")).toMatchObject({ content: "3456", offset: 3 });
  });

  it("resolves a current-run tool_call_id without exposing a path", async () => {
    const { store } = await setup("full result");
    const result = await executeReadToolResult({ id: "read-1", name: "read_tool_result", arguments: JSON.stringify({
      tool_call_id: "call-a", length: 20,
    }) }, store, { userQuery: "", conversationId: "conversation-a", runId: "run-a" });

    expect(JSON.parse(result.output ?? "{}")).toMatchObject({ content: "full result" });
    expect(result.message).not.toContain("cyrene-runs");
  });

  it("returns query offsets in the same code-point coordinate system as reading", async () => {
    const { store, ref } = await setup();
    const found = await executeReadToolResult({ id: "find-1", name: "read_tool_result", arguments: JSON.stringify({
      result_ref: ref.resultRef, query: "昔涟",
    }) }, store, { userQuery: "", conversationId: "conversation-a", runId: "run-a" });
    const offset = JSON.parse(found.output ?? "{}").matches[0].offset as number;
    const read = await executeReadToolResult({ id: "read-1", name: "read_tool_result", arguments: JSON.stringify({
      result_ref: ref.resultRef, offset, length: 2,
    }) }, store, { userQuery: "", conversationId: "conversation-a", runId: "run-a" });

    expect(JSON.parse(read.output ?? "{}").content).toBe("昔涟");
  });

  it("returns not_found for a ref from another conversation and rejects oversized reads", async () => {
    const { store, ref } = await setup();
    const isolated = await executeReadToolResult({ id: "read-1", name: "read_tool_result", arguments: JSON.stringify({
      result_ref: ref.resultRef,
    }) }, store, { userQuery: "", conversationId: "conversation-b", runId: "run-b" });
    const invalid = await executeReadToolResult({ id: "read-2", name: "read_tool_result", arguments: JSON.stringify({
      result_ref: ref.resultRef, length: 8_193,
    }) }, store, { userQuery: "", conversationId: "conversation-a", runId: "run-a" });

    expect(isolated).toMatchObject({ outcome: "failure", category: "not_found" });
    expect(invalid).toMatchObject({ outcome: "failure", category: "invalid_arguments" });
  });
});
