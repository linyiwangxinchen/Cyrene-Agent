import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChannelConfigLifecycle } from "../../config-lifecycle";
import { loadChannelsSettings, saveChannelsSettings } from "../../settings-store";
import { QqBotAdapter } from "./qqbot-adapter";
import { QqBotApiClient } from "./qqbot-api-client";

const userData = vi.hoisted(() => ({ path: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => userData.path, isReady: () => true },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, "utf8"),
    decryptString: (value: Buffer) => value.toString("utf8"),
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  if (userData.path) rmSync(userData.path, { recursive: true, force: true });
  userData.path = "";
});

describe("QQ Bot connection configuration", () => {
  it("keeps the config saved when Tencent rejects authentication in an HTTP 200 response", async () => {
    userData.path = mkdtempSync(path.join(os.tmpdir(), "cyrene-qqbot-config-"));
    const fetchFn = vi.fn(async () => Response.json({ code: 10004, message: "机器人不存在" }));
    vi.stubGlobal("fetch", fetchFn);
    const adapter = new QqBotAdapter();
    const restartOne = vi.fn(async () => { await adapter.stop(); await adapter.start(); });
    const lifecycle = createChannelConfigLifecycle({
      load: loadChannelsSettings, save: saveChannelsSettings, restartOne,
      reload: () => {}, restartAll: async () => {}, cancelWechatLogin: () => {}, broadcast: () => {},
    });
    const qqbot = { ...loadChannelsSettings().qqbot, enabled: true, appId: "fixture-id", appSecret: "fixture-secret" };

    await expect(lifecycle.save({ qqbot })).resolves.toBeUndefined();
    expect(restartOne).toHaveBeenCalledExactlyOnceWith("qqbot");
    expect(loadChannelsSettings().qqbot).toMatchObject(qqbot);
    expect(readFileSync(path.join(userData.path, "channels-settings.json"), "utf8")).not.toContain(qqbot.appSecret);
    expect(adapter.getStatus()).toMatchObject({ phase: "error", message: expect.stringContaining("10004 机器人不存在") });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("checks typed credentials without changing the persisted configuration or starting a socket", async () => {
    userData.path = mkdtempSync(path.join(os.tmpdir(), "cyrene-qqbot-test-"));
    saveChannelsSettings({ qqbot: { ...loadChannelsSettings().qqbot, appId: "saved-id", appSecret: "saved-secret" } });
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "test-token", expires_in: "7200" }))
      .mockResolvedValueOnce(Response.json({ url: "wss://api.bot.qq.com/websocket/" }));
    vi.stubGlobal("fetch", fetchFn);
    const adapter = new QqBotAdapter();

    expect(await adapter.testConnection({ appId: " draft-id ", appSecret: " draft-secret " })).toEqual({
      ok: true, detail: { gatewayUrl: "wss://api.bot.qq.com/websocket/" },
    });
    expect(fetchFn).toHaveBeenNthCalledWith(1, "https://api.bot.qq.com/app/getAppAccessToken", expect.objectContaining({
      method: "POST", body: JSON.stringify({ appId: "draft-id", clientSecret: "draft-secret" }), redirect: "error",
    }));
    expect(fetchFn).toHaveBeenNthCalledWith(2, "https://api.bot.qq.com/gateway", expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "QQBot test-token" }),
    }));
    expect(loadChannelsSettings().qqbot).toMatchObject({ enabled: false, appId: "saved-id", appSecret: "saved-secret" });
    expect(adapter.getStatus().phase).toBe("offline");
  });

  it("returns the gateway business error and omits credentials from diagnostics", async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(Response.json({ access_token: "private-token" }))
      .mockResolvedValueOnce(Response.json({ err_code: 11263, message: "permission denied private-token private-secret" }));
    const api = new QqBotApiClient({ appId: "fixture-id", clientSecret: "private-secret" }, fetchFn);

    await expect(api.getGatewayUrl()).rejects.toMatchObject({
      status: 200, code: 11263, message: "QQ Bot 网关查询失败（HTTP 200，错误码 11263） permission denied [已隐藏] [已隐藏]",
    });
  });
});
