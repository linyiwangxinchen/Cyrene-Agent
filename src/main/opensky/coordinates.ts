import type { Frame } from "../freefall/freefall-client";
type Geometry = Pick<Frame, "region" | "size">;
type XY = [number, number];

// Physical pixels only. Mirror the native Freefall Mapping::to_global and
// WinInput::drive/background: choose the pixel containing the sample centre.
// Electron's DIP conversion is exclusively for positioning the overlay.
export function physicalPoint({ region, size }: Geometry, [x, y]: XY): XY | undefined {
  if (
    !region ||
    !size.every((n) => Number.isInteger(n) && n > 0) ||
    ![x, y].every(Number.isInteger) ||
    x < 0 ||
    y < 0 ||
    x >= size[0] ||
    y >= size[1]
  )
    return;
  const [left, top, w, h] = region;
  if (!region.every(Number.isFinite) || w <= 0 || h <= 0) return;
  return [Math.floor(left + (x + 0.5) * (w / size[0])), Math.floor(top + (y + 0.5) * (h / size[1]))];
}
export function imagePoint({ region, size }: Geometry, [x, y]: XY): XY | undefined {
  if (!region || !size.every((n) => Number.isInteger(n) && n > 0) || ![x, y].every(Number.isFinite)) return;
  const [left, top, w, h] = region;
  if (
    !region.every(Number.isFinite) ||
    w <= 0 ||
    h <= 0 ||
    x < left ||
    y < top ||
    x >= left + w ||
    y >= top + h
  )
    return;
  return [Math.floor(((x - left) * size[0]) / w), Math.floor(((y - top) * size[1]) / h)];
}
