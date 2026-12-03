import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { app } from "electron";
import { findPromptPath, getExternalContentPaths } from "../external-content-paths";

export type PromptLoadStatus = "loaded" | "missing" | "read-error" | "builtin-default";
export type PromptLoadSource = "user-override" | "packaged" | "repository" | "configured" | "file" | "unresolved" | "builtin-default";
export interface PromptLoadDiagnostic {
  filename: string;
  status: PromptLoadStatus;
  source: PromptLoadSource;
  filePath?: string;
  sourceDirectory?: string;
  /** Selected file's original bytes; for a builtin default, its UTF-8 source text. */
  sha256?: string;
  bytes: number;
}

const MAX_PROMPT_DIAGNOSTICS = 128;
const diagnostics = new Map<string, PromptLoadDiagnostic>();

function selectedSource(directory: string): PromptLoadSource {
  const same = (left: string, right: string) => path.resolve(left) === path.resolve(right);
  try {
    if (same(directory, path.join(app.getPath("userData"), "prompts"))) return "user-override";
    if (app.isPackaged && same(directory, path.join(path.dirname(app.getPath("exe")), "prompts"))) return "packaged";
    if (!app.isPackaged && process.env.CYRENE_HEADLESS === "1" && process.env.CYRENE_PROMPTS_DIR
      && same(directory, process.env.CYRENE_PROMPTS_DIR)) return "configured";
    if (!app.isPackaged && same(directory, path.join(app.getAppPath(), "prompts"))) return "repository";
  } catch { /* The selected path remains useful when host metadata is unavailable. */ }
  return "file";
}

function remember(diagnostic: PromptLoadDiagnostic): void {
  diagnostics.delete(diagnostic.filename);
  diagnostics.set(diagnostic.filename, { ...diagnostic });
  while (diagnostics.size > MAX_PROMPT_DIAGNOSTICS) diagnostics.delete(diagnostics.keys().next().value!);
}

/** Returns detached metadata only. Calling this never reads a file or changes lookup order. */
export function getPromptLoadDiagnostics(): readonly Readonly<PromptLoadDiagnostic>[] {
  return [...diagnostics.values()].map(item => ({ ...item }));
}

/** One shared read for prompt and tone consumers; content is never retained in diagnostics. */
export function readPromptFileWithDiagnostics(filename: string): { content: string; diagnostic: PromptLoadDiagnostic } {
  let diagnostic: PromptLoadDiagnostic = { filename, status: "missing", source: "unresolved", bytes: 0 };
  let content = "";
  try {
    const directories = getExternalContentPaths().promptDirectories;
    const filePath = findPromptPath(filename, directories);
    if (filePath) {
      const sourceDirectory = directories.find(directory => path.resolve(path.join(directory, filename)) === path.resolve(filePath))
        ?? path.dirname(filePath);
      diagnostic = { ...diagnostic, filePath, sourceDirectory, source: selectedSource(sourceDirectory) };
      const bytes = fs.readFileSync(filePath);
      content = bytes.toString("utf8");
      diagnostic = { ...diagnostic, status: "loaded", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
    }
  } catch {
    // Error text can quote content or host details; only the fixed status is retained.
    content = "";
    diagnostic = { ...diagnostic, status: "read-error" };
  }
  remember(diagnostic);
  return { content, diagnostic };
}

/**
 * 加载 prompts 目录下的 Markdown/文本文件。
 * 文件不存在或读取失败时返回空字符串，避免调用方因 prompt 缺失崩溃。
 */
export function loadPromptFile(filename: string): string {
  return readPromptFileWithDiagnostics(filename).content.trim();
}
