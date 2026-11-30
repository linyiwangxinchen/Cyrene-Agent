import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_TOKEN_ESTIMATE, estimateMessageTokens } from "../../context-manager";
import type { ChatMessage } from "../../vendors/types";
import type { ToolContext } from "../../tools/registry/tool-context";
import { FileToolOutputStore } from "./file-tool-output-store";
import { executeReadToolResult } from "./read-tool-result";
import { DEFAULT_TRUNCATION, truncateOutput } from "../tool-dispatcher";
import { TOOL_RESULT_PRUNE_MARKER } from "./model-observation";
import { fitToolResultPreviews, hasToolOutputRef, resolveReadableToolOutputRefs } from "./fit-tool-result-previews";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-output-preview-"));
  roots.push(root);
  const store = new FileToolOutputStore(root);
  const context: ToolContext = { userQuery: "", conversationId: "work", runId: "run" };
  async function save(id: string, tool: string, text: string, outcome: "success" | "failure" = "success") {
    const ref = await store.put({ conversationId: "work", runId: "run", toolCallId: id, toolName: tool,
      output: text, truncatedForModel: false, outcome });
    const message: ChatMessage = { role: "tool", name: tool, toolCallId: id, content: JSON.stringify({
      outcome, tool, truncated: false, fullOutputRef: ref.resultRef,
      ...(outcome === "success" ? { output: text } : { message: text, category: "permission_denied" }),
    }) };
    return { message, ref };
  }
  return { store, context, save, root };
}

describe("可恢复的工具预览", () => {
  it("并行结果共享有限预算，保留真实调用顺序，省略的原文可从同会话读回", async () => {
    const { store, context, save } = await makeFixture();
    const a = await save("call-a", "read_file", "A".repeat(6_000) + "PIN-927" + "Z".repeat(6_000));
    const b = await save("call-b", "run_shell", "禁止执行。" + "错误😀".repeat(2_500) + "结束", "failure");
    const call: ChatMessage = { role: "assistant", toolCalls: [a, b].map(({ message }) => ({
      id: message.toolCallId!, name: message.name!, arguments: "{}",
    })) };
    const messages = [call, a.message, b.message];
    const before = structuredClone(messages);
    // Fresh store, different run: no in-memory output receipts are available.
    const refs = await resolveReadableToolOutputRefs(messages, [], store, { ...context, runId: "reopened" });
    expect(refs).toEqual([a.ref, b.ref]);
    const result = fitToolResultPreviews(messages, { maxMessageTokens: 1_100, readableRefs: refs });
    expect(estimateMessageTokens(result)).toBeLessThanOrEqual(1_100);
    expect(result[0]).toBe(call);
    expect(result.map(m => m.toolCallId)).toEqual(messages.map(m => m.toolCallId));
    expect(JSON.parse(result[1]!.content as string)).toMatchObject({
      fullOutputRef: a.ref.resultRef, truncated: true, output: expect.stringMatching(/^A+[\s\S]*Z+$/),
    });
    expect(JSON.parse(result[2]!.content as string)).toMatchObject({
      outcome: "failure", category: "permission_denied", message: expect.stringMatching(/^禁止执行。[\s\S]*结束$/),
    });
    expect(result[1]!.content).not.toContain("PIN-927");
    const recovered = await executeReadToolResult({ name: "read_tool_result", id: "r", arguments: JSON.stringify({
      result_ref: a.ref.resultRef, offset: 6000, length: 7,
    }) }, store, context);
    expect(JSON.parse(recovered.output!)).toMatchObject({ content: "PIN-927" });
    expect(messages).toEqual(before);
    expect(fitToolResultPreviews(messages, { maxMessageTokens: 99_000, readableRefs: refs })).toBe(messages);
  });

  it.each([
    ["SHA256", Array.from({ length: 240 }, (_, i) => createHash("sha256").update(String(i)).digest("hex")).join("\n")],
    ["罕见码点和转义", "𠮷🪼\\\"".repeat(1_900)],
  ])("%s 输出在 8192 窗口使用保守预算，旧结果及预览均按实际可见字节判断", async (_name, body) => {
    const { save } = await makeFixture();
    const { ref, message } = await save("hash", "read_file", body);
    const old = { ...message, content: JSON.stringify({ ...JSON.parse(message.content as string), message: body, preview: body }) };
    const maxMessageTokens = 8192 - 1600;
    const fullBytes = Buffer.byteLength(message.content as string);
    expect(fullBytes).toBeGreaterThan(8192);
    const full = estimateMessageTokens([message]);
    expect(full).toBeGreaterThanOrEqual(fullBytes);
    expect(estimateMessageTokens([old])).toBe(full);
    const [fitted] = fitToolResultPreviews([old], { maxMessageTokens, readableRefs: [ref] });
    expect(JSON.parse(fitted!.content as string)).toMatchObject({ truncated: true, fullOutputRef: ref.resultRef });
    const wireBytes = Buffer.byteLength(fitted!.content as string);
    expect(estimateMessageTokens([fitted!])).toBeGreaterThanOrEqual(wireBytes);
    expect(estimateMessageTokens([fitted!])).toBeLessThanOrEqual(maxMessageTokens);
    const image = { fileName: "shot-7615be13-66da-4737-a503-425fa7816448.png", mediaType: "image/png" as const, width: 800, height: 600 };
    expect(estimateMessageTokens([{ ...message, toolImages: [image] }])).toBe(full + DEFAULT_IMAGE_TOKEN_ESTIMATE);
  });

  it("图片、不可回读的敏感结果、不同错误说明与 Hook 都保留；不可达目标交回硬限检查", async () => {
    const { save } = await makeFixture();
    const { message, ref } = await save("call-img", "image_tool", "数据".repeat(4_000));
    const images: NonNullable<ChatMessage["toolImages"]> = [{ fileName: "shot-f05b82c2-988c-42df-81cc-802492fab0ab.png", mediaType: "image/png", width: 640, height: 360 }];
    const original = { ...message, toolImages: images, content: JSON.stringify({
      ...JSON.parse(message.content as string), message: "独立说明", target: "fixture", hookContext: "保留说明",
    }) };
    const secret: ChatMessage = { role: "tool", name: "read_mail", toolCallId: "private", content: "无引用的敏感响应".repeat(300) };
    const history = [original, secret];
    const fitted = fitToolResultPreviews(history, { maxMessageTokens: 0, readableRefs: [ref] });
    expect(fitted[1]).toBe(secret);
    expect(fitted[0]?.toolImages).toBe(images);
    expect(JSON.parse(fitted[0]!.content as string)).toMatchObject({
      message: "独立说明", hookContext: "保留说明", target: "fixture", fullOutputRef: ref.resultRef, truncated: true,
    });
    expect(estimateMessageTokens(fitted)).toBeGreaterThan(0);
    expect(estimateMessageTokens(fitted)).toBeLessThan(estimateMessageTokens(history));
    expect(fitToolResultPreviews(history, { maxMessageTokens: 0, readableRefs: [] })).toBe(history);
  });

  it("30k 旧工具结果按更小窗口再次缩短后仍能核验，且不会把旧的截断标记切进正文", async () => {
    const { context, store, save } = await makeFixture();
    const raw = "头😀".repeat(10_000) + "TAIL".repeat(6_000);
    const { message, ref } = await save("old", "read_file", raw);
    const { preview, truncated } = truncateOutput(raw, DEFAULT_TRUNCATION, "old");
    const body = JSON.parse(message.content as string);
    const original = { ...message, content: JSON.stringify({ ...body, output: preview, message: preview, preview, truncated }) };
    const found = await resolveReadableToolOutputRefs([original], [], store, context);
    expect(found).toEqual([ref]);
    const first = fitToolResultPreviews([original], { maxMessageTokens: 1_500, readableRefs: found });
    const verified = await resolveReadableToolOutputRefs(first, [], store, context);
    expect(verified).toEqual(found);
    const second = fitToolResultPreviews(first, { maxMessageTokens: 400, readableRefs: verified });
    expect(estimateMessageTokens(second)).toBeLessThanOrEqual(400);
    expect(JSON.parse(second[0]!.content as string).output.split(TOOL_RESULT_PRUNE_MARKER)).toHaveLength(2);
    expect(await resolveReadableToolOutputRefs(second, [], store, context)).toEqual(found);
    const invalid = { ...original, content: JSON.stringify({ ...body, truncated, output: "other" + preview }) };
    expect(await resolveReadableToolOutputRefs([invalid], [], store, context)).toEqual([]);
  });

  it("错误调用标识、同一调用的不同正文、跨会话、禁用渠道及损坏引用都不会替代正文", async () => {
    const { store, context, save, root } = await makeFixture();
    const { message, ref } = await save("id", "browser_read", "stored".repeat(1000));
    expect(hasToolOutputRef(message)).toBe(true);
    expect(hasToolOutputRef({ ...message, content: "tool-result://v1/invalid" })).toBe(false);
    expect(await resolveReadableToolOutputRefs([{ ...message, toolCallId: "other" }], [ref], store, context)).toEqual([]);
    const stale = { ...message, content: JSON.stringify({ ...JSON.parse(message.content as string), output: "stale" }) };
    expect(await resolveReadableToolOutputRefs([stale], [ref], store, context)).toEqual([]);
    expect(await resolveReadableToolOutputRefs([message], [ref], store, { ...context, conversationId: "wrong" })).toEqual([]);
    const channelContext: NonNullable<ToolContext["channelContext"]> = { channel: "feishu", targetId: "channel-id", sessionId: "session" };
    expect(await resolveReadableToolOutputRefs([message], [ref], store, { ...context, channelContext })).toEqual([]);
    const repeated = [message, stale];
    expect(fitToolResultPreviews(repeated, { maxMessageTokens: 0, readableRefs: [ref] })).toBe(repeated);
    const outputDir = path.join(root, "cyrene-runs", "tool-results");
    const [conversation] = await fs.readdir(outputDir);
    const file = path.join(outputDir, conversation!, "records", ref.recordId, "output.txt");
    await fs.writeFile(file, "corrupted");
    expect(await resolveReadableToolOutputRefs([message], [ref], store, context)).toEqual([]);
    await fs.unlink(file);
    expect(await resolveReadableToolOutputRefs([message], [ref], store, context)).toEqual([]);
  });
});
