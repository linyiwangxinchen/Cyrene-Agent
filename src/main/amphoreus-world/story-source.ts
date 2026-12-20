import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { CYRENE_SOURCES } from "../canon-experience/sources";
import { STORY_TASKS } from "./story";

function libraryRoots(appPath: string): string[] {
  if (process.env.CYRENE_STORY_ROOT) return [path.resolve(process.env.CYRENE_STORY_ROOT)];
  const bases = [appPath, path.dirname(appPath), process.cwd(), path.dirname(process.cwd()),
    path.dirname(process.execPath), process.resourcesPath].filter(Boolean);
  return [...new Set(bases.map(base => path.resolve(base, "hsr-story-corpus")))];
}

/** Accept only a catalog id. No renderer-supplied filename, URL or free-form directory. */
export async function readStoryPage(page: number, roots = libraryRoots(process.cwd())) {
  const task = STORY_TASKS.get(page);
  const source = CYRENE_SOURCES.find(item => item.page === page);
  if (!task || !source) return null;
  const number = CYRENE_SOURCES.filter(item => item.chapter === source.chapter && item.page <= page).length;
  const file = task.title + ".md";
  const libraryFile = page === 81 ? path.join("02-相关补充", "03-" + file)
    : path.join("01-3.x主线", source.chapter, String(number).padStart(2, "0") + "-" + file);
  for (const root of roots) {
    for (const relative of [path.join("output", file), file, libraryFile, path.join("资料库", libraryFile)]) {
      const candidate = path.resolve(root, relative);
      try {
        const info = await fs.lstat(candidate);
        if (!info.isFile() || info.size > 1024 * 1024) return null;
        const bytes = await fs.readFile(candidate);
        if (createHash("sha256").update(bytes).digest("hex") !== task.sha256) return null;
        return { page, text: bytes.toString("utf8") };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      }
    }
  }
  return null;
}

export function readLocalStoryPage(page: number, appPath: string) {
  return readStoryPage(page, libraryRoots(appPath));
}
