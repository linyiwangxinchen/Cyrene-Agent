// 用户直接粘贴的源码不能交给 Markdown 解析，否则缩进会折叠，JSX 标签也会消失。
// 显式围栏、公式仍走原有的高亮、复制和预览流程。
const fencedBlock = /^ {0,3}(?:`{3}|~{3})/m;
const mathBlock = /^[ \t]*(?:\$\$|\\\[)/m;
const declaration = /^(?:(?:async )?(?:class|def|fn|func|function|import|export|return)\s|(?:let|const|var)\s[^=\r\n]*=|#include\s*[<"])/;
const markup = /^<\/?[a-zA-Z!][\w:.-]*(?:\s|\/?>)/;

export function isUnfencedSource(text: string): boolean {
  if (fencedBlock.test(text) || mathBlock.test(text)) return false;
  const source = text.trim();
  if (!source.includes("\n")) {
    // 长的压缩源码或 JSON，排除普通链接和短的行内代码。
    return source.length >= 256 && (
      declaration.test(source) || markup.test(source) || /^(?:\{\s*"|\[\s*[{\["\d])/.test(source)
    );
  }

  // 只检查开头的有限行数。孤立的一处符号不足以把一段对话判为源码。
  let signals = 0;
  for (const line of source.split("\n", 120)) {
    const value = line.trim();
    if (!value || /^(?:[-*+] |\d+\. |> |# )/.test(value)) continue;
    const structured = declaration.test(value) || markup.test(value)
      || /(?:[;{}]|=>|\):)$/.test(value) || /^[\[\]],?$/.test(value);
    const indented = /^(?:\t| {2})/.test(line) && /[=():{}\[\]]/.test(value);
    if ((structured || indented) && ++signals >= 2) return true;
  }
  return false;
}

export function trimUserMessage(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed === text) return trimmed;
  return fencedBlock.test(text) || isUnfencedSource(text) ? text : trimmed;
}
