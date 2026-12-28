import { afterEach, expect, it, vi } from "vitest";
import { characterArt, matchArtwork } from "./character-art";
import { publicCatalog, publicPreview } from "./public-preview";
const media = "https://fastcdn.mihoyo.com/content-v2/hk4e/123/image_123.png";
const row = (sTitle: string, url = media) => ({ sTitle, sExt: JSON.stringify({ "732_1": [{ url }] }) });
const list = (...rows: unknown[]) => ({ data: { list: rows, iTotal: 121 } });
vi.mock("./public-preview", async (original) => ({
  ...(await original<typeof import("./public-preview")>()),
  publicCatalog: vi.fn(),
  publicPreview: vi.fn(),
}));
vi.mock("electron", () => ({ nativeImage: {} }));
afterEach(() => vi.resetAllMocks());
it("只匹配唯一的同名角色和发布方立绘，不能用别名、站外图或带凭据的地址", () => {
  expect(matchArtwork(list(row("甲乙")), "甲乙")?.href).toBe(media);
  expect(matchArtwork(list(row("甲乙"), row("甲乙")), "甲乙")).toBeUndefined();
  expect(matchArtwork(list(row("甲乙丙")), "甲乙")).toBeUndefined();
  for (const url of [
    "http://127.0.0.1/a",
    media + "?key=hidden",
    media.replace(".com", ".com.example.org"),
    media.replace("hk4e", "other"),
  ])
    expect(matchArtwork(list(row("甲乙", url)), "甲乙")).toBeUndefined();
});
it("全身指令优先取官网竖版，站外地址不被接纳", async () => {
  const portrait = media.replace("image_", "portrait_");
  for (const url of [portrait, "https://example.org/wrong.png"]) {
    vi.mocked(publicCatalog).mockResolvedValueOnce(
      list({
        sTitle: "甲乙",
        sExt: JSON.stringify({ "732_1": [{ url: media }], "732_15": [{ url }] }),
      }),
    );
    vi.mocked(publicPreview).mockResolvedValue({} as NonNullable<Awaited<ReturnType<typeof publicPreview>>>);
    const result = await characterArt("甲乙", new AbortController().signal, true);
    expect(result?.sources).toEqual([url === portrait ? portrait : media]);
  }
});
it("不向目录发送查询词，按目录分页查找，只有核对过的素材能进入选择", async () => {
  vi.mocked(publicCatalog)
    .mockResolvedValueOnce(list(row("其他")))
    .mockResolvedValueOnce(list(row("甲乙")));
  const image = {} as NonNullable<Awaited<ReturnType<typeof publicPreview>>>;
  vi.mocked(publicPreview).mockResolvedValue(image);
  const result = await characterArt("甲乙", new AbortController().signal);
  expect(result?.images).toEqual([image]);
  expect(result?.sources).toEqual([media]);
  expect(publicCatalog).toHaveBeenCalledTimes(2);
  for (const [url] of vi.mocked(publicCatalog).mock.calls) expect(decodeURI(url.href)).not.toContain("甲乙");
  expect(publicPreview).toHaveBeenCalledWith(new URL(media), expect.any(AbortSignal), false);
});
