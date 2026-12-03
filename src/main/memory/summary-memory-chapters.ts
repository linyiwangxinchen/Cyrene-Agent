import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { readSummaryFile, writeSummaryFileAtomic, type SummaryReadResult } from "./summary-memory-store";
import type { SummaryMemoryTurnSource } from "./summary-memory-sources";

const HASH = /^[a-f0-9]{64}$/u;
const MAX_CHAPTER_CHARS = 1200;
const INDEX_CHARS = 9000;
export interface SummaryChapterCandidate {
  id: string;
  filePath: string;
  summaryPath: string;
  content: string;
  createdAt: number;
}
function sourcesInOrder(sources: readonly SummaryMemoryTurnSource[]): SummaryMemoryTurnSource[] {
  return [...new Map(sources.map(source => [JSON.stringify([
    source.conversationId, source.userTurnId, source.userEntryId, source.assistantEntryId,
  ]), { conversationId: source.conversationId, userTurnId: source.userTurnId,
    userEntryId: source.userEntryId, assistantEntryId: source.assistantEntryId }])).entries()]
    .sort(([a], [b]) => a.localeCompare(b)).map(([, source]) => source);
}
function chapterId(content: string, sources: readonly SummaryMemoryTurnSource[]): string {
  return createHash("sha256").update(JSON.stringify([content.replace(/\r\n?/gu, "\n"), sourcesInOrder(sources)])).digest("hex");
}
function directoryFor(summaryPath: string): string {
  return path.join(path.dirname(summaryPath), ".chapters", path.basename(summaryPath, ".md"));
}
async function safeDirectory(directory: string, allowedRoot: string): Promise<boolean> {
  const relative = path.relative(path.resolve(allowedRoot), path.resolve(directory));
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("SUMMARY_CHAPTER_OUTSIDE_ROOT");
  let current = path.resolve(allowedRoot);
  try {
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("SUMMARY_CHAPTER_UNSAFE_DIRECTORY");
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Bound simultaneous file opens, rather than excluding old sessions before relevance scoring. */
export async function mapSummaryFiles<T, R>(items: readonly T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const result = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      result[index] = await read(items[index]);
    }
  }));
  return result;
}

/** Archive first, then the caller may roll its short summary forward. Retrying the
 * same snapshot uses the same content address. Indexes are hints, never evidence. */
export async function archiveSummaryChapter(input: {
  summaryPath: string;
  allowedRoot: string;
  file: SummaryReadResult;
  shouldCommit: () => boolean | Promise<boolean>;
}): Promise<string | undefined> {
  if (!input.file.content.trim() || !input.file.sources?.length) return;
  const sources = sourcesInOrder(input.file.sources);
  const content = input.file.content.replace(/\r\n?/gu, "\n");
  const id = chapterId(content, sources);
  const directory = directoryFor(input.summaryPath);
  const filePath = path.join(directory, `${id}.md`);
  await writeSummaryFileAtomic(filePath, content, MAX_CHAPTER_CHARS, input.allowedRoot, input.shouldCommit, sources);
  const index = { version: 1, id, content, createdAt: Date.now() };
  await writeSummaryFileAtomic(path.join(directory, `${id}.index.json`), JSON.stringify(index), INDEX_CHARS,
    input.allowedRoot, input.shouldCommit);
  return id;
}

/** Index corruption/missing indexes do not destroy chapters. Reconstruct the
 * affected hint in memory from the immutable Markdown, without writes during recall. */
export async function listSummaryChapters(summaryPaths: readonly string[], allowedRoot: string): Promise<SummaryChapterCandidate[]> {
  const groups = await mapSummaryFiles([...new Set(summaryPaths)], async summaryPath => {
    const directory = directoryFor(summaryPath);
    if (!await safeDirectory(directory, allowedRoot).catch(() => false)) return [];
    const names = await fs.readdir(directory).catch(() => []);
    return names.filter(name => /^[a-f0-9]{64}\.md$/u.test(name)).map(name => ({ summaryPath, directory, id: name.slice(0, -3) }));
  });
  const candidates = await mapSummaryFiles(groups.flat(), async ({ summaryPath, directory, id }) => {
    const filePath = path.join(directory, `${id}.md`);
    try {
      const indexFile = await readSummaryFile(path.join(directory, `${id}.index.json`), INDEX_CHARS, allowedRoot);
      if (indexFile.truncated) throw new Error("INDEX_TOO_LARGE");
      const index = JSON.parse(indexFile.content);
      if (index.version !== 1 || index.id !== id || typeof index.content !== "string"
        || Array.from(index.content).length > MAX_CHAPTER_CHARS || !Number.isFinite(index.createdAt)) throw new Error("INDEX_INVALID");
      return { id, filePath, summaryPath, content: index.content, createdAt: index.createdAt } as SummaryChapterCandidate;
    } catch {
      const file = await readSummaryFile(filePath, MAX_CHAPTER_CHARS, allowedRoot).catch(() => undefined);
      if (!file?.sources?.length || file.truncated || chapterId(file.content, file.sources) !== id) return;
      return { id, filePath, summaryPath, content: file.content, createdAt: 0 } as SummaryChapterCandidate;
    }
  });
  return candidates.filter((item): item is SummaryChapterCandidate => Boolean(item));
}

export async function readSummaryChapter(candidate: SummaryChapterCandidate, allowedRoot: string): Promise<SummaryReadResult | undefined> {
  if (!HASH.test(candidate.id) || candidate.filePath !== path.join(directoryFor(candidate.summaryPath), `${candidate.id}.md`)) return;
  const file = await readSummaryFile(candidate.filePath, MAX_CHAPTER_CHARS, allowedRoot).catch(() => undefined);
  if (!file?.sources?.length || file.truncated || chapterId(file.content, file.sources) !== candidate.id) return;
  return file;
}
