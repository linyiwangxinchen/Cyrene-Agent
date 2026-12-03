import fs from "node:fs";
import path from "node:path";

export interface ScopedRuntimePathsInput {
  workspaceRoot: string;
  binShell?: string;
  env?: NodeJS.ProcessEnv;
  /** Policy-only backends can name protected installs without editing their ACLs. */
  includeSystemInstallations?: boolean;
}

function realPath(value: string): string | undefined {
  try { return fs.realpathSync.native(value); } catch { return undefined; }
}

function isDirectory(value: string): boolean {
  try { return fs.statSync(value).isDirectory(); } catch { return false; }
}

function isFile(value: string): boolean {
  try { return fs.statSync(value).isFile(); } catch { return false; }
}

function key(value: string): string {
  return path.resolve(value).toLowerCase();
}

function within(value: string, root: string): boolean {
  const relative = path.relative(key(root), key(value));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** Recognize complete tool installations, not arbitrary ancestors of an executable. */
function installationRoot(executable: string): string | undefined {
  const directory = path.dirname(executable);
  switch (path.basename(executable).toLowerCase()) {
    case "node.exe":
      return isFile(path.join(directory, "node_modules", "npm", "package.json"))
        || isFile(path.join(directory, "npm.cmd")) ? directory : undefined;
    case "python.exe":
    case "python3.exe":
      return isDirectory(path.join(directory, "Lib", "encodings")) ? directory : undefined;
    case "git.exe":
    case "bash.exe": {
      // Git for Windows: cmd/git.exe, bin/bash.exe, usr/bin/bash.exe,
      // or mingw64/bin/git.exe all use dependencies across the same installation.
      const candidates = [directory, path.dirname(directory), path.dirname(path.dirname(directory))];
      return candidates.find(root => (
        isFile(path.join(root, "cmd", "git.exe"))
        && ["mingw64", "mingw32"].some(arch => isFile(path.join(root, arch, "bin", "git.exe")))
      ) || (
        path.basename(executable).toLowerCase() === "bash.exe"
        && isFile(path.join(root, "usr", "bin", "bash.exe"))
        && isFile(path.join(root, "etc", "profile"))
        && isDirectory(path.join(root, "usr", "lib"))
      ));
    }
  }
}

/**
 * Windows scoped-mode RX roots. No executable probes, command parsing, or
 * arbitrary PATH-directory grants: only known installed runtimes are included.
 * The caller must grant these at session initialization and keep them read-only.
 */
export function discoverScopedRuntimeReadPaths(input: ScopedRuntimePathsInput): string[] {
  const env = input.env ?? process.env;
  const envValue = (name: string) => Object.entries(env).find(([candidate]) => candidate.toLowerCase() === name.toLowerCase())?.[1];
  const canonical = (value: string) => realPath(value) ?? path.resolve(value);
  const broadRoots = [
    envValue("USERPROFILE"), envValue("LOCALAPPDATA"), envValue("APPDATA"), envValue("ProgramData"),
  ].filter((value): value is string => Boolean(value && path.isAbsolute(value))).map(canonical);
  const systemRoots = [envValue("SystemRoot"), envValue("ProgramFiles"), envValue("ProgramFiles(x86)")]
    .filter((value): value is string => Boolean(value && path.isAbsolute(value))).map(canonical);
  const workspace = canonical(input.workspaceRoot);
  const candidates: string[] = [];
  for (const entry of (envValue("PATH") ?? "").split(path.delimiter)) {
    const directory = entry.trim().replace(/^"|"$/g, "");
    if (!path.isAbsolute(directory) || /^(?:\\\\|\/\/)/u.test(directory)) continue;
    for (const binary of ["node.exe", "python.exe", "python3.exe", "git.exe", "bash.exe"]) {
      candidates.push(path.join(directory, binary));
    }
  }
  if (input.binShell && path.isAbsolute(input.binShell) && !/^(?:\\\\|\/\/)/u.test(input.binShell)) candidates.push(input.binShell);

  const roots = new Map<string, string>();
  for (const candidate of candidates) {
    // Windows Store aliases are not standalone runtimes, and protected package
    // locations must not receive ad-hoc grants that can fail the whole session.
    if (/(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(candidate)) continue;
    const executable = realPath(candidate);
    if (!executable || /(?:^|[\\/])WindowsApps(?:[\\/]|$)/i.test(executable) || !isFile(executable)) continue;
    const installation = installationRoot(executable);
    const root = installation && realPath(installation);
    if (!root || !within(executable, root)) continue;
    if (key(root) === key(path.parse(root).root)) continue;
    if (broadRoots.some(broad => within(broad, root))) continue;
    // System installations already carry machine-wide RX. Attempting to alter
    // their DACL as an ordinary user can make otherwise usable tools unusable.
    if (!input.includeSystemInstallations && systemRoots.some(system => within(root, system))) continue;
    // Workspace executables already have RX through MODIFY. An ancestor grant
    // is also excluded so its denyWrite cannot deny the workspace itself.
    if (within(root, workspace) || within(workspace, root)) continue;
    roots.set(key(root), root);
  }
  return [...roots.values()].filter(root => ![...roots.values()].some(other => key(other) !== key(root) && within(root, other)))
    .sort((a, b) => key(a).localeCompare(key(b)));
}
