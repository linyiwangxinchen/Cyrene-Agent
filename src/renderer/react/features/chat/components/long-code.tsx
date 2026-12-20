import { useEffect, useRef, useState, type ReactNode } from "react";

// react-syntax-highlighter 的 renderer 只需读取 Prism 行树的文本和语法类。
// 保留整块分词的上下文（例如跨行注释），不向 DOM 转发标签、样式或任意属性。
interface CodeNode {
  value?: string;
  properties?: { className?: string[] };
  children?: CodeNode[];
}

function textOf(node: CodeNode): string {
  return node.value ?? node.children?.map(textOf).join("") ?? "";
}

function colored(node: CodeNode, index: number): ReactNode {
  const children = node.value ?? node.children?.map(colored);
  const className = node.properties?.className?.join(" ");
  return className ? <span key={index} className={className}>{children}</span> : children;
}

function CodeSection({ rows }: { rows: CodeNode[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [highlight, setHighlight] = useState(() => typeof IntersectionObserver === "undefined");

  useEffect(() => {
    if (highlight || !ref.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        setHighlight(true);
      }
    }, { rootMargin: "300px" });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [highlight]);

  // 未滚到的位置也保留全文，让页内查找、选取、复制和高度测量都能正常工作。
  return <span ref={ref}>{highlight ? rows.map(colored) : rows.map(textOf).join("")}</span>;
}

const LINES_PER_SECTION = 20;

export function renderLongCode({ rows }: { rows: CodeNode[] }) {
  const sections = [];
  for (let i = 0; i < rows.length; i += LINES_PER_SECTION) {
    sections.push(<CodeSection key={i} rows={rows.slice(i, i + LINES_PER_SECTION)} />);
  }
  return sections;
}
