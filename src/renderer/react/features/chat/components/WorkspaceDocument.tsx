import { useState } from "react";
import type { WorkspaceDocumentPreview } from "../../../../../shared/workspace-files-types";
import { useTranslation } from "../../../i18n";
import "./WorkspaceDocument.css";

export function WorkspaceDocument({ preview }: { preview: WorkspaceDocumentPreview }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const section = preview.sections[page] ?? preview.sections[0];
  const pageName = (i: number) => preview.sections[i]?.title
    ?? t(preview.kind === "slides" ? "fileTree.slide" : "fileTree.sheet", { number: i + 1 });
  return <div className="cy-office-preview">
    <div className="cy-office-preview__bar">
      <span>{t("fileTree.textPreview")}</span>
      {preview.kind !== "word" && <select aria-label={t("fileTree.section")} value={page}
        onChange={event => setPage(Number(event.currentTarget.value))}>
        {preview.sections.map((_, i) => <option key={i} value={i}>{pageName(i)}</option>)}
      </select>}
    </div>
    <article className="cy-office-preview__page" key={page} tabIndex={0}>
      {!section?.blocks.some(block => block.kind !== "table" || block.rows.length > 0) &&
        <p className="cy-office-preview__note">{t("fileTree.emptyDocument")}</p>}
      {section?.blocks.map((block, i) => {
        if (block.kind === "heading") return <h3 key={i}>{block.text}</h3>;
        if (block.kind === "paragraph") return <p key={i}>{block.text}</p>;
        if (block.kind !== "table" || !block.rows.length) return null;
        return <div key={i} className="cy-office-preview__grid" tabIndex={0}>
          <table><tbody>{block.rows.map((row, r) =>
            <tr key={r}>{row.map((cell, c) => <td key={c}>{cell}</td>)}</tr>)}</tbody></table>
        </div>;
      })}
    </article>
    {preview.truncated && <div className="cy-office-preview__note" role="status">{t("fileTree.documentTruncated")}</div>}
  </div>;
}
