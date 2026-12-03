import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export interface WorktreeDependencyStatus {
  directory: string;
  ecosystem: "node" | "python";
  state: "prepared" | "present" | "missing" | "blocked";
  reason?: "manifest_changed" | "external_link" | "copy_limit" | "invalid_tree" | "copy_failed" | "environment_not_portable";
  fingerprint?: string;
  files?: number;
}
interface PreparationInput {
  repoRoot: string;
  worktreePath: string;
  mainWorkspaceRoot: string;
  maxFiles?: number;
  maxBytes?: number;
}
const MANIFESTS = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", ".npmrc", ".yarnrc.yml"];
function within(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}
function same(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
function regularDirectory(target: string): boolean {
  return fs.lstatSync(target).isDirectory() && same(fs.realpathSync.native(target), path.resolve(target));
}
function fingerprint(directory: string): string {
  const hash = createHash("sha256");
  for (const name of MANIFESTS) {
    const file = path.join(directory, name);
    hash.update(name).update("\0");
    if (!fs.existsSync(file)) { hash.update("absent\0"); continue; }
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error("invalid_tree");
    hash.update(fs.readFileSync(file)).update("\0");
  }
  return hash.digest("hex");
}
function rebasePackageShim(contents: string, source: string, destination: string): string {
  const slash = (value: string) => value.replaceAll("\\", "/");
  const wsl = (value: string) => slash(value).replace(/^([A-Za-z]):\//u, (_, drive: string) => `/mnt/${drive.toLowerCase()}/`);
  for (const [from, to] of [[source, destination], [slash(source), slash(destination)], [wsl(source), wsl(destination)]]) {
    contents = contents.split(from).join(to);
  }
  return contents;
}
type Entry = { relative: string; kind: "directory" | "file" | "link"; size?: number; linkTarget?: string; directoryLink?: boolean };
function inventory(root: string, maxFiles: number, maxBytes: number): Entry[] {
  const entries: Entry[] = [];
  let bytes = 0;
  function visit(directory: string): void {
    for (const name of fs.readdirSync(directory)) {
      const source = path.join(directory, name);
      const stat = fs.lstatSync(source);
      const relative = path.relative(root, source);
      if (entries.length >= maxFiles) throw new Error("copy_limit");
      if (stat.isSymbolicLink()) {
        const target = fs.realpathSync.native(source);
        if (!within(target, root)) throw new Error("external_link");
        entries.push({ relative, kind: "link", linkTarget: path.relative(root, target), directoryLink: fs.statSync(target).isDirectory() });
      } else if (stat.isDirectory()) {
        entries.push({ relative, kind: "directory" });
        visit(source);
      } else if (stat.isFile()) {
        bytes += stat.size;
        if (bytes > maxBytes) throw new Error("copy_limit");
        entries.push({ relative, kind: "file", size: stat.size });
      } else throw new Error("invalid_tree");
    }
  }
  visit(root);
  return entries;
}

/** Copy local packages, never execute install hooks or fetch a package. Internal pnpm
 * links are rebased into the new tree; external/workspace links require explicit setup.
 * Each physical file is copied (not hardlinked), so child writes cannot change the source. */
async function prepareNode(source: string, target: string, input: PreparationInput): Promise<WorktreeDependencyStatus> {
  const base = { directory: path.relative(input.worktreePath, target) || ".", ecosystem: "node" as const };
  let staging: string | undefined;
  try {
    const before = fingerprint(source);
    if (before !== fingerprint(target)) return { ...base, state: "blocked", reason: "manifest_changed" };
    const destination = path.join(target, "node_modules");
    const receipt = path.join(destination, ".cyrene-dependencies.json");
    if (fs.existsSync(destination)) {
      if (!regularDirectory(destination)) return { ...base, state: "blocked", reason: "invalid_tree" };
      if (fs.existsSync(receipt)) {
        const previous = JSON.parse(fs.readFileSync(receipt, "utf8"));
        if (previous.fingerprint !== before) return { ...base, state: "blocked", reason: "manifest_changed" };
      }
      return { ...base, state: "present", fingerprint: before };
    }
    const packages = path.join(source, "node_modules");
    if (!fs.existsSync(packages)) return { ...base, state: "missing", fingerprint: before };
    if (!regularDirectory(packages) || !regularDirectory(target)) throw new Error("invalid_tree");
    const entries = inventory(packages, input.maxFiles ?? 30_000, input.maxBytes ?? 256 * 1024 * 1024);
    staging = path.join(target, `.cyrene-deps-${randomUUID()}`);
    fs.mkdirSync(staging);
    // Directory entries precede their children. Links are created last and point to
    // the final destination, never to the main checkout or temporary staging path.
    for (const entry of entries.filter(item => item.kind !== "link")) {
      const from = path.join(packages, entry.relative);
      const to = path.join(staging, entry.relative);
      if (!within(fs.realpathSync.native(from), packages)) throw new Error("external_link");
      if (entry.kind === "directory") fs.mkdirSync(to);
      else {
        const stat = fs.lstatSync(from);
        if (!stat.isFile() || stat.size !== entry.size) throw new Error("invalid_tree");
        await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        // pnpm shims embed absolute NODE_PATH values despite relative entrypoints.
        // Rebase only small text launchers in .bin, never package sources/binaries.
        if (path.basename(path.dirname(from)) === ".bin" && ["", ".cmd", ".ps1"].includes(path.extname(from)) && stat.size <= 512 * 1024) {
          const contents = await fs.promises.readFile(to, "utf8");
          if (!contents.includes("\0")) await fs.promises.writeFile(to, rebasePackageShim(contents, packages, destination));
        }
      }
    }
    for (const entry of entries.filter(item => item.kind === "link")) {
      const to = path.join(staging, entry.relative);
      const finalTarget = path.join(destination, entry.linkTarget!);
      const link = process.platform === "win32" && entry.directoryLink ? finalTarget : path.relative(path.dirname(path.join(destination, entry.relative)), finalTarget);
      fs.symlinkSync(link, to, entry.directoryLink ? (process.platform === "win32" ? "junction" : "dir") : "file");
    }
    if (fingerprint(source) !== before || fingerprint(target) !== before) throw new Error("manifest_changed");
    fs.writeFileSync(path.join(staging, ".cyrene-dependencies.json"), JSON.stringify({ version: 1, fingerprint: before, files: entries.length }));
    fs.renameSync(staging, destination);
    staging = undefined;
    return { ...base, state: "prepared", fingerprint: before, files: entries.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const reason = ["manifest_changed", "external_link", "copy_limit", "invalid_tree"].includes(message) ? message as WorktreeDependencyStatus["reason"] : "copy_failed";
    return { ...base, state: "blocked", reason };
  } finally {
    if (staging && within(staging, input.worktreePath) && path.basename(staging).startsWith(".cyrene-deps-")) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export async function prepareWorktreeDependencies(input: PreparationInput): Promise<WorktreeDependencyStatus[]> {
  const statuses: WorktreeDependencyStatus[] = [];
  if (!within(input.mainWorkspaceRoot, input.repoRoot)) return statuses;
  const projects: string[] = [];
  let current = input.mainWorkspaceRoot;
  while (within(current, input.repoRoot)) {
    projects.unshift(current);
    if (same(current, input.repoRoot)) break;
    current = path.dirname(current);
  }
  for (const source of projects) {
    const target = path.join(input.worktreePath, path.relative(input.repoRoot, source));
    if (fs.existsSync(path.join(target, "package.json"))) {
      let hasDependencies = true;
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(target, "package.json"), "utf8"));
        hasDependencies = [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies].some(group => group && Object.keys(group).length > 0);
      } catch {
        statuses.push({ directory: path.relative(input.worktreePath, target) || ".", ecosystem: "node", state: "blocked", reason: "invalid_tree" });
        continue;
      }
      if (hasDependencies) statuses.push(await prepareNode(source, target, input));
    }
    if (["pyproject.toml", "requirements.txt", "Pipfile"].some(file => fs.existsSync(path.join(target, file)))) {
      statuses.push({ directory: path.relative(input.worktreePath, target) || ".", ecosystem: "python", state: "missing", reason: "environment_not_portable" });
    }
  }
  return statuses;
}

export function describeWorktreeDependencies(statuses: readonly WorktreeDependencyStatus[]): string {
  if (!statuses.length) return "";
  const descriptions = statuses.map(item => `${item.directory} (${item.ecosystem}): ${item.state}${item.reason ? ` / ${item.reason}` : ""}`);
  return "依赖预检：" + descriptions.join("；") + "。prepared 表示已按相同清单复制主目录本地依赖，不代表运行测试已通过；present 表示已有本地目录。"
    + "missing/blocked 的项目不能假设测试可运行，也不要循环安装或联网重试；说明缺失项并让主任务准备。Python 虚拟环境含原路径，不能直接复制。"
    + "复制预算为 30000 项/256 MiB；超限或含指向依赖目录外的链接时保留原目录，需另行离线安装。修改依赖清单后应重新准备，不将旧依赖测试声称为新清单验证。";
}
