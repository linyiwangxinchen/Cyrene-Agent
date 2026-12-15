import directory from "../../shared/skill-directory.json";
import { SkillAuthoringError } from "./skill-authoring";
import { documentDigest } from "./skill-origin";
import type { ExtractedSkillFile } from "./skill-installer";

export interface DirectoryEntry {
  id: string;
  repository: string;
  path: string;
  commit: string;
  summary: string;
  keywords: string;
  /** SHA-256 over the exact documentation written to disk, never supplied by a model. */
  digest?: string;
}

export const SKILL_DIRECTORY: ReadonlyArray<Readonly<DirectoryEntry>> = Object.freeze(
  directory.map((item) => Object.freeze(item))
);

export function pinnedEntry(id: string) {
  const item = SKILL_DIRECTORY.find((item) => item.id === id && item.digest);
  if (!item)
    throw new SkillAuthoringError(
      "E_SKILL_NOT_PINNED",
      "仅可自动安装目录中已校验的文档。其他来源请使用需要确认的 skill_install。"
    );
  return item;
}

/** Repositories use different names for their supporting documents. The local
 * reference reader deliberately only accepts a flat, scanned references list.
 * Editors, optional metadata, preview icons and any executable are not skills. */
export function verifiedDocumentation(files: ExtractedSkillFile[], digest: string): ExtractedSkillFile[] {
  const result: ExtractedSkillFile[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    const name = file.relativePath;
    if (/^(?:agents\/openai\.yaml|assets\/[^/]+\.(?:png|svg)|metadata\.json)$/u.test(name)) continue;
    if (
      !/^(?:(?:rules\/|examples\/|references\/)?[\w.-]+\.md|(?:LICENSE|NOTICE)(?:\.txt)?)$/u.test(name) ||
      name.includes("..") ||
      file.data.includes(0)
    )
      throw new SkillAuthoringError("E_SKILL_NOT_DOCUMENTATION", "清单含未核准的内容，未写入。");
    const relativePath = name === "SKILL.md" || !name.endsWith(".md") ? name : "references/" + name.split("/").at(-1);
    if (seen.has(relativePath.toLowerCase()))
      throw new SkillAuthoringError("E_SKILL_NAME_COLLISION", "存在重名文档，未写入。");
    seen.add(relativePath.toLowerCase());
    result.push({ relativePath, data: file.data });
  }
  if (!result.some((f) => f.relativePath === "SKILL.md") || documentDigest(result) !== digest)
    throw new SkillAuthoringError("E_SKILL_INTEGRITY", "文档与目录中记录的 SHA-256 不一致，未安装。");
  return result;
}
