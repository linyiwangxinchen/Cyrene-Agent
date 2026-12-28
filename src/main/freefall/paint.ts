import { nativeImage } from "electron";
import type { Frame } from "./freefall-client";

// Ignore unrelated changes such as the clock, caret or a toolbar tooltip.
// Require contrast changes at several points along the stroke itself.
export function strokeChanged(before: Frame, after: Frame, [x1, y1, x2, y2]: number[]) {
  if (before.jpeg === after.jpeg || before.size.join() !== after.size.join()) return false;
  const [width, height] = before.size;
  const images = [before, after].map((f) => nativeImage.createFromBuffer(Buffer.from(f.jpeg, "base64")));
  if (images.some((image) => image.getSize().width !== width || image.getSize().height !== height))
    return false;
  const [a, b] = images.map((img) => img.toBitmap());
  let changed = 0;
  for (let i = 0; i <= 12; i++) {
    const x = Math.round(x1 + ((x2 - x1) * i) / 12),
      y = Math.round(y1 + ((y2 - y1) * i) / 12);
    check: for (let yy = Math.max(0, y - 3); yy <= Math.min(y + 3, height - 1); yy++) {
      for (let xx = Math.max(0, x - 3); xx <= Math.min(x + 3, width - 1); xx++) {
        const off = (yy * width + xx) * 4;
        if (Math.max(...[0, 1, 2].map((c) => Math.abs(a[off + c] - b[off + c]))) > 24) {
          changed++;
          break check;
        }
      }
    }
  }
  return changed >= 3;
}
