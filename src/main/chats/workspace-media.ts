import { extname } from "node:path";
import { isWorkspaceImage, type WorkspaceMediaMime } from "../../shared/workspace-files-types";

// 文件名只选择候选解码器，不能指定返回 MIME。
/** SVG 仍按文本读取，经既有 SVG 消毒器处理后交给 img，绝不作为 HTML 打开。 */
export function detectWorkspaceMedia(file: string, head: Buffer): WorkspaceMediaMime | undefined {
  const ext = extname(file).toLowerCase();
  const signature = (offset: number, text: string) => head.toString("latin1", offset, offset + text.length) === text;
  if (isWorkspaceImage(file)) {
    if (signature(0, "\xff\xd8\xff")) return "image/jpeg";
    if (signature(0, "\x89PNG\r\n\x1a\n")) return "image/png";
    if (signature(0, "GIF87a") || signature(0, "GIF89a")) return "image/gif";
    if (signature(0, "RIFF") && signature(8, "WEBP")) return "image/webp";
    if (signature(0, "BM") && head.length >= 26) return "image/bmp";
    if (signature(0, "\x00\x00\x01\x00") && head.length >= 22 && head.readUInt16LE(4) > 0) return "image/x-icon";
    if (signature(4, "ftyp") && (signature(8, "avif") || signature(8, "avis"))) return "image/avif";
    return;
  }
  if (ext === ".wav" && signature(0, "RIFF") && signature(8, "WAVE")) return "audio/wav";
  if (ext === ".mp3" && (signature(0, "ID3") || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0))) return "audio/mpeg";
  if (ext === ".flac" && signature(0, "fLaC")) return "audio/flac";
  if (signature(0, "OggS")) {
    if (ext === ".ogv") return "video/ogg";
    if ([".oga", ".ogg", ".opus"].includes(ext)) return "audio/ogg";
  }
  if (signature(4, "ftyp")) {
    if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
    if (ext === ".m4a") return "audio/mp4";
  }
  if (signature(0, "\x1a\x45\xdf\xa3")) {
    if (ext === ".webm") return "video/webm";
    if (ext === ".weba") return "audio/webm";
  }
  return;
}
