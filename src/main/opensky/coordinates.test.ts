import { expect, it } from "vitest";
import { imagePoint, physicalPoint } from "./coordinates";

it.each([
  { left: 0, top: 0, scale: 1, first: [0, 0], center: [640, 360], last: [1279, 719] },
  { left: -1600, top: 180, scale: 1.25, first: [-1600, 180], center: [-800, 630], last: [-1, 1079] },
  { left: 1920, top: -1080, scale: 1.5, first: [1920, -1080], center: [2880, -540], last: [3839, -1] },
])(
  "混合缩放 $scale，像素中心与原生点击一致，负坐标与最后一列不越界",
  ({ left, top, scale, first, center, last }) => {
    const screen = {
      region: [left, top, 1280 * scale, 720 * scale] as [number, number, number, number],
      size: [1280, 720] as [number, number],
    };
    expect(physicalPoint(screen, [0, 0])).toEqual(first);
    expect(physicalPoint(screen, [640, 360])).toEqual(center);
    expect(physicalPoint(screen, [1279, 719])).toEqual(last);
    expect(physicalPoint(screen, [1280, 0])).toBeUndefined();
    expect(imagePoint(screen, [left - 1, top])).toBeUndefined();
    for (const i of [0, 1, 2, 99, 456, 719]) {
      const p = physicalPoint(screen, [i, i])!;
      expect(imagePoint(screen, [p[0] + 0.5, p[1] + 0.5])).toEqual([i, i]);
    }
  },
);
it("窗口与整屏预览使用各自的物理区域和采样尺寸", () => {
  const p = physicalPoint({ region: [-1510, -420, 1200, 800], size: [600, 400] }, [20, 30])!;
  expect(p).toEqual([-1469, -359]);
  expect(imagePoint({ region: [-1600, -540, 1600, 900], size: [800, 450] }, p)).toEqual([65, 90]);
});
