// 语气注入器 —— 把通用语气规则注入 system prompt。
// 场景匹配（embedding 分类 + 场景台词注入）已整体移除：
// 阈值贴边导致超短输入频繁误判（如"去掉它"命中告别场景），误触发的硬指令
// 比不注入更糟。人格表达由人设 prompt + 通用语气规则承载。

import { createHash } from "node:crypto";
import { readPromptFileWithDiagnostics, type PromptLoadDiagnostic } from "../prompts/prompt-loader";

import { DEFAULT_TONE_RULES, formatToneRules } from "./tone-rules-core";

export interface ToneLoadDiagnostic extends PromptLoadDiagnostic {
  /** Preserve the attempted file result when an empty, missing or unreadable file uses the default. */
  attemptedFile?: PromptLoadDiagnostic;
}
let lastDiagnostic: ToneLoadDiagnostic | undefined;

export function getToneLoadDiagnostics(): Readonly<ToneLoadDiagnostic> | undefined {
  return lastDiagnostic ? { ...lastDiagnostic,
    ...(lastDiagnostic.attemptedFile ? { attemptedFile: { ...lastDiagnostic.attemptedFile } } : {}),
  } : undefined;
}

export function buildToneInjection(): string {
  const result = readPromptFileWithDiagnostics("tone-rules.md");
  const trimmed = result.content.trim();
  const frontmatter = trimmed.startsWith("---") ? /^---[\s\S]*?---\r?\n?/.exec(trimmed)?.[0] : undefined;
  const usesDefault = !trimmed.slice(frontmatter?.length ?? 0).trim();
  lastDiagnostic = usesDefault
    ? { filename: "tone-rules.md", status: "builtin-default", source: "builtin-default",
      bytes: Buffer.byteLength(DEFAULT_TONE_RULES, "utf8"), sha256: createHash("sha256").update(DEFAULT_TONE_RULES).digest("hex"),
      attemptedFile: { ...result.diagnostic } }
    : { ...result.diagnostic };
  return formatToneRules(result.content);
}
