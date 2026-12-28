import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import { nativeImage } from "electron";

// Search snippets and preview tags are untrusted. Fetch at most a single
// static preview per hit, without a browser, redirects, cookies or credentials.
export function previewAddress(raw: string) {
  try {
    const url = new URL(raw);
    if (
      url.href.length > 2048 ||
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      !url.hostname.includes(".") ||
      isIP(url.hostname) ||
      !/^[a-z0-9.-]+$/.test(url.hostname) ||
      /(?:\.local|\.localhost|\.internal|\.lan|\.home|\.arpa|\.)$/.test(url.hostname)
    )
      return;
    url.hash = "";
    return url;
  } catch {
    return;
  }
}
export function publicV4(ip: string) {
  if (isIP(ip) !== 4) return false;
  const [a, b, c] = ip.split(".").map(Number);
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
async function getPreview(url: URL, signal: AbortSignal, mode: "preview" | "image" | "catalog") {
  if (!previewAddress(url.href)) throw Error("无效的公开资料地址");
  signal.throwIfAborted();
  const address = await lookup(url.hostname, { family: 4 });
  if (!publicV4(address.address)) throw Error("非公网地址");
  signal.throwIfAborted();
  return new Promise<{ data: Buffer; html: boolean }>((resolve, reject) => {
    const req = get(
      url,
      {
        agent: false,
        signal,
        family: 4,
        // Pin the checked address, but keep the hostname for TLS and Host.
        lookup: (_host, _opts, callback) => callback(null, address.address, 4),
        headers: {
          Accept:
            mode === "catalog"
              ? "application/json"
              : mode === "image"
                ? "image/png,image/jpeg"
                : "text/html,image/png,image/jpeg",
        },
      },
      (res) => {
        const mime = res.headers["content-type"]?.split(";")[0].trim().toLowerCase();
        const html = mode === "preview" && mime === "text/html";
        const cap = mode === "catalog" ? 768 * 1024 : html ? 256 * 1024 : 5 * 1024 * 1024;
        if (
          res.statusCode !== 200 ||
          (mode === "catalog"
            ? mime !== "application/json"
            : !html && mime !== "image/jpeg" && mime !== "image/png") ||
          (!html && Number(res.headers["content-length"]) > cap)
        ) {
          res.destroy();
          reject(Error("无可用预览"));
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on("data", (bytes: Buffer) => {
          size += bytes.length;
          if (size > cap) {
            if (html) resolve({ data: Buffer.concat([...parts, bytes], cap), html });
            else reject(Error("参考图过大"));
            res.destroy();
          } else parts.push(bytes);
        });
        res.on("end", () => resolve({ data: Buffer.concat(parts), html }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
  });
}
export async function publicCatalog(url: URL, signal: AbortSignal): Promise<unknown> {
  const result = await getPreview(url, signal, "catalog");
  signal.throwIfAborted();
  return JSON.parse(result.data.toString("utf8"));
}
export function pageImage(html: string, page: URL) {
  for (const tag of html.match(/<meta\s[^>]{1,3072}>/gi) ?? []) {
    if (!/\s(?:property|name)\s*=\s*["'](?:og:image(?::secure_url)?|twitter:image(?::src)?)["']/i.test(tag))
      continue;
    const raw = tag.match(/\scontent\s*=\s*["']([^"']+)["']/i)?.[1];
    if (!raw) continue;
    try {
      const image = previewAddress(new URL(raw.replaceAll("&amp;", "&"), page).href);
      if (image) return image;
    } catch {
      continue;
    }
  }
}
// Reject huge images before handing any remote bytes to the native decoder.
export function boundedPicture(buf: Buffer) {
  const valid = (w: number, h: number) =>
    Math.min(w, h) >= 100 && w * h <= 16000000 && Math.max(w, h) <= 8000;
  if (buf.length < 24) return false;
  if (buf.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" && buf.toString("ascii", 12, 16) === "IHDR")
    return valid(buf.readUInt32BE(16), buf.readUInt32BE(20));
  if (buf.readUInt16BE(0) !== 0xffd8) return false;
  for (let pos = 2; pos + 9 < buf.length && buf[pos] === 0xff;) {
    const tag = buf[pos + 1],
      len = buf.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > buf.length || tag === 0xda || tag === 0xd9) return false;
    if ([0xc0, 0xc1, 0xc2].includes(tag))
      return len >= 8 && valid(buf.readUInt16BE(pos + 7), buf.readUInt16BE(pos + 5));
    pos += len + 2;
  }
  return false;
}
export async function publicPreview(url: URL, signal: AbortSignal, canReadPage: boolean) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(7500)]);
  let result = await getPreview(url, limit, canReadPage ? "preview" : "image");
  if (result.html) {
    const image = pageImage(result.data.toString("utf8"), url);
    if (!image) return;
    result = await getPreview(image, limit, "image");
  }
  limit.throwIfAborted();
  if (!boundedPicture(result.data)) return;
  const image = nativeImage.createFromBuffer(result.data);
  if (image.isEmpty()) return;
  const { width, height } = image.getSize();
  return Math.max(width, height) > 1400
    ? image.resize(width > height ? { width: 1400 } : { height: 1400 })
    : image;
}
