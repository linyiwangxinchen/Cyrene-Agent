import { describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import {
  validateEndpoint,
  parsePrefs,
  localRecords,
  isWindowsHost,
  checkEndpoint,
  usesResponses,
  FreefallRuntimeHost,
} from "./freefall-runtime";
import { freefallDefaults } from "../../shared/freefall";
const capability = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: capability,
}));

describe("Windows 托管参数", () => {
  it("旧设置和非布尔值不会自动授权切换画图到前台", () => {
    expect(parsePrefs({ engine: "freefall", allowPaintFocus: true }).allowPaintFocus).toBe(false);
    expect(parsePrefs({ engine: "opensky", allowPaintFocus: "true" }).allowPaintFocus).toBe(false);
    expect(parsePrefs({ engine: "opensky", allowPaintFocus: true }).allowPaintFocus).toBe(true);
    expect(parsePrefs({ engine: "opensky", generateReference: true }).generateReference).toBe(true);
    expect(parsePrefs({ engine: "freefall", generateReference: true }).generateReference).toBe(false);
  });
  it.each(["freefall", "opensky"])("沿用 %s 已保存的业务设置和审批选择", (engine) => {
    const saved = {
      ...freefallDefaults,
      source: "profile",
      profileId: "personal",
      modelId: "vision",
      activation: "voice",
      shortcut: "Ctrl+Alt+P",
      tools: true,
      send: false,
    };
    expect(parsePrefs({ ...saved, engine })).toEqual(saved);
  });
  it("只保留有效的档案和模型标识，格式错误的指定来源不会改用主聊天", () => {
    const p = parsePrefs({ source: "profile", profileId: "work", modelId: "vision/v2", apiKey: "hidden" });
    expect(p).toEqual({ ...freefallDefaults, source: "profile", profileId: "work", modelId: "vision/v2" });
    for (const invalid of [{ profileId: 7 }, { modelId: [] }, { modelId: "bad\nmodel" }, { profileId: "" }]) {
      expect(parsePrefs({ ...p, ...invalid })).toEqual({ ...freefallDefaults, source: "profile" });
    }
    expect(parsePrefs({ source: "other" })).toEqual(freefallDefaults);
  });

  it("切换引擎保留档案、快捷键，旧的本地来源不会自动改成联网调用", () => {
    expect(
      parsePrefs({ source: "local", profileId: "old", tools: true, send: false, activation: "voice" }),
    ).toEqual({ ...freefallDefaults, source: "profile" });
    expect(
      parsePrefs({
        engine: "freefall",
        activation: "voice",
        tools: true,
        pay: false,
        shortcut: "Ctrl+Shift+J",
      }),
    ).toMatchObject({ activation: "voice", tools: true, pay: false, shortcut: "Ctrl+Shift+J" });
    expect(parsePrefs({ shortcut: "Ctrl+Alt+Delete" }).shortcut).toBe("Ctrl+Shift+K");
  });
  it("仅 Windows x64 桌面主进程启用", () => {
    expect(isWindowsHost("linux", "x64", "30")).toBe(false);
    expect(isWindowsHost("win32", "x64")).toBe(false);
    expect(isWindowsHost("win32", "arm64", "30")).toBe(false);
    expect(isWindowsHost("win32", "x64", "30")).toBe(true);
  });
  it("允许两种视觉接口，拒绝无效的鉴权地址和纯文本模型", () => {
    const model = { baseUrl: "https://model.example/v1", model: "org/vision", apiKey: "test" };
    expect(usesResponses(model)).toBe(false);
    expect(usesResponses({ ...model, explicitTransport: "responses" })).toBe(true);
    expect(usesResponses({ ...model, baseUrl: model.baseUrl + "/responses/" })).toBe(true);
    expect(() => validateEndpoint({ ...model, multimodal: false })).toThrow("图片输入");
    expect(() => validateEndpoint({ ...model, explicitTransport: "anthropic" })).toThrow("Anthropic");
    expect(() => validateEndpoint()).toThrow();
    for (const u of [
      "http://a.co",
      "https://user@a.co",
      "https://a.co?key=2",
      "https://a.co/v1/messages",
      "file:///test",
    ])
      expect(() => checkEndpoint(u)).toThrow();
    expect(checkEndpoint("http://127.0.0.1:9111/v1/chat/completions")).toBe("http://127.0.0.1:9111/v1");
  });
  it("校验随包组件，按期收存操作类型，清理不波及其他文件", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "cyrene-ff-"));
    try {
      const exe = path.join(root, "fixture.exe"),
        host = new FreefallRuntimeHost(root, exe);
      await expect(host.prepare()).rejects.toThrow("校验");
      await writeFile(exe, "demo");
      await writeFile(path.join(root, "SHA256"), createHash("sha256").update("demo").digest("hex"));
      capability.mockImplementationOnce((_exe, _args, _opts, cb) => cb(null, { stdout: "legacy" }));
      expect(await host.detect()).toEqual({ installed: true, compatible: false });
      capability.mockImplementationOnce((_exe, _args, _opts, cb) =>
        cb(null, { stdout: "cyrene-dual-input-v3\n" }),
      );
      expect(await host.prepare()).toBe(exe);
      expect(capability).toHaveBeenLastCalledWith(
        exe,
        ["--capabilities"],
        expect.objectContaining({ windowsHide: true }),
        expect.any(Function),
      );
      await writeFile(exe, "different");
      await expect(host.prepare()).rejects.toThrow("校验");
      expect(capability).toHaveBeenCalledTimes(2);
      await host.record("demo.exe", "已完成", ["单击"]);
      const other = path.join(host.runs, "important.json");
      await writeFile(other, "safe");
      expect(await localRecords(host.runs)).toMatchObject([{ title: "demo.exe", steps: ["单击"] }]);
      expect(await localRecords(host.runs, false, Date.now() + 15 * 86400000)).toEqual([]);
      await host.record("second.exe", "已停止", []);
      expect(await localRecords(host.runs, true)).toEqual([]);
      expect(await readFile(other, "utf8")).toBe("safe");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

it("新旧配置均需明确选择前台，保持默认高危确认", () => {
  expect(parsePrefs({ engine: "freefall", execution: "foreground" }).execution).toBe("background");
  expect(parsePrefs({ engine: "opensky", execution: true }).execution).toBe("background");
  expect(parsePrefs({ engine: "opensky", execution: "foreground" })).toMatchObject({
    execution: "foreground",
    send: true,
    delete: true,
    pay: true,
  });
});
