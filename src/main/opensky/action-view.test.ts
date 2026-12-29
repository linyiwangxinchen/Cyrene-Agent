import { beforeEach, expect, it, vi } from "vitest";
import { sameTarget, stablePatch, caretOnly } from "./action-view";
import type { Frame } from "../freefall/freefall-client";
import type { Input } from "./agent";

const mock = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: mock } }));
const click: Input = { line: "click 50 45", label: "查看", risk: "none" };
const base: Frame = {
  frame: 1,
  display: 1,
  size: [100, 90],
  region: [-200, 20, 200, 180],
  jpeg: "YQ==",
  elements: [],
  windows: [{ id: "test", name: "viewer.exe", title: "", display: 1, at: [50, 45] }],
  screens: [{ display: 1, size: [200, 100], region: [-400, 0, 400, 200], jpeg: "Yw==" }],
};
const pixels = (w: number, h: number, x: number, y: number) => {
  const data = Buffer.alloc(w * h * 4);
  for (let i = y; i < y + 5; i++) data.fill(255, (i * w + x) * 4, (i * w + x + 5) * 4);
  return data;
};
beforeEach(() => {
  const images: Record<string, Buffer> = {
    a: Buffer.alloc(100 * 90 * 4),
    b: pixels(100, 90, 6, 10),
    c: Buffer.alloc(200 * 100 * 4),
    d: pixels(200, 100, 25, 10),
    e: pixels(100, 90, 50, 45),
    f: pixels(200, 100, 150, 55),
  };
  mock.mockImplementation((b: Buffer) => ({
    getSize: () =>
      images[b.toString()].length === 100 * 90 * 4 ? { width: 100, height: 90 } : { width: 200, height: 100 },
    toBitmap: () => images[b.toString()],
  }));
});
it("低风险点击只忽略命中区以外的变化，高风险仍检查整个窗口", () => {
  const after: Frame = { ...base, frame: 2, jpeg: "Yg==", screens: [{ ...base.screens![0], jpeg: "ZA==" }] };
  expect(sameTarget(base, after, click, "test", true)).toBe(true);
  expect(sameTarget(base, after, click, "test", false)).toBe(false);
  expect(sameTarget(base, { ...after, jpeg: "ZQ==" }, click, "test", true)).toBe(false);
});
it("负坐标副屏按比例定位，遮挡命中区时即使私有窗口完全相同也作废", () => {
  const after: Frame = { ...base, frame: 2, screens: [{ ...base.screens![0], jpeg: "Zg==" }] };
  expect(sameTarget(base, after, click, "test", true)).toBe(false);
  expect(sameTarget(base, after, click, "test", false)).toBe(false);
});
it.each([
  { region: [-192, 20, 200, 180] },
  { display: 2 },
  { size: [101, 90] },
  { windows: [] },
  { frame: 0 },
  { elements: [{ n: 3, role: "button", title: "保存", x: 30, y: 32, w: 30, h: 30 }] },
])("几何、命中对象或绑定变化时，即使截图相同也不能点击 %o", (change) => {
  expect(sameTarget(base, { ...base, ...change } as Frame, click, "test", true)).toBe(false);
});
it("容忍微小编码噪声，拒绝局部替换、越界和损坏图像", () => {
  const rgb = Buffer.alloc(100 * 90 * 4);
  expect(stablePatch(rgb, Buffer.alloc(rgb.length, 3), base.size, [50, 45])).toBe(true);
  expect(stablePatch(rgb, pixels(100, 90, 42, 42), base.size, [50, 45])).toBe(false);
  expect(stablePatch(rgb, rgb, base.size, [-1, 45])).toBe(false);
  expect(stablePatch(rgb, Buffer.alloc(1), base.size, [50, 45])).toBe(false);
  expect(sameTarget(base, { ...base, jpeg: "corrupt" }, click, "test", true)).toBe(false);
});
it("控件编号不变但文案改变时丢弃，列表别处刷新不影响同一个按钮", () => {
  const control = { n: 8, role: "button", x: 30, y: 33, w: 40, h: 24, title: "详情" };
  const step = { ...click, line: "press #8" };
  const f = { ...base, elements: [control] };
  expect(sameTarget(f, { ...f, elements: [{ ...control, title: "发送" }] }, step, "test", true)).toBe(false);
  expect(sameTarget(f, { ...f, elements: [control, { ...control, x: 90, n: 9 }] }, step, "test", true)).toBe(
    true,
  );
});

it("编辑框内的一条闪烁光标可以忽略，文案替换和框外变化不可以", () => {
  const old = Buffer.alloc(100 * 90 * 4),
    fresh = Buffer.from(old);
  for (let i = 25; i <= 48; i++) fresh[(i * 100 + 47) * 4] = 255;
  mock.mockImplementation((buf: Buffer) => ({ toBitmap: () => (buf.toString() === "a" ? old : fresh) }));
  const other = { ...base, jpeg: "Yg==" };
  expect(caretOnly(base, other, [-190, 40, -70, 160])).toBe(true);
  expect(caretOnly(base, other, [-190, 40, -130, 160])).toBe(false);
  fresh[(20 * 100 + 58) * 4] = 255;
  expect(caretOnly(base, other, [-190, 40, -70, 160])).toBe(false);
});
