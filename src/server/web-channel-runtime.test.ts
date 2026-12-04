import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebChannelRuntime } from "./web-channel-runtime";

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it("tests a QQ Bot draft without a running adapter and can reuse the saved secret", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-qqbot-"));
  dirs.push(dataDir);
  const patchChannels = vi.fn(async patch => patch);
  const runtime = new WebChannelRuntime(dataDir, {
    channels: { qqbot: { enabled: false, appId: "saved-id", appSecret: "saved-secret" } }, patchChannels,
  });
  const fetchFn = vi.fn(async () => Response.json({ code: 10004, message: "机器人不存在" }));
  vi.stubGlobal("fetch", fetchFn);

  expect(await runtime.test("qqbot", { appId: " draft-id ", appSecret: "" })).toMatchObject({
    ok: false, error: expect.stringContaining("10004 机器人不存在"),
  });
  expect(fetchFn).toHaveBeenCalledExactlyOnceWith("https://api.bot.qq.com/app/getAppAccessToken", expect.objectContaining({
    body: JSON.stringify({ appId: "draft-id", clientSecret: "saved-secret" }),
  }));
  expect(patchChannels).not.toHaveBeenCalled();
});

describe("WebChannelRuntime multimodal delivery", () => {
  it("keeps generated image parts as OneBot image segments", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-channel-"));
    dirs.push(dataDir);
    const runtime = new WebChannelRuntime(dataDir, { channels: {}, patchChannels: async patch => patch });
    const encodeOutbound = vi.fn(async () => "/tmp/generated.png");
    (runtime as any).qqMedia = { encodeOutbound };
    (runtime as any).qqSupportsStream = false;
    const call = vi.fn(async () => ({}));
    await (runtime as any).sendQq({ channel: "qq", chatType: "private", targetId: "user-1", parts: [{ kind: "image", filePath: "/tmp/generated.png", caption: "生成图片" }] }, { call });
    expect(encodeOutbound).toHaveBeenCalledWith("/tmp/generated.png", "image", false);
    expect(call).toHaveBeenCalledWith("send_private_msg", {
      user_id: "user-1",
      message: [{ type: "image", data: { file: "/tmp/generated.png" } }],
    });
  });

  it("rejects QQ Bot attachment URLs outside the official HTTPS media domains", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-channel-url-"));
    dirs.push(dataDir);
    const runtime = new WebChannelRuntime(dataDir, { channels: {}, patchChannels: async patch => patch });
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await (runtime as any).downloadRemoteAttachments({
      channel: "qqbot", chatType: "private", messageId: "m1", senderId: "u1", chatId: "u1", text: "图片",
      attachments: [{ kind: "image", url: "http://127.0.0.1:4317/private.png", mime: "image/png" }],
    }, "qqbot");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
