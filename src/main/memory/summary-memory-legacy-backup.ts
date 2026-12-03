import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export const MAX_LEGACY_SUMMARY_BYTES = 128 * 1024;

async function safeParents(filePath: string, allowedRoot: string, create = false): Promise<void> {
  const root = path.resolve(allowedRoot);
  const relative = path.relative(root, path.dirname(filePath));
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("SUMMARY_LEGACY_BACKUP_OUTSIDE_ROOT");
  }
  let current = root;
  for (const part of ["", ...relative.split(path.sep).filter(Boolean)]) {
    current = path.join(current, part);
    if (create && part) await fs.mkdir(current).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    const stat = await fs.lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("SUMMARY_LEGACY_BACKUP_UNSAFE_DIRECTORY");
  }
}

async function readComplete(filePath: string, allowedRoot: string): Promise<Buffer | undefined> {
  try {
    await safeParents(filePath, allowedRoot);
    const stat = await fs.lstat(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("SUMMARY_LEGACY_BACKUP_UNSAFE_FILE");
    if (stat.size > MAX_LEGACY_SUMMARY_BYTES) throw new Error("SUMMARY_LEGACY_BACKUP_TOO_LARGE");
    const handle = await fs.open(filePath, "r");
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error("SUMMARY_LEGACY_BACKUP_CHANGED");
      const buffer = Buffer.alloc(MAX_LEGACY_SUMMARY_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size > MAX_LEGACY_SUMMARY_BYTES) throw new Error("SUMMARY_LEGACY_BACKUP_TOO_LARGE");
      return buffer.subarray(0, size);
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

/** Recovery-only bytes, deliberately outside .chapters and without a Markdown
 * extension: an untracked legacy note must never become source-backed recall. */
export async function preserveLegacySummary(input: {
  summaryPath: string;
  allowedRoot: string;
  shouldCommit: () => boolean | Promise<boolean>;
}): Promise<{ backupPath?: string; isCurrent: () => Promise<boolean> }> {
  const summaryPath = path.resolve(input.summaryPath);
  const content = await readComplete(summaryPath, input.allowedRoot);
  if (content === undefined) {
    // Absence is a baseline too: a manual note created while generation is in
    // flight must survive instead of being replaced by the delayed result.
    return { isCurrent: async () => await readComplete(summaryPath, input.allowedRoot) === undefined };
  }
  if (content.toString("utf8").replace(/^\uFEFF/u, "").startsWith("<!-- cyrene-summary-sources-")) {
    throw new Error("SUMMARY_LEGACY_BACKUP_CHANGED");
  }
  const id = createHash("sha256").update(content).digest("hex");
  const backupPath = path.join(path.dirname(summaryPath), ".legacy-backups", path.basename(summaryPath), `${id}.legacy`);
  const isCurrent = async () => {
    const current = await readComplete(summaryPath, input.allowedRoot);
    return current !== undefined && current.equals(content);
  };
  await safeParents(backupPath, input.allowedRoot, true);
  const existing = await readComplete(backupPath, input.allowedRoot);
  if (existing && !existing.equals(content)) throw new Error("SUMMARY_LEGACY_BACKUP_CONFLICT");
  if (!existing) {
    const tempPath = `${backupPath}.${randomUUID()}.tmp`;
    try {
      const handle = await fs.open(tempPath, "wx");
      try { await handle.writeFile(content); await handle.sync(); } finally { await handle.close(); }
      if (!await input.shouldCommit() || !await isCurrent()) throw new Error("SUMMARY_LEGACY_BACKUP_CHANGED");
      await safeParents(backupPath, input.allowedRoot);
      const target = await readComplete(backupPath, input.allowedRoot);
      if (target && !target.equals(content)) throw new Error("SUMMARY_LEGACY_BACKUP_CONFLICT");
      await fs.rename(tempPath, backupPath);
    } finally {
      await safeParents(tempPath, input.allowedRoot).then(() => fs.rm(tempPath, { force: true })).catch(() => undefined);
    }
  }
  const saved = await readComplete(backupPath, input.allowedRoot);
  if (!saved?.equals(content) || !await input.shouldCommit() || !await isCurrent()) throw new Error("SUMMARY_LEGACY_BACKUP_CHANGED");
  return { backupPath, isCurrent: async () => {
    const backup = await readComplete(backupPath, input.allowedRoot);
    return backup !== undefined && backup.equals(content) && await isCurrent();
  } };
}
