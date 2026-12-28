import { expect, it } from "vitest";
import { bitmap, newSheet, colorFrames, matchesPass } from "./paint-color";
import { page } from "./pencil";

it("只读取全尺寸 24 位画纸，按 BMP 行序读回", () => {
  const raw = newSheet();
  expect(bitmap(raw).every((c) => c === 255)).toBe(true);
  raw[54] = 47;
  expect(bitmap(raw)[(page.height - 1) * page.width * 4]).toBe(47);
  expect(() => bitmap(raw.subarray(1))).toThrow();
  raw[28] = 32;
  expect(() => bitmap(raw)).toThrow();
});

it("画图预览仅发送增量，核对真实落笔且拒绝无关变化", async () => {
  const { frames, sheet } = await colorFrames(
    [{ points: [3, 0, 4, 0], color: [20, 30, 45], opacity: 255 }],
    new AbortController().signal,
  );
  expect(frames.length).toBe(240 * 8 + 2 * 8);
  expect(frames.readUInt32LE(4)).toBe(2);
  expect([...frames.subarray(12, 16)]).toEqual([45, 30, 20, 255]);
  const before = bitmap(newSheet()),
    after = Buffer.from(before);
  expect(matchesPass(before, after, sheet)).toBe(false);
  after.set([44, 30, 20, 255, 45, 32, 21, 255], 12);
  expect(matchesPass(before, after, sheet)).toBe(true);
  after[200] = 20;
  expect(matchesPass(before, after, sheet)).toBe(false);
});

it("空批次和接管后的绘图不生成预览数据", async () => {
  await expect(colorFrames([], new AbortController().signal)).rejects.toThrow("笔迹");
  await expect(colorFrames([], AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
});
