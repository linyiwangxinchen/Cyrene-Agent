import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classifyTaskMethodRequest, createTaskMethodRun } from "./task-method-learning";
import { RelationshipLogStore } from "../relationship/relationship-log-core";
import type { ToolCallResult } from "./types";

describe("工作区做事经验", () => {
  let root: string;
  let workspace: string;
  let file: string;
  let unrelated: string;
  const tools = new Set(["Read", "Grep", "Glob"]);

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-task-method-"));
    workspace = path.join(root, "project");
    file = path.join(workspace, "minutes.md");
    unrelated = path.join(workspace, "other.md");
    fs.mkdirSync(workspace);
    fs.writeFileSync(file, "会期改到周一");
    fs.writeFileSync(unrelated, "周末安排");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function grep(filenames: string[]) {
    return {
      toolId: "Grep", args: { pattern: "会期" }, status: "succeeded" as const,
      output: JSON.stringify({ numMatches: filenames.length, filenames, ...(filenames.length ? {} : { message: "未找到匹配内容。" }) }),
    };
  }
  function read(filename: string) {
    return { toolId: "Read", args: { file_path: filename }, status: "succeeded" as const, output: "    1 | 实际读到的内容" };
  }

  it("只有读取命中文件的独立成功轮次形成经验，重启后只为同工作区可用工具提供提示", () => {
    const ask = "查找哪份文档提到会期";
    const task = classifyTaskMethodRequest(ask)!;
    const db = path.join(root, "relationship.json");
    const store = new RelationshipLogStore(db);
    const revision = store.getTaskLearningRevision()!;
    for (const turn of ["first", "second"]) {
      const run = createTaskMethodRun(task, ask, workspace, tools, (key, kind) => store.getTaskLessons(key, kind))!;
      expect(run.prompt).toBe("");
      run.observe(grep(["minutes.md"]), 1);
      run.observe(read(unrelated), 2);
      expect(run.observations()).toEqual([]);
      run.observe(read(file), 1);
      expect(run.observations()).toEqual([]);
      run.observe(read(file), 3);
      expect(run.observations()).toEqual([{ method: "search-then-read", outcome: "worked" }]);
      store.recordTaskObservation({
        ...run.observations()[0]!, task, workspaceKey: run.workspaceKey, conversationId: "private", userTurnId: turn, revision,
      });
    }
    const restarted = new RelationshipLogStore(db);
    const lessons = (key: string, kind: typeof task) => restarted.getTaskLessons(key, kind);
    const next = createTaskMethodRun(task, ask, workspace, tools, lessons)!;
    expect(next.prompt).toContain("先用 Grep");
    expect(next.prompt).not.toContain("minutes.md");
    expect(createTaskMethodRun(task, ask, root, tools, lessons)?.prompt).toBe("");
    expect(createTaskMethodRun(task, ask, workspace, new Set(["Read"]), lessons)).toBeUndefined();
    next.observe(grep([]), 1);
    expect(next.observations()).toEqual([{ method: "search-then-read", outcome: "missed" }]);
    next.discard();
    expect(next.observations()).toEqual([]);
  });

  it("分清直接读、先找文件再读、以及只盘点目录", () => {
    const make = (text: string) => createTaskMethodRun(classifyTaskMethodRequest(text)!, text, workspace, tools, () => [])!;
    const direct = make("帮我读一下 minutes.md");
    direct.observe(read(unrelated), 1);
    expect(direct.observations()).toEqual([]);
    direct.observe({ ...read(file), output: "    1 |     缩进内容" }, 1);
    expect(direct.observations()).toEqual([{ method: "read-direct", outcome: "worked" }]);

    const glob = {
      toolId: "Glob", args: { pattern: "**/*" }, status: "succeeded" as const,
      output: JSON.stringify({ numFiles: 2, filenames: ["minutes.md", "other.md"] }),
    };
    const located = make("帮我读一下 minutes.md");
    located.observe({ ...read(path.join(workspace, "old", "minutes.md")), status: "failed", output: "", errorCode: "FILE_NOT_FOUND" }, 1);
    located.observe(glob, 2);
    located.observe(read(file), 3);
    expect(located.observations()).toEqual([
      { method: "list-then-read", outcome: "worked" }, { method: "read-direct", outcome: "missed" },
    ]);
    const list = make("列出工作区有哪些文件");
    list.observe(glob, 1);
    expect(list.observations()).toEqual([{ method: "list-directory", outcome: "worked" }]);
  });

  it("跳过外部文件和会改动内容的请求", () => {
    const outside = path.join(root, "minutes.md");
    fs.writeFileSync(outside, "工作区以外");
    const direct = createTaskMethodRun("read-document", "读一下 minutes.md", workspace, tools, () => [])!;
    direct.observe(read(outside), 1);
    expect(direct.observations()).toEqual([]);
    expect(classifyTaskMethodRequest("读取 minutes.md 并改写内容")).toBeUndefined();
  });

  it("用户指定目录时只从实际读对的文档学习，兼容相对与绝对路径", () => {
    const nested = path.join(workspace, "docs", "minutes.md");
    fs.mkdirSync(path.dirname(nested));
    fs.writeFileSync(nested, "另一份会议纪要");
    for (const reference of ["docs/minutes.md", "./docs/minutes.md", nested]) {
      const run = createTaskMethodRun("read-document", `帮我读一下 ${reference}`, workspace, tools, () => [])!;
      run.observe(read(file), 1);
      expect(run.observations()).toEqual([]);
      run.observe(read("docs/minutes.md"), 2);
      expect(run.observations()).toEqual([{ method: "read-direct", outcome: "worked" }]);
    }
    const spaced = path.join(workspace, "docs", "meeting notes.md");
    fs.writeFileSync(spaced, "带空格的文档");
    const quoted = createTaskMethodRun("read-document", '读一下 "docs/meeting notes.md"', workspace, tools, () => [])!;
    quoted.observe(read(spaced), 1);
    expect(quoted.observations()).toEqual([{ method: "read-direct", outcome: "worked" }]);
  });

  it("中文读取动词不吞进路径，未加引号的完整路径保留空格目录", () => {
    const docs = path.join(workspace, "docs");
    const spacedDocs = path.join(workspace, "my docs");
    fs.mkdirSync(docs);
    fs.mkdirSync(spacedDocs);
    const nested = path.join(docs, "minutes.md");
    const spaced = path.join(spacedDocs, "minutes.md");
    fs.writeFileSync(nested, "普通目录");
    fs.writeFileSync(spaced, "含空格目录");
    for (const [request, target] of [
      ["读一下docs/minutes.md", nested],
      ["读取docs/minutes.md", nested],
      [`读取 ${spaced}`, spaced],
      [`读一下${spaced}`, spaced],
      ["读取 my docs/minutes.md", spaced],
    ]) {
      const run = createTaskMethodRun("read-document", request!, workspace, tools, () => [])!;
      run.observe(read(file), 1);
      run.observe(read(target === nested ? spaced : nested), 2);
      expect(run.observations()).toEqual([]);
      run.observe(read(target!), 3);
      expect(run.observations()).toEqual([{ method: "read-direct", outcome: "worked" }]);
    }
  });

  it("多份目标或不明位置不会退回仅按同名文件学习", () => {
    for (const request of ["读取 docs/minutes.md 和 minutes.md", "读一下某个目录里的minutes.md"]) {
      const run = createTaskMethodRun("read-document", request, workspace, tools, () => [])!;
      run.observe(read(file), 1);
      expect(run.observations()).toEqual([]);
    }
  });

  it("不把截断或拒绝的检索清单作为已验证的查找经验，空拒绝列表仍可学习", () => {
    for (const flags of [{ truncated: true }, { rejectedPaths: ["private"] }, { success: false }]) {
      const run = createTaskMethodRun("find-content", "查找哪份文档提到会期", workspace, tools, () => [])!;
      run.observe({ ...grep(["minutes.md"]), output: JSON.stringify({ numMatches: 1, filenames: ["minutes.md"], ...flags }) }, 1);
      run.observe(read(file), 2);
      expect(run.observations()).toEqual([]);
    }
    const complete = createTaskMethodRun("find-content", "查找哪份文档提到会期", workspace, tools, () => [])!;
    complete.observe({ ...grep(["minutes.md"]), output: JSON.stringify({ numMatches: 1, filenames: ["minutes.md"], rejectedPaths: [] }) }, 1);
    complete.observe(read(file), 2);
    expect(complete.observations()).toEqual([{ method: "search-then-read", outcome: "worked" }]);
  });

  it("后续检索失败时不沿用旧命中，目录截断也不算完成盘点", () => {
    const run = createTaskMethodRun("find-content", "查找哪份文档提到会期", workspace, tools, () => [])!;
    run.observe(grep(["minutes.md"]), 1);
    run.observe({ ...grep([]), status: "failed", output: "搜索失败" }, 2);
    run.observe(read(file), 3);
    expect(run.observations()).toEqual([]);
    const survey = createTaskMethodRun("survey-directory", "列出工作区有哪些文件", workspace, tools, () => [])!;
    survey.observe({ toolId: "Glob", args: { pattern: "**/*" }, status: "succeeded",
      output: JSON.stringify({ numFiles: 1, filenames: ["minutes.md"], truncated: true }) }, 1);
    expect(survey.observations()).toEqual([]);
  });
});

describe("客观验收后的工作区经验", () => {
  let root: string;
  let source: string;
  let test: string;
  const tools = new Set(["Read", "Edit", "write_file", "run_shell"]);
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-verified-lesson-"));
    source = path.join(root, "sum.ts");
    test = path.join(root, "sum.test.ts");
    fs.writeFileSync(source, "export const sum = (a,b) => a-b;");
    fs.writeFileSync(test, "expect(sum(2,1)).toBe(3)");
    fs.writeFileSync(path.join(root, "package.json"), '{"devDependencies":{"vitest":"5.0.5"}}');
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = () => createTaskMethodRun("repair-verified", "修复求和错误", root, tools, () => [])!;
  function testRun(passed: number, failed: number, extra: Record<string, unknown> = {}, command = "node node_modules/vitest/vitest.mjs run sum.test.ts"): ToolCallResult {
    return { toolId: "run_shell", args: { command, cwd: root }, status: "succeeded",
      output: JSON.stringify({ command, cwd: root, exitCode: failed ? 1 : 0, timedOut: false, captureTruncated: false,
        stdout: `\n Tests ${passed} passed${failed ? ` | ${failed} failed` : ""} (${passed + failed})\n`, ...extra }) };
  }
  function edit(filename = source): ToolCallResult {
    fs.writeFileSync(filename, "export const sum = (a,b) => a+b;");
    return { toolId: "Edit", args: { file_path: filename }, status: "succeeded", output: JSON.stringify({ success: true }) };
  }

  it("requires an unchanged failing test, real mutation, and the same passing verification", () => {
    expect(classifyTaskMethodRequest("修复求和错误")).toBe("repair-verified");
    const work = run();
    work.observe(testRun(1, 1), 1);
    expect(work.observations()).toEqual([]);
    work.observe(edit(), 2);
    work.observe(testRun(2, 0), 3);
    expect(work.observations()).toMatchObject([{ method: "reproduce-edit-test", outcome: "worked",
      conditions: { validator: "vitest", targetExtension: ".ts" }, evidence: { passed: 2, failed: 0, verifiedFiles: 1 } }]);
    expect(JSON.stringify(work.observations())).not.toContain(root);
    work.observe(testRun(1, 1), 4);
    expect(work.observations()).toMatchObject([{ outcome: "missed", evidence: { failed: 1 } }]);
  });

  it.each([
    { stdout: "我已经修好了", exitCode: 0 },
    { captureTruncated: true },
    { timedOut: true },
    { stdout: " Tests 1 passed | 1 skipped (2)" },
    { stdout: " Tests 2 passed (2)", exitCode: 1 },
  ])("rejects a zero exit/self-evaluation or incomplete test evidence: %j", extra => {
    const work = run();
    work.observe(testRun(1, 1), 1);
    work.observe(edit(), 2);
    work.observe(testRun(2, 0, extra), 3);
    expect(work.observations()).toEqual([]);
  });

  it("does not learn from an initially passing test, changed acceptance tests, or a changed command", () => {
    const noFailure = run();
    noFailure.observe(testRun(2, 0), 1);
    noFailure.observe(edit(), 2);
    noFailure.observe(testRun(2, 0), 3);
    expect(noFailure.observations()).toEqual([]);
    const changedTests = run();
    changedTests.observe(testRun(1, 1), 1);
    changedTests.observe(edit(test), 2);
    changedTests.observe(testRun(2, 0), 3);
    expect(changedTests.observations()).toEqual([]);
    const command = run();
    command.observe(testRun(1, 1), 1);
    command.observe(edit(), 2);
    command.observe(testRun(2, 0, {}, "echo Tests 2 passed"), 3);
    expect(command.observations()).toEqual([]);
  });

  it("uses the actual runner's final summary and invalidates evidence if acceptance tests change after verification", () => {
    const work = run();
    work.observe(testRun(1, 1, { stdout: " Tests 2 passed (2)\n Tests 1 passed | 1 failed (2)" }), 1);
    work.observe(edit(), 2);
    work.observe(testRun(2, 0), 3);
    expect(work.observations()).toMatchObject([{ outcome: "worked" }]);
    fs.writeFileSync(test, "expect(true).toBe(true)");
    expect(work.observations()).toEqual([]);
  });

  it("does not reuse verified lessons after project configuration changes or when tools are unavailable", () => {
    const work = run();
    work.observe(testRun(1, 1), 1);
    work.observe(edit(), 2);
    work.observe(testRun(2, 0), 3);
    const lesson = { ...work.observations()[0]!, task: work.task, workspaceKey: work.workspaceKey, confirmations: 2, updatedAt: 1 };
    expect(createTaskMethodRun(work.task, "修复求和错误", root, tools, () => [lesson])!.prompt).toContain("同一测试核验");
    fs.writeFileSync(path.join(root, "package.json"), '{"devDependencies":{"vitest":"6.0.0"}}');
    expect(work.observations()).toEqual([]);
    expect(createTaskMethodRun(work.task, "修复求和错误", root, tools, () => [lesson])!.prompt).toBe("");
    expect(createTaskMethodRun(work.task, "修复求和错误", root, new Set(["Read"]), () => [lesson])).toBeUndefined();
  });

  it("verifies the actual requested JSON artifact after writing and reading it, including negative evidence", () => {
    const filename = path.join(root, "result.json");
    const ask = "生成 result.json";
    expect(classifyTaskMethodRequest(ask)).toBe("artifact-verified");
    const work = createTaskMethodRun("artifact-verified", ask, root, tools, () => [])!;
    const write = () => ({ toolId: "write_file", args: { path: filename }, status: "succeeded" as const, output: '{"success":true}' });
    const read = () => ({ toolId: "Read", args: { file_path: filename }, status: "succeeded" as const, output: '1 | {"ok":true}' });
    fs.writeFileSync(filename, "{invalid}");
    work.observe(write(), 1);
    expect(work.observations()).toEqual([]);
    work.observe(read(), 2);
    expect(work.observations()).toMatchObject([{ outcome: "missed", conditions: { validator: "json-parse" } }]);
    fs.writeFileSync(filename, '{"count":3}');
    work.observe(write(), 3);
    work.observe(read(), 4);
    expect(work.observations()).toMatchObject([{ method: "write-validate", outcome: "worked", evidence: { passed: 1, verifiedFiles: 1 } }]);
    fs.writeFileSync(filename, "oops");
    expect(work.observations()).toEqual([]);
  });

  it("rejects unchanged artifacts, ambiguous targets and same-name files outside the workspace", () => {
    const filename = path.join(root, "result.json");
    fs.writeFileSync(filename, '{}');
    const work = createTaskMethodRun("artifact-verified", "生成 result.json", root, tools, () => [])!;
    work.observe({ toolId: "write_file", args: { path: filename }, status: "succeeded", output: '{}' }, 1);
    work.observe({ toolId: "Read", args: { file_path: filename }, status: "succeeded", output: "1 | {}" }, 2);
    expect(work.observations()).toEqual([]);
    expect(createTaskMethodRun("artifact-verified", "生成 a.json 和 b.json", root, tools, () => [])).toBeUndefined();
    expect(createTaskMethodRun("artifact-verified", '生成 "a.json" 和 b.json', root, tools, () => [])).toBeUndefined();
    expect(createTaskMethodRun("artifact-verified", '生成 ../result.json', root, tools, () => [])).toBeUndefined();
  });
});
