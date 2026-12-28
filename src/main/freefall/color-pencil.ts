import { page, pencil, type Stroke } from "./pencil";

const { width, height } = page;
const size = width * height;
export type Pigment = [number, number, number];
export type Mark = { points: Stroke; color: Pigment; opacity: number };
export type ColorPlan = { ink: string; saturation: number; contrast: number };

function clamp(x: number) {
  return Math.round(Math.max(0, Math.min(255, x)));
}
function tone(a: Pigment, b: Pigment, weight: number): Pigment {
  return [0, 1, 2].map((c) => clamp(a[c] + (b[c] - a[c]) * weight)) as Pigment;
}
// Composite the reference on white before extracting contours. Otherwise
// transparent black pixels would become dark hatching in the host document.
// Produce individual marks on transparent
// paper so the host can import each pass without hiding the previous drawing.
export function colorPencil(rgba: Uint8Array, plan: ColorPlan) {
  if (rgba.length !== size * 4) throw Error("请使用与画纸同尺寸的参考图");
  const { ink, saturation, contrast } = plan;
  if (
    typeof ink !== "string" ||
    !/^[a-fA-F0-9]{6}$/.test(ink) ||
    !Number.isFinite(saturation) ||
    !Number.isFinite(contrast) ||
    !(saturation >= 1 && saturation <= 1.5 && contrast >= 1 && contrast <= 1.2)
  )
    throw Error("配色超出范围");
  const key = [0, 2, 4].map((i) => parseInt(ink.slice(i, i + 2), 16)) as Pigment;
  const gray = new Uint8Array(size);
  const pigments: Pigment[] = [];
  for (let p = 0; p < size; p++) {
    const i = 4 * p;
    const channel = (c: number) => 255 - ((255 - rgba[i + c]) * rgba[i + 3]) / 255;
    const l = 0.299 * channel(0) + 0.587 * channel(1) + 0.114 * channel(2);
    gray[p] = clamp(l);
    pigments.push(
      [0, 1, 2].map((c) =>
        clamp(
          l +
            (l - 128) * (contrast - 1) * Math.min(1, (255 - l) / 85) +
            (channel(c) - l) * (1 + (saturation - 1) * Math.min(1, (255 - l) / 38)),
        ),
      ) as Pigment,
    );
  }
  const { outline, detail, shade } = pencil(gray);
  const edges = (paths: Stroke[], opacity: number) =>
    paths.map((points) => {
      const p = points[1] * width + points[0];
      return { points, color: tone(pigments[p], key, 0.72), opacity };
    });
  let seed = 471;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Diagonal strokes of limited length follow regions of similar pigment.
  // The second pass runs across the first to bring out the paper grain.
  function hatch(step: number, opacity: number) {
    const marks: Mark[] = [];
    for (let row = step === 1 ? 0 : -width; row < (step === 1 ? width + height : height); row++) {
      let x = Math.max(6, step === 1 ? row - height + 7 : 6 - row);
      const end = Math.min(width - 7, step === 1 ? row - 6 : height - 7 - row);
      while (x <= end) {
        const from = x,
          y = row - step * x,
          p = y * width + x,
          first = pigments[p];
        x++;
        if (gray[p] > 248) continue;
        const sum = [...first];
        const limit = 6 + Math.floor(rand() * 20);
        while (x <= end && x - from < limit) {
          const q = (row - step * x) * width + x,
            t = pigments[q];
          if (
            gray[q] > 248 ||
            Math.max(Math.abs(t[0] - first[0]), Math.abs(t[1] - first[1]), Math.abs(t[2] - first[2])) > 21
          )
            break;
          for (let i = 0; i < 3; i++) sum[i] += t[i];
          x++;
        }
        const color = sum.map((c) => clamp(c / (x - from))) as Pigment;
        const fade = Math.min(1, Math.min(from, y, width - x, height - y) / 24);
        marks.push({
          points: [from, y, x - 1, row - step * (x - 1)],
          color,
          opacity: Math.round(opacity * (0.8 + rand() * 0.2) * fade),
        });
      }
    }
    return marks;
  }
  return {
    outline: edges(outline, 178),
    wash: hatch(1, 199),
    shade: hatch(-1, 158),
    finish: [
      ...shade.map((points) => ({
        points,
        color: tone(pigments[points[1] * width + points[0]], key, 0.52),
        opacity: 69,
      })),
      ...edges(detail, 85),
      ...edges(outline, 121),
    ],
  };
}

// Straight-alpha blend, integer steps. Positions are in the fixed document,
// never in screen coordinates. Painting an isolated dot also leaves a mark.
export function paintMarks(marks: Mark[], pixels = new Uint8Array(size * 4), changed?: Set<number>) {
  if (pixels.length !== size * 4) throw Error("画纸尺寸不合适");
  for (const { points, color, opacity } of marks) {
    if (
      points.length < 4 ||
      points.length % 2 ||
      points.some((v, i) => !Number.isInteger(v) || v < 0 || v >= (i % 2 ? height : width)) ||
      color.length !== 3 ||
      [...color, opacity].some((c) => !Number.isInteger(c) || c < 0 || c > 255)
    )
      throw Error("笔迹或颜色超出范围");
    for (let j = 2; j < points.length; j += 2) {
      const x = points[j - 2],
        y = points[j - 1],
        dx = points[j] - x,
        dy = points[j + 1] - y;
      const length = Math.max(Math.abs(dx), Math.abs(dy));
      for (let k = j === 2 ? 0 : 1; k <= length; k++) {
        const t = length ? k / length : 0,
          idx = (Math.round(x + t * dx) + Math.round(y + t * dy) * width) * 4;
        const a = pixels[idx + 3] * (1 - opacity / 255),
          next = opacity + a;
        if (!next) continue;
        for (let c = 0; c < 3; c++)
          pixels[idx + c] = clamp((pixels[idx + c] * a + opacity * color[c]) / next);
        pixels[idx + 3] = clamp(next);
        changed?.add(idx / 4);
      }
    }
  }
  return pixels;
}
