// workspace-files 安全边界测试：越界拒绝（含 symlink）、大小上限、二进制识别、隐藏文件过滤。

import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listDirectory, readFile } from "./workspace-files-ipc";

let root: string;
let outside: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "cyrene-wsfiles-"));
  outside = mkdtempSync(join(tmpdir(), "cyrene-wsfiles-out-"));
  // 工作区内结构：src/app.ts、README.md、.hidden（应被过滤）、子目录 src
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "app.ts"), "const x = 1;\n");
  writeFileSync(join(root, "README.md"), "# hello\n");
  writeFileSync(join(root, ".hidden"), "secret");
  // 越界材料：外部文件 + 指向外部的 symlink
  writeFileSync(join(outside, "secret.txt"), "top secret");
  try {
    symlinkSync(join(outside, "secret.txt"), join(root, "leak.txt"));
  } catch {
    // Windows 无符号链接权限时跳过 symlink 用例（.. 直接越界用例仍覆盖）
  }
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("listDirectory 安全边界", () => {
  it("根目录：隐藏文件被过滤，目录优先排序", async () => {
    const result = await listDirectory(root, "");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const names = result.entries.map((e) => e.name);
    expect(names).toContain("src");
    expect(names).toContain("README.md");
    expect(names).not.toContain(".hidden");
    // 目录排在文件前
    expect(result.entries[0].name).toBe("src");
  });

  it("子目录列出内容并返回相对路径", async () => {
    const result = await listDirectory(root, "src");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries[0].relPath).toBe("src/app.ts");
  });

  it("绝对路径注入与 .. 越界被拒绝", async () => {
    const abs = await listDirectory(root, "C:/Windows");
    expect(abs.ok).toBe(false);
    if (!abs.ok) expect(["OUT_OF_ROOT", "NOT_FOUND"]).toContain(abs.code);

    const up = await listDirectory(root, "../");
    expect(up.ok).toBe(false);
    if (!up.ok) expect(up.code).toBe("OUT_OF_ROOT");
  });

  it("不存在的路径返回 NOT_FOUND", async () => {
    const result = await listDirectory(root, "no-such-dir");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("NOT_FOUND");
  });
});

describe("readFile 安全边界", () => {
  it("读取工作区内文本文件", async () => {
    const result = await readFile(root, "src/app.ts");
    expect(result.ok).toBe(true);
    if (!result.ok || result.media) throw new Error("expected plain text");
    expect(result.content).toBe("const x = 1;\n");
  });

  it("symlink 指向工作区外被拒绝（OUT_OF_ROOT）", async () => {
    let symlinkExists = true;
    try {
      symlinkExists = (await import("node:fs")).existsSync(join(root, "leak.txt"));
    } catch {
      symlinkExists = false;
    }
    if (!symlinkExists) return;
    const result = await readFile(root, "leak.txt");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("OUT_OF_ROOT");
  });

  it.each([
    ["photo.JPG", "ffd8ffe0", "image/jpeg"], ["photo.jfif", "ffd8ffe1", "image/jpeg"],
    ["pic.png", "89504e470d0a1a0a", "image/png"], ["still.jpeg", "89504e470d0a1a0a", "image/png"],
    ["picture.gif", "474946383961", "image/gif"], ["picture.webp", "524946460000000057454250", "image/webp"],
    ["picture.avif", "000000186674797061766966", "image/avif"], ["picture.bmp", "424d", "image/bmp"],
    ["icon.ico", "000001000100", "image/x-icon"], ["voice.wav", "524946460000000057415645", "audio/wav"],
    ["voice.mp3", "494433", "audio/mpeg"], ["clip.ogg", "4f676753", "audio/ogg"], ["voice.flac", "664c6143", "audio/flac"],
    ["video.mp4", "000000186674797069736f6d", "video/mp4"], ["video.webm", "1a45dfa3", "video/webm"],
  ])("按文件头识别 %s 并原样交付字节", async (name, signature, mime) => {
    const bytes = Buffer.concat([Buffer.from(signature, "hex"), Buffer.alloc(128)]);
    writeFileSync(join(root, name), bytes);
    expect(await readFile(root, name)).toEqual({ ok: true, media: { mime, base64: bytes.toString("base64") }, size: bytes.length });
  });

  it("媒体独立限额，拒绝伪装的 HTML、未知二进制、目录越界与超大图片", async () => {
    const name = "试图.jpg";
    writeFileSync(join(root, name), "<script>alert(1)</script>");
    expect(await readFile(root, name)).toEqual({ ok: false, code: "INVALID_MEDIA" });
    const large = Buffer.alloc(1024 * 1024 + 16);
    large.set([0xff, 0xd8, 0xff]);
    writeFileSync(join(root, name), large);
    const media = await readFile(root, name);
    expect(media.ok && media.media?.mime).toBe("image/jpeg");
    writeFileSync(join(outside, name), large);
    expect(await readFile(root, join("..", (await import("node:path")).basename(outside), name)))
      .toMatchObject({ ok: false, code: "OUT_OF_ROOT" });
    writeFileSync(join(root, name), Buffer.alloc(16 * 1024 * 1024 + 1));
    expect(await readFile(root, name)).toMatchObject({ ok: false, code: "MEDIA_TOO_LARGE" });
    writeFileSync(join(root, "doc.docx"), Buffer.from([80, 75, 3, 4, 65]));
    expect(await readFile(root, "doc.docx")).toMatchObject({ ok: false, code: "BINARY" });
  });

  it("目录返回 IS_DIRECTORY", async () => {
    const result = await readFile(root, "src");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("IS_DIRECTORY");
  });

  it("二进制文件（大量 \\0）被拒绝", async () => {
    writeFileSync(join(root, "blob.bin"), Buffer.alloc(8192, 0));
    const result = await readFile(root, "blob.bin");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("BINARY");
  });

  it("超过 1MB 的文件被拒绝", async () => {
    writeFileSync(join(root, "big.txt"), "x".repeat(1024 * 1024 + 1));
    const result = await readFile(root, "big.txt");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("TOO_LARGE");
  });
});
