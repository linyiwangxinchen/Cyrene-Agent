import { afterEach, expect, it, vi } from "vitest";
import type { NativeImage } from "electron";
import { referenceRenderer } from "./reference-image";
const decode = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: decode } }));
const config = {
  enabled: true,
  model: "gpt-image-2.5-flare",
  responsesModel: "test-vision",
  baseUrl: "https://art.example/v1/responses",
  apiKey: "image-only",
  responsesClient: { mode: "codex" as const, version: "0.170.0" },
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function fixture() {
  const header = Buffer.alloc(24);
  header.set(Buffer.from("89504e470d0a1a0a", "hex"));
  header.write("IHDR", 12);
  header.writeUInt32BE(728, 16);
  header.writeUInt32BE(536, 20);
  return header;
}
it("沿用独立成图服务与 Codex 版本头，收到的图片只用于本次绘制", async () => {
  const bytes = fixture(),
    ref = { toPNG: () => bytes } as NativeImage;
  const paper = { isEmpty: () => false };
  decode.mockReturnValue(paper);
  const request = vi.fn().mockResolvedValue(
    Response.json({
      output: [{ type: "image_generation_call", status: "completed", result: bytes.toString("base64") }],
    }),
  );
  vi.stubGlobal("fetch", request);
  const render = referenceRenderer(config)!;
  const ac = new AbortController();
  expect(await render("测试角色", true, ref, ac.signal)).toBe(paper);
  expect(request).toHaveBeenCalledOnce();
  const [url, options] = request.mock.calls[0];
  expect(url).toBe(config.baseUrl);
  expect(options.signal).toBe(ac.signal);
  expect(options.headers).toMatchObject({
    Authorization: "Bearer image-only",
    Originator: "Codex Desktop",
    version: "0.170.0",
  });
  expect(options.body).not.toContain("image-only");
  const body = JSON.parse(options.body);
  expect(body.store).toBe(false);
  expect(body.tools[0]).toMatchObject({ type: "image_generation", model: config.model });
  expect(body.input[0].content[0].text).toMatch(/测试角色.*全身/);
  expect(body.input[0].content[1].image_url).toBe("data:image/png;base64," + bytes.toString("base64"));
  expect(decode).toHaveBeenCalledWith(bytes);
});
it("缺少服务、已接管或远程地址不安全时不请求生成", async () => {
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  expect(referenceRenderer(undefined)).toBeUndefined();
  expect(referenceRenderer({ ...config, enabled: false })).toBeUndefined();
  expect(referenceRenderer({ ...config, apiKey: "" })).toBeUndefined();
  await expect(referenceRenderer(config)!("主题", false, undefined, AbortSignal.abort())).rejects.toThrow();
  const bad = referenceRenderer({ ...config, baseUrl: "http://art.example/v1/responses" })!;
  await expect(bad("主题", false, undefined, new AbortController().signal)).rejects.toThrow("HTTPS");
  expect(request).not.toHaveBeenCalled();
});
it("拒绝超大像素数据，不将可疑结果交给原生解码器", async () => {
  const bytes = fixture();
  bytes.writeUInt32BE(50000, 16);
  const request = vi
    .fn()
    .mockResolvedValue(Response.json({ data: [{ b64_json: bytes.toString("base64") }] }));
  vi.stubGlobal("fetch", request);
  await expect(
    referenceRenderer(config)!("主题", true, undefined, new AbortController().signal),
  ).rejects.toThrow("尺寸");
  expect(decode).not.toHaveBeenCalled();
  expect(request).toHaveBeenCalledOnce();
});
