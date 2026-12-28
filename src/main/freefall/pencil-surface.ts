import { openPencil } from "./pencil-client";
import { nativeCanvas, bitmap, newSheet, type ColorTarget } from "./paint-color";
import type { Stroke } from "./pencil";

export type PaperTarget =
  | string
  | {
      background?: string;
      foreground: () => Promise<ColorTarget>;
    };

export async function openPaper(target: PaperTarget, signal: AbortSignal) {
  const exe = typeof target === "string" ? target : target.background;
  if (exe) {
    let app: ReturnType<typeof openPencil> | undefined;
    try {
      app = openPencil(exe, signal);
      const blank = await app.draw([], 0);
      signal.throwIfAborted();
      return { blank, draw: app.draw, release: app.release, batchSize: 96 };
    } catch (error) {
      app?.release();
      signal.throwIfAborted();
      if (typeof target === "string") throw error;
    }
  }
  // Only the blank-paper handshake can fall back. A failed stroke may
  // already be visible, so there is deliberately no retry inside draw().
  if (typeof target === "string") throw Error("找不到独立画图组件");
  let canvas: ReturnType<typeof nativeCanvas> | undefined;
  return {
    blank: bitmap(newSheet()),
    batchSize: 15000, // one verified import per layer, never per stroke
    async draw(paths: Stroke[], shade: number) {
      signal.throwIfAborted();
      canvas ??= nativeCanvas(await target.foreground(), signal);
      return canvas.apply(
        paths.map((points) => ({ points, color: [shade, shade, shade], opacity: 255 })),
        () => signal.throwIfAborted(),
      );
    },
    release() {},
  };
}
