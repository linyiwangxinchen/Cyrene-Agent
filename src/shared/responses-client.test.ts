import { describe, expect, it } from "vitest";
import { normalizeResponsesClient, usesCodexResponsesClient } from "./responses-client";

describe("Responses 档案兼容设置", () => {
  it.each([undefined, null, false, "codex", [], {}, { mode: "unknown" }])("无效配置 %j 不改变旧档案", value => {
    expect(normalizeResponsesClient(value)).toBeUndefined();
  });

  it.each(["auto", "standard", "codex"] as const)("保留明确的 %s 模式并清理未支持的字段", mode => {
    const input = { mode, version: " 0.178.0-beta.1 ", headers: { Authorization: "never-copy" } };
    expect(normalizeResponsesClient(input)).toEqual({ mode, version: "0.178.0-beta.1" });
    expect(input.version).toBe(" 0.178.0-beta.1 ");
  });

  it.each(["", "latest", "v0.177.1", "0.177", "0.177.1\r\nAuthorization: injected", "0.177.1(beta)", "版本0.177.1", "0.177.1-" + "x".repeat(64)])(
    "不将无效版本 %j 写入头字段", version => {
      expect(normalizeResponsesClient({ mode: "codex", version })).toEqual({ mode: "codex" });
    },
  );

  it("自动模式只识别指定中转主机，显式标准模式始终退出兼容", () => {
    for (const config of [undefined, { mode: "auto" as const }]) {
      expect(usesCodexResponsesClient("https://GOUPITI.chendahuang.top/v1/responses", config)).toBe(true);
      expect(usesCodexResponsesClient("https://goupiti.chendahuang.top:443/v1", config)).toBe(true);
      for (const endpoint of [
        "https://api.openai.com/v1", "https://relay.example/v1", "not a url",
        "https://goupiti.chendahuang.top.evil.example/v1",
        "https://goupiti.chendahuang.top@evil.example/v1",
        "https://evil.example/v1?upstream=goupiti.chendahuang.top",
      ]) expect(usesCodexResponsesClient(endpoint, config)).toBe(false);
    }
    expect(usesCodexResponsesClient("https://goupiti.chendahuang.top/v1", { mode: "standard" })).toBe(false);
  });

  it("用户可以为另一档案单独开启兼容，不影响其他地址的自动行为", () => {
    const endpoint = "https://private-relay.example/v1";
    expect(usesCodexResponsesClient(endpoint, { mode: "codex" })).toBe(true);
    expect(usesCodexResponsesClient(endpoint, { mode: "auto" })).toBe(false);
  });
});
