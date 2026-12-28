import { expect, it, vi } from "vitest";
import type { NativeImage } from "electron";
import { paperBitmap } from "./pencil-session";
import { page } from "./pencil";
import { fitPaper } from "./pencil-job";

vi.mock("electron", () => ({ nativeImage: {} }));
vi.mock("../opensky/model", () => ({ visionText: vi.fn() }));

it.each([
  [828, 1400],
  [1448, 1086],
])("全身画稿保留首尾像素并居中，不采用模型建议的局部裁剪 %i × %i", (width, height) => {
  const fit = fitPaper(width, height);
  const raster = Buffer.alloc(fit.width * fit.height * 4, 160);
  raster[0] = 7;
  raster[raster.length - 4] = 22;
  const image = {
    getSize: () => ({ width, height }),
    crop: vi.fn(),
    resize: vi.fn(() => ({ toBitmap: () => raster })),
  };
  const pixels = paperBitmap(image as unknown as NativeImage, true, [0.3, 0, 0.4, 0.3]);
  expect(image.crop).not.toHaveBeenCalled();
  expect(image.resize).toHaveBeenCalledWith({ width: fit.width, height: fit.height, quality: "best" });
  expect(pixels.length).toBe(page.width * page.height * 4);
  const at = (x: number, y: number) => pixels[(y * page.width + x) * 4];
  expect(at(fit.x - 1, fit.y)).toBe(255);
  expect(at(fit.x, fit.y)).toBe(7);
  expect(at(fit.x + fit.width - 1, fit.y + fit.height - 1)).toBe(22);
  expect(at(fit.x, fit.y + fit.height)).toBe(255);
});
