import { expect, it, vi } from "vitest";
import { page, pencil } from "./pencil";
import { strokePacket, visibleInk } from "./pencil-client";
import { curve, firstDrawingStep } from "./pencil-free";
import { safeCrop, choosePass, drawPencil, fitPaper, fullLengthDrawing } from "./pencil-job";
import * as client from "./pencil-client";
import { openPaper } from "./pencil-surface";

const n = page.width * page.height;
function portrait() {
  const gray = new Uint8Array(n).fill(255);
  for (let y = 100; y < 190; y++)
    for (let x = 60; x < 140; x++) {
      if (x === 60 || x === 139 || y === 100 || y === 189 || x === y - 44) gray[y * page.width + x] = 24;
      else gray[y * page.width + x] = 154;
    }
  return gray;
}
it("将真实轮廓和阴影转成画纸内的坐标，空纸没有虚构笔迹", () => {
  expect(pencil(new Uint8Array(n).fill(255))).toEqual({ outline: [], detail: [], shade: [] });
  const parts = pencil(portrait());
  expect(parts.outline.length).toBeGreaterThan(0);
  expect(parts.shade.length).toBeGreaterThan(0);
  for (const batch of Object.values(parts)) expect(() => strokePacket(batch, 64)).not.toThrow();
});
it("全身图始终等比居中，留出笔迹边距", () => {
  expect(fullLengthDrawing("画薇斯纳的全身像")).toBe(true);
  expect(fullLengthDrawing("画人物肖像，不要全身")).toBe(false);
  for (const [w, h] of [
    [828, 1400],
    [1448, 1086],
    [1400, 724],
    [1024, 1024],
  ]) {
    const fit = fitPaper(w, h);
    expect(fit.x).toBeGreaterThanOrEqual(10);
    expect(fit.y).toBeGreaterThanOrEqual(10);
    expect(Math.abs(fit.x * 2 + fit.width - page.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(fit.y * 2 + fit.height - page.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(fit.width / fit.height - w / h)).toBeLessThan(0.004);
  }
  expect(() => fitPaper(0, 100)).toThrow();
});
it("裁剪框按比例居中，拒绝越界坐标", () => {
  expect(safeCrop([0, 0, 728, 600], 728, 600)).toEqual({ x: 0, y: 32, width: 728, height: 536 });
  for (const box of [
    [0, 1, 0, 32],
    [12, 4, 729, 300],
    [0, -1, 44, 90],
    ["1", 2, 3, 4],
  ])
    expect(() => safeCrop(box, 728, 536)).toThrow();
});
it("先看当前文档再决定下一批，忽略同次多余输出", () => {
  expect(firstDrawingStep('{"label":"发丝 }","paths":["M 0 0 L 42 1"]}{"done":"画完了"}')).toEqual({
    label: "发丝 }",
    paths: ["M 0 0 L 42 1"],
  });
  expect(() => firstDrawingStep('{"paths":["M 0 1"')).toThrow();
  expect(() => choosePass({ done: "画完了" }, ["outline"])).toThrow();
  expect(() => choosePass({ next: "outline" }, ["outline"])).toThrow();
  expect(() => choosePass({ done: "好", next: "shade" }, ["outline", "detail"])).toThrow();
  expect(choosePass({ done: "核对完毕" }, ["outline", "detail", "shade"])).toEqual({ done: "核对完毕" });
});
it("绘画指令只允许有限的绝对点和曲线，不能执行文本、文件或系统命令", () => {
  const points = curve("M0,0 L12 10 Q16 19 22 12 C23 8 33 15 44 17 Z");
  expect(points.length).toBeGreaterThan(10);
  expect(points.slice(-2)).toEqual([0, 0]);
  for (const s of [
    "M0 0L728 10",
    "M-4 9",
    "M1 2 M2 3",
    "M1 2 Q3",
    "M12 12",
    "<script/>",
    "press enter",
    "M0 0 Z1 2",
    "M1 2 L30 540",
  ])
    expect(() => curve(s)).toThrow();
  for (const line of [
    [NaN, 0, 1, 2],
    [0, 1, 2],
    [4, 5, 6, -1],
  ])
    expect(() => strokePacket([line], 12)).toThrow();
  expect(strokePacket([[3, 4, 5, 6]], 104).toString("hex")).toBe("02006800030004000500060000000000");
});
it("只认落笔区域的真实变化", () => {
  const before = Buffer.alloc(n * 4, 255),
    after = Buffer.from(before);
  after[44] = 12;
  expect(visibleInk(before, after, [[10, 0, 22, 0]])).toBe(false);
  after[40] = 40;
  expect(visibleInk(before, after, [[10, 0, 22, 0]])).toBe(true);
});
it("只有后台初始握手失败才回退，第一笔前不启动前台", async () => {
  const release = vi.fn();
  const foreground = vi.fn().mockRejectedValue(new Error("未切换"));
  const open = vi.spyOn(client, "openPencil").mockReturnValue({
    release,
    draw: vi.fn().mockRejectedValue(new Error("握手超时")),
    pid: 1,
  });
  try {
    const paper = await openPaper({ background: "test", foreground }, new AbortController().signal);
    expect(release).toHaveBeenCalledOnce();
    expect(foreground).not.toHaveBeenCalled();
    await expect(paper.draw([[1, 2, 3, 4]], 48)).rejects.toThrow("未切换");
    expect(foreground).toHaveBeenCalledOnce();
  } finally {
    open.mockRestore();
  }
});
it("已发出笔画后失联不会另开前台重画", async () => {
  const foreground = vi.fn();
  const release = vi.fn();
  const open = vi.spyOn(client, "openPencil").mockReturnValue({
    release,
    draw: vi
      .fn()
      .mockResolvedValueOnce(Buffer.alloc(n * 4, 255))
      .mockRejectedValue(new Error("失联")),
    pid: 1,
  });
  try {
    await expect(
      drawPencil({
        exe: { background: "test", foreground },
        gray: portrait(),
        signal: new AbortController().signal,
        review: async () => ({ next: "outline" }),
        progress: vi.fn(),
      }),
    ).rejects.toThrow("失联");
    expect(foreground).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  } finally {
    open.mockRestore();
  }
});
it("读回没有新笔迹的文档就停手，断开管道并保留窗口", async () => {
  const release = vi.fn(),
    draw = vi.fn(async () => Buffer.alloc(n * 4, 255));
  const open = vi.spyOn(client, "openPencil").mockReturnValue({ release, draw, pid: 1 });
  const review = vi.fn(async () => ({ next: "outline" }));
  try {
    await expect(
      drawPencil({
        exe: "test",
        gray: portrait(),
        signal: new AbortController().signal,
        review,
        progress: vi.fn(),
      }),
    ).rejects.toThrow("笔迹");
    expect(release).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledOnce();
  } finally {
    open.mockRestore();
  }
});
it("模型决定之前接管不会发出任何笔画", async () => {
  const release = vi.fn(),
    draw = vi.fn(async () => Buffer.alloc(n * 4, 255));
  const open = vi.spyOn(client, "openPencil").mockReturnValue({ release, draw, pid: 1 });
  const ac = new AbortController();
  try {
    await expect(
      drawPencil({
        exe: "test",
        gray: portrait(),
        signal: ac.signal,
        review: async () => {
          ac.abort();
          return { next: "outline" };
        },
        progress: vi.fn(),
      }),
    ).rejects.toThrow();
    expect(release).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalledTimes(1);
  } finally {
    open.mockRestore();
  }
});
