import { isUtf8 } from "node:buffer";
import { isWorkspaceMedia, isWorkspaceOffice } from "../../shared/workspace-files-types";

/** 文件树、变更基线、写入结果与历史快照必须使用相同的二进制边界。 */
export function isBinaryFileName(name: string): boolean {
  return isWorkspaceMedia(name) || isWorkspaceOffice(name)
    || /\.(?:doc|xls|xlsb|ppt|pps|wps|et|dps|pdf|od[stpg]|epub|rtf|pages|numbers|keynote|zip|rar|7z|gz|tgz|bz2|zst|xz|tar|jar|apk|exe|dll|so|dylib|msi|bin|class|wasm|pyc|sqlite3?|db|parquet|npy|psd|heic|tiff?|woff2?|ttf|otf|avi|mov|mkv)$/i.test(name);
}

export function isBinaryContent(name: string, bytes: Buffer): boolean {
  if (isBinaryFileName(name) || bytes.includes(0) || !isUtf8(bytes)) return true;
  const head = bytes.subarray(0, 8192).toString("latin1");
  return /^(?:%PDF-|PK[\x03\x05\x07][\x04\x06\x08]|Rar!|GIF8[79]a|RIFF....(?:WEBP|WAVE|AVI ))/.test(head)
    || /[\x01-\x08\x0e-\x1a\x1c-\x1f]/.test(head);
}
