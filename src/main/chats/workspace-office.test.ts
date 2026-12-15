import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import { Workbook } from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "./workspace-files-ipc";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "cyrene-preview-")); });
afterEach(() => { rmSync(root, { force: true, recursive: true }); });

async function read(name: string, bytes: Buffer) {
  writeFileSync(join(root, name), bytes);
  const result = await readFile(root, name);
  if (!result.ok || result.media || !result.document) throw new Error("no document");
  expect(result.content).toBe("");
  return result.document;
}

const archive = (...parts: { path: string; data: string }[]) =>
  Packer.toBuffer(new Document({ sections: [{ children: [] }] }), false, parts);

describe("工作区 Office 预览", () => {
  it("提取真实 Word 文档中的中文标题、段落和表格，保留原始文本字符", async () => {
    const doc = new Document({ sections: [{ children: [
      new Paragraph({ text: "章节一", heading: HeadingLevel.HEADING_1 }),
      new Paragraph("字面值 <script> & <b>"),
      new Table({ rows: [new TableRow({ children: ["项目", "昔涟"].map(value =>
        new TableCell({ children: [new Paragraph(value)] })) })] }),
    ] }] });
    expect(await read("周报 与资料.DOCX", await Packer.toBuffer(doc))).toEqual({
      kind: "word", truncated: false, sections: [{ blocks: [
        { kind: "heading", text: "章节一" }, { kind: "paragraph", text: "字面值 <script> & <b>" },
        { kind: "table", rows: [["项目", "昔涟"]] },
      ] }],
    });
  });

  it("保留工作表名称和空列，只展示公式的缓存值", async () => {
    const book = new Workbook();
    book.addWorksheet("摘要").addRow(["名称", null, "数量"]);
    book.getWorksheet("摘要")!.addRow(["书", null, { formula: "3+4", result: 7 }]);
    book.addWorksheet("隐藏表", { state: "hidden" }).addRow(["不显示"]);
    book.addWorksheet("详情").addRow(["值", 25]);
    book.addWorksheet("内部", { state: "veryHidden" }).addRow(["不显示"]);
    const result = await read("多页表.xlsx", Buffer.from(await book.xlsx.writeBuffer()));
    expect(result.sections).toMatchObject([
      { title: "摘要", blocks: [{ kind: "table", rows: [["名称", "", "数量"], ["书", "", "7"]] }] },
      { title: "详情", blocks: [{ kind: "table", rows: [["值", "25"]] }] },
    ]);
    expect(JSON.stringify(result)).not.toContain("3+4");
  });

  it("按数字顺序提取各页幻灯片并忽略宏、资源和外部关系", async () => {
    const slide = (i: number) => ({ path: "ppt/slides/slide" + i + ".xml",
      data: "<p:sld><a:p><a:r><a:t>第" + i + "页</a:t></a:r></a:p></p:sld>" });
    const result = await read("演示.pptm", await archive(slide(10), slide(2),
      { path: "ppt/vbaProject.bin", data: "private" }, { path: "ppt/notesSlides/notesSlide2.xml", data: "private" }));
    expect(result.sections.map(section => section.blocks[0])).toEqual([
      { kind: "heading", text: "第2页" }, { kind: "heading", text: "第10页" },
    ]);
    expect(JSON.stringify(result)).not.toContain("private");
  });

  it("按幻灯片清单展示，不预览清单外的旧页面或外部目标", async () => {
    const slide = (i: number) => ({ path: "ppt/slides/slide" + i + ".xml", data: "<p><t>" + i + "</t></p>" });
    const doc = await archive(slide(1), slide(2), slide(3),
      { path: "ppt/presentation.xml", data: '<p><sldId r:id="b"/><sldId r:id="a"/><sldId r:id="c"/></p>' },
      { path: "ppt/_rels/presentation.xml.rels", data:
        '<r><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="/ppt/slides/slide2.xml"/>' +
        '<Relationship Id="c" Target="slides/slide3.xml" TargetMode="External"/></r>' });
    const result = await read("按顺序.pptx", doc);
    expect(result.sections.map(section => section.blocks[0])).toEqual([
      { kind: "heading", text: "2" }, { kind: "heading", text: "1" },
    ]);
  });

  it("限制压缩数据和展开后的行数，拒绝实体声明和损坏的文档", async () => {
    const pack = (data: string) => archive({ path: "word/document.xml", data });
    const result = await read("many.docx", await pack("<d>" + "<p><t>x</t></p>".repeat(2000) + "</d>"));
    expect(result.truncated).toBe(true);
    expect(result.sections[0].blocks).toHaveLength(1200);
    for (const xml of ["<!DOCTYPE x [<!ENTITY a 'literal'>]><x>&a;</x>", "<doc>", "<p>" + "x".repeat(9 * 1024 * 1024) + "</p>"]) {
      writeFileSync(join(root, "bad.docx"), await pack(xml));
      expect(await readFile(root, "bad.docx")).toEqual({ ok: false, code: "BINARY" });
    }
  });

  it.each(["old.doc", "confidential.xls", "slides.ppt", "data.pdf", "archive.zip", "unknown", "binary.txt"])(
    "%s 不会被当成源码或乱码", async name => {
      writeFileSync(join(root, name), Buffer.from([0xff, 0xe0, 0x01, 0xf0, 0x0f]));
      expect(await readFile(root, name)).toMatchObject({ ok: false, code: "BINARY" });
    });
});
