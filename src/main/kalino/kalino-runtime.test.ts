import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, access, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { buildArgs, parsePrefs, localRecords, isWindowsHost, checkEndpoint, usesResponses, readCompletedRun, runDirectory } from "./kalino-runtime";
import { kalinoDefaults } from "../../shared/kalino";

describe("Windows 托管参数", () => {
  it("只保留有效的档案和模型标识，格式错误的指定来源不会改用主聊天", () => {
    const p = parsePrefs({ source: "profile", profileId: "work", modelId: "vision/v2", apiKey: "hidden" });
    expect(p).toEqual({ ...kalinoDefaults, source: "profile", profileId: "work", modelId: "vision/v2" });
    for (const invalid of [{profileId: 7}, {modelId: []}, {modelId: "bad\nmodel"}, {profileId: ""}]) {
      expect(parsePrefs({ ...p, ...invalid })).toEqual({ ...kalinoDefaults, source: "profile" });
    }
    expect(parsePrefs({ source: "other" })).toEqual(kalinoDefaults);
  });
  it("指定档案读取视觉端点，排除不兼容协议、纯文字模型和危险地址", () => {
    const prefs = parsePrefs({ source: "profile", profileId: "work", modelId: "vision/v2" });
    const endpoint = { model: "vision/v2", baseUrl: "https://vision.example/v1", apiKey: "hidden" };
    const args = buildArgs(prefs, false, endpoint);
    expect(args.slice(-4)).toEqual(["--server", endpoint.baseUrl, "--model", "vision/v2"]);
    expect(args.join(" ")).not.toMatch(/hidden|skip-approvals/);
    expect(usesResponses(endpoint)).toBe(false);
    for (const model of [{ ...endpoint, explicitTransport: "responses" }, { ...endpoint, baseUrl: endpoint.baseUrl + "/responses/" }]) {
      expect(usesResponses(model)).toBe(true);
      expect(buildArgs(prefs, true, model)).toContain("vision/v2");
    }
    expect(() => buildArgs(prefs, true, { ...endpoint, explicitTransport: "anthropic" })).toThrow("Chat Completions");
    expect(() => checkEndpoint("http://example.org/v1/responses")).toThrow("HTTPS");
    expect(() => checkEndpoint("https://example.org/v1/messages/")).toThrow("Anthropic");
    expect(() => buildArgs(prefs, false, { ...endpoint, multimodal: false })).toThrow("图片输入");
    expect(() => buildArgs(prefs, false, { ...endpoint, baseUrl: "https://test.example/?key=hidden" })).toThrow();
    expect(() => buildArgs(prefs, false)).toThrow();
  });
  it("默认询问，文字任务不接麦，模型密钥和指令永不作为选项", () => {
    const args = buildArgs(kalinoDefaults, false, {
      baseUrl: "https://example.org/v1/chat/completions",
      model: "test",
      apiKey: "secret",
    });
    expect(args).toContain("--no-mic");
    expect(args[args.indexOf("--act-most") + 1]).toBe("1");
    expect(args).toContain("--no-stream-acts");
    expect(args).toContain("https://example.org/v1");
    expect(args.join(" ")).not.toMatch(/secret|skip-approvals/);
    expect(buildArgs({ ...kalinoDefaults, source: "local", delete: false, pay: false }, true)).toEqual(
      expect.arrayContaining(["--dangerously-skip-approvals", "delete,pay"]),
    );
    expect(buildArgs({ ...kalinoDefaults, source: "local" }, true).join(" ")).not.toMatch(/--server|--no-mic/);
    expect(() => checkEndpoint("file:///etc")).toThrow();
    expect(() => checkEndpoint("https://user:pass@abc.org")).toThrow();
  });
  it("陌生设置值不降权，Linux 和 Web 不可用", () => {
    expect(parsePrefs({ send: 0, pay: "false", tools: 1, shortcut: "A", language: "ko" })).toEqual(kalinoDefaults);
    expect(isWindowsHost("linux", "x64", "electron")).toBe(false);
    expect(isWindowsHost("win32", "x64", undefined)).toBe(false);
    expect(isWindowsHost("win32", "x64", "electron")).toBe(true);
  });
  it("按单次运行核对长回复和已完成步骤，拒绝错配的任务、正文和步数", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kalino-result-"));
    try {
      const dir = runDirectory(root);
      expect(dir).not.toBe(runDirectory(root));
      await mkdir(dir);
      const text = "一行\n".repeat(170);
      await writeFile(path.join(dir, "result.json"), JSON.stringify({
        text: "核对", status: "replied", says: [text], steps: [
          { kind: "read", status: "done", label: "看日历" }, { kind: "click", status: "failed", label: "失败" },
        ],
      }));
      expect(await readCompletedRun(dir, "核对", text.slice(0, 240), 1)).toEqual({ text, summary: "看日历" });
      expect(await readCompletedRun(dir, "其他", "一行", 1)).toBeUndefined();
      expect(await readCompletedRun(dir, "核对", "其他", 1)).toBeUndefined();
      expect(await readCompletedRun(dir, "核对", "一行", 2)).toBeUndefined();
      expect(await localRecords(root)).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("清理只作用于 14 天内可识别的运行目录，不读取密钥和原始调用", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "kalino-history-"));
    try {
      for (const id of ["20261223-090000", "20261123-090000", "other"]) {
        await mkdir(path.join(root, id));
        await writeFile(
          path.join(root, id, "result.json"),
          JSON.stringify({ text: "查看日历", steps: [{ label: "打开日历" }], calls: ["secret"] }),
        );
      }
      const now = new Date(2026, 11, 24).getTime();
      const data = await localRecords(root, false, now);
      expect(data.map((v) => v.steps)).toEqual([["打开日历"]]);
      expect(JSON.stringify(data)).not.toContain("secret");
      await localRecords(root, true, now);
      await access(path.join(root, "other"));
      await access(path.join(root, "20261123-090000"));
      expect(await localRecords(root, false, now)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
