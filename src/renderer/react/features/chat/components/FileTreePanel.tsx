// FileTreePanel — 右侧面板的会话工作区文件树 + 文件预览。
//
// 文件树：antd Tree.DirectoryTree，首次只拉根目录，展开目录节点时再拉该层；点击目录名即展开。
// 文件预览：点击文件由 ChatPage 打开 file:<relPath> 标签，内容走
// workspaceFiles.read（主进程校验工作区范围、类型与大小上限）。
// 高亮：shiki 单例 + GitHub 深浅主题，按扩展名选语言；渐进式渲染（先纯文本后上色），
// 高亮失败或语言不支持时保持纯文本，不阻塞阅读。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Tree } from "antd";
import type { DataNode, EventDataNode } from "antd/es/tree";
import { FileText } from "lucide-react";
import type { ThemedToken } from "shiki";
import { useTranslation } from "../../../i18n";
import { isWorkspaceMedia, isWorkspaceOffice, WORKSPACE_MEDIA_MAX_MIB, type WorkspaceDocumentPreview, type WorkspaceFileEntry, type WorkspaceFileErrorCode,
  type WorkspaceMediaMime } from "../../../../../shared/workspace-files-types";
import { isOverHandwrittenSvgLimit, sanitizeSvg, stripFontImports, svgImageSrc } from "./svg-sanitize";
import { PreviewError, ReloadFile, WorkspaceMediaPreview } from "./WorkspaceMediaPreview";
import { WorkspaceDocument } from "./WorkspaceDocument";
import { WorkspaceFileActions } from "./WorkspaceFileActions";
import { DelimitedPreview } from "./DelimitedPreview";
import { MarkdownContent } from "./ChatMessageList";
import { releaseFocusedDescendant } from "./focus-handoff";
import { vscodeIconForFile } from "./vscodeFileIcon";
import { getSyntaxHighlighter, syntaxLanguageForFile, syntaxThemeForUi } from "./syntaxHighlight";
import "./FileTreePanel.css";

/** 预览最多渲染的行数：再多一次性铺 DOM 会卡 */
const PREVIEW_MAX_LINES = 2000;

/** 是否是 Markdown 文件（预览/源码可切换） */
function isMarkdownPath(relPath: string): boolean {
  return /\.(md|markdown)$/i.test(relPath);
}

/** 眼睛图标：渲染预览 */
function EyeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path d="M24 36C35.0457 36 44 24 44 24C44 24 35.0457 12 24 12C12.9543 12 4 24 4 24C4 24 12.9543 36 24 36Z" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
      <path d="M24 29C26.7614 29 29 26.7614 29 24C29 21.2386 26.7614 19 24 19C21.2386 19 19 21.2386 19 24C19 26.7614 21.2386 29 24 29Z" stroke="currentColor" strokeWidth="4" strokeLinejoin="round" />
    </svg>
  );
}

/** 代码图标：源码视图 */
function CodeIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <path d="M18 16L10 24L18 32" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M30 16L38 24L30 32" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 错误码 → i18n key（树与预览共用） */
const ERROR_KEYS: Record<WorkspaceFileErrorCode, string> = {
  NO_WORKSPACE: "fileTree.errNoWorkspace",
  OUT_OF_ROOT: "fileTree.errOutOfRoot",
  NOT_FOUND: "fileTree.errNotFound",
  IS_DIRECTORY: "fileTree.errIsDirectory",
  TOO_LARGE: "fileTree.errTooLarge",
  BINARY: "fileTree.errBinary",
  MEDIA_TOO_LARGE: "fileTree.errMediaTooLarge",
  DOCUMENT_TOO_LARGE: "fileTree.errDocumentTooLarge",
  INVALID_MEDIA: "fileTree.errMedia",
  LIST_FAILED: "fileTree.errListFailed",
  READ_FAILED: "fileTree.errReadFailed",
};

interface TreeItem extends DataNode {
  key: string;
  title: string;
  isDir: boolean;
  /** 目录子级是否已拉取（懒加载标记） */
  loaded?: boolean;
  /** 覆写 DataNode 的宽泛 children 类型，保证 attachChildren 递归参数匹配 */
  children?: TreeItem[];
}

/** 条目 → 树节点（文件按类型显示 VS Code 官方图标，目录用 📂/📁 emoji） */
function toTreeItem(entry: WorkspaceFileEntry): TreeItem {
  return {
    key: entry.relPath,
    title: entry.name,
    isDir: entry.isDir,
    isLeaf: !entry.isDir,
    icon: entry.isDir
      ? (props: { expanded?: boolean }) => (
          <span className="cy-file-tree__folder-icon" aria-hidden="true">
            {props.expanded ? "📁" : "📂"}
          </span>
        )
      : () => {
          const iconUrl = vscodeIconForFile(entry.name);
          return iconUrl
            ? <img className="cy-file-tree__type-icon" src={iconUrl} alt="" width={14} height={14} />
            : <FileText size={14} strokeWidth={1.75} aria-hidden="true" />;
        },
  };
}

/** 把拉取到的子级挂到指定目录节点上（递归查找） */
function attachChildren(items: TreeItem[], parentKey: string, children: TreeItem[]): TreeItem[] {
  return items.map((item) => {
    if (item.key === parentKey) return { ...item, children, loaded: true };
    if (item.children) return { ...item, children: attachChildren(item.children, parentKey, children) };
    return item;
  });
}

export function FileTreePanel({
  sessionId,
  workspaceRoot,
  onOpenFile,
}: {
  sessionId: string;
  /** 工作区根路径（仅用于判定是否绑定；实际访问全部走 sessionId 由主进程校验） */
  workspaceRoot?: string;
  onOpenFile: (relPath: string) => void;
}) {
  const { t } = useTranslation();
  const [revision, refresh] = useState(0);
  const generation = useRef(0);
  const [treeData, setTreeData] = useState<TreeItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<WorkspaceFileErrorCode | null>(null);
  const [truncated, setTruncated] = useState(false);
  // 文件树根容器引用：切标签前用它释放焦点，避免 aria-hidden 区域持有 activeElement
  const treeRootRef = useRef<HTMLDivElement>(null);

  const listDirectory = useCallback(
    async (relPath: string): Promise<{ items: TreeItem[]; truncated: boolean }> => {
      const api = window.workspaceFiles;
      if (!api) throw new Error("workspaceFiles API unavailable");
      const result = await api.list(sessionId, relPath);
      if (!result.ok) throw Object.assign(new Error(result.code), { code: result.code });
      return { items: result.entries.map(toTreeItem), truncated: !!result.truncated };
    },
    [sessionId],
  );

  // 根目录：sessionId / 工作区变化时重拉
  useEffect(() => {
    let cancelled = false;
    generation.current++;
    setTreeData([]);
    setLoading(true);
    setError(null);
    if (!workspaceRoot) return;
    listDirectory("")
      .then(({ items, truncated }) => {
        if (cancelled) return;
        setTruncated(truncated);
        setTreeData(items);
      })
      .catch((err: { code?: WorkspaceFileErrorCode }) => {
        if (!cancelled) {
          setError(err?.code ?? "LIST_FAILED");
          setTreeData([]);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [listDirectory, workspaceRoot, revision]);

  // 懒加载：展开目录时拉该层
  const loadData = useCallback(
    async (node: EventDataNode<TreeItem>) => {
      const item = node as unknown as TreeItem;
      if (!item.isDir || item.loaded) return;
      const currentGeneration = generation.current;
      try {
        const { items, truncated } = await listDirectory(item.key);
        if (currentGeneration !== generation.current) return;
        if (truncated) setTruncated(true);
        setTreeData(current => attachChildren(current, item.key, items));
      } catch {
        if (currentGeneration === generation.current) setError("LIST_FAILED");
      }
    },
    [listDirectory],
  );

  if (!workspaceRoot) {
    return <div className="cy-file-tree is-state">{t("fileTree.errNoWorkspace")}</div>;
  }
  if (loading && treeData.length === 0) {
    return <div className="cy-file-tree is-state">{t("fileTree.loading")}</div>;
  }
  if (error) {
    return <PreviewError message={t(ERROR_KEYS[error])} onReload={() => refresh(v => v + 1)} />;
  }
  if (treeData.length === 0) {
    return <div className="cy-file-tree is-state">{t("fileTree.empty")}<ReloadFile onReload={() => refresh(v => v + 1)} /></div>;
  }

  return (
    <div className="cy-file-tree" ref={treeRootRef}>
      <div className="cy-file-preview__header">
        <span className="cy-file-preview__path" title={workspaceRoot}>{workspaceRoot}</span>
        <ReloadFile onReload={() => refresh(v => v + 1)} />
      </div>
      {/* antd v6 的目录树挂在 Tree.DirectoryTree 上：点击目录名即展开/收起（expandAction 默认 click） */}
      <Tree.DirectoryTree
        treeData={treeData}
        loadData={loadData}
        showIcon
        blockNode
        onSelect={(_keys, info) => {
          const item = info.node as unknown as TreeItem;
          if (!item.isDir) {
            // 切标签前释放文件树焦点，避免 aria-hidden 面板持有 activeElement
            releaseFocusedDescendant(treeRootRef.current);
            onOpenFile(item.key);
          }
        }}
      />
      {truncated && <div className="cy-file-tree__truncated">{t("fileTree.truncated", { count: 1000 })}</div>}
    </div>
  );
}

export function FilePreviewContent({
  sessionId,
  relPath,
  scrollToLine,
  lineSeq,
  contentOverride,
  displayPath,
  active = true,
}: {
  active?: boolean;
  sessionId: string;
  relPath: string;
  /** 仅演示使用的本地静态内容；传入后不请求工作区 API。 */
  contentOverride?: string;
  /** 展示用完整路径，不影响语言判断和标签 ID。 */
  displayPath?: string;
  /** 从消息文件链接跳转过来时定位到该行（居中滚动）；缺省不做定位 */
  scrollToLine?: number;
  /** 定位序号：每次行号链接点击时变化，同一行也能重新定位 */
  lineSeq?: number;
}) {
  const { t } = useTranslation();
  const [revision, refresh] = useState(0);
  const reload = () => refresh(value => value + 1);
  const shouldLoad = active || !(isWorkspaceMedia(relPath) || isWorkspaceOffice(relPath));
  const [uiTheme, setUiTheme] = useState(() => typeof document === "undefined" ? "pearl-white" : document.documentElement.dataset.uiTheme ?? "pearl-white");
  const [state, setState] = useState<
    | { phase: "loading" }
    | { phase: "error"; code: WorkspaceFileErrorCode }
    | { phase: "ok"; content: string; size: number }
    | { phase: "document"; document: WorkspaceDocumentPreview; size: number }
    | { phase: "media"; src: string; mime: WorkspaceMediaMime; size: number }
  >({ phase: "loading" });
  // shiki 高亮结果（null = 未高亮/不支持，先按纯文本渲染）
  const [tokens, setTokens] = useState<ThemedToken[][] | null>(null);
  // Markdown 文件的查看方式：渲染预览 / 源码（非 md 文件不用）；
  // 带行号定位跳转过来时直接进源码视图（预览视图没有行号概念）
  const isMarkdown = isMarkdownPath(relPath);
  const isSvg = /\.svg$/i.test(relPath);
  const delimiter = /\.csv$/i.test(relPath) ? "," : /\.tsv$/i.test(relPath) ? "\t" : undefined;
  const hasPreview = isMarkdown || isSvg || !!delimiter;
  const svg = useMemo(() => {
    if (!isSvg || state.phase !== "ok" || isOverHandwrittenSvgLimit(state.content)) return "";
    try {
      const safe = sanitizeSvg(stripFontImports(state.content));
      return safe ? svgImageSrc(safe) : "";
    } catch { return ""; }
  }, [isSvg, state]);
  const [mdView, setMdView] = useState<"preview" | "source">(scrollToLine === undefined ? "preview" : "source");
  const scrollHostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setUiTheme(root.dataset.uiTheme ?? "pearl-white"));
    observer.observe(root, { attributes: true, attributeFilter: ["data-ui-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setState({ phase: "loading" });
    setTokens(null);
    if (!shouldLoad) return;
    // 切换文件时回到默认视图；带行号定位的打开方式下回源码视图
    setMdView(scrollToLine === undefined ? "preview" : "source");
    if (contentOverride !== undefined) {
      setState({ phase: "ok", content: contentOverride, size: new Blob([contentOverride]).size });
      return;
    }
    const api = window.workspaceFiles;
    if (!api) {
      setState({ phase: "error", code: "READ_FAILED" });
      return;
    }
    api.read(sessionId, relPath)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setState({ phase: "error", code: result.code });
          return;
        }
        if (result.media) {
          const { mime, base64 } = result.media;
          setState({ phase: "media", mime, src: `data:${mime};base64,${base64}`, size: result.size });
        } else if (result.document) {
          setState({ phase: "document", document: result.document, size: result.size });
        } else {
          setState({ phase: "ok", content: result.content, size: result.size });
        }
      })
      .catch(() => {
        if (!cancelled) setState({ phase: "error", code: "READ_FAILED" });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, relPath, contentOverride, revision, shouldLoad]);

  useEffect(() => {
    if (state.phase !== "ok" || (hasPreview && mdView === "preview")) return;
    const lang = syntaxLanguageForFile(relPath);
    if (!lang) return;
    let cancelled = false;
    setTokens(null);
    const theme = syntaxThemeForUi(uiTheme);
    // Only highlight the rendered preview window. Large files can be close to
    // the read limit; tokenizing the whole file delays syntax colors needlessly.
    const visibleCode = state.content.split("\n").slice(0, PREVIEW_MAX_LINES).join("\n");
    getSyntaxHighlighter(lang)
      .then((highlighter) => highlighter.codeToTokens(visibleCode, { lang, theme }))
      .then((highlight) => {
        if (!cancelled) setTokens(highlight.tokens);
      })
      .catch((err) => {
        // 高亮失败不影响阅读，保持纯文本；留一条 warn 便于排查（否则失败完全无声）
        console.warn("[file-preview] 语法高亮失败，降级为纯文本", relPath, err);
      });
    return () => {
      cancelled = true;
    };
  }, [state, relPath, uiTheme, hasPreview, mdView]);

  // 已打开的 Markdown 预览收到新的定位请求时，先切到带行号的源码视图。
  useEffect(() => {
    if (hasPreview && scrollToLine !== undefined) setMdView("source");
  }, [hasPreview, scrollToLine, lineSeq]);

  // 行号定位：文件内容就绪后把目标行滚到视口中间；lineSeq 变化时重滚
  useEffect(() => {
    if (state.phase !== "ok" || scrollToLine === undefined) return;
    const host = scrollHostRef.current;
    if (!host) return;
    const row = host.querySelector<HTMLElement>(`[data-line="${scrollToLine}"]`);
    row?.scrollIntoView({ block: "center", behavior: "auto" });
  }, [state.phase, scrollToLine, lineSeq, mdView]);

  if (state.phase === "loading") {
    return <div className="cy-file-preview is-state">{t("fileTree.previewLoading")}</div>;
  }
  if (state.phase === "error") {
    const message = t(ERROR_KEYS[state.code], { size: WORKSPACE_MEDIA_MAX_MIB });
    if (["BINARY", "TOO_LARGE", "DOCUMENT_TOO_LARGE", "MEDIA_TOO_LARGE", "INVALID_MEDIA"].includes(state.code)) {
      return <div className="cy-file-preview is-state" role="status">
        <FileText size={32} aria-hidden="true" />
        <strong>{relPath.split(/[\\/]/).at(-1)}</strong>
        <span>{message}</span>
        <WorkspaceFileActions sessionId={sessionId} file={relPath} />
        <ReloadFile onReload={reload} />
      </div>;
    }
    return <PreviewError message={message} onReload={reload} />;
  }

  const fileName = relPath.split(/[\\/]/).at(-1) ?? relPath;
  const fileSize = state.size >= 1024 * 1024 ? `${(state.size / (1024 * 1024)).toFixed(1)} MiB`
    : `${(state.size / 1024).toFixed(1)} KiB`;
  const fileMeta = <>
    <span className="cy-file-preview__path" title={displayPath ?? relPath}>{(displayPath ?? relPath).split(/[\\/]/).map((part,i)=>
            <span key={i}>{i>0 && <i aria-hidden="true"> / </i>}{part}</span>)}</span>
    <span className="cy-file-preview__size">{fileSize}</span>
    {contentOverride === undefined && <ReloadFile onReload={reload} />}
  </>;
  if (state.phase === "document") {
    return <div className="cy-file-preview">
      <div className="cy-file-preview__header">{fileMeta}</div>
      <WorkspaceDocument preview={state.document} />
      <WorkspaceFileActions sessionId={sessionId} file={relPath} />
    </div>;
  }
  if (state.phase === "media") {
    return <div className="cy-file-preview">
      <div className="cy-file-preview__header">{fileMeta}</div>
      <WorkspaceMediaPreview name={fileName} src={state.src} mime={state.mime} active={active} onReload={reload} />
    </div>;
  }

  // 高亮结果与纯文本统一成"每行一个 token 列表"的结构再渲染
  const contentLines = state.content.split("\n");
  const totalLines = contentLines.length;
  const lineTokens: ThemedToken[][] = tokens ?? contentLines.slice(0, PREVIEW_MAX_LINES).map((line) => [{ content: line, offset: 0 }]);
  const lines = lineTokens.slice(0, PREVIEW_MAX_LINES);

  // Markdown 渲染预览同样限制行数，避免超大文档一次性铺满 DOM
  const renderedContent = isMarkdown && totalLines > PREVIEW_MAX_LINES
    ? contentLines.slice(0, PREVIEW_MAX_LINES).join("\n")
    : state.content;

  return (
    <div className="cy-file-preview" ref={scrollHostRef}>
      <div className="cy-file-preview__header">
        {fileMeta}
        {hasPreview && (
          <span className="cy-file-preview__md-toggle" role="group" aria-label={t("rightInspector.toggle")}>
            <button
              type="button"
              className={`cy-file-preview__md-btn ${mdView === "preview" ? "is-active" : ""}`}
              onClick={() => setMdView("preview")}
              aria-label={t("fileTree.viewPreview")}
              title={t("fileTree.viewPreview")}
            >
              <EyeIcon />
            </button>
            <button
              type="button"
              className={`cy-file-preview__md-btn ${mdView === "source" ? "is-active" : ""}`}
              onClick={() => setMdView("source")}
              aria-label={t("fileTree.viewSource")}
              title={t("fileTree.viewSource")}
            >
              <CodeIcon />
            </button>
          </span>
        )}
      </div>
      {isSvg && mdView === "preview" ? (
        svg ? <WorkspaceMediaPreview name={fileName} src={svg} mime="image/svg+xml" active={active} onReload={reload} />
          : <PreviewError message={t("fileTree.svgSource")} onReload={reload} />
      ) : delimiter && mdView === "preview" ? (
        <DelimitedPreview content={state.content} delimiter={delimiter} name={fileName} />
      ) : isMarkdown && mdView === "preview" ? (
        <div className="cy-file-preview__markdown">
          <MarkdownContent content={renderedContent} />
        </div>
      ) : (
        <pre className="cy-file-preview__code">
          {lines.map((line, index) => (
            <div className="cy-file-preview__line" key={index} data-line={index + 1}>
              <span className="cy-file-preview__lineno">{index + 1}</span>
              <span className="cy-file-preview__text">
                {line.map((token, tokenIndex) =>
                  token.color ? (
                    <span key={tokenIndex} style={{ color: token.color }}>{token.content}</span>
                  ) : (
                    token.content
                  ),
                )}
              </span>
            </div>
          ))}
        </pre>
      )}
      {totalLines > PREVIEW_MAX_LINES && (mdView === "source" || (!delimiter && !isSvg)) && (
        <div className="cy-file-preview__truncated">
          {t("fileTree.previewLinesHint", { count: PREVIEW_MAX_LINES })}
        </div>
      )}
    </div>
  );
}
