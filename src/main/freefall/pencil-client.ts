import { spawn } from "node:child_process";
import { page, type Stroke } from "./pencil";

const length = page.width * page.height * 4;

export function strokePacket(paths: Stroke[], shade: number) {
  if (!Number.isInteger(shade) || shade < 0 || shade > 220 || paths.length > 512) throw Error("笔画批次无效");
  const parts: Buffer[] = [];
  for (const points of paths) {
    if (points.length < 4 || points.length % 2 || points.length > 2048) throw Error("笔画长度无效");
    const buf = Buffer.alloc(4 + points.length * 2);
    buf.writeUInt16LE(points.length / 2, 0);
    buf.writeUInt16LE(shade, 2);
    for (const [i, p] of points.entries()) {
      if (!Number.isInteger(p) || p < 0 || p >= (i % 2 ? page.height : page.width))
        throw Error("笔画超出画纸");
      buf.writeUInt16LE(p, 4 + i * 2);
    }
    parts.push(buf);
  }
  return Buffer.concat([...parts, Buffer.alloc(4)]);
}

export function visibleInk(before: Buffer, after: Buffer, paths: Stroke[]) {
  if (before.length !== length || after.length !== length) return false;
  for (const coords of paths)
    for (let i = 0; i < coords.length; i += 2) {
      const off = (coords[i + 1] * page.width + coords[i]) * 4;
      if (after[off] < 215 && before[off] - after[off] > 16) return true;
    }
  return false;
}

export function openPencil(exe: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { SystemRoot, TEMP, TMP } = process.env;
  const app = spawn(exe, ["--pencil"], {
    detached: true,
    windowsHide: true,
    env: { SystemRoot, TEMP, TMP },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let pending: { receive: (data: Buffer) => void; fail: () => void } | undefined;
  let closed = false;
  const died = () => {
    closed = true;
    pending?.fail();
  };
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal.removeEventListener("abort", release);
    died();
    // EOF gives the user the real editable document, including on cancellation.
    app.stdin.end();
    app.stdout.destroy();
    app.stderr.destroy();
    app.unref();
  };
  app.on("error", died);
  app.on("exit", died);
  app.stdout.on("error", died);
  app.stdin.on("error", died);
  app.stdout.on("data", (chunk: Buffer) => pending?.receive(chunk));
  app.stderr.resume();
  signal.addEventListener("abort", release, { once: true });
  const draw = (paths: Stroke[], shade: number) => {
    signal.throwIfAborted();
    const packet = strokePacket(paths, shade);
    if (closed || pending) throw Error("画图已关闭或正在绘制");
    return new Promise<Buffer>((resolve, reject) => {
      const data = Buffer.alloc(length);
      let offset = 0;
      function cleanup() {
        clearTimeout(timer);
        pending = undefined;
      }
      function fail() {
        cleanup();
        reject(Error("独立画图没有返回完整画面"));
      }
      const timer = setTimeout(fail, 15000);
      pending = {
        fail,
        receive(chunk) {
          if (offset + chunk.length > length) {
            fail();
            return;
          }
          offset += chunk.copy(data, offset);
          if (offset === length) {
            cleanup();
            resolve(data);
          }
        },
      };
      app.stdin.write(packet);
    });
  };
  return { draw, release, pid: app.pid };
}
