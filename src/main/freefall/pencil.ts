// All points are relative to a private, fixed-size document. No screen positions,
// filenames, shell commands or keyboard input are accepted from the planner.
export type Stroke = number[];
export const page = { width: 728, height: 536 } as const;
export const layers = ["outline", "detail", "shade"] as const;
export type Layer = (typeof layers)[number];
const { width: w, height: h } = page;
const ns = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1];
const size = w * h;
function thin(mask: Uint8Array) {
  for (let i = 0; i < 10; i++) {
    let count = 0;
    for (let k = 0; k < 2; k++) {
      const remove: number[] = [];
      for (let p = w + 1; p < size - w - 1; p++) {
        if (!mask[p]) continue;
        const up = mask[p - w],
          right = mask[p + 1],
          down = mask[p + w],
          left = mask[p - 1];
        if (k ? up * left * (right + down) : right * down * (up + left)) continue;
        let changes = 0,
          total = 0,
          last = mask[p + ns[7]];
        for (const d of ns) {
          const v = mask[p + d];
          changes += v > last ? 1 : 0;
          total += v;
          last = v;
        }
        if (total >= 2 && total <= 6 && changes === 1) remove.push(p);
      }
      for (const p of remove) mask[p] = 0;
      count += remove.length;
    }
    if (!count) break;
  }
}
// Walk the skeleton from ends to junctions, then pick up closed loops.
// Prefer the smooth continuation at branches and retain changes of direction.
function paths(mask: Uint8Array, minimum: number) {
  const strokes: Stroke[] = [];
  for (let pass = 0; pass < 2; pass++) {
    for (let p = 0; p < size; p++) {
      if (!mask[p] || (!pass && ns.reduce((n, d) => n + mask[p + d], 0) > 1)) continue;
      const xy: Stroke = [];
      let at = p,
        prev = 0;
      while (at) {
        mask[at] = 0;
        xy.push(at % w, Math.floor(at / w));
        let best = 0,
          score = -10;
        for (let i = 0; i < 8; i++) {
          const to = at + ns[i];
          if (!mask[to]) continue;
          const delta = prev ? Math.abs(i - (prev - 1)) : 0;
          const value = 5 - Math.min(delta, 8 - delta) - (i % 2) * 0.25;
          if (value > score) {
            score = value;
            best = i + 1;
          }
        }
        if (!best) break;
        prev = best;
        at += ns[best - 1];
      }
      if (xy.length < minimum * 2) continue;
      // Preserve a point at least every eight pixels, even on a straight edge.
      const line = xy.slice(0, 2);
      for (let i = 0; i < xy.length - 2; ) {
        let j = Math.min(i + 16, xy.length - 2);
        for (; j > i + 2; j -= 2) {
          const dx = xy[j] - xy[i],
            dy = xy[j + 1] - xy[i + 1];
          let fits = !!(dx || dy);
          for (let b = i + 2; b < j && fits; b += 2) {
            const err = (xy[b] - xy[i]) * dy - (xy[b + 1] - xy[i + 1]) * dx;
            if (err * err > 0.44 * (dx * dx + dy * dy)) fits = false;
          }
          if (fits) break;
        }
        line.push(xy[j], xy[j + 1]);
        i = j;
      }
      strokes.push(line);
    }
  }
  return strokes.sort((a, b) => b.length - a.length);
}

export function pencil(gray: Uint8Array): Record<Layer, Stroke[]> {
  if (gray.length !== size) throw Error("画纸尺寸不合适");
  const mask = new Uint8Array(size),
    ink = new Uint8Array(size);
  const shade: Stroke[] = [];
  // A dark ridge is a pencil contour. A step in tone can also be an edge.
  // Suppress flat regions, including the interior of saturated dark colours.
  for (let y = 6; y < h - 6; y++) {
    for (let x = 6; x < w - 6; x++) {
      const p = y * w + x,
        v = gray[p];
      let ridge = 0;
      for (let i = 0; i < 4; i++) {
        const d = ns[i],
          a = gray[p - 2 * d],
          b = gray[p + 2 * d];
        ridge = Math.max(ridge, Math.min(a, b) - v, (a + b) * 0.5 - v - 0.24 * Math.abs(a - b));
        if (gray[p - d] >= v && gray[p + d] > v)
          ridge = Math.max(ridge, Math.min(gray[p - 4 * d], gray[p + 4 * d]) - v);
      }
      if (ridge > 14) mask[p] = 1;
      if (v < 105 || ridge > 52) ink[p] = 1;
    }
  }
  thin(mask);
  const outline: Stroke[] = [],
    detail: Stroke[] = [];
  for (const path of paths(mask, 3)) {
    const strong = path.some((x, i) => !(i % 2) && ink[path[i + 1] * w + x]);
    if (strong && path.length >= 10) outline.push(path);
    else detail.push(path);
  }
  // Parallel and crossed hatching. Skip the brightest paper and shorten each
  // line before crossing an edge to keep highlights in eyes and jewellery.
  for (const [step, threshold, spacing] of [
    [1, 181, 6],
    [1, 126, 3],
    [-1, 99, 4],
    [-1, 68, 2],
  ]) {
    for (let row = -w; row < h + w; row += spacing) {
      if (step === 1 && spacing === 3 && row % 6 === 0) continue;
      if (step === -1 && spacing === 2 && row % 4 === 0) continue;
      let from = -1;
      for (let x = 6; x < w - 5; x++) {
        const y = row - step * x,
          p = y * w + x;
        if (x < w - 6 && y >= 6 && y < h - 6 && gray[p] < threshold) {
          if (from === -1) from = x;
          continue;
        }
        if (from >= 0 && x - from >= 2) shade.push([from, row - step * from, x - 1, row - step * (x - 1)]);
        from = -1;
      }
    }
  }
  // Reinforce narrow dark valleys (eyelashes, pupils, folds). These
  // are separate pen marks, so highlights remain unpainted.
  for (let y = 6; y < h - 6; y++) {
    let start = -1;
    for (let x = 6; x < w - 5; x++) {
      const p = y * w + x,
        v = gray[p];
      const dark =
        v < 70 ||
        (y % 2 === 0 &&
          v < 112 &&
          Math.max(gray[p + 3 * w], gray[p - 3 * w], gray[p + 3], gray[p - 3]) - v > 69);
      if (x < w - 6 && dark) {
        if (start < 0) start = x;
        continue;
      }
      if (start >= 0 && x - start >= 2) outline.push([start, y, x - 1, y]);
      start = -1;
    }
  }
  return { outline, detail, shade };
}
