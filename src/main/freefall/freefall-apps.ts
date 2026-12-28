import { shell } from "electron";
import { existsSync, readlinkSync } from "node:fs";
import { readdir, realpath, lstat } from "node:fs/promises";
import { win32 as path } from "node:path";

export function paintPath() {
  const classic = path.join(process.env.SystemRoot!, "System32", "mspaint.exe");
  if (existsSync(classic)) return classic;
  // Newer Paint ships as an MSIX app with an app execution alias.
  if (process.env.LOCALAPPDATA && process.env.ProgramFiles) {
    const alias = path.join(process.env.LOCALAPPDATA, "Microsoft/WindowsApps/mspaint.exe");
    try {
      const destination = path.relative(
        path.join(process.env.ProgramFiles, "WindowsApps"),
        readlinkSync(alias),
      );
      if (/^Microsoft\.Paint_[^\\]+__8wekyb3d8bbwe\\(?:PaintApp\\)?mspaint\.exe$/i.test(destination))
        return alias;
    } catch {
      /* Alias not installed. */
    }
  }
  throw Error("未找到系统画图，请检查是否已安装");
}

const builtins = [
  {
    names: ["计算器", "calc", "calculator"],
    exe: "calc.exe",
    processes: ["calculatorapp.exe", "calculator.exe", "calc.exe"],
  },
  { names: ["记事本", "notepad"], exe: "notepad.exe", processes: ["notepad.exe"] },
  {
    names: ["画图", "系统画图", "mspaint", "paint", "microsoft paint"],
    exe: "mspaint.exe",
    processes: ["mspaint.exe", "paint.exe"],
  },
];
const restricted =
  /(?:^|\\)(?:cmd|conhost|powershell(?:_ise)?|pwsh|wt|windowsterminal|bash|sh|wsl|cscript|wscript|mshta|rundll32|regedit|explorer|cyrene|electron|node|pythonw?\d*|1password|bitwarden|keepass(?:xc)?|dashlane|lastpass|protonpass)\.exe$|unins|setup|install|updater/i;
const localPath = /^[a-z]:\\[^:]*\.exe$/i;
const key = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export const isAppName = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[\p{L}\p{N}][\p{L}\p{N} .+_&()-]{0,63}$/u.test(key(s)) &&
  !/\.(exe|lnk|cmd|bat|url|ps1)$/i.test(key(s));
function installedPath(target: string) {
  if (!localPath.test(target) || restricted.test(target)) return false;
  return [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
  ].some((root) => root && target.toLowerCase().startsWith(root.toLowerCase() + "\\"));
}

// Match a name locally. Never send the Start menu, executable paths or
// shortcut arguments to the model. Never run a shortcut itself.
async function shortcut(name: string, signal: AbortSignal) {
  const labels = new Set([name]);
  if (name === "edge") labels.add("microsoft edge");
  if (name === "chrome") labels.add("google chrome");
  if (name === "vscode" || name === "vs code") labels.add("visual studio code");
  const folders = [process.env.ProgramData, process.env.APPDATA]
    .filter((dir): dir is string => !!dir && /^[a-z]:\\/i.test(dir))
    .map((dir) => path.join(dir, "Microsoft/Windows/Start Menu/Programs"));
  const found = new Map<string, string>();
  for (let i = 0; i < folders.length && i < 512; i++) {
    signal.throwIfAborted();
    const dir = folders[i];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        folders.push(file);
        continue;
      }
      if (!entry.isFile() || !/\.lnk$/i.test(entry.name) || !labels.has(key(entry.name.slice(0, -4))))
        continue;
      try {
        const { target, args } = shell.readShortcutLink(file);
        if (args?.trim() || !installedPath(target)) continue;
        const resolved = await realpath(target);
        if (installedPath(resolved)) found.set(key(resolved), resolved);
      } catch {
        /* A broken or non-file shortcut is not a candidate. */
      }
    }
  }
  if (found.size !== 1)
    throw Error(
      found.size ? "有多个同名应用，请手动打开目标窗口" : "没有找到可直接启动的应用，请手动打开目标窗口",
    );
  return [...found.values()][0];
}

export async function resolveDesktopApp(name: string, signal: AbortSignal) {
  if (!isAppName(name)) throw Error("只接受应用名称");
  const builtin = builtins.find((item) => item.names.includes(key(name)));
  const target = builtin
    ? builtin.exe === "mspaint.exe"
      ? paintPath()
      : path.join(process.env.SystemRoot!, "System32", builtin.exe)
    : await shortcut(key(name), signal);
  const label = builtin?.names[0] ?? name;
  const processes = builtin?.processes ?? [path.basename(target).toLowerCase()];
  const identity = async () => {
    const info = await lstat(target, { bigint: true }).catch(() => undefined);
    if (
      !info ||
      (!info.isFile() && !(info.isSymbolicLink() && builtin?.exe === "mspaint.exe" && paintPath() === target))
    )
      throw Error("应用已不可用，请检查安装状态");
    return [info.dev, info.ino, info.size, info.mtimeNs].join("-");
  };
  const fingerprint = await identity();
  return {
    label,
    target,
    processes,
    async open() {
      if ((await identity()) !== fingerprint || (!builtin && (await realpath(target)) !== target))
        throw Error("应用在确认期间已变化，已取消启动");
      signal.throwIfAborted();
      const problem = await shell.openPath(target);
      if (problem) throw Error("未能启动应用，请检查安装状态");
    },
  };
}
