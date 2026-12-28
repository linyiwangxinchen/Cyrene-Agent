import { expect, it } from "vitest";
import { colorPencil, paintMarks, type Mark } from "./color-pencil";
import { page } from "./pencil";

const plan = { ink: "294B63", saturation: 1.25, contrast: 1.1 };
const frame = () => new Uint8Array(page.width * page.height * 4).fill(255);

it("透明笔迹分批叠色，保留起点、终点和纸张空白", () => {
  const line: Mark = { points: [10, 0, 14, 0], color: [255, 0, 0], opacity: 255 };
  const dot: Mark = { points: [12, 0, 12, 0], color: [0, 0, 255], opacity: 128 };
  const a = paintMarks([line, dot]),
    b = paintMarks([dot], paintMarks([line]));
  expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  expect([...a.slice(40, 44)]).toEqual([255, 0, 0, 255]);
  expect([...a.slice(48, 52)]).toEqual([127, 0, 128, 255]);
  expect([...a.slice(56, 64)]).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
});
it("只对参考图内的有色区域铺色，两遍排线方向相反，重复绘制一致", () => {
  const input = frame();
  for (let y = 10; y < 36; y++)
    for (let x = 20; x < 50; x++) input.set([12, 175, 181, 255], (y * page.width + x) * 4);
  const { wash, shade } = colorPencil(input, plan);
  expect(wash.some(({ points: [x, y, X, Y] }) => X > x && Y < y)).toBe(true);
  expect(shade.some(({ points: [x, y, X, Y] }) => X > x && Y > y)).toBe(true);
  const pixels = paintMarks(wash);
  expect(pixels[(12 * page.width + 24) * 4 + 2]).toBeGreaterThan(160);
  expect(pixels.filter((v, i) => i % 4 === 3 && v > 0)).toHaveLength(26 * 30);
  expect(colorPencil(input, plan).wash).toEqual(wash);
});
it("白纸保留空白，拒绝不合适的画布或模型配色", () => {
  const blank = frame();
  expect(colorPencil(blank, plan)).toEqual({ outline: [], wash: [], shade: [], finish: [] });
  expect(() => colorPencil(blank.subarray(4), plan)).toThrow();
  expect(() => colorPencil(blank, { ...plan, ink: "none" })).toThrow();
  expect(() => colorPencil(blank, { ...plan, saturation: NaN })).toThrow();
  expect(() => paintMarks([], new Uint8Array(18))).toThrow();
});

it("透明背景不生成黑色笔迹，超出画纸的坐标不会换行落笔", () => {
  const transparent = frame().fill(0);
  expect(colorPencil(transparent, plan)).toEqual({ outline: [], wash: [], shade: [], finish: [] });
  for (const x of [page.width, -1, Infinity, 0.5]) {
    expect(() => paintMarks([{ points: [0, 0, x, 0], color: [40, 55, 89], opacity: 190 }])).toThrow();
  }
});
