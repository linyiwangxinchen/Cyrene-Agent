import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { gsviRequest } from "../../shared/tts-types";
import { listGsviModels, synthesize } from "./gsvi-engine";

let server: Server;
async function serve(handler: RequestListener) {
  server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server not listening");
  return "http://127.0.0.1:" + address.port;
}

afterEach(async () => {
  if (!server?.listening) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

// 32 kHz mono, 16 bit PCM with two samples
const wav = Buffer.from("524946462800000057415645666d74201000000001000100007d000000fa000002001000646174610400000001000200", "hex");

describe("AI Hobbyist gsvi.py", () => {
  it("uses the package's direct WAV route and only sends voice parameters", async () => {
    const received: unknown[] = [];
    const root = await serve(async (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req) body += part;
      received.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
      res.writeHead(200, { "Content-Type": "audio/wav" });
      res.end(wav);
    });
    const req = gsviRequest({ ttsGsviBaseUrl: root + "/voice/", ttsGsviEmotion: "吃惊", ttsSpeed: 1.25 }, "你听到了吗？");
    expect(await synthesize({ ...req, ...{ apiKey: "unrelated", promptText: "private" } }))
      .toEqual({ format: "wav", audio: wav });
    expect(received).toEqual([["POST", "/voice/v1/audio/speech", undefined, {
      model: "GSVI-v2ProPlus", voice: "昔涟", input: "你听到了吗？", response_format: "wav", speed: 1.25,
      other_params: { prompt_lang: "中文", text_lang: "中英混合", emotion: "吃惊", text_split_method: "凑四句一切" },
    }]]);
  });

  it.each([0, 0.5, 1])("adjusts PCM samples locally at volume %s without changing the header", async volume => {
    const source = Buffer.from(wav);
    source.writeInt16LE(-22000, 44);
    source.writeInt16LE(24500, 46);
    const baseUrl = await serve((_, res) => res.end(source));
    const { audio } = await synthesize(gsviRequest({ ttsGsviBaseUrl: baseUrl, ttsVolume: volume }, "你好"));
    expect(audio.subarray(0, 44)).toEqual(source.subarray(0, 44));
    expect(audio.readInt16LE(44)).toBe(volume ? -22000 * volume : 0);
    expect(audio.readInt16LE(46)).toBe(24500 * volume);
  });

  it("prefers the installed default version and skips unusable archive entries", async () => {
    const urls: string[] = [];
    const baseUrl = await serve((req, res) => {
      urls.push(req.url!);
      res.end(JSON.stringify(req.url === "/version"
        ? { support_versions: ["v2", "v2ProPlus", "v2", "../skip", 10] }
        : { models: {
          "昔涟": { "中文": ["开心", "吃惊", "开心", "", "../skip"], "日语": [] },
          "昔涟.zip": {}, ".keep": {}, constructor: { "中文": ["开心"] },
        } }));
    });
    expect(await listGsviModels({ baseUrl, version: "missing" })).toEqual({
      versions: ["v2", "v2ProPlus"], version: "v2ProPlus", models: { "昔涟": { "中文": ["开心", "吃惊"] } },
    });
    expect((await listGsviModels({ baseUrl, version: "v2" })).version).toBe("v2");
    expect(urls).toEqual(["/version", "/models/v2ProPlus", "/version", "/models/v2"]);
  });

  it("rejects HTML returned in place of a catalog", async () => {
    const baseUrl = await serve((_, res) => res.end("<html>GSVI</html>"));
    await expect(listGsviModels({ baseUrl })).rejects.toThrow(/gsvi.bat/);
  });

  it.each([
    [200, JSON.stringify({ error: { message: "参数错误", code: "invalid_parameters" } }), /参数错误.*情感/],
    [200, "<html>UI</html>", /WAV/],
    [200, wav.subarray(0, 46), /WAV/],
    [200, Buffer.alloc(0), /WAV/],
    [503, "service failure", /HTTP 503/],
  ] as const)("rejects a non-audio or incomplete response (%s)", async (status, body, message) => {
    const baseUrl = await serve((_, res) => { res.writeHead(status); res.end(body); });
    await expect(synthesize(gsviRequest({ ttsGsviBaseUrl: baseUrl }, "你好"))).rejects.toThrow(message);
  });

  it("does not redirect a request containing private speech", async () => {
    const urls: string[] = [];
    const baseUrl = await serve((req, res) => {
      urls.push(req.url!);
      res.writeHead(307, { Location: "/redirected" }); res.end();
    });
    await expect(synthesize(gsviRequest({ ttsGsviBaseUrl: baseUrl }, "你好"))).rejects.toThrow(/gsvi.bat/);
    expect(urls).toEqual(["/v1/audio/speech"]);
  });

  it("rejects invalid paths and empty speech before connecting", async () => {
    const req = gsviRequest({}, "你好");
    await expect(synthesize({ ...req, baseUrl: "file:///tmp" })).rejects.toThrow(/HTTP/);
    await expect(synthesize({ ...req, baseUrl: "http://user:secret@localhost:8000" })).rejects.toThrow(/密码/);
    await expect(synthesize({ ...req, version: ".." })).rejects.toThrow(/参数/);
    await expect(synthesize({ ...req, modelName: "../voice" })).rejects.toThrow(/参数/);
    await expect(synthesize({ ...req, text: "  " })).rejects.toThrow(/文本/);
  });

  it("times out even when the service sends headers but stalls during audio", async () => {
    const baseUrl = await serve((_, res) => { res.writeHead(200); res.write(wav.subarray(0, 4)); });
    await expect(synthesize({ ...gsviRequest({ ttsGsviBaseUrl: baseUrl }, "你好"), timeoutMs: 120 }))
      .rejects.toThrow(/超时/);
  });

  it("preserves caller cancellation while reading the WAV body", async () => {
    const controller = new AbortController();
    const baseUrl = await serve((_, res) => {
      res.writeHead(200); res.write(wav.subarray(0, 4));
      setTimeout(() => controller.abort(), 20);
    });
    await expect(synthesize({ ...gsviRequest({ ttsGsviBaseUrl: baseUrl }, "你好"), signal: controller.signal }))
      .rejects.toMatchObject({ name: "AbortError" });
  });
});
