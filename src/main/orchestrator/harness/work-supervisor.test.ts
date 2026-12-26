import { describe, expect, it } from "vitest";
import { WorkSupervisor, requestsMonitoring } from "./work-supervisor";
import { WorkReceipts, type WorkReceipt } from "./work-receipts";
import { parseWorkProgress } from "../../../shared/work-progress";
import { compactWorkNotes } from "./work-coordination";
import type { HarnessRun } from "./cyrene-harness";
import type { ChatMessage } from "../vendors/types";

const read: WorkReceipt = { name: "read_file", effect: "read_only", outcome: "success" };
function step(s: WorkSupervisor, arg: string = "q", content = "same", receipt: WorkReceipt = read) {
  s.observe(receipt, JSON.stringify({ arg }), content);
  return s.closeRound(0)!;
}

describe("工具轮进度", () => {
  it.each([1, 2, 3, 4])("有序周期 %i 的相同查询连续重复才逐级介入", (period) => {
    const s = new WorkSupervisor();
    const phases: string[] = [];
    for (let i = 0; i < 7 * period; i++) {
      const r = step(s, String(i % period));
      if (r.progress.intervention) phases.push(r.progress.intervention);
      if (r.progress.intervention === "change_approach") expect(r.note).toContain("相同结果");
    }
    expect(phases).toEqual(["change_approach", "review_blocker", "stopped"]);
    expect(s.shouldStop).toBe(true);
    s.resetLoop();
    expect(s.shouldStop).toBe(false);
    expect(step(s).progress.rounds).toBe(7 * period + 1);
  });
  it("按整批比较，键顺序不影响判断，真实变化、翻页和交互均可打破循环", () => {
    const s = new WorkSupervisor();
    for (let i = 0; i < 15; i++) {
      s.observe(read, '{"q":"a"}', "same");
      expect(step(s, "b", "fresh" + i).progress.intervention).toBeUndefined();
    }
    for (let i = 0; i < 3; i++) {
      s.observe(read, i === 1 ? '{"b":1,"a":2}' : '{"a":2,"b":1}', "same");
      expect(s.closeRound(0)?.progress.intervention).toBe(i === 2 ? "change_approach" : undefined);
    }
    expect(s.closeRound(0)).toBeUndefined();
    for (let i = 0; i < 30; i++) expect(step(s, "page" + i).progress.intervention).toBeUndefined();
  });
  it("一次读回、写入、等待、敏感结果与动态浏览不当作静态重复", () => {
    for (const receipt of [
      { ...read, name: "shell_job" },
      { ...read, name: "browser_snapshot" },
      { ...read, name: "write_file", effect: "idempotent_mutation" as const },
      { ...read, sensitive: true },
    ]) {
      const s = new WorkSupervisor();
      for (let i = 0; i < 12; i++) expect(step(s, "x", "same", receipt).progress.intervention).toBeUndefined();
    }
    const poll = new WorkSupervisor(undefined, requestsMonitoring("每隔两分钟检查一次"));
    for (let i = 0; i < 12; i++) expect(step(poll).progress.intervention).toBeUndefined();
    poll.resetLoop(false);
    for (let i = 0; i < 3; i++) step(poll);
    expect(poll.snapshot(0).corrections).toBe(1);
  });
  it("不同失败不强制停下，也不泄露路径、错误原文、命令或私密参数", () => {
    const s = new WorkSupervisor();
    for (let i = 0; i < 20; i++) {
      const r = step(s, "secret" + i, "secret failure", { ...read, outcome: "failure", category: "permission_denied" });
      if (i === 3) expect(r.note).toContain("不要换工具规避权限");
      expect(JSON.stringify(r)).not.toContain("secret");
    }
    expect(s.shouldStop).toBe(false);
    expect(JSON.stringify(s)).not.toContain("secret");
    expect(s.snapshot(1)).toMatchObject({ corrections: 2, failures: 20, uncertain: 1 });
  });
  it("压缩只保留最新事实，独立的纠错消息不能被移除", () => {
    const s = new WorkSupervisor();
    const pending = [1, 2, 3].map((n) => ({
      role: "user",
      visibility: "internal",
      content: n === 2 ? "纠错" : "[WORK_PROGRESS stale]",
      internal: { kind: n === 2 ? "recovery" : "state_delta", revision: n },
    })) as ChatMessage[];
    const run = {
      messages: [...pending, { role: "tool", content: "done" }],
      supervisor: s,
      input: { runId: "current" },
      state: { uncertainEffects: [{}] },
    } as HarnessRun;
    step(s);
    const retained = compactWorkNotes(run, pending);
    expect(retained).toHaveLength(2);
    expect(retained[0].content).toBe("纠错");
    expect(retained[1].content).toContain("操作结果未知");
    expect(retained[1].content).not.toContain("stale");
  });
});

function shell(command: string, extra: Record<string, unknown> = {}): WorkReceipt {
  return {
    name: "run_shell",
    outcome: "success",
    effect: "non_idempotent_side_effect",
    result: {
      toolId: "run_shell",
      args: { command },
      status: "succeeded",
      output: JSON.stringify({ command, exitCode: 0, ...extra }),
    },
  };
}
function file(name: string, target: string): WorkReceipt {
  return {
    name,
    outcome: "success",
    effect: name === "read_file" ? "read_only" : "idempotent_mutation",
    result: {
      toolId: name,
      args: { path: target },
      status: "succeeded",
      output: JSON.stringify({ path: target, success: true, content: "private contents" }),
    },
  };
}
describe("验证收据", () => {
  it("separates distinct commands and directories in the live progress indicator",()=>{
    const receipts=new WorkReceipts();
    receipts.observe(shell("pnpm test",{exitCode:1}));
    receipts.observe(shell("pnpm test -- unit"));
    expect(receipts.summary().checks).toEqual([{kind:"test",state:"failed"}]);
    receipts.observe(shell("pnpm test"));
    receipts.observe(shell("pnpm test",{cwd:"/a",exitCode:1}));
    receipts.observe(shell("pnpm test",{cwd:"/b"}));
    expect(receipts.summary().checks).toEqual([{kind:"test",state:"failed"}]);
    receipts.observe(shell("pnpm test",{cwd:"/a"}));
    expect(receipts.summary().checks).toEqual([{kind:"test",state:"passed"}]);
  });
  it("相同路径在最新修改后读过才计入，后续改动使原检查失效", () => {
    const log = new WorkReceipts(process.cwd());
    log.observe(file("read_file", "private.json"));
    log.observe(file("write_file", "private.json"));
    log.observe(file("read_file", "different.json"));
    expect(log.summary()).toMatchObject({ changed: 1, readBack: 0 });
    log.observe(file("read_file", "./private.json"));
    log.observe(shell("pnpm test", { exitCode: 1 }));
    expect(log.summary()).toMatchObject({ readBack: 1, checks: [{ kind: "test", state: "failed" }] });
    log.observe(shell("pnpm test"));
    expect(log.summary().checks).toEqual([{ kind: "test", state: "passed" }]);
    log.observe(file("write_file", "private.json"));
    expect(log.summary()).toMatchObject({ changed: 1, readBack: 0, checks: [{ kind: "test", state: "stale" }] });
    expect(JSON.stringify(log)).not.toContain("private");
  });
  it.each([
    "echo passed",
    "node app.js",
    "pnpm test && echo ok",
    "pnpm test --help",
    "pytest --collect-only",
    "vitest --version",
  ])("不把 %s 计为通过", (command) => {
    const log = new WorkReceipts();
    log.observe(shell(command));
    expect(log.summary().checks).toEqual([]);
  });
  it("处理验证器失败、后台启动、截断输出和缓存命中", () => {
    const log = new WorkReceipts();
    const result = shell("pytest");
    result.result!.deduplicated = true;
    log.observe(result);
    expect(log.observe(shell("pnpm test", { status: "running", jobId: "a" })).waiting).toBe(true);
    expect(log.summary().checks).toEqual([]);
    log.observe(shell("pnpm test", { captureTruncated: true }));
    expect(log.summary().checks[0].state).toBe("incomplete");
    log.observe({
      name: "run_verification",
      outcome: "success",
      effect: "read_only",
      result: {
        toolId: "run_verification",
        args: { verificationType: "typecheck" },
        status: "succeeded",
        output: JSON.stringify({ verificationType: "typecheck", passed: false, exitCode: 1 }),
      },
    });
    expect(log.summary().checks[1]).toEqual({ kind: "typecheck", state: "failed" });
    expect(log.summary().failures).toBe(1);
  });
  it("跨端事件只保留合法计数和枚举，丢弃额外字段", () => {
    const p = step(new WorkSupervisor()).progress;
    expect(parseWorkProgress({ ...p, raw: "secret" })).toEqual(p);
    for (const bad of [
      { readBack: 7 },
      { calls: -1 },
      { rounds: Infinity },
      { failures: 3 },
      { intervention: "secret" },
      { checks: [{ kind: "test", state: "ok" }] },
    ]) {
      expect(parseWorkProgress({ ...p, ...bad })).toBeUndefined();
    }
  });
});
