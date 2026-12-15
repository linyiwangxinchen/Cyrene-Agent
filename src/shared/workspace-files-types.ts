// 会话工作区只读文件接口的共享类型（主进程 IPC ↔ preload ↔ 渲染层）。
// 错误只回传 code，展示文案由渲染层按 i18n 映射；error 字段仅存放意外错误的原始信息。

/** 目录列表条目 */
export interface WorkspaceFileEntry {
  name: string;
  /** 相对工作区根的路径（统一用 / 分隔，根目录为空字符串） */
  relPath: string;
  isDir: boolean;
}

/** 工作区文件接口错误码 */
export type WorkspaceFileErrorCode =
  /** 会话未绑定工作区 */
  | "NO_WORKSPACE"
  /** 路径越出工作区根（含 symlink 越界） */
  | "OUT_OF_ROOT"
  /** 路径不存在或不可访问 */
  | "NOT_FOUND"
  /** 读取目标是目录 */
  | "IS_DIRECTORY"
  /** 文件超过预览大小上限 */
  | "TOO_LARGE"
  | "DOCUMENT_TOO_LARGE"
  | "MEDIA_TOO_LARGE"
  | "INVALID_MEDIA"
  /** 非文本或暂不支持预览的二进制文件 */
  | "BINARY"
  /** 列目录失败 */
  | "LIST_FAILED"
  /** 读文件失败 */
  | "READ_FAILED";

export type WorkspaceListResult =
  | { ok: true; entries: WorkspaceFileEntry[]; truncated?: boolean }
  | { ok: false; code: WorkspaceFileErrorCode; error?: string };

export type WorkspaceMediaMime =
  | "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/bmp" | "image/x-icon" | "image/avif"
  | "audio/mpeg" | "audio/wav" | "audio/ogg" | "audio/flac" | "audio/mp4"
  | "video/mp4" | "video/webm" | "audio/webm" | "video/ogg";

export const WORKSPACE_MEDIA_MAX_MIB = 16;

/** 隐藏媒体标签时释放大块内容，下次显示时再从已绑定工作区读取。 */
export function isWorkspaceImage(file: string): boolean {
  return /\.(?:jpe?g|jfif|jpe|pjpeg|a?png|gif|webp|avif|bmp|ico)$/i.test(file);
}
export function isWorkspaceMedia(file: string): boolean {
  return isWorkspaceImage(file) || /\.(?:wav|mp3|ogg|oga|opus|ogv|flac|mp4|m4v|m4a|webm|weba)$/i.test(file);
}

export function isWorkspaceOffice(file: string): boolean {
  return /\.(?:docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|ppsx|ppsm|potx|potm)$/i.test(file);
}

/** Office 预览只传输提取出的纯文本。不包含原文件、公式、HTML、关系地址或可执行对象。 */
export type WorkspaceDocumentBlock =
  | { kind: "paragraph" | "heading"; text: string }
  | { kind: "table"; rows: string[][] };

export interface WorkspaceDocumentPreview {
  kind: "word" | "sheets" | "slides";
  sections: Array<{ title?: string; blocks: WorkspaceDocumentBlock[] }>;
  truncated: boolean;
}

export type WorkspaceReadResult =
  | { ok: true; content: string; size: number; media?: undefined; document?: WorkspaceDocumentPreview }
  | { ok: true; media: { mime: WorkspaceMediaMime; base64: string }; size: number }
  | { ok: false; code: WorkspaceFileErrorCode; error?: string };
