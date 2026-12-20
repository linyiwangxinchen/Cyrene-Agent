import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CyreneRunOptions } from "../cyrene-agent";
import { runHarnessWithAdapter } from "../harness-adapter";
import { closeConversationDatabases } from "../../storage/conversation-database-client";
import { toolRegistry } from "../tools/registry/tool-registry";
import { createWorkContract } from "./work-contract";
import { canConfirmWorkDelivery, getHarnessRunStore, hasConfirmedWorkDelivery, HarnessRunStore } from "./run-store";

const { stream, appPath } = vi.hoisted(() => ({ stream: vi.fn(), appPath: vi.fn() }));
vi.mock("electron", () => ({ app: { getPath: appPath } }));
vi.mock("../vendors", () => ({
  getAdapterForConfig: () => ({ id: "test", transport: "openai" }),
  streamChatWithSdk: stream, generateChatWithAiSdk: vi.fn(), resolveTransport: () => "openai",
}));
vi.mock("../../token-usage-store", () => ({ recordUsage: vi.fn(), recordRequest: vi.fn() }));
vi.mock("../../permission", () => ({ checkPermission: async () => ({ allowed: true }) }));
vi.mock("../../prompts/prompt-loader", () => ({ loadPromptFile: () => "test" }));

let root: string;
afterEach(async () => {
  await closeConversationDatabases();
  toolRegistry.unregister("run_verification");
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Work 真实适配器与 SQLite 验收", () => {
  it("实测通过后仍需用户确认，重启前后同一份证据可回查", async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-work-delivery-"));
    appPath.mockReturnValue(root);
    const checker = {
      id: "run_verification", name: "测试", description: "验证收据", enabled: true, effectKind: "verification" as const,
      inputSchema: { type: "object", properties: { verificationType: { type: "string" } } },
      execute: async () => JSON.stringify({ verificationType: "test", actualCwd: root, command: "pnpm test", exitCode: 0, passed: true, stdout: "1 passed" }),
    };
    toolRegistry.register(checker);
    const toolCalls = [{ id: "t1", name: checker.id, arguments: '{"verificationType":"test"}' }];
    stream.mockResolvedValueOnce({ text: "", toolCalls, finishReason: "tool_calls", raw: {} })
      .mockResolvedValueOnce({ text: "测试通过", toolCalls: [], finishReason: "stop", raw: {} });
    const input = { runId: "r", conversationId: "c", contractId: "contract" };
    const workContract = createWorkContract({
      ...input, mode: "work", goal: "测试后交付",
      successCriteria: [
        { id: "tests", kind: "tests_pass", description: "测试", status: "pending", required: true, evidenceIds: [] },
        { id: "accept", kind: "user_confirmed", description: "确认", status: "pending", required: true, evidenceIds: [] },
      ],
      verification: { required: [{ id: "test", type: "test", executable: "pnpm", args: ["test"],
        packageRoot: root, cwd: root, source: "package_script", trust: "workspace_script" }] },
    });
    const result = await runHarnessWithAdapter({
      ...input, workContract, conversationMode: "work", executionMode: "work", tools: [checker],
      settings: { provider: "test", baseUrl: "", model: "test", apiKey: "", contextWindowTokens: 256000 },
      messages: [{ role: "user", content: "测试后交付" }], toolSystemContent: "", soulSystemBaseContent: "persona",
    } as unknown as CyreneRunOptions, new AbortController().signal, () => undefined);
    expect(result.terminal?.status).toBe("success");
    const record = getHarnessRunStore(root).get("r")!;
    expect(record).toMatchObject({ status: "completed", workPhase: { phase: "reviewing" },
      workEvidence: [{ evidenceId: "r:t1", status: "passed", criterionIds: ["tests"] }] });
    expect(canConfirmWorkDelivery(record)).toBe(true);
    await closeConversationDatabases();
    const restored = new HarnessRunStore(root);
    await restored.ready;
    const accepted = await restored.confirmWorkDelivery({ ...input, expectedRevision: 2 });
    expect(hasConfirmedWorkDelivery(accepted)).toBe(true);
    expect(accepted.workEvidence?.map(item => item.criterionIds)).toEqual([["tests"], ["accept"]]);
    expect(hasConfirmedWorkDelivery({ ...accepted, workEvidence: [accepted.workEvidence!.at(-1)!] })).toBe(false);
  });
});
