import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { open, writeFile, mkdtemp, unlink, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate as idle, setTimeout as delay } from "node:timers/promises";
import { clientEnv } from "./freefall-runtime";
import { colorPencil, paintMarks, type Mark, type ColorPlan } from "./color-pencil";
import { page } from "./pencil";

const { width: w, height: h } = page;
const fileSize = 54 + w * h * 3;
export const passes = ["轮廓", "底色", "交叉排线", "精描"];
export type ColorTarget = { paint: string; folder: string; helper: string; beforeOpen?: () => Promise<void> };
export function newSheet() {
  const data = Buffer.alloc(fileSize);
  data.write("BM");
  data.writeUInt32LE(fileSize, 2);
  data.writeUInt32LE(54, 10);
  data.writeUInt32LE(40, 14);
  data.writeUInt32LE(w, 18);
  data.writeUInt32LE(h, 22);
  data.writeUInt16LE(1, 26);
  data.writeUInt16LE(24, 28);
  data.writeUInt32LE(w * h * 3, 34);
  return data.fill(255, 54);
}
export function bitmap(data: Buffer) {
  if (
    data.length !== fileSize ||
    data.toString("ascii", 0, 2) !== "BM" ||
    data.readUInt32LE(10) !== 54 ||
    data.readUInt32LE(18) !== w ||
    data.readUInt32LE(22) !== h ||
    data.readUInt16LE(28) !== 24 ||
    data.readUInt32LE(30) !== 0
  )
    throw Error("画稿格式或尺寸有变化，已停止");
  const pixels = Buffer.alloc(w * h * 4, 255);
  for (let i = 0; i < w * h; i++) {
    const j = 54 + ((h - 1 - Math.floor(i / w)) * w + (i % w)) * 3;
    pixels[i * 4] = data[j];
    pixels[i * 4 + 1] = data[j + 1];
    pixels[i * 4 + 2] = data[j + 2];
  }
  return pixels;
}

async function readPage(file: string) {
  const handle = await open(file, "r");
  try {
    const stat = await handle.stat(),
      bytes = Buffer.alloc(fileSize);
    if (
      !stat.isFile() ||
      stat.size !== fileSize ||
      (await handle.read(bytes, 0, fileSize, 0)).bytesRead !== fileSize
    )
      throw Error("无法读取画稿");
    return bitmap(bytes);
  } finally {
    await handle.close();
  }
}

// Sort marks in a serpentine sweep. The helper consumes only the pixel
// deltas and the tip's position, with no commands or paths from the model.
export async function colorFrames(marks: Mark[], signal: AbortSignal) {
  signal.throwIfAborted();
  if (!marks.length) throw Error("这一遍没有可用笔迹，请换一张轮廓清楚的参考图");
  const rank = ({ points: [x, y] }: Mark) => {
    const a = Math.floor(x / 38),
      b = Math.floor(y / 33);
    return b * 20 + (b % 2 === 0 ? a : 19 - a);
  };
  marks.sort((a, b) => rank(a) - rank(b));
  const sheet = new Uint8Array(w * h * 4),
    frames: Buffer[] = [];
  let from = 0;
  for (let i = 1; i <= 240; i++) {
    if (i % 12 === 1) await idle(undefined, { signal });
    const to = Math.ceil((i * marks.length) / 240),
      changed = new Set<number>();
    paintMarks(marks.slice(from, to), sheet, changed);
    from = to;
    const data = Buffer.alloc(8 + changed.size * 8),
      path = marks[to - 1].points;
    data.writeUInt16LE(path[path.length - 2]);
    data.writeUInt16LE(path[path.length - 1], 2);
    data.writeUInt32LE(changed.size, 4);
    let j = 8;
    for (const p of changed) {
      const a = 4 * p;
      data.writeUInt32LE(p, j);
      data[j + 4] = sheet[a + 2];
      data[j + 5] = sheet[a + 1];
      data[j + 6] = sheet[a];
      data[j + 7] = sheet[a + 3];
      j += 8;
    }
    frames.push(data);
  }
  return { frames: Buffer.concat(frames), sheet };
}

// Verify only the owned document, never capture the desktop. Limits allow
// for small rounding differences in Paint's premultiplied alpha conversion.
export function matchesPass(before: Buffer, after: Buffer, sheet: Uint8Array) {
  if (before.length !== w * h * 4 || after.length !== before.length || sheet.length !== before.length)
    return false;
  let changed = 0;
  for (let i = 0; i < sheet.length; i += 4) {
    const opacity = sheet[i + 3] / 255;
    for (let c = 0; c < 3; c++) {
      const a = before[i + c],
        b = after[i + c],
        expected = a * (1 - opacity) + opacity * sheet[i + 2 - c];
      if (Math.abs(expected - b) > (opacity ? 14 : 6)) return false;
      if (opacity && Math.abs(a - b) > 6) changed++;
    }
  }
  return changed > 0;
}

async function applyPass(helper: string, id: string, bytes: Buffer, signal: AbortSignal, opening: boolean) {
  const temp = await mkdtemp(join(tmpdir(), "cyrene-color-"));
  try {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(helper, opening ? [id, "--new-document"] : [id], {
        windowsHide: true,
        shell: false,
        stdio: ["pipe", "ignore", "ignore"],
        signal,
        timeout: 60000,
        env: { ...clientEnv(), TMP: temp, TEMP: temp },
      });
      const fail = () =>
        reject(Error("绘制已停止。请保持新版 Windows 11 画图在前台，使用 100% 缩放并留出完整画布。"));
      child.once("error", fail);
      child.once("close", (code) => {
        if (code === 0) return resolve();
        if (code === 601) return reject(Error("新画稿不在前台，已停笔。请保持画图窗口可见。"));
        fail();
      });
      child.stdin.on("error", () => {}); // early exit is reported by the process
      child.stdin.end(bytes);
    });
  } finally {
    await unlink(join(temp, "Cyrene-" + id + ".png")).catch(() => {});
    await rmdir(temp).catch(() => {});
  }
}

// The only writable document is a fresh BMP we own. Never reapply a pass
// after an uncertain result, and re-read before and after every import.
export function nativeCanvas(target: ColorTarget, signal: AbortSignal) {
  const id = randomUUID().replaceAll("-", ""),
    file = join(target.folder, "Cyrene-" + id + ".bmp");
  if (!/^[A-Za-z]:\\/.test(file)) throw Error("请使用本地图片文件夹");
  const blank = newSheet();
  let pixels = bitmap(blank);
  let opened = false;
  return {
    async apply(marks: Mark[], ready: () => void) {
      const { frames, sheet } = await colorFrames(marks, signal);
      signal.throwIfAborted();
      const opening = !opened;
      if (!opened) {
        await target.beforeOpen?.();
        signal.throwIfAborted();
        await writeFile(file, blank, { flag: "wx" });
        signal.throwIfAborted();
        await new Promise<void>((ok, fail) => {
          const proc = spawn(target.paint, [file], { windowsHide: false, shell: false, stdio: "ignore" });
          proc.once("spawn", () => {
            proc.unref();
            ok();
          });
          proc.once("error", () => fail(Error("未能打开 Windows 画图")));
        });
        opened = true;
        await delay(1800, undefined, { signal });
      }
      if (!(await readPage(file)).equals(pixels)) throw Error("画稿已被改动，已停止");
      signal.throwIfAborted();
      ready();
      await applyPass(target.helper, id, frames, signal, opening);
      await delay(300, undefined, { signal });
      const next = await readPage(file);
      if (!matchesPass(pixels, next, sheet)) throw Error("没有核对到预期的笔迹，已停止");
      signal.throwIfAborted();
      pixels = next;
      return next;
    },
  };
}

export async function drawColor(
  target: ColorTarget,
  rgba: Uint8Array,
  plan: ColorPlan,
  signal: AbortSignal,
  progress: (message: string, step?: string) => void,
  review: (page: Buffer, stage: number) => Promise<unknown>,
) {
  signal.throwIfAborted();
  const steps = Object.values(colorPencil(rgba, plan));
  const count = steps.reduce((sum, marks) => sum + marks.length, 0);
  if (steps.some((m) => !m.length)) throw Error("请换一张轮廓更清楚的参考图");
  const canvas = nativeCanvas(target, signal);
  for (const [i, marks] of steps.entries()) {
    const stage = passes[i];
    progress("准备" + stage);
    const pixels = await canvas.apply(marks, () =>
      progress(stage + " · " + (i + 1) + "/4，请保持画图在前台", stage),
    );
    marks.length = 0;
    progress("核对" + stage);
    signal.throwIfAborted();
    const check = await review(pixels, i + 1);
    signal.throwIfAborted();
    if (
      !check ||
      typeof check !== "object" ||
      !("status" in check) ||
      check.status !== (i === 3 ? "done" : "continue")
    )
      throw Error(
        "模型未确认本轮画稿。" +
          (check && typeof check === "object" && "reason" in check
            ? String(check.reason).slice(0, 200)
            : "已暂停绘制。"),
      );
    if (i === 3)
      return (
        "已完成四遍彩铅，共 " +
        count +
        " 笔，画稿已存到图片文件夹。" +
        ("reason" in check ? String(check.reason).slice(0, 360) : "")
      );
  }
  throw Error("画稿未完成");
}
