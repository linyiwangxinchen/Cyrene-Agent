import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { QqBotApiClient } from "../main/channels/adapters/qqbot/qqbot-api-client";
import type { IncomingMessage, OutgoingMessage } from "../main/channels/types";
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

it("reports QQ allowlist rejections and replies to a newly allowed private message", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cyrene-web-qqbot-"));
  dirs.push(dataDir);
  const openid = "QQTEST_OPENID_1234567890";
  const qqbot = { enabled: true, appId: "fixture-id", appSecret: "fixture-secret", allowedUserOpenids: ["1234567890"] };
  const channels = { qqbot, qq: { enabled: false }, wechat: { enabled: false }, feishu: { enabled: false } };
  const runtime = new WebChannelRuntime(dataDir, { channels, patchChannels: async patch => patch });
  const onMessage = vi.fn(async (incoming: IncomingMessage): Promise<OutgoingMessage> => ({
    channel: "qqbot", chatType: "private", targetId: incoming.chatId, parts: [{ kind: "text", text: "收到" }],
  }));
  runtime.setMessageHandler(onMessage);
  const fetchFn = vi.fn(async () => Response.json({ access_token: "test-token", expires_in: "7200" }));
  vi.stubGlobal("fetch", fetchFn);

  const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const gatewayUrl = vi.spyOn(QqBotApiClient.prototype, "getGatewayUrl");
  try {
    await once(gateway, "listening");
    const port = (gateway.address() as { port: number }).port;
    gatewayUrl.mockResolvedValue(`ws://127.0.0.1:${port}`);
    const connection = once(gateway, "connection");
    await runtime.start();
    const [socket] = await connection;
    const identify = once(socket, "message");
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 30_000 } }));
    expect(JSON.parse(String((await identify)[0]))).toMatchObject({ op: 2 });
    socket.send(JSON.stringify({ op: 0, t: "READY", s: 1, d: { session_id: "test-session" } }));
    await vi.waitFor(() => expect(runtime.getStatuses().qqbot.phase).toBe("running"));

    const privateEvent = (id: string, s: number) => JSON.stringify({
      op: 0, t: "C2C_MESSAGE_CREATE", s, d: { id, author: { user_openid: openid }, content: "测试" },
    });
    socket.send(privateEvent("blocked", 2));
    await vi.waitFor(() => expect(runtime.getStatuses().qqbot.detail).toMatchObject({
      appId: qqbot.appId, lastRejectedOpenid: openid, lastRejectedChatType: "private",
    }));
    expect(onMessage).not.toHaveBeenCalled();

    qqbot.allowedUserOpenids.push(openid);
    socket.send(privateEvent("allowed", 3));
    await vi.waitFor(() => expect(fetchFn).toHaveBeenCalledWith(
      `https://api.bot.qq.com/v2/users/${openid}/messages`,
      expect.objectContaining({ body: JSON.stringify({ msg_type: 0, content: "收到", msg_id: "allowed", msg_seq: 1 }) }),
    ));
    expect(runtime.getStatuses().qqbot.detail?.lastAcceptedAt).toEqual(expect.any(String));
  } finally {
    await runtime.stop();
    for (const socket of gateway.clients) socket.terminate();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    gatewayUrl.mockRestore();
  }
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
