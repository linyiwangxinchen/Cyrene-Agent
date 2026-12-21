import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CODEX_DESKTOP_VERSION, DEFAULT_RESPONSES_CLIENT_VERSION } from "../../../shared/responses-client";
import { resolveResponsesClientHeaders } from "./responses-client-headers";
import { ResponsesVersionResolver, responsesVersion } from "./responses-version";

const npm = (version: string) => ({ name: "@openai/codex", version });
const app = (releaseVersion: string) => ({
  schemaVersion: 1, packageIdentity: "OpenAI.Codex", storeProductId: "9PLM9XGG6VKS",
  buildVersion: "27.101.1234.0", releaseVersion,
});
const config = { baseUrl: "https://relay.example/v1", responsesClient: { mode: "codex" as const } };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Codex 稳定版", () => {
  it("仅查询固定的公开包信息，不携带模型密钥和本地标识", async () => {
    const lookup = vi.fn(async () => Response.json(npm("2.9.10")));
    vi.stubGlobal("fetch", lookup);
    expect(await new ResponsesVersionResolver().get()).toMatchObject({ version: "2.9.10", source: "registry" });
    expect(lookup).toHaveBeenCalledWith("https://registry.npmjs.org/@openai%2fcodex/latest", {
      credentials: "omit", redirect: "error", headers: { accept: "application/json" }, signal: expect.any(AbortSignal),
    });
  });
  it("合并并发，限制手动刷新，过期后跟进新版本，离线或回退时保留已验证版本", async () => {
    let now = 0;
    const read = vi.fn().mockResolvedValueOnce(npm("1.9.0")).mockResolvedValueOnce(npm("1.10.0"))
      .mockResolvedValueOnce(npm("1.11.0")).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(npm("1.2.0"));
    const resolver = new ResponsesVersionResolver(read, () => now);
    await Promise.all([resolver.get(), resolver.get(), resolver.get(true)]);
    now += 1_000;
    expect((await resolver.get(true)).version).toBe("1.9.0");
    now += 11_000;
    expect((await resolver.get()).version).toBe("1.9.0");
    expect(read).toHaveBeenCalledTimes(1);
    expect((await resolver.get(true)).version).toBe("1.10.0");
    now += 300_000;
    const last = await resolver.get();
    expect(last.version).toBe("1.11.0");
    now += 300_000;
    expect(await resolver.get()).toEqual({ ...last, source: "cache" });
    expect(await resolver.get()).toEqual({ ...last, source: "cache" });
    now += 60_000;
    expect(await resolver.get()).toEqual({ ...last, source: "cache" });
    expect(read).toHaveBeenCalledTimes(5);
  });
  it.each([null, {}, npm("2.0.0-alpha.1"), npm("2.0.0\r\nfoo"), npm("0.1.1"), npm("100000000.0.0"),
    { name: "other", version: "2.1.0" }])("拒绝异常或非正式元数据 %j", async value => {
    const resolver = new ResponsesVersionResolver(async () => value);
    expect(await resolver.get()).toEqual({ source: "bundled", version: DEFAULT_RESPONSES_CLIENT_VERSION });
  });
  it.each([app("27.101.1-beta.9"), app("27.101.1010.0"), app("27.101.1\r\nX-Injection: true"), app("25.1.2"),
    { ...app("27.101.1"), schemaVersion: 2 }, { ...app("27.101.1"), packageIdentity: "Other" },
    { ...app("27.101.1"), storeProductId: "Other" }, npm("27.101.1")])("忽略无效桌面发布信息 %j", async value => {
    const resolver = new ResponsesVersionResolver(async () => value, Date.now, "desktop");
    expect(await resolver.get()).toEqual({ source: "bundled", version: DEFAULT_CODEX_DESKTOP_VERSION });
  });
  it("桌面发布与核心版本独立更新，单侧失败保留已验证值并独立重试", async () => {
    let now = 0;
    const versions = vi.fn().mockResolvedValueOnce(npm("1.0.5")).mockResolvedValueOnce(npm("1.1.0"));
    const builds = vi.fn().mockResolvedValueOnce(app("27.101.99")).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(app("27.101.100"));
    const core = new ResponsesVersionResolver(versions, () => now);
    const desktop = new ResponsesVersionResolver(builds, () => now, "desktop");
    const read = () => Promise.all([core.get(), desktop.get()]);
    await Promise.all([read(), read(), read()]);
    expect(versions).toHaveBeenCalledTimes(1);
    expect(builds).toHaveBeenCalledTimes(1);
    now += 300_000;
    expect(await read()).toMatchObject([{ version: "1.1.0", source: "registry" }, { version: "27.101.99", source: "cache" }]);
    now += 60_000;
    expect(await read()).toMatchObject([{ version: "1.1.0" }, { version: "27.101.100", source: "registry" }]);
    expect(versions).toHaveBeenCalledTimes(2);
    expect(builds).toHaveBeenCalledTimes(3);
  });
  it("自动模式立即使用最新稳定版，固定版本和标准请求不查版本", async () => {
    const latest = { version: "2.0.0", source: "registry" as const, desktop: { version: "27.101.123", source: "registry" as const } };
    const get = vi.spyOn(responsesVersion, "get").mockResolvedValue(latest);
    vi.spyOn(responsesVersion, "peek").mockReturnValue(latest);
    const signal = new AbortController().signal;
    expect(await resolveResponsesClientHeaders(config, signal)).toMatchObject({ version: "2.0.0", Originator: "Codex Desktop",
      "User-Agent": expect.stringMatching(/^Codex Desktop\/2\.0\.0 \(.+\) unknown \(Codex Desktop; 27\.101\.123\)$/) });
    expect(await resolveResponsesClientHeaders({ ...config, responsesClient: { mode: "codex", version: "1.2.3" } }, signal))
      .toMatchObject({ version: "1.2.3" });
    expect(await resolveResponsesClientHeaders({ ...config, responsesClient: { mode: "standard" } }, signal)).toEqual({});
    expect(await resolveResponsesClientHeaders({ baseUrl: "https://api.example/v1" }, signal)).toEqual({});
    expect(get).toHaveBeenCalledTimes(1);
  });
  it("单次请求取消不等待公共查询，也不影响其他调用方", async () => {
    vi.spyOn(responsesVersion, "get").mockReturnValue(new Promise(() => {}));
    const controller = new AbortController();
    const result = resolveResponsesClientHeaders(config, controller.signal);
    controller.abort();
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
  });
});
