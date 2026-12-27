import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, access, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { buildArgs, parsePrefs, localRecords, isWindowsHost, checkEndpoint } from "./kalino-runtime";
import { kalinoDefaults } from "../../shared/kalino";

describe("Windows 托管参数", () => {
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
