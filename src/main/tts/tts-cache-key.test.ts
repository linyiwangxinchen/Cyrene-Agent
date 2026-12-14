import { describe, expect, it } from "vitest";
import { gsviRequest } from "../../shared/tts-types";
import { assertTtsCacheKey, buildGsviCacheKey } from "./tts-cache";
import { versionTtsCacheKey } from "./tts-cache-key";

describe("versionTtsCacheKey", () => {
  it.each(["minimax", "gptsovits", "gsvi", "custom-cloud", "mimo", "mossland"])(
    "preserves the %s provider prefix",
    (provider) => {
      expect(versionTtsCacheKey(`${provider}-original`, "raw-v1")).toMatch(
        new RegExp(`^${provider}-[a-f0-9]{64}$`),
      );
    },
  );

  it("keys GSVI audio by its effective voice, text and playback options, independent of timeouts", () => {
    const request = gsviRequest({}, "你好");
    const key = buildGsviCacheKey(request);
    expect(assertTtsCacheKey(versionTtsCacheKey(key, "v1"))).toMatch(/^gsvi-/);
    expect(buildGsviCacheKey({ ...request, baseUrl: request.baseUrl + "/", speed: 1, timeoutMs: 40_000 })).toBe(key);
    for (const change of [
      { baseUrl: "http://localhost:9000" }, { version: "v3" }, { modelName: "其他角色" },
      { promptLang: "日语" }, { emotion: "平静" }, { textLang: "英语" },
      { splitMethod: "不切" }, { speed: 1.2 }, { volume: 0 }, { text: "晚安" },
    ]) {
      expect(buildGsviCacheKey({ ...request, ...change })).not.toBe(key);
    }
  });

  it("changes when the converter version changes", () => {
    const source = "minimax-original";
    expect(versionTtsCacheKey(source, "raw-v1")).not.toBe(versionTtsCacheKey(source, "markdown-v1"));
  });
});
