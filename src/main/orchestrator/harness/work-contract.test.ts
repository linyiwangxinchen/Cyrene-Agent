import { describe, expect, it } from "vitest";
import { createWorkContract, reviseWorkContract, validateWorkContract } from "./work-contract";

describe("work contract", () => {
  it("creates a contract with an explicit confirmation criterion when none is supplied", () => {
    const contract = createWorkContract({ contractId: "c1", conversationId: "conv", runId: "run", mode: "code", goal: " 修复测试 " });
    expect(contract.goal).toBe("修复测试");
    expect(contract.successCriteria[0]?.kind).toBe("user_confirmed");
    expect(validateWorkContract(contract)).toBe(true);
  });

  it("revises without mutating the previous revision", () => {
    const original = createWorkContract({ contractId: "c1", conversationId: "conv", runId: "run", mode: "work", goal: "完成任务", now: 1 });
    const next = reviseWorkContract(original, { goal: "完成更明确的任务" }, 2);
    expect(original.revision).toBe(1);
    expect(next.revision).toBe(2);
    expect(next.goal).toContain("更明确");
  });
});
