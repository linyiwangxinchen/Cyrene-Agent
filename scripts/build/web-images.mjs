// One-off asset preparation, not part of a build. Originals remain available
// to the native app, exported messages and third-party sticker tools.
import { createRequire } from "node:module";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
// Use the libvips already installed with the workspace. Only the derived WebP
// files are needed to build either target.
const sharp = require(path.join(root, "node_modules/.pnpm/node_modules/sharp"));
const renderer = path.join(root, "src/renderer");
const targets = [];
for (const prefix of ["public", "react/assets", "react/avatars"]) {
  for (const name of await readdir(path.join(renderer, prefix), { recursive: true })) {
    const file = prefix + "/" + name.replaceAll("\\", "/");
    if (!/\.(?:png|jpg)$/i.test(file)) continue;
    if (/^public\/(?:avatars|context-usage|stickers|icons)\//.test(file)) {
      if ((await stat(path.join(renderer, file))).size < 200_000 && !file.endsWith("sticker-picker.png")) continue;
      targets.push([file, file.includes("stickers/") ? 512 : 256]);
    } else if (/^react\/(?:avatars\/|assets\/(?:characters\/|welcome\/|status-moods\/|status-float\/|moments\.|new\.))/.test(file)) {
      // Navigation icons render at 22–38px. Some moods double as an 84px
      // illustration on the decision panel; preserve that larger usage.
      const bound = /\/(?:moments|new|思考强度)\.png$/.test(file) ? 88
        : file.endsWith("/温柔.png") ? 192
        : file.includes("/avatars/") ? 256
        : file.includes("welcome/") ? 480 : 320;
      targets.push([file, bound]);
    }
  }
}
targets.push(["public/cyrene-welcome.png", 1500], ["public/loading.png", 512]);
const stickers = [];
let before = 0, after = 0;
for (const [file, bound] of targets.sort()) {
  const target = file.replace(/\.\w+$/, ".webp");
  const source = await readFile(path.join(renderer, file));
  const input = sharp(source);
  const meta = await input.metadata();
  assert(!meta.pages || meta.pages === 1, "animated original: " + file);
  const bytes = await input.resize({ width: bound, height: bound, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 90, alphaQuality: 100, smartSubsample: true, effort: 5 }).toBuffer();
  const output = await sharp(bytes).metadata();
  // libwebp omits a redundant channel when every pixel is fully opaque.
  if (meta.hasAlpha && !output.hasAlpha) assert((await sharp(source).stats()).isOpaque, file);
  assert(output.width <= bound && output.height <= bound);
  assert(bytes.length < source.length, file);
  before += source.length;
  after += bytes.length;
  await writeFile(path.join(renderer, target), bytes);
  if (file.startsWith("public/stickers/")) stickers.push(path.basename(file));
}
await writeFile(path.join(renderer, "sticker-thumbnails.json"), JSON.stringify(stickers.sort(), null, 2) + "\n");
console.log({ count: targets.length, before, after, stickers: stickers.length });
