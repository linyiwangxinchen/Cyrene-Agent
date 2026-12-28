import { nativeImage } from "electron";
import type { Frame } from "../freefall/freefall-client";
import type { Input } from "./agent";

type Point = [number, number];
type Control = {
  n: number;
  role: string;
  x: number;
  y: number;
  w: number;
  h: number;
  enabled?: boolean;
  title?: string;
  label?: string;
  dialog?: string;
};
const controls = (frame: Frame) =>
  (frame.elements ?? []).filter((row): row is Control => {
    if (!row || typeof row !== "object") return false;
    const c = row as Control;
    return [c.x, c.y, c.w, c.h].every(Number.isFinite) && c.w > 0 && c.h > 0;
  });

// Work in the local, bound frame's coordinate space, never global cursor
// coordinates. A newly visible dialog over the same point invalidates it.
export function clickTarget(frame: Frame, step: Input) {
  const rows = controls(frame);
  const match = /^click (\d+) (\d+)$/.exec(step.line);
  const ref = /^press #(\d+)$/.exec(step.line);
  const button = ref && rows.find((c) => c.n === Number(ref[1]));
  if (!match && !button) return;
  const point: Point = button
    ? [Math.floor(button.x + button.w / 2), Math.floor(button.y + button.h / 2)]
    : [Number(match![1]), Number(match![2])];
  const [x, y] = point;
  if (x < 0 || y < 0 || x >= frame.size[0] || y >= frame.size[1]) return;
  const hit = rows.filter((c) => x >= c.x && y >= c.y && x < c.x + c.w && y < c.y + c.h);
  if (hit.some((c) => c.enabled === false || c.role === "password")) return;
  return { point, hit };
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const active = (f: Frame) => f.screens?.find((s) => s.display === f.display);
export function sameGeometry(a: Frame, b: Frame) {
  const sa = active(a),
    sb = active(b);
  return (
    !!a.frame &&
    !!b.frame &&
    a.display === b.display &&
    equal(a.region, b.region) &&
    equal(a.size, b.size) &&
    equal(sa?.size, sb?.size) &&
    equal(sa?.region, sb?.region)
  );
}

// Compare the actual hit area, not a whole-window perceptual score. A
// small changed button would otherwise disappear into a large background.
export function stablePatch(a: Buffer, b: Buffer, [w, h]: Point, [x, y]: Point) {
  if (a.length !== w * h * 4 || b.length !== a.length || x < 0 || y < 0 || x >= w || y >= h) return false;
  const rx = Math.max(12, Math.min(54, Math.round(w * 0.036)));
  const ry = Math.max(8, Math.min(18, Math.round(h * 0.02)));
  let pixels = 0,
    delta = 0,
    changed = 0;
  for (let j = Math.max(0, y - ry); j <= Math.min(h - 1, y + ry); j++) {
    for (let i = Math.max(0, x - rx); i <= Math.min(w - 1, x + rx); i++) {
      const k = (j * w + i) * 4;
      const diff = Math.max(
        Math.abs(a[k] - b[k]),
        Math.abs(a[k + 1] - b[k + 1]),
        Math.abs(a[k + 2] - b[k + 2]),
      );
      if (diff > 48 && Math.abs(i - x) <= 4 && Math.abs(j - y) <= 4) return false;
      delta += diff;
      changed += Number(diff > 32);
      pixels++;
    }
  }
  return pixels >= 100 && delta <= pixels * 6 && changed <= pixels * 0.018;
}

function samePatch(a: string, b: string, size: Point, point: Point) {
  if (a === b) return true;
  try {
    const decode = (jpeg: string) => {
      const image = nativeImage.createFromBuffer(Buffer.from(jpeg, "base64"));
      const { width, height } = image.getSize();
      if (width !== size[0] || height !== size[1]) throw Error("frame size");
      return image.toBitmap();
    };
    return stablePatch(decode(a), decode(b), size, point);
  } catch {
    return false;
  }
}

export function sameTarget(a: Frame, b: Frame, step: Input, id: string, local: boolean) {
  if (!sameGeometry(a, b)) return false;
  const present = (f: Frame) => f.windows?.some((w) => w.id === id && w.display === f.display);
  if (present(a) && !present(b)) return false;
  const exact = a.jpeg === b.jpeg && equal(a.elements, b.elements);
  if (!exact && !local) return false;
  const before = clickTarget(a, step),
    after = clickTarget(b, step);
  if (!before || !after) return exact && !before && !after;
  if (!equal(before, after)) return false;
  if (!exact && !samePatch(a.jpeg, b.jpeg, a.size, before.point)) return false;
  // Check the corresponding masked monitor pixels too. An occluder can
  // change what the model saw while the private capture remains identical.
  const sa = active(a),
    sb = active(b);
  if (!sa || !sb || !a.region) return exact && !a.screens && !b.screens;
  const [left, top, w, h] = sa.region;
  const [ax, ay, aw, ah] = a.region;
  const x = Math.floor(((ax - left + (before.point[0] * aw) / a.size[0]) * sa.size[0]) / w);
  const y = Math.floor(((ay - top + (before.point[1] * ah) / a.size[1]) * sa.size[1]) / h);
  if (!(x >= 0 && x < sa.size[0] && y >= 0 && y < sa.size[1])) return false;
  return samePatch(sa.jpeg, sb.jpeg, sa.size, [x, y]);
}
