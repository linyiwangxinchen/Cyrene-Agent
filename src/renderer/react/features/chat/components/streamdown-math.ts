import remarkMath from "remark-math";
import type { Extension as FromMarkdownExtension } from "mdast-util-from-markdown";
import type { InlineMath } from "mdast-util-math";
import type { Extension, State, Tokenizer } from "micromark-util-types";
import remarkParse from "remark-parse";
import { defaultRemarkPlugins, parseMarkdownIntoBlocks } from "streamdown";
import { unified, type Processor } from "unified";

const dollarMathOptions = { singleDollarTextMath: true };
const protectionParser = unified().use(remarkParse).use([defaultRemarkPlugins.gfm]).use(remarkMath, dollarMathOptions);

interface MarkdownNode {
  type: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
}

interface MathRange { end: number; inHeading?: boolean; pending?: boolean }

/**
 * 分块器与 CommonMark 都会把单独一行的 = / - 当成 Setext 标题下划线。
 * 先给它们一份等长的文本视图。这里只找候选，是否属于数学式仍由原生 AST 决定。
 */
function maskMathUnderlines(input: string, allowed?: Map<number, MathRange>): string {
  if ((!input.includes("\\[") && !input.includes("\\(")) || !/^[\t >]*(?:=+|-+)[\t ]*$/m.test(input)) return input;
  let open = -1;
  return input.replace(/\\[()[\]]|^[\t >]*(?:=+|-+)[\t ]*$|^[\t ]*$/gm, (token, index: number) => {
    // 多行正则也会把 CR 和 LF 之间的位置识别成空行。
    if (!token && input[index - 1] === "\r" && input[index] === "\n") return token;
    if (token.startsWith("\\")) {
      if (!escaped(input, index)) open = token === "\\[" || token === "\\(" ? index : -1;
    } else if (!token.trim()) {
      open = -1;
    } else if (open >= 0 && (!allowed || (allowed.get(open)?.end ?? 0) > index)) {
      return token.replace(/[=-]/, "x");
    }
    return token;
  });
}

/** 只改变 Streamdown 的分块位置。每个块传给 remark 的仍是原始 Markdown。 */
export function parseMessageBlocks(input: string): string[] {
  if (!input.includes("\\[") && !input.includes("\\(")) return parseMarkdownIntoBlocks(input);
  const text = input.includes("\r") ? input.replace(/\r\n?/g, "\n") : input;
  const view = maskMathUnderlines(text);
  const blocks = parseMarkdownIntoBlocks(view);
  if (view === text) return blocks;
  if (blocks.join("") !== view) return [text];
  let offset = 0;
  return blocks.map((block) => {
    const start = offset;
    offset += block.length;
    return text.slice(start, offset);
  });
}

/** sliceSerialize 已剥掉列表和引用前缀，按原文的相同行号放回运算符。 */
function restoreMathUnderlines(raw: string, original: string): string {
  const lines = original.split(/\r\n?|\n/);
  return raw.split("\n").map((line, index) => {
    const marker = /^[\t >]*([=-])[=-]*[\t ]*$/.exec(lines[index])?.[1];
    return marker ? line.replace("x", marker) : line;
  }).join("\n");
}

const protectedTypes = new Set([
  "code", "inlineCode", "html", "link", "linkReference", "image", "imageReference",
  "definition", "math", "inlineMath",
]);

function escaped(input: string, index: number): boolean {
  let count = 0;
  while (index > 0 && input[--index] === "\\") count += 1;
  return count % 2 === 1;
}

function hasNestedMathDelimiter(
  input: string, start: number, end: number, overlaps: (from: number, to: number) => boolean,
): boolean {
  let opener: string | undefined;
  for (const match of input.slice(start, end).matchAll(/\\[()[\]]/g)) {
    const index = start + match.index;
    // TeX 的 \\[4pt] 是换行间距参数，代码/链接中的伪标记也不参与配对。
    if (overlaps(index, index + 2) || escaped(input, index)) continue;
    const delimiter = match[0][1];
    if (delimiter === "(" || delimiter === "[") {
      if (opener) return true;
      opener = delimiter;
    } else if (opener) {
      if (delimiter !== (opener === "(" ? ")" : "]")) return true;
      opener = undefined;
    }
  }
  return false;
}

/** 原生解析只决定可转换的源码范围，不重写美元、空白或 Markdown 块边界。 */
export function findBackslashMath(input: string, tree: MarkdownNode, includeUnclosed = false): Map<number, MathRange> {
  const ranges = new Map<number, MathRange>();
  function visit(node: MarkdownNode) {
    if (protectedTypes.has(node.type)) return;
    if (node.type !== "paragraph" && node.type !== "heading" && node.type !== "tableCell") {
      node.children?.forEach(visit);
      return;
    }
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const protectedRanges: [number, number][] = [];
    let hasHtml = false;
    function protect(child: MarkdownNode) {
      if (protectedTypes.has(child.type)) {
        hasHtml ||= child.type === "html";
        const from = child.position?.start.offset;
        const to = child.position?.end.offset;
        if (from !== undefined && to !== undefined) protectedRanges.push([from, to]);
      } else child.children?.forEach(protect);
    }
    node.children?.forEach(protect);
    // HTML 标签可能包住正文，保守保留整段（包括 <code> 内的示例）。
    if (hasHtml) return;
    const overlaps = (from: number, to: number) => protectedRanges.some(([a, b]) => a < to && b > from);
    // 有歧义的容器整体保留，不能拒绝第一组后继续渲染后面的内层公式。
    if (hasNestedMathDelimiter(input, start, end, overlaps)) {
      if (includeUnclosed) ranges.set(start, { end });
      return;
    }
    const unclosed = new Set<string>();
    for (let cursor = start; cursor < end - 1; cursor += 1) {
      if (input[cursor] !== "\\") continue;
      const opener = input[cursor + 1];
      // 只有分隔符候选才回看转义奇偶，避免连续反斜杠逐字符回扫。
      if ((opener !== "(" && opener !== "[") || unclosed.has(opener) ||
        overlaps(cursor, cursor + 2) || escaped(input, cursor)) continue;
      const closer = opener === "(" ? ")" : "]";
      let close = cursor + 2;
      for (; close < end - 1; close += 1) {
        if (input[close] === "\\" && input[close + 1] === closer && !escaped(input, close)) break;
      }
      // 未闭合流式片段保持原文，同类开符不再重复扫描。
      if (close >= end - 1) {
        if (includeUnclosed) ranges.set(cursor, { end, pending: true });
        unclosed.add(opener);
        continue;
      }
      const open = cursor;
      cursor = close + 1;
      if (overlaps(open, close + 2)) continue;
      const body = input.slice(open + 2, close);
      if (!body.trim() || /(^|[^\\])\$/.test(body)) continue;
      if (opener === "[" && node.type === "tableCell") continue;
      ranges.set(open, node.type === "heading" ? { end: close + 2, inHeading: true } : { end: close + 2 });
    }
  }
  visit(tree);
  return ranges;
}

export function containsBackslashMath(input: string): boolean {
  return (input.includes("\\(") || input.includes("\\[")) &&
    findBackslashMath(input, protectionParser.parse(maskMathUnderlines(input))).size > 0;
}

export interface StreamingMathRange { start: number; end: number; nativeDollar?: boolean; pending?: boolean }

/** 只供补全阶段分析当前变化的块；冻结块的范围由调用方缓存。 */
export function getStreamingMathRanges(input: string): { ranges: StreamingMathRange[]; stableEnd: number } {
  if (!input.includes("\\(") && !input.includes("\\[") && !input.includes("$")) return { ranges: [], stableEnd: 0 };
  const tree = protectionParser.parse(maskMathUnderlines(input));
  const ranges: StreamingMathRange[] = [...findBackslashMath(input, tree, true)]
    .map(([start, range]) => ({ start, end: range.end, pending: range.pending }));
  function visit(node: MarkdownNode) {
    if (node.type === "math" || node.type === "inlineMath") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) ranges.push({ start, end, nativeDollar: true });
    } else node.children?.forEach(visit);
  }
  visit(tree);
  // footnote 等消息在 Streamdown 中是单块；仍可冻结最后一个顶层节点之前的范围。
  const stableEnd = tree.children.at(-1)?.position?.start.offset ?? 0;
  return { ranges: ranges.sort((a, b) => a.start - b.start), stableEnd };
}

export function analyzeCompletedMarkdown(input: string): { hasReferences: boolean } {
  // Python 的 list[int]: 也包含 "]:"。只有行首（含列表和引用前缀）可能出现定义时，
  // 才需要解析整篇以确认跨块引用。保留多行标签、转义字符和嵌套容器的原生解析。
  if (!input.includes("]:") || !/^[\t \uFEFF>+*0-9.)-]*\[/m.test(input)) return { hasReferences: false };
  function needsDocument(node: MarkdownNode): boolean {
    return node.type === "linkReference" || node.type === "imageReference" || node.type === "footnoteReference"
      || Boolean(node.children?.some(needsDocument));
  }
  return { hasReferences: needsDocument(protectionParser.parse(input)) };
}

declare module "micromark-util-types" {
  interface TokenTypeMap {
    cyreneBackslashMath: "cyreneBackslashMath";
    cyreneBackslashMathData: "cyreneBackslashMathData";
  }
}

/**
 * 在字符转义/强调解析前消费完整公式，直接输出 KaTeX 认识的数学节点。
 * 使用 text token 保留 strong/emphasis/delete 等容器，显示语义由 math-display 提供；
 * 不提升为 flow 节点，避免拆段、丢任务复选框或吞掉后文。
 */
function remarkBackslashMath(this: Processor) {
  const nativeParse = this.parser!;
  let ranges = new Map<number, MathRange>();
  let original = "";
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const context = this;
    const range = ranges.get(context.now().offset);
    if (!range) return nok;
    let inData = false;
    const consume: State = (code) => {
      if (context.now().offset === range.end) {
        if (inData) effects.exit("cyreneBackslashMathData");
        effects.exit("cyreneBackslashMath");
        return ok(code);
      }
      if (code === null) return nok(code);
      const lineEnding = code === -5 || code === -4 || code === -3;
      if (lineEnding) {
        if (inData) effects.exit("cyreneBackslashMathData");
        inData = false;
        effects.enter("lineEnding");
      } else if (!inData) {
        effects.enter("cyreneBackslashMathData");
        inData = true;
      }
      effects.consume(code);
      if (lineEnding) effects.exit("lineEnding");
      return consume;
    };
    return (code) => {
      effects.enter("cyreneBackslashMath");
      return consume(code);
    };
  };
  const syntax: Extension = { text: { 92: { name: "cyreneBackslashMath", tokenize } } };
  const fromMarkdown: FromMarkdownExtension = {
    enter: {
      cyreneBackslashMath(token) {
        const raw = this.sliceSerialize(token);
        // 标题中的 \[...\] 与 $$...$$ 一样跟随标题排版，不能生成块级 KaTeX 容器。
        const display = raw[1] === "[" && !ranges.get(token.start.offset)?.inHeading;
        // 仅去掉显示分隔符独占行造成的首尾换行，不能 trim 掉 TeX 控制空格。
        let value = raw.slice(2, -2).replace(/\r\n?/g, "\n");
        if (original) value = restoreMathUnderlines(value, original.slice(token.start.offset + 2, token.end.offset - 2));
        if (display) {
          value = value.replace(/^[ \t]*\n/, "");
          const trailingLine = /\n[ \t]*$/.exec(value);
          if (trailingLine && !escaped(value, trailingLine.index)) value = value.slice(0, trailingLine.index);
        }
        const node: InlineMath = {
          type: "inlineMath",
          value,
          data: {
            hName: "code",
            hProperties: { className: ["language-math", display ? "math-display" : "math-inline"] },
            hChildren: [{ type: "text", value }],
          },
        };
        this.enter(node, token);
      },
    },
    exit: { cyreneBackslashMath(token) { this.exit(token); } },
  };
  const data = this.data();
  (data.micromarkExtensions ??= []).push(syntax);
  (data.fromMarkdownExtensions ??= []).push(fromMarkdown);
  this.parser = (input, file) => {
    // 第一遍让原生插件标记链接、代码、HTML、美元数学和容器边界。
    // 第二遍只允许已验证的范围进入 tokenizer；每次 parse 均清空，不能泄漏到下一块。
    ranges = new Map();
    if (!input.includes("\\(") && !input.includes("\\[")) return nativeParse(input, file);
    const view = maskMathUnderlines(input);
    const tree = nativeParse(view, file);
    ranges = findBackslashMath(input, tree);
    if (!ranges.size) return view === input ? tree : nativeParse(input, file);
    try {
      // 候选可能在代码、链接或有歧义的嵌套分隔符里。只对已验证的公式沿用屏蔽。
      const source = view === input ? input : maskMathUnderlines(input, ranges);
      original = source === input ? "" : input;
      return nativeParse(source, file);
    } finally {
      original = "";
      ranges = new Map();
    }
  };
}

function remarkMessageMath(this: Processor) {
  this.use(remarkMath, dollarMathOptions).use(remarkBackslashMath);
}

export const messageMathPlugin = { remarkPlugin: remarkMessageMath };

// Use the existing syntax tree to ignore code, escaped delimiters and links.
// This parser does not import KaTeX or its fonts.
export function hasTypesetMath(input: string): boolean {
  if (!input.includes("$") && !input.includes("\\(") && !input.includes("\\[")) return false;
  return getStreamingMathRanges(input).ranges.some(range => !range.pending);
}
