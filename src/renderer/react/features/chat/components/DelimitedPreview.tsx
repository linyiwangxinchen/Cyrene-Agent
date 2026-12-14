import { useMemo } from "react";
import { useTranslation } from "../../../i18n";
import "./DelimitedPreview.css";

const ROWS = 200;
const COLUMNS = 40;
const CELL_LENGTH = 4096;

/** 有界预览，识别跨行引用及成对引号。所有单元格只作为文本呈现。 */
export function readDelimitedPreview(content: string, delimiter: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  const addCell = () => {
    if (row.length < COLUMNS) row.push(cell);
    else truncated = true;
    cell = "";
  };
  for (let i = content.charCodeAt(0) === 0xfeff ? 1 : 0; i < content.length; i++) {
    if (rows.length === ROWS) { truncated = true; break; }
    const ch = content[i];
    if (ch === '"' && (quoted || !cell)) {
      if (quoted && content[i + 1] === '"') i++;
      else { quoted = !quoted; continue; }
    }
    if (!quoted && ch === delimiter) { addCell(); continue; }
    if (!quoted && (ch === "\r" || ch === "\n")) {
      if (ch === "\r" && content[i + 1] === "\n") i++;
      addCell();
      rows.push(row);
      row = [];
      continue;
    }
    if (cell.length < CELL_LENGTH) cell += ch;
    else if (cell.length === CELL_LENGTH) { truncated = true; cell += "…"; }
  }
  if (cell || row.length) { addCell(); rows.push(row); }
  return { rows, truncated, invalid: quoted };
}

export function DelimitedPreview({ content, delimiter, name }: { content: string; delimiter: string; name: string }) {
  const { t } = useTranslation();
  const { rows, truncated, invalid } = useMemo(() => readDelimitedPreview(content, delimiter), [content, delimiter]);
  if (invalid) return <div className="cy-file-preview is-state" role="status">{t("fileTree.tableInvalid")}</div>;
  return <>
    <div className="cy-data-preview" tabIndex={0} role="region" aria-label={name}>
      <table aria-label={name}><tbody>{rows.map((row, index) =>
        <tr key={index}><th scope="row">{index + 1}</th>{row.map((value, col) => <td key={col}>{value}</td>)}</tr>,
      )}</tbody></table>
    </div>
    {truncated && <div className="cy-file-preview__truncated">{t("fileTree.tableTruncated", { rows: ROWS, columns: COLUMNS })}</div>}
  </>;
}
