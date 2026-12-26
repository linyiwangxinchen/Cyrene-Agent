import { lstat } from "node:fs/promises";
import path from "node:path";
import type { Stats } from "node:fs";

type Coding = "br" | "gzip" | "identity";
const siblings = { br: ".br", gzip: ".gz" };
const compressible = /\.(?:m?js|css|html|svg|json)$/i;

// Prefer Brotli on a tie. Without explicit preferences, identity is a fallback.
// A wildcard never overrides an explicit exclusion (for example br;q=0).
function encodings(header: string, canCompress: boolean): Coding[] {
  const quality = new Map<string, number>();
  for (const part of header.toLowerCase().split(",")) {
    const [coding, ...parameters] = part.trim().split(/\s*;\s*/);
    if (!coding) continue;
    const q = parameters[0]?.match(/^q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/);
    quality.set(coding, !parameters.length ? 1 : q && parameters.length === 1 ? Number(q[1]) : 0);
  }
  const score = (coding: Coding) => quality.get(coding) ??
    (coding === "identity" ? (quality.get("*") === 0 ? 0 : 0.0001) : quality.get("*") ?? 0);
  const available: Coding[] = canCompress ? ["br", "gzip", "identity"] : ["identity"];
  return available.filter(coding => score(coding) > 0).sort((a, b) => score(b) - score(a));
}

export async function staticRepresentation(original: string, info: Stats, header = "") {
  for (const encoding of encodings(header, compressible.test(original))) {
    if (encoding === "identity") return { file: original, info, encoding };
    const file = original + siblings[encoding];
    const variant = await lstat(file).catch(() => undefined);
    // A development build or a partial deployment may only have the original.
    if (variant?.isFile() && variant.mtimeMs >= info.mtimeMs) return { file, info: variant, encoding };
  }
  return undefined;
}

export function staticCacheControl(root: string, file: string) {
  const relative = path.relative(root, file).split(path.sep).join("/");
  if (/^assets\/.+[.-][\w-]{8,}\.[^.]+$/.test(relative)) return "public, max-age=31536000, immutable";
  if (/^(?:avatars|stickers|icons|context-usage)\/.+\.(?:webp|png|svg|jpe?g|gif|avif|ico)$/i.test(relative)) {
    return "public, max-age=86400, stale-while-revalidate=604800";
  }
  return "no-cache";
}
