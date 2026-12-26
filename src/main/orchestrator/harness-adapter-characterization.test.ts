import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { trace, runHarness, runStore, reviewTracker } = vi.hoisted(() => ({
  trace: [] as string[],
  runHarness: vi.fn(),
  runStore: {
    create: vi.fn(),
    checkpoint: vi.fn(),
    recordTool: vi.fn(),
    recordCompaction: vi.fn(),
    markTerminal: vi.fn(),
    updateWorkPhase: vi.fn(), updateWorkEvidence: vi.fn(), updateWorkContract: vi.fn(),
  },
  reviewTracker: {
    finalizeReview: vi.fn(),
  },
}));

vi.mock("./harness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./harness")>();
  return { ...actual, runCyreneHarness: runHarness };
});

vi.mock("./harness/run-store", () => ({
  getHarnessRunStore: vi.fn(() => runStore),
}));

vi.mock("./review/run-review-tracker", () => ({
  getRunReviewTracker: vi.fn(() => reviewTracker),
}));

vi.mock("./tools/registry/tool-registry", () => ({
  toolRegistry: {
    getEnabledTools: vi.fn(() => []),
    getById: vi.fn(),
  },
}));

vi.mock("../prompts/prompt-loader", () => ({
  loadPromptFile: vi.fn(() => "runtime policy"),
}));

vi.mock("electron", () => ({
  app: { getPath: vi.fn(() => userData) },
}));

import { runHarnessWithAdapter } from "./harness-adapter";
import { closeConversationDatabases } from "../storage/conversation-database-client";

let userData: string;

describe("harness-adapter characterization", () => {
  beforeEach(() => {
    userData = mkdtempSync(path.join(tmpdir(), "cyrene-characterization-"));
    trace.length = 0;
    runHarness.mockReset();
    runStore.create.mockReset();
    runStore.checkpoint.mockReset();
    runStore.recordTool.mockReset();
    runStore.recordCompaction.mockReset();
    runStore.markTerminal.mockReset();
    reviewTracker.finalizeReview.mockReset();

    runStore.create.mockImplementation(() => trace.push("runStore.create"));
    runStore.markTerminal.mockImplementation(() => {
      trace.push("runStore.markTerminal");
      return { createdAt: 1 };
    });
    reviewTracker.finalizeReview.mockImplementation(() => trace.push("review.finalizeReview"));
    runHarness.mockImplementation(async () => {
      trace.push("runHarness");
      return {
        finalAnswer: "完成",
        finalState: { todoItems: [], uncertainEffects: [] },
        terminated: true,
        rounds: 1,
      };
    });
  });

  afterEach(async () => {
    await closeConversationDatabases();
    rmSync(userData, { recursive: true, force: true });
  });

  it("preserves create, run, terminal, review, and return order", async () => {
    const result = await runHarnessWithAdapter({
      runId: "run-characterization",
      settings: {
        provider: "test",
        baseUrl: "",
        model: "test-model",
        apiKey: "",
        contextWindowTokens: 256_000,
      },
      messages: [{ role: "user", content: "执行" }],
      toolSystemContent: "",
      soulSystemBaseContent: "persona",
      executionMode: "work",
      conversationMode: "work",
    } as never, new AbortController().signal, () => undefined);

    trace.push("return");
    expect(result.reply).toBe("完成");
    expect(trace).toEqual([
      "runStore.create",
      "runHarness",
      "runStore.markTerminal",
      "review.finalizeReview",
      "return",
    ]);
  });

  it.each([true,false])("flushes ordered work writes and refuses a success after a storage failure (%s)",async fail=>{
    runStore.updateWorkPhase.mockImplementationOnce(async()=>{
      await new Promise(resolve=>setTimeout(resolve,5));
      trace.push("phase");
    });
    runStore.updateWorkEvidence.mockImplementationOnce(async()=>{
      trace.push("evidence");
      if(fail)throw Error("unavailable");
    });
    runStore.updateWorkContract.mockImplementationOnce(async()=>{trace.push("contract");});
    runHarness.mockImplementationOnce(async input=>{
      input.onWorkPhaseChange(input.workPhase);
      input.onWorkEvidence({runId:input.runId,evidenceId:"e1"});
      input.onWorkContractChange(input.workContract);
      return {finalAnswer:"答复",finalState:{todoItems:[],uncertainEffects:[]},terminated:true,rounds:1};
    });
    const result=await runHarnessWithAdapter({
      runId:"receipt-order",settings:{provider:"test",baseUrl:"",model:"test-model",apiKey:"",contextWindowTokens:256000},
      messages:[{role:"user",content:"处理"}],toolSystemContent:"",soulSystemBaseContent:"昔涟",
      executionMode:"work",conversationMode:"work",
    } as never,new AbortController().signal,()=>undefined);
    expect(trace.slice(1,5)).toEqual(["phase","evidence","contract","runStore.markTerminal"]);
    expect(runStore.markTerminal.mock.calls[0][1]).toBe(fail?"failed":"completed");
    if(fail)expect(result.terminal).toMatchObject({status:"runtime_error",reason:"work_receipt_persistence_failed"});
  });

  it.each([true, false])("passes private channel Chat classification through Work execution: %s", async privateChannelChat => {
    await runHarnessWithAdapter({
      runId: "mobile-tone-review", settings: { provider: "test", baseUrl: "", model: "test-model", apiKey: "", contextWindowTokens: 256_000 },
      messages: [{ role: "user", content: "哎？" }], toolSystemContent: "", soulSystemBaseContent: "昔涟",
      executionMode: "work", conversationMode: "work", chatToneReviewEnabled: true, privateChannelChat,
    } as never, new AbortController().signal, () => undefined);
    expect(runHarness.mock.calls[0][0].config).toMatchObject({ privateChannelChat, chatToneReviewEnabled: privateChannelChat });
    expect(runHarness.mock.calls[0][0].toolContext.privateChannelChat).toBe(privateChannelChat);
  });
});
