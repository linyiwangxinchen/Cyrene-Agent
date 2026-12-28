import { previewAddress, publicCatalog, publicPreview } from "./public-preview";
import type { ResearchResult } from "./desktop-research";

// Public character list used by the desktop version of the publisher's site.
// Match an exact title locally. Never use HTML, scripts or model-supplied URLs.
const list = "https://act-api-takumi-static.mihoyo.com/content_v2_user/app/16471662a82d418a/getContentList";

export function matchArtwork(data: unknown, subject: string, field: "732_1" | "732_15" = "732_1") {
  const rows = (data as { data?: { list?: unknown } })?.data?.list;
  if (!Array.isArray(rows)) return;
  const matches = rows.filter((row) => row?.sTitle === subject && typeof row.sExt === "string");
  if (matches.length !== 1) return;
  try {
    const media = JSON.parse(matches[0].sExt)?.[field]?.[0]?.url;
    if (typeof media !== "string") return;
    const url = previewAddress(media);
    if (
      url?.hostname === "fastcdn.mihoyo.com" &&
      /^\/content-v2\/hk4e\/\d+\/[\w-]+\.(png|jpg|jpeg)$/i.test(url.pathname) &&
      !url.search
    )
      return url;
  } catch {
    /* Website format changed: use ordinary search. */
  }
}

export async function characterArt(
  subject: string,
  signal: AbortSignal,
  fullLength = false,
): Promise<ResearchResult | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(12000)]);
  for (let page = 1; page <= 2; page++) {
    const url = new URL(list);
    url.search = new URLSearchParams({
      iAppId: "43",
      iChanId: "732",
      iPageSize: "100",
      iPage: String(page),
      sLangKey: "zh-cn",
    }).toString();
    const data = await publicCatalog(url, deadline);
    // The landscape art is frequently a close-up. Prefer the publisher's
    // vertical artwork for a full-length request, if it exists.
    const portrait = fullLength && matchArtwork(data, subject, "732_15");
    const address = portrait || matchArtwork(data, subject);
    if (!address) {
      const total = (data as { data?: { iTotal?: number } })?.data?.iTotal;
      if (!total || total <= page * 100) return;
      continue;
    }
    const image = await publicPreview(address, deadline, false);
    deadline.throwIfAborted();
    if (!image) return;
    return {
      origin: "publisher",
      notes: ["参考图 1 来自《原神》官网角色目录，名称与「" + subject + "」一致。请核对作品和外观。"],
      images: [image],
      sources: [address.href],
    };
  }
}
