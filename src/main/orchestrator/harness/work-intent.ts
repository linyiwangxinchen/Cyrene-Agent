import type { WorkConstraint } from "./work-contract";

// Extract *verbatim* guardrails for recall only. They never create a capability or authorize a tool.
const emphasis = /禁止|不要|不许|不得|不能|不可|勿|别(?:再|去|动|把|改|删|发|传|推|写|提|碰)|仅(?:限|允许|用|可)|只(?:能|读|限|允许|在|做|改|看|分析|检查)|必须|务必|需要先|保留|先确认|未经|除非|暂不|\b(?:must|never|only|do not|don't|without|read[ -]only|preserve)\b/giu;
export function userGuardrails(text: string): string[] {
  const lines = new Set<string>();
  for (const sentence of text.split(/[。！？；;\r\n]+/u)) {
    let covered = 0;
    for (const match of sentence.matchAll(emphasis)) {
      if (match.index < covered) continue;
      const start = Math.max(0, match.index - 48);
      const end = Math.min(sentence.length, start + 192);
      const line = sentence.slice(start,end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/gu,"").trim();
      if (line) lines.add((start ? "…":"") + line + (end < sentence.length ? "…":""));
      covered = end === sentence.length ? end : end - 48;
      if (lines.size > 24) lines.delete(lines.values().next().value!);
    }
  }
  return [...lines];
}

export function rememberConstraints(existing: WorkConstraint[], text: string, sourceId: string): WorkConstraint[] {
  const excerpt = (c: WorkConstraint) => c.source==="user" && !c.hard && c.id.startsWith("excerpt:");
  const fixed = existing.filter(c => !excerpt(c));
  const seen = new Map(existing.filter(excerpt).map(c => [c.text, c]));
  for (const [index,line] of userGuardrails(text).entries()) {
    seen.delete(line);
    seen.set(line,{id:"excerpt:"+sourceId+":"+index, source:"user",text:line, hard:false});
  }
  return [...fixed, ...[...seen.values()].slice(-24)];
}

/** A direct inspection-only instruction can narrow dispatch. Lifting this
 * temporary restriction never changes host grants or approval policy. */
export function inspectOnly(text:string,previous=false) {
  const line=text.trim();
  if (/^(?:(?:请|这轮|现在|先|暂时|继续|目前|那就)[，, ]*){0,4}(?:只读(?:分析|检查|排查|模式)?|只看(?:问题|原因)?|只(?:分析|检查|排查)(?:问题|原因)?|(?:不要|别|不许)(?:修改|改动|动|改)(?:任何)?(?:文件|代码)?|read[ -]only)(?:[，,。!！\s]|$)/iu.test(line) &&
      !/(?:然后|之后|接着|再|并)(?:去|直接)?(?:修复|动手|改)(?!天)/u.test(line.replace(/(?:明天|以后|下次|稍后)再改/gu,"")))return true;
  if (/^(?:(?:那就|请|好|继续|现在|接着)[，, ]*){0,4}(?:可以(?:开始)?(?:改|动手)|开始(?:改|动手)|修改|修复|动手改|解除只读|resume editing)/iu.test(line))return false;
  return previous;
}
