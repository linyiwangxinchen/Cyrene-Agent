import { useContext, useState, type MouseEvent } from "react";
import { ExternalLink, FolderOpen } from "lucide-react";
import { useTranslation } from "../../../i18n";
import { chatStore } from "../pages/chat-page-bridge";
import { copyTextToClipboard } from "./CopyButton";
import { FileLinkContext } from "./FileLinkContext";
import { FileContextMenu, clampMenuPosition, type FileContextMenuItem } from "./FileContextMenu";
import { relativePathInsideWorkspace } from "./file-link";
import "./WorkspaceFileActions.css";

const isAbsolute = (file: string) => /^(?:[a-z]:[\\/]|[\\/])/i.test(file);

/** 绝对路径只可转换为当前工作区内的相对路径，不能把工作区外的路径交给预览器。 */
export function workspacePreviewPath(file: string, root?: string): string | null {
  const relative = isAbsolute(file) ? (root ? relativePathInsideWorkspace(file, root) : null) : file;
  if (!relative || relative === "." || relative.split(/[\\/]/).includes("..")) return null;
  return relative.replaceAll("\\", "/");
}

function absoluteName(file: string, root?: string): string | undefined {
  const value = isAbsolute(file) ? file : root && root.replace(/[\\/]+$/, "") + "/" + file;
  if (!value) return;
  return /^[a-z]:[\\/]/i.test(value) ? value.replaceAll("/", "\\") : value;
}

function useFileActions(sessionId?: string) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const web = typeof window !== "undefined" && window.__cyreneWeb;
  const perform = async (action: "open" | "reveal", file: string) => {
    setFailed(false);
    try {
      if (sessionId && (await chatStore()?.shellFile(sessionId, file, action))?.ok) return;
    } catch { /* 路径可能已移动或窗口已断开。 */ }
    setFailed(true);
  };
  return {
    perform, reset: () => setFailed(false),
    openLabel: t(web ? "fileChange.menuDownload" : "fileChange.menuOpen"),
    revealLabel: t(web ? "fileChange.menuBrowse" : "fileChange.menuReveal"),
    error: failed ? <span role="alert" className="cy-file-action-error">{t("fileChange.actionFailed")}</span> : null,
  };
}

export function WorkspaceFileActions({ sessionId, file }: { sessionId: string; file: string }) {
  const { perform, openLabel, revealLabel, error } = useFileActions(sessionId);
  return <div className="cy-workspace-file-actions">
    <button type="button" onClick={() => void perform("open", file)}><ExternalLink size={14} aria-hidden="true" />{openLabel}</button>
    <button type="button" onClick={() => void perform("reveal", file)}><FolderOpen size={14} aria-hidden="true" />{revealLabel}</button>
    {error}
  </div>;
}

export function useWorkspaceFileMenu() {
  const { t } = useTranslation();
  const { sessionId, workspaceRoot } = useContext(FileLinkContext);
  const { perform, openLabel, revealLabel, error, reset } = useFileActions(sessionId);
  const [target, setTarget] = useState<{ file: string; x: number; y: number; deleted: boolean } | null>(null);
  const open = (event: MouseEvent, file: string, deleted = false) => {
    event.preventDefault();
    event.stopPropagation();
    reset();
    const bounds = event.currentTarget.getBoundingClientRect();
    const pos = event.clientX || event.clientY ? clampMenuPosition(event.clientX, event.clientY)
      : clampMenuPosition(bounds.left + 8, bounds.bottom);
    setTarget({ file, deleted, ...pos });
  };
  if (!target) return { open, menu: error };
  const { file, deleted, x, y } = target;
  const relative = workspacePreviewPath(file, workspaceRoot);
  const absolute = absoluteName(file, workspaceRoot);
  const items: FileContextMenuItem[] = [];
  if (sessionId) {
    if (!deleted) items.push({ key: "open", label: openLabel, run: () => perform("open", relative ?? file) });
    items.push({ key: "reveal", label: revealLabel, run: () => perform("reveal", relative ?? file) });
  }
  if (relative) items.push({ key: "copyRel", label: t("fileChange.menuCopyRelPath"), run: async () => { await copyTextToClipboard(relative); } });
  if (absolute) items.push({ key: "copyAbs", label: t("fileChange.menuCopyAbsPath"), run: async () => { await copyTextToClipboard(absolute); } });
  return { open, menu: <FileContextMenu x={x} y={y} onClose={() => setTarget(null)} items={items} /> };
}
