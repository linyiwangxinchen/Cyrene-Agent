import { crc32 } from "node:zlib";
import { SaxesParser } from "saxes";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import type { WorkspaceDocumentBlock, WorkspaceDocumentPreview } from "../../shared/workspace-files-types";

const MAX_XML_BYTES = 8 * 1024 * 1024;
const MAX_SECTIONS = 32;
const SHEET = /^xl\/worksheets\/sheet\d+\.xml$/;
const SLIDE = /^ppt\/slides\/slide\d+\.xml$/;

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("INVALID_OFFICE_PREVIEW");
}

// 仅在内存中按白名单逐项读取，不展开压缩包到磁盘，不取嵌入对象、宏或外链。
async function readXml(zip: ZipFile, entry: Entry): Promise<string> {
  check(!entry.isEncrypted());
  const stream = await new Promise<import("node:stream").Readable>((resolve, reject) =>
    zip.openReadStream(entry, (error, value) => error ? reject(error) : resolve(value)));
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    length += chunk.length;
    check(length <= entry.uncompressedSize);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  check(length === entry.uncompressedSize && crc32(bytes) === entry.crc32);
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  check(!/<!DOCTYPE|<!ENTITY/i.test(xml));
  return xml;
}

function readParts(input: Buffer, preview: WorkspaceDocumentPreview): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(input, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(error);
      const parts = new Map<string, string>();
      const fail = (reason: unknown) => { zip.close(); reject(reason); };
      zip.on("error", fail);
      if (zip.entryCount > 4096) return fail(new Error("OFFICE_ENTRY_LIMIT"));
      let total = 0;
      let sections = 0;
      zip.on("entry", async (entry: Entry) => {
        try {
          const name = entry.fileName;
          const page = preview.kind === "sheets" ? SHEET.test(name) : preview.kind === "slides" && SLIDE.test(name);
          const header = preview.kind === "word" ? name === "word/document.xml" : preview.kind === "sheets"
            ? ["xl/sharedStrings.xml", "xl/workbook.xml", "xl/_rels/workbook.xml.rels"].includes(name)
            : ["ppt/presentation.xml", "ppt/_rels/presentation.xml.rels"].includes(name);
          if (page && ++sections > MAX_SECTIONS) preview.truncated = true;
          else if (header || page) {
            total += entry.uncompressedSize;
            check(!parts.has(name) && total <= MAX_XML_BYTES);
            parts.set(name, await readXml(zip, entry));
          }
          zip.readEntry();
        } catch (reason) { fail(reason); }
      });
      zip.once("end", () => { zip.close(); resolve(parts); });
      zip.readEntry();
    });
  });
}

type Attributes = Record<string, string>;
const localName = (key: string) => key.slice(key.lastIndexOf(":") + 1);
function parse(xml: string, onOpen: (tag: string, attrs: Attributes) => void,
  onClose?: (tag: string) => void, onText?: (text: string) => void) {
  const parser = new SaxesParser({ xmlns: false });
  let depth = 0, count = 0;
  parser.on("opentag", tag => {
    check(++depth <= 96 && ++count <= 200_000);
    onOpen(localName(tag.name), tag.attributes);
  });
  parser.on("closetag", tag => { depth--; onClose?.(localName(tag.name)); });
  if (onText) { parser.on("text", onText); parser.on("cdata", onText); }
  parser.write(xml).close();
}

// 在展开共享字符串后再次限制输出，避免小文件复制出大量文本和 DOM 节点。
class Budget {
  characters = 180_000;
  paragraphs = 1200;
  cells = 6000;
  constructor(readonly preview: WorkspaceDocumentPreview) {}
  take(text: string, cell = false): string {
    if (cell ? --this.cells < 0 : --this.paragraphs < 0) throw LIMIT;
    if (this.characters <= 0) throw LIMIT;
    const result = text.slice(0, Math.min(this.characters, cell ? 2048 : 16_384));
    this.characters -= result.length;
    if (result.length !== text.length) this.preview.truncated = true;
    return result;
  }
}
const LIMIT = Symbol("preview-limit");

function readPage(xml: string, budget: Budget, blocks: WorkspaceDocumentBlock[]) {
  let inText = false, heading = false, first = true;
  let text = "", tableDepth = 0;
  let rows: string[][] = [], row: string[] = [];
  const flush = () => {
    const value = text.trim();
    if (value) {
      const title = heading || (budget.preview.kind === "slides" && first);
      blocks.push({ kind: title ? "heading" : "paragraph", text: budget.take(value) });
      first = false;
    }
    text = ""; heading = false;
  };
  parse(xml, (tag, attrs) => {
    if (tag === "t") inText = true;
    if (tag === "br" || tag === "cr") text += "\n";
    if (tag === "tab") text += "\t";
    if (tag === "pStyle") heading = /^(?:Title|Heading|标题)/i.test(attrs["w:val"] ?? attrs.val ?? "");
    if (tag === "tbl" && ++tableDepth === 1) { flush(); rows = []; blocks.push({ kind: "table", rows }); }
    if (tag === "tr" && tableDepth === 1) row = [];
  }, tag => {
    if (tag === "t") inText = false;
    if (tag === "p") { if (tableDepth) text += "\n"; else flush(); }
    if (tag === "tc" && tableDepth === 1) { row.push(budget.take(text.trim(), true)); text = ""; heading = false; }
    if (tag === "tr" && tableDepth === 1 && row.length) rows.push(row);
    if (tag === "tbl") tableDepth--;
  }, value => { if (inText) text += value; });
}

function readStrings(xml?: string): string[] {
  const strings: string[] = [];
  if (!xml) return strings;
  let inText = false, text = "";
  parse(xml, tag => { if (tag === "t") inText = true; }, tag => {
    if (tag === "t") inText = false;
    if (tag === "si") { strings.push(text); text = ""; }
  }, value => { if (inText) text += value; });
  return strings;
}

/** 按文档中的排列顺序取页，仅使用已读入内存的内部关系，排除隐藏表和未引用的页。 */
function orderedPages(parts: Map<string, string>, kind: WorkspaceDocumentPreview["kind"]) {
  const pages = new Map<string, string | undefined>();
  if (kind === "word") {
    if (parts.has("word/document.xml")) pages.set("word/document.xml", undefined);
    return pages;
  }
  const sheets = kind === "sheets";
  const folder = sheets ? "xl/" : "ppt/";
  const manifest = sheets ? "workbook.xml" : "presentation.xml";
  const pattern = sheets ? SHEET : SLIDE;
  const relationships = parts.get(folder + "_rels/" + manifest + ".rels");
  const index = parts.get(folder + manifest);
  if (!relationships && !index) {
    const files = [...parts.keys()].filter(name => pattern.test(name));
    for (const file of files.sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) pages.set(file, undefined);
    return pages;
  }
  check(relationships && index);
  const targets = new Map<string, string>();
  parse(relationships, (tag, attrs) => {
    if (tag !== "Relationship" || !attrs.Id || !attrs.Target || attrs.TargetMode === "External") return;
    const file = attrs.Target.startsWith("/") ? attrs.Target.slice(1) : folder + attrs.Target.replace(/^\.\//, "");
    if (pattern.test(file) && parts.has(file)) targets.set(attrs.Id, file);
  });
  parse(index, (tag, attrs) => {
    if (tag !== (sheets ? "sheet" : "sldId")) return;
    const file = targets.get(attrs["r:id"]);
    if (!file || attrs.state === "hidden" || attrs.state === "veryHidden") return;
    pages.set(file, sheets ? attrs.name?.slice(0, 100) : undefined);
  });
  return pages;
}

function readSheet(xml: string, budget: Budget, shared: string[], rows: string[][]) {
  let row: string[] = [];
  let column = 0, reading = false, type = "", value = "";
  parse(xml, (tag, attrs) => {
    if (tag === "row") row = [];
    if (tag === "c") {
      type = attrs.t ?? "";
      value = "";
      const letters = /^[A-Z]{1,3}/.exec(attrs.r ?? "")?.[0];
      column = letters ? [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1 : row.length;
    }
    if (tag === "v" || tag === "t") reading = true;
  }, tag => {
    if (tag === "v" || tag === "t") reading = false;
    if (tag === "c") {
      if (column >= 40) { budget.preview.truncated = true; return; }
      const cell = type === "s" ? shared[Number(value)] ?? "" : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : value;
      while (row.length < column) row.push(budget.take("", true));
      row[column] = budget.take(cell, true);
    }
    if (tag === "row" && row.length) rows.push(row);
  }, chunk => { if (reading) value += chunk; });
}

export async function readOfficePreview(file: string, input: Buffer): Promise<WorkspaceDocumentPreview> {
  const preview: WorkspaceDocumentPreview = {
    kind: /\.(?:doc|dot)[xm]$/i.test(file) ? "word" : /\.xl[st][xm]$/i.test(file) ? "sheets" : "slides",
    sections: [], truncated: false,
  };
  const parts = await readParts(input, preview);
  const budget = new Budget(preview);
  const shared = readStrings(parts.get("xl/sharedStrings.xml"));
  const pages = orderedPages(parts, preview.kind);
  check(pages.size);
  try {
    for (const [name, title] of pages) {
      const blocks: WorkspaceDocumentBlock[] = [];
      preview.sections.push({ title, blocks });
      if (preview.kind === "sheets") {
        const rows: string[][] = [];
        blocks.push({ kind: "table", rows });
        readSheet(parts.get(name)!, budget, shared, rows);
      } else readPage(parts.get(name)!, budget, blocks);
    }
  } catch (error) {
    if (error !== LIMIT) throw error;
    preview.truncated = true;
  }
  return preview;
}
