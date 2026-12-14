import { describe, expect, it, vi } from "vitest";

vi.mock("./gsvi-engine", () => ({
  synthesize: vi.fn(async () => ({ audio: Buffer.from("RIFFgsvi"), format: "wav" })),
}));
vi.mock("./custom-cloud-engine", () => ({
  synthesize: vi.fn(async () => ({ audio: Buffer.from("ID3ok"), format: "mp3" })),
}));
vi.mock("./mimo-engine", () => ({
  synthesize: vi.fn(async () => ({ audio: Buffer.from("RIFFmimo"), format: "wav" })),
}));
vi.mock("./mossland-engine", () => ({
  synthesize: vi.fn(async () => ({ audio: Buffer.from("ID3moss"), format: "mp3" })),
}));

import { gsviRequest } from "../../shared/tts-types";
import { synthesize as gsviSynthesize } from "./gsvi-engine";
import { synthesize as customSynthesize } from "./custom-cloud-engine";
import { synthesize as mimoSynthesize } from "./mimo-engine";
import { synthesize as mosslandSynthesize } from "./mossland-engine";
import { synthesizeByEngine } from "./tts-dispatcher";

describe("tts-dispatcher gsvi", () => {
  it("isolates local voice settings and the call abort signal from unrelated provider fields", async () => {
    const signal = new AbortController().signal;
    const request = gsviRequest({ ttsGsviEmotion: "平静", ttsGsviTimeoutMs: 95_000, ttsSpeed: 1.1, ttsVolume: 0.6 }, "你好");
    const result = await synthesizeByEngine("gsvi", {
      ...request, signal, apiKey: "other-provider", format: "mp3", refAudioPath: "unrelated.wav",
    });
    expect(gsviSynthesize).toHaveBeenCalledWith({ ...request, signal });
    expect(result).toEqual({ audio: Buffer.from("RIFFgsvi"), format: "wav" });
  });
});

describe("tts-dispatcher custom-cloud", () => {
  it("routes custom-cloud payload to the custom cloud engine", async () => {
    const result = await synthesizeByEngine("custom-cloud", {
      text: "hello",
      endpointUrl: "https://tts.example.com",
      apiKey: "k",
      voiceId: "cyrene-voice",
      format: "mp3",
    });

    expect(result.format).toBe("mp3");
    expect(result.audio.toString()).toBe("ID3ok");
    expect(customSynthesize).toHaveBeenCalledWith(expect.objectContaining({
      endpointUrl: "https://tts.example.com",
      apiKey: "k",
      voiceId: "cyrene-voice",
      text: "hello",
    }));
  });
});

describe("tts-dispatcher mimo", () => {
  it("routes mimo payload to the Xiaomi MiMo engine", async () => {
    const result = await synthesizeByEngine("mimo", {
      text: "hello",
      apiKey: "k",
      voiceAudioPath: "C:\\voices\\cyrene.mp3",
      promptText: "温柔一点",
    });

    expect(result.format).toBe("wav");
    expect(result.audio.toString()).toBe("RIFFmimo");
    expect(mimoSynthesize).toHaveBeenCalledWith(expect.objectContaining({
      apiKey: "k",
      voiceAudioPath: "C:\\voices\\cyrene.mp3",
      text: "hello",
      stylePrompt: "温柔一点",
    }));
  });
});

describe("tts-dispatcher mossland", () => {
  it("uses the current flash model when no model is configured", async () => {
    await synthesizeByEngine("mossland", {
      text: "hello",
      apiKey: "moss-key",
      voiceId: "voice-1",
    });

    expect(mosslandSynthesize).toHaveBeenCalledWith(expect.objectContaining({
      model: "moss-tts-1.5-flash",
      format: "mp3",
    }));
  });
});
