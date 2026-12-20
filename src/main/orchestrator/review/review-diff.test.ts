import { structuredPatch } from "diff";
import { describe, expect, it } from "vitest";
import { reviewDiffHunks } from "./review-diff";

const lines = (text: string) => {
  const result = text.split("\n");
  if (result.at(-1) === "") result.pop();
  return result;
};

// 用展示的行号和内容从原文件重建新文件，并与原始 jsdiff 的最少增删行数比较。
function check(before: string, after: string) {
  const source = lines(before);
  const result: string[] = [];
  let cursor = 0;
  let edits = 0;
  for (const hunk of reviewDiffHunks(before, after)) {
    result.push(...source.slice(cursor, hunk.oldStart - 1));
    cursor = hunk.oldStart - 1;
    expect(result.length).toBe(hunk.newStart - 1);
    const original = hunk.lines.filter(s => /^[ -]/.test(s)).map(s => s.slice(1));
    const updated = hunk.lines.filter(s => /^[ +]/.test(s)).map(s => s.slice(1));
    expect(original).toEqual(source.slice(cursor, cursor + hunk.oldLines));
    expect(updated.length).toBe(hunk.newLines);
    result.push(...updated);
    cursor += hunk.oldLines;
    edits += hunk.lines.filter(s => /^[+-]/.test(s)).length;
  }
  expect([...result, ...source.slice(cursor)]).toEqual(lines(after));
  const expected = structuredPatch("", "", before, after, "", "", { context: 3 });
  expect(edits).toBe(expected.hunks.flatMap(h => h.lines).filter(s => /^[+-]/.test(s)).length);
}

const replacement = (name: string) => Array.from({ length: 160 }, (_, i) => name + i + "\n").join("");

describe("review diff", () => {
  it.each([0, 1, 3, 6, 7, 20])("preserves line numbers around %i unchanged lines", gap => {
    const shared = "相同\n".repeat(gap);
    check("开头\n" + replacement("原") + shared + "最后\n", "开头\n" + replacement("新") + shared + "末行\n");
  });

  it("keeps repeated lines, CRLF, blank lines and final newline differences", () => {
    const file = (name: string) => Array.from({ length: 100 }, (_, i) =>
      name + i + "\r\n" + (i % 3 === 0 ? "\r\n" : "}\r\n") + "    " + name + "\n").join("");
    check(file("原") + "末行", file("新") + "末行\n");
    check(replacement("原") + "X\nY\nX\n", "Y\nX\nY\n" + replacement("新"));
  });

  it("finds the single retained line in a large reverse ordering", () => {
    const rows = Array.from({ length: 2500 }, (_, i) => "item " + i + "\n");
    const hunks = reviewDiffHunks(rows.join(""), rows.slice().reverse().join(""));
    expect(hunks).toHaveLength(1);
    const [hunk] = hunks;
    expect(hunk.oldLines).toBe(rows.length);
    expect(hunk.newLines).toBe(rows.length);
    expect(hunk.lines.filter(s => s.startsWith(" "))).toHaveLength(1);
    expect(hunk.lines.filter(s => !s.startsWith("-")).map(s => s.slice(1) + "\n")).toEqual(rows.slice().reverse());
  });

  it("does not expand a dense set of repeated matches", () => {
    const common = "}\n".repeat(1000);
    const before = common + replacement("old") + common;
    const after = common + replacement("new") + common;
    check(before, after);
    expect(reviewDiffHunks(before, after)[0]).toMatchObject({ oldStart: 998, oldLines: 166, newStart: 998, newLines: 166 });
  });

  it("matches moved functions with repeated braces, blank lines and an asymmetric prefix", () => {
    const functions = Array.from({ length: 230 }, (_, i) => "function f" + i + "(){\n  return " + i + ";\n}\n\n");
    const before = "shared\n" + functions.join("") + "footer\n";
    const after = "shared\nshared\n" + functions.reverse().join("") + "footer\n";
    check(before, after);
    check(after, before);
  });

  it("recovers matches across multiple bitmap segments without dropping duplicate lines", () => {
    const a = "a\n".repeat(4500);
    const b = "b\n".repeat(4000);
    const hunks = reviewDiffHunks(a + b, b + a);
    // 最长公共子序列保留全部 4500 个 a。只有 b 这一段移动。
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 4003 });
    expect(hunks[1]).toMatchObject({ oldStart: 4498, oldLines: 4003, newStart: 8498, newLines: 3 });
    expect(hunks[0].lines.filter(s => s === "+b")).toHaveLength(4000);
    expect(hunks[1].lines.filter(s => s === "-b")).toHaveLength(4000);
  });

  it("handles empty inputs and one-sided changes", () => {
    const block = replacement("a") + replacement("b");
    check("", block);
    check(block, "");
    check(block, block);
    check("only\n", "only");
  });
});
