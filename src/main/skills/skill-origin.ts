import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { ExtractedSkillFile } from "./skill-installer";

export const SKILL_SOURCE_MARKER = ".cyrene-source.json";
export type SkillOrigin =
  | { origin: "authored"; createdAt: string; updatedAt: string }
  | {
      origin: "github";
      repository: string;
      path: string;
      ref?: string;
      commit: string;
      installedAt: string;
      /** Only present on a host-pinned documentation install. */
      directoryDigest?: string;
    };

export function readSkillOrigin(skillDir: string): SkillOrigin | null {
  try {
    const marker = path.join(skillDir, SKILL_SOURCE_MARKER);
    const stat = fs.lstatSync(marker);
    if (!stat.isFile() || stat.size > 16384) return null;
    const value = JSON.parse(fs.readFileSync(marker, "utf8")) as SkillOrigin;
    return value && (value.origin === "authored" || value.origin === "github") ? value : null;
  } catch {
    return null;
  }
}

export function documentDigest(files: ExtractedSkillFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) =>
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0
  )) {
    hash.update(file.relativePath + "\0" + createHash("sha256").update(file.data).digest("hex") + "\n", "utf8");
  }
  return hash.digest("hex");
}

/** Never traverse links or an uncontrolled tree when checking/removing installed documentation. */
export function unchangedDocumentation(root: string, digest: string): boolean {
  try {
    const files: ExtractedSkillFile[] = [];
    let remaining = 5 * 1024 * 1024;
    if (!/^[a-f0-9]{64}$/.test(digest) || !fs.lstatSync(root).isDirectory()) return false;
    for (const prefix of ["", "references/"]) {
      const dir = path.join(root, prefix);
      if (prefix && !fs.existsSync(dir)) continue;
      if (!fs.lstatSync(dir).isDirectory()) return false;
      for (const name of fs.readdirSync(dir)) {
        if (!prefix && name === "references") {
          if (!fs.lstatSync(path.join(dir, name)).isDirectory()) return false;
          continue;
        }
        const target = path.join(dir, name);
        const stat = fs.lstatSync(target);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining || files.length >= 200) return false;
        if (!prefix && name === SKILL_SOURCE_MARKER) continue;
        remaining -= stat.size;
        files.push({ relativePath: prefix + name, data: fs.readFileSync(target) });
      }
    }
    return documentDigest(files) === digest;
  } catch {
    return false;
  }
}
