import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StartTtsRequest } from "../../../shared/tts-session";
import { gsviRequest } from "../../../shared/tts-types";
import { buildGsviCacheKey, getTtsCachePath } from "../../tts/tts-cache";
import { versionTtsCacheKey } from "../../tts/tts-cache-key";
import { createTtsSynthesisService } from "./tts-synthesis-service";

const mocks = vi.hoisted(() => ({
  settings: vi.fn(), record: vi.fn(), gsvi: vi.fn(), dataDir: "",
}));
vi.mock("electron", () => ({ app: { getPath: () => mocks.dataDir } }));
vi.mock("../../settings/settings-facade", () => ({ loadGeneralSettings: mocks.settings }));
vi.mock("../../chats/chats-store", () => ({ getSessionRecord: mocks.record }));
vi.mock("../../tts/gsvi-engine", () => ({ synthesize: mocks.gsvi }));

const request: StartTtsRequest = {
  requestId: "read-1", conversationId: "chat-1", messageId: "reply-1",
  speechText: "晚安。", converterVersion: "markdown-v2",
};
const settings = {
  ttsEngine: "gsvi", ttsAutoRead: true, ttsStreaming: true, ttsSpeed: 0.9,
  ttsGsviEmotion: "平静", ttsMinimaxKey: "other-provider",
};
const payload = gsviRequest(settings, request.speechText);
const cacheKey = versionTtsCacheKey(buildGsviCacheKey(payload), request.converterVersion);
const audio = Buffer.from("RIFFgsvi");

describe("GSVI session playback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cyrene-gsvi-test-"));
    mocks.record.mockResolvedValue({ schemaVersion: 1, messages: [{
      id: request.messageId, role: "model", ttsCacheKey: cacheKey, ttsCacheVersion: request.converterVersion,
    }] });
    mocks.settings.mockReturnValue(settings);
    mocks.gsvi.mockResolvedValue({ audio, format: "wav" });
  });

  afterEach(() => {
    fs.rmSync(mocks.dataDir, { recursive: true, force: true });
  });

  it("saves automatic readings as WAV and replays matching audio even after disabling synthesis", async () => {
    const { synthesizeSession } = createTtsSynthesisService();
    const signal = new AbortController().signal;
    const expected = { status: "ready", cacheKey, format: "wav", base64: audio.toString("base64") };
    expect(await synthesizeSession({ ...request, automatic: true }, signal, vi.fn())).toMatchObject({ ...expected, cached: false });
    expect(mocks.gsvi).toHaveBeenCalledWith({ ...payload, signal });
    expect(fs.readFileSync(getTtsCachePath(cacheKey, "wav"))).toEqual(audio);

    expect(await synthesizeSession(request, signal, vi.fn())).toMatchObject({ ...expected, cached: true });
    mocks.settings.mockReturnValue({ ttsEngine: "off" });
    expect(await synthesizeSession(request, signal, vi.fn())).toMatchObject({ ...expected, cached: true });
    expect(mocks.gsvi).toHaveBeenCalledOnce();
  });

  it("refreshes the same message when its voice changes and avoids stale GSVI playback on other engines", async () => {
    const { synthesizeSession } = createTtsSynthesisService();
    const read = () => synthesizeSession(request, new AbortController().signal, vi.fn());
    await read();
    mocks.settings.mockReturnValue({ ...settings, ttsGsviEmotion: "开心" });
    expect(await read()).toMatchObject({ status: "ready", cached: false, cacheKey: expect.not.stringMatching(cacheKey) });
    expect(mocks.gsvi).toHaveBeenCalledTimes(2);
    mocks.settings.mockReturnValue({ ttsEngine: "minimax" });
    await expect(read()).rejects.toThrow("MiniMax TTS 配置不完整");
  });

  it("never persists a result after cancellation", async () => {
    const controller = new AbortController();
    mocks.gsvi.mockImplementationOnce(async () => {
      controller.abort();
      return { audio, format: "wav" };
    });
    const result = await createTtsSynthesisService().synthesizeSession(request, controller.signal, vi.fn());
    expect(result).toMatchObject({ status: "cancelled" });
    expect(fs.existsSync(getTtsCachePath(cacheKey, "wav"))).toBe(false);
  });
});
