import { useContext, useId, useState } from "react";
import { ChevronDown, Wrench } from "lucide-react";
import type { ToolExecutionRecord, ToolFileChange } from "../../../../../shared/chat-types";
import { toolDisplayState, type ToolDisplayState } from "../../../../../shared/tool-presentation";
import { useTranslation } from "../../../i18n";
import { buildAskUserQa, describeToolExecution } from "./agent-rounds";
import { CommandTerminal, ToolOutputTerminal } from "./CommandTerminal";
import { extractFileChanges, FileChangeCard } from "./FileChangeCard";
import { FileLinkContext } from "./FileLinkContext";
import { FileIcon } from "./file-icon";
import { relativePathInsideWorkspace } from "./file-link";
import { useRunClock } from "./useRunClock";
import "./ToolExecutionTimeline.css";

/** 工具摘要里的文件入口复用正文文件链接环境，预览读取当前完整文件。 */
export function ToolFileLink({ filePath, changes }: { filePath: string; changes?: ToolFileChange[] }) {
  const { workspaceRoot, openFile } = useContext(FileLinkContext);
  const normalizedPath = filePath.replaceAll("\\", "/");
  const fileName = normalizedPath.split("/").pop() ?? filePath;
  const relPath = workspaceRoot
    ? /^(?:[A-Za-z]:\/|\/)/.test(normalizedPath)
      ? relativePathInsideWorkspace(normalizedPath, workspaceRoot)
      : normalizedPath.replace(/^\.\//, "")
    : null;
  const pathKey = (path: string) => {
    const normalized = path.replaceAll("\\", "/");
    const relative = (workspaceRoot ? relativePathInsideWorkspace(normalized, workspaceRoot) : null) ?? normalized;
    const key = relative.replace(/^\.\//, "");
    return /^(?:[A-Za-z]:|[\\/]{2})/.test(workspaceRoot ?? normalized) ? key.toLowerCase() : key;
  };
  const change = changes?.find((item) => pathKey(item.file) === pathKey(filePath));
  const content = (
    <>
      <FileIcon fileName={fileName} className="cy-file-link__icon" />
      <span className="cy-file-link__text">{fileName}</span>
      {change && (change.insertions > 0 || change.deletions > 0) && (
        <span className="cy-tool-executions__file-stats">
          {change.insertions > 0 && <span className="is-add">+{change.insertions}</span>}
          {change.deletions > 0 && <span className="is-remove">-{change.deletions}</span>}
        </span>
      )}
    </>
  );
  if (!relPath || !openFile) {
    return <span className="cy-file-link cy-tool-executions__file is-unavailable" title={filePath}>{content}</span>;
  }
  return (
    <button
      type="button"
      className="cy-file-link cy-tool-executions__file"
      title={filePath}
      onClick={(event) => { event.stopPropagation(); openFile(relPath); }}
    >
      {content}
    </button>
  );
}

function formatDuration(ms: number): string {
  if (ms < 100) return `${Math.floor(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.floor(ms / 1000) % 60}s`;
}

function Duration({ tool, state }: { tool: ToolExecutionRecord; state: ToolDisplayState }) {
  const { t } = useTranslation();
  const started = state === "running" ? tool.startedAt : undefined;
  const now = useRunClock(started !== undefined);
  const elapsed = started === undefined ? tool.durationMs : Math.max(0, now - started);
  if (elapsed === undefined || state === "not_executed") return null;
  const duration = formatDuration(elapsed);
  return <span className="cy-tool-time" aria-label={t("toolTimeline.elapsed", { duration })}>{duration}</span>;
}

function formatArguments(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), (name, value) =>
      /^(?:password|passphrase|authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|cookie|secret)$/i.test(name) ? "••••••" : value, 2);
  } catch { return text; }
}

function ToolDetails({ tool, state }: { tool: ToolExecutionRecord; state: ToolDisplayState }) {
  const { t } = useTranslation();
  const stopped = state === "unknown" && tool.status === "running";
  const visibleTool: ToolExecutionRecord = stopped ? { ...tool, status: "error", outcome: "unknown" } : tool;
  return (
    <div className="cy-tool-details">
      {tool.argsText && <div className="cy-tool-details__args">
        <strong>{t("toolTimeline.args")}</strong>
        <pre tabIndex={0}>{formatArguments(tool.argsText)}</pre>
      </div>}
      {state === "unknown" && <p className="cy-tool-details__warning">{t("toolTimeline.unconfirmed")}</p>}
      {tool.name === "run_shell" ? <CommandTerminal tool={visibleTool} /> :
        tool.result || tool.changes?.length
          ? <ToolResultContent tool={visibleTool} result={tool.result} changes={tool.changes} />
          : <p>{t(state === "running" ? "toolTimeline.pending" : "toolTimeline.noOutput")}</p>}
    </div>
  );
}

function ToolRow({ tool, state, onInspect }: {
  tool: ToolExecutionRecord;
  state: ToolDisplayState;
  onInspect: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const presentation = describeToolExecution(tool);
  const changes = tool.changes ?? (tool.result ? extractFileChanges(tool.result) ?? undefined : undefined);
  const detail = presentation.detail;
  return (
    <li className="cy-tool-row" data-state={state}>
      <div className="cy-tool-row__summary">
        <button className="cy-tool-row__toggle" type="button" aria-expanded={open} aria-controls={open ? id : undefined}
          onClick={() => { setOpen(!open); onInspect(); }}>
          <span className="cy-tool-row__name" title={tool.name}>{presentation.label}</span>
          {!presentation.filePaths?.length && detail && <code title={detail}>{detail}</code>}
          <span className="cy-tool-state">{t(`toolTimeline.${state}`)}</span>
          <Duration tool={tool} state={state} />
          <ChevronDown className="cy-tool-chevron" size={14} aria-hidden="true" />
        </button>
        {presentation.filePaths?.length ? <div className="cy-tool-row__files">
          {presentation.filePaths.map(path => <ToolFileLink key={path} filePath={path} changes={changes} />)}
        </div> : null}
      </div>
      {open && <div id={id}><ToolDetails tool={tool} state={state} /></div>}
    </li>
  );
}

/** Adjacent calls share one rail. Long runs stay compact until explicitly expanded. */
export function ToolExecutionContent({ tools, interrupted = false, defaultExpanded }: {
  tools: ToolExecutionRecord[]; interrupted?: boolean; defaultExpanded?: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const id = useId();
  if (!tools.length) return null;
  const opened = expanded ?? tools.length <= 4;
  const grouped = tools.length > 1;
  const counts = new Map<ToolDisplayState, number>();
  for (const tool of tools) {
    const state = toolDisplayState(tool, interrupted);
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  const focus = tools.findLast(tool => toolDisplayState(tool, interrupted) === "running") ?? tools[tools.length - 1];
  return (
    <section className="cy-tool-executions" aria-label={t("messageList.toolExecutionsAria")}>
      {grouped && <button className="cy-tool-executions__heading" type="button" onClick={() => setExpanded(!opened)}
        aria-expanded={opened} aria-controls={id}>
        <Wrench size={15} aria-hidden="true" />
        <strong>{t("toolTimeline.title")}</strong>
        <span className="cy-tool-count">{tools.length}</span>
        {!opened && <span className="cy-tool-last">{describeToolExecution(focus).label}</span>}
        <span className="cy-tool-counts">
          {(["running", "unknown", "failure", "not_executed", "success"] as const).map(state => {
            const count = counts.get(state);
            return count ? <span className="cy-tool-state" data-state={state} key={state}>{t(`toolTimeline.${state}`)} {count}</span> : null;
          })}
        </span>
        <ChevronDown className="cy-tool-chevron" size={15} aria-hidden="true" />
      </button>}
      <ol id={id} hidden={!opened}>
        {opened && tools.map(tool => <ToolRow key={tool.id} tool={tool} state={toolDisplayState(tool, interrupted)} onInspect={() => setExpanded(true)} />)}
      </ol>
    </section>
  );
}

/** 工具折叠详情中的编号问答。 */
export function AskUserQaContent({ rows }: { rows: string[] }) {
  return (
    <ol className="cy-ask-user-qa">
      {rows.map((row, index) => {
        const separator = row.indexOf("→");
        const question = separator >= 0 ? row.slice(0, separator).trim() : row;
        const answer = separator >= 0 ? row.slice(separator + 1).trim() : "";
        return (
          <li className="cy-ask-user-qa__row" key={`${index}-${row}`}>
            <div className="cy-ask-user-qa__question">
              <span className="cy-ask-user-qa__label">Q:</span>
              <span>{question}</span>
            </div>
            <div className="cy-ask-user-qa__answer">
              <span className="cy-ask-user-qa__label">A:</span>
              <span>{answer}</span>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** 工具结果展示：ask_user 渲染问答配对；优先用事件携带的结构化 changes 渲染 Diff Review 卡片；否则尝试解析完整 result JSON；最后原样展示 */
function ToolResultContent({ tool, result, changes }: { tool: ToolExecutionRecord; result?: string; changes?: ToolFileChange[] }) {
  if (tool.name === "ask_user") {
    const rows = buildAskUserQa(tool);
    if (rows.length > 0) return <AskUserQaContent rows={rows} />;
  }
  if (changes && changes.length > 0) return <FileChangeCard changes={changes} />;
  if (result) {
    const parsed = extractFileChanges(result);
    if (parsed) return <FileChangeCard changes={parsed} />;
    return <ToolOutputTerminal tool={tool} result={result} />;
  }
  return null;
}
