// @vitest-environment jsdom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ant-design/x", async () => {
  const ReactModule = await import("react");
  return {
    Bubble: { List: () => null },
    CodeHighlighter: ({ children, lang, highlightProps }: {
      children?: React.ReactNode; lang?: string; highlightProps?: { language?: string };
    }) => ReactModule.createElement("code", { "data-title": lang, "data-language": highlightProps?.language ?? lang }, children),
    Think: () => null,
    ThoughtChain: () => null,
  };
});
vi.mock("../../../../../shared/renderer-base", () => ({ resolveAsset: (path: string) => path }));
vi.mock("./StreamdownMessageContent.css", () => ({}));
// svg 资产 import 在 node 测试环境不可加载，mock 掉图标资产表
vi.mock("./file-icon-assets", () => ({
  FILE_ICON_URLS: { default: "default-url" },
  FILE_NAME_MAP: {},
  FILE_EXT_MAP: {},
}));
vi.mock("./MermaidBlock", () => ({ MermaidBlock: () => React.createElement("div", null, "diagram") }));
vi.mock("./SvgCardBlock", () => ({ SvgCardBlock: () => React.createElement("div", null, "svg") }));

import { MarkdownContent } from "./ChatMessageList";
import * as streamdownMath from "./streamdown-math";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

async function update(content: string, streaming: boolean) {
  // Warm the deferred renderer so the assertion observes the completed
  // Suspense retry rather than its intentional plain-text fallback.
  const renderer = await import("./StreamdownMessageContent");
  if (streamdownMath.hasTypesetMath(content)) await renderer.preloadMessageMath();
  await act(async () => {
    root.render(React.createElement(MarkdownContent, { content, streaming }));
    // Markdown is intentionally lazy in the production Web bundle; allow the
    // dynamic chunk and its Suspense retry to settle before inspecting the DOM.
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("MarkdownContent Streamdown lifecycle", () => {

  it("keeps native dollar TeX correct through every closing-fence prefix and completion", async () => {
    const stem = "$$\nx^2\n";
    for (const closing of ["", "$", "$$"]) {
      await update(stem + closing, true);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(["x^2"]);
      expect(container.querySelector(".katex-error")).toBeNull();
    }
    const content = stem + "$$\n\n后文";
    await update(content, true);
    const node = container.querySelector(".katex");
    await update(content, false);
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(["x^2"]);
    expect(container.querySelector(".katex")).toBe(node);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });

  it("keeps math aligned to raw source during duplicate-definition streaming and replacement", async () => {
    const defs = "[r]: https://example.com\n[r]: https://example.com\n\n";
    const formula = String.raw`\(x\in [0,1)\)`;
    const content = defs + formula + "\n\n[引用][r]\n\n后文";
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent))
        .toEqual(index < defs.length + formula.length ? [] : [String.raw`x\in [0,1)`]);
      expect(container.querySelector(".katex-error")).toBeNull();
    }
    await update(content, false);
    expect(container.querySelector('a[href="https://example.com/"]')).not.toBeNull();
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
    await update(String.raw`\(y\in [1,2)\)` + "\n\n后续正文", true);
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual([String.raw`y\in [1,2)`]);
    await update(String.raw`\(y\in [1,2)\)` + "\n\n后续正文", false);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后续正文");
  });

  it.each([
    String.raw`\(a \(b\) + \(c\)\)`,
    String.raw`\[a \[b\] + \[c\]\]`,
    String.raw`\(a \[b\] + \(c\)\)`,
    String.raw`\[a \(b\) + \[c\]\]`,
    String.raw`\(a \[b\] + \[c\]`,
  ])("never renders a partial nested group while streaming: %s", async (nested) => {
    const first = String.raw`\(p\)`;
    const last = String.raw`\(q\)`;
    const content = first + "\n\n" + nested + "\n\n" + last + "\n\n后文";
    const lastClosedAt = content.indexOf(last) + last.length;
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      const expected = index < first.length ? [] : index < lastClosedAt ? ["p"] : ["p", "q"];
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(expected);
    }
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
    const nodes = [...container.querySelectorAll(".katex")];
    await update(content, false);
    nodes.forEach((node, index) => expect(container.querySelectorAll(".katex")[index]).toBe(node));
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(["p", "q"]);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });


  it.each(["```", "~~~"])("defers only the unfinished code block and retains completed DOM (%s)", async (fence) => {
    const first = "## 示例\n\n" + fence + "ts\nconst n = 1";
    await update(first, true);
    const block = container.querySelector('code[data-title="ts"]');
    expect(block?.textContent).toContain("const n = 1");
    expect(block?.getAttribute("data-language")).toBe("text");
    const next = first + "\n" + fence + "\n\n接下来的内容";
    await update(next, true);
    expect(block?.getAttribute("data-language")).toBe("ts");
    const paragraph = container.querySelector("p");
    await update(next, false);
    expect(container.querySelector("p")).toBe(paragraph);
    expect(container.querySelector("code")).toBe(block);
    expect(block?.getAttribute("data-language")).toBe("ts");
  });

  it("highlights an unterminated fence at the end of a response", async () => {
    const source = "```ts\nlet a = 1";
    await update(source, true);
    expect(container.querySelector("code")?.getAttribute("data-language")).toBe("text");
    await update(source, false);
    expect(container.querySelector("code")?.getAttribute("data-language")).toBe("ts");
  });

  it("keeps an inline formula in a heading through streaming and completion", async () => {
    const title = String.raw`###比较 \[\frac{\partial f}{\partial x}\] 与 $$\nabla f$$`;
    for (let index = 2; index <= title.length; index++) await update(title.slice(0, index), true);
    const source = title + "\n\n后文";
    await update(source, true);
    const formulas = [...container.querySelectorAll("h3 .katex")];
    expect(formulas).toHaveLength(2);
    await update(source, false);
    expect(container.querySelector("h3 .katex-display, .katex-error")).toBeNull();
    formulas.forEach((node, index) => expect(container.querySelectorAll("h3 .katex")[index]).toBe(node));
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });

  it("keeps ordinary message completion stable without math-range analysis", async () => {
    const detect = vi.spyOn(streamdownMath, "analyzeCompletedMarkdown");
    const ranges = vi.spyOn(streamdownMath, "getStreamingMathRanges");
    try {
      await update("普通", true);
      await update("普通正文", true);
      expect(detect).not.toHaveBeenCalled();
      expect(ranges).not.toHaveBeenCalled();
      await update("普通正文", false);
      expect(detect).toHaveBeenCalledTimes(1);
      const paragraph = container.querySelector("p");
      expect(paragraph?.textContent).toBe("普通正文");
      await update("普通正文", false);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(container.querySelector("p")).toBe(paragraph);
      expect(ranges).not.toHaveBeenCalled();
    } finally {
      detect.mockRestore();
      ranges.mockRestore();
    }
  });

  it.each([String.raw`x\in [0,1)`, String.raw`f([a,b),\{x\})`])("protects real math ranges through every character prefix: %s", async (tex) => {
    const formula = `\\(${tex}\\)`;
    const content = formula + " 完成\n\n后文";
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent))
        .toEqual(index < formula.length ? [] : [tex]);
      expect(container.querySelector(".katex-error")).toBeNull();
    }
    const math = container.querySelector(".katex");
    expect(math).not.toBeNull();
    await update(content, false);
    expect(container.querySelector(".katex")).toBe(math);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });

  it.each(["```text\n\\[\n```", String.raw`<code>\[</code>`, String.raw`[文档](https://example.com/\[)`])("keeps later image completion through streaming with a pseudo opener: %s", async (prefix) => {
    const start = prefix + "\n\n![示意](https://example.com/";
    const content = start + "image";
    for (let index = start.length; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      expect(container.querySelector('[data-streamdown="image-placeholder"]')).not.toBeNull();
    }
    await update(content + ".png)", true);
    expect(container.querySelector('img[alt="示意"]')?.getAttribute("src")).toBe("https://example.com/image.png");
    await update(content + ".png)", false);
    expect(container.querySelector('img[alt="示意"]')?.getAttribute("src")).toBe("https://example.com/image.png");
    expect(container.querySelector(".katex")).toBeNull();
  });

  it.each([String.raw`\(x\)`, "$x$"])("restores cross-block reference hrefs on completion: %s", async (formula) => {
    for (const definitionFirst of [false, true]) {
      const parts = [formula, "[引用][ref]", "后文"];
      parts.splice(definitionFirst ? 0 : parts.length, 0, "[ref]: https://example.com");
      const content = parts.join("\n\n");
      for (let index = 0; index <= content.length; index += 1) await update(content.slice(0, index), true);
      await update(content, false);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(["x"]);
      expect(container.querySelector('a[href="https://example.com/"]')).not.toBeNull();
      expect(container.textContent).not.toContain("[引用][ref]");
      expect(container.textContent).toContain("后文");
    }
  });

  it("skips whole-document detection while streaming and detects once on completion without rebuilding math", async () => {
    const detect = vi.spyOn(streamdownMath, "analyzeCompletedMarkdown");
    try {
      const content = String.raw`\(x\)` + "\n\n已冻结正文。\n\n后续流式文字。";
      for (let index = 0; index <= content.length; index += 1) await update(content.slice(0, index), true);
      expect(detect).not.toHaveBeenCalled();
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(["x"]);
      const math = container.querySelector(".katex");
      expect(math).not.toBeNull();
      await update(content, false);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(detect).toHaveBeenLastCalledWith(content);
      expect(container.querySelector(".katex")).toBe(math);
      expect(container.querySelector("p:last-child")?.textContent).toBe("后续流式文字。");
      await update(content, false);
      expect(detect).toHaveBeenCalledTimes(1);
      expect(container.querySelector(".katex")).toBe(math);
      await update(content + "追加", true);
      expect(detect).toHaveBeenCalledTimes(1);
      await update(content + "追加", false);
      expect(detect).toHaveBeenCalledTimes(2);
      expect(detect).toHaveBeenLastCalledWith(content + "追加");
      expect(container.querySelector(".katex")).toBe(math);
    } finally {
      detect.mockRestore();
    }
  });

  it.each([
    ["inline", "aligned", String.raw`\begin{aligned}a&=b\\[4pt]c&=d\end{aligned}`],
    ["display", "aligned", String.raw`\begin{aligned}a&=b\\[4pt]c&=d\end{aligned}`],
    ["inline", "matrix", String.raw`\begin{matrix}a&b\\[4pt]c&d\end{matrix}`],
    ["display", "matrix", String.raw`\begin{matrix}a&b\\[4pt]c&d\end{matrix}`],
  ])("keeps row spacing through character streaming: %s %s", async (kind, _environment, tex) => {
    const open = kind === "inline" ? "\\(" : "\\[";
    const close = kind === "inline" ? "\\)" : "\\]";
    const content = `${open}${tex}${close}\n\n后文`;
    const closedAt = open.length + tex.length + close.length;
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent))
        .toEqual(index < closedAt ? [] : [tex]);
      expect(container.querySelector(".katex-error")).toBeNull();
    }
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
    expect(container.querySelectorAll(".katex-display")).toHaveLength(kind === "display" ? 1 : 0);
    const node = container.querySelector(".katex");
    await update(content, false);
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual([tex]);
    expect(container.querySelector(".katex")).toBe(node);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });

  it.each([
    ["\\(x\n+y\\) 价格 $5\n\n后文", "x\n+y", undefined],
    ["**结果 \\[x=1\\] 完成**\n\n后文", "x=1", '[data-streamdown="strong"]'],
    ["*结果 \\[x=1\\] 完成*\n\n后文", "x=1", "em"],
    ["~~结果 \\[x=1\\] 完成~~\n\n后文", "x=1", "del"],
    ["\\[x\\ \\]\n\n后文", "x\\ ", undefined],
    ["\\(x\\ \\)\n\n后文", "x\\ ", undefined],
  ])("keeps exact math, following prose and formatting through every prefix: %s", async (content, tex, tag) => {
    const close = Math.max(content.indexOf("\\)"), content.indexOf("\\]")) + 2;
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      expect([...container.querySelectorAll("annotation")].map((node) => node.textContent))
        .toEqual(index < close ? [] : [tex]);
      expect(container.querySelector(".katex-error")).toBeNull();
    }
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
    if (content.includes("价格")) expect(container.textContent).toContain("价格 $5");
    if (tag) expect(container.querySelector(tag)?.textContent).toMatch(/^结果 .* 完成$/s);
    const nodes = [...container.querySelectorAll(".katex")];
    await update(content, false);
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual([tex]);
    nodes.forEach((node, index) => expect(container.querySelectorAll(".katex")[index]).toBe(node));
    if (tag) expect(container.querySelector(tag)?.textContent).toMatch(/^结果 .* 完成$/s);
    expect(container.querySelector("p:last-child")?.textContent).toBe("后文");
  });
  it("keeps exact math and currency text through character-by-character streaming", async () => {
    const content = String.raw`价格 $5，税率 \(r=0.2\)\(a\)` + "\n\n> - > \\[\n>   >x>0\n>   > \\]";
    const expected = ["r=0.2", "a", "x>0"];
    for (let index = 0; index <= content.length; index += 1) {
      await update(content.slice(0, index), true);
      if (index >= content.indexOf("\\)") + 2) {
        const annotations = [...container.querySelectorAll("annotation")].map((node) => node.textContent);
        expect(annotations).toEqual(expected.slice(0, annotations.length));
      }
    }
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(expected);
    const copy = container.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".katex").forEach((node) => node.remove());
    expect(copy.textContent).toContain("价格 $5，税率 ");
    const nodes = [...container.querySelectorAll(".katex")];
    await update(content, false);
    expect([...container.querySelectorAll("annotation")].map((node) => node.textContent)).toEqual(expected);
    nodes.forEach((node, index) => expect(container.querySelectorAll(".katex")[index]).toBe(node));
  });

  it("waits for a closing backslash delimiter and preserves the completed KaTeX nodes", async () => {
    const content = "行内 \\(h=\\dfrac{5b}{12}\\)\n\n\\[\nx^2+y^2=z^2\n\\]";
    const displayStart = content.indexOf("\\[");
    for (let index = 0; index <= displayStart; index += 1) {
      await update(content.slice(0, index), true);
      if (index < content.indexOf("\\)") + 2) expect(container.querySelector(".katex")).toBeNull();
    }
    await update(content.slice(0, -1), true);
    expect(container.querySelectorAll(".katex")).toHaveLength(1);
    expect(container.querySelector(".katex-display")).toBeNull();
    await update(content, true);
    const nodes = [...container.querySelectorAll(".katex")];
    expect(nodes).toHaveLength(2);
    expect(container.querySelectorAll(".katex-display")).toHaveLength(1);
    await update(content, false);
    expect([...container.querySelectorAll(".katex")]).toEqual(nodes);
    nodes.forEach((node, index) => expect(container.querySelectorAll(".katex")[index]).toBe(node));
    await update(content, false);
    nodes.forEach((node, index) => expect(container.querySelectorAll(".katex")[index]).toBe(node));
  });

  it("preserves the rendered KaTeX tree when a math response completes and later state updates repeat", async () => {
    const content = "公式：$E=mc^2$\n\n$$a^2+b^2=c^2$$";
    await update(content, true);
    const streamedMath = container.querySelector(".katex");
    expect(streamedMath).not.toBeNull();

    await update(content, false);
    expect(container.querySelector(".katex")).toBe(streamedMath);

    await update(content, false);
    expect(container.querySelector(".katex")).toBe(streamedMath);
  });

  it("replaces an incomplete streamed fence with completed unrelated content without stale blocks", async () => {
    await update("~~~ts\nconst oldAnswer = true;", true);
    expect(container.textContent).toContain("oldAnswer");

    await update("完全替换 BBB", false);

    expect(container.textContent).toContain("完全替换 BBB");
    expect(container.textContent).not.toContain("oldAnswer");
  });

  it("contains neither XMarkdown nor the performance renderer injection", () => {
    const source = readFileSync(resolve(__dirname, "ChatMessageList.tsx"), "utf8");

    expect(source).not.toContain("@ant-design/x-markdown");
    expect(source).not.toContain("__cyreneChatPerfMarkdownRenderer");
  });
});
