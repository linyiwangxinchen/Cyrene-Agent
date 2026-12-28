import { app, shell } from "electron";
import { existsSync, readlinkSync } from "node:fs";
import { readdir, realpath, lstat } from "node:fs/promises";
import { win32 as path } from "node:path";
import { installedPrograms, type InstalledProgram } from "./installed-apps";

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
  /(?:^|\\)(?:cmd|conhost|powershell(?:_ise)?|pwsh|wt|windowsterminal|bash|sh|wsl|cscript|wscript|mshta|rundll32|regedit|explorer|cyrene|electron|node|pythonw?\d*|1password|bitwarden|keepass(?:xc)?|dashlane|lastpass|protonpass)\.exe$|unins|setup|install|updater|terminal|powershell|git-bash|mintty|autohotkey/i;
const localPath = /^[a-z]:\\[^:\x00-\x1f*?"<>|/]+\.exe$/i;
function supported(file: string) {
  return (
    localPath.test(file) &&
    !restricted.test(file) &&
    path.normalize(file) === file &&
    !/\\(?:system32|syswow64|windows|downloads|temp|tmp|\$recycle\.bin)\\/i.test(file)
  );
}
const key = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export const isAppName = (s: unknown): s is string =>
  typeof s === "string" &&
  /^[\p{L}\p{N}][\p{L}\p{N} .+_&()-]{0,63}$/u.test(key(s)) &&
  !/\.(exe|lnk|cmd|bat|url|ps1)$/i.test(key(s));
function installedPath(target: string) {
  if (!supported(target)) return false;
  return [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
  ].some((root) => root && target.toLowerCase().startsWith(root.toLowerCase() + "\\"));
}

// Match a name locally. Never send the Start menu, executable paths or
// shortcut arguments to the model. Never run a shortcut itself.
type Entry = { target: string; verified?: InstalledProgram; linked?: boolean };
export type LaunchIdentity = { name: string; product: string; publisher: string };
function verifiedLabel(value?: string) {
  if (!value || value.length > 96 || /[\p{Cc}\p{Cf}\\/:@]|(?:sk-|bearer\s|https?\b)/iu.test(value)) return "";
  return value.trim();
}
async function shortcut(name: string, signal: AbortSignal, discover: boolean): Promise<Entry> {
  const labels = new Set([name]);
  if (name === "edge") labels.add("microsoft edge");
  if (name === "chrome") labels.add("google chrome");
  if (name === "vscode" || name === "vs code") labels.add("visual studio code");
  const folders = [process.env.ProgramData, process.env.APPDATA]
    .filter((dir): dir is string => !!dir && /^[a-z]:\\/i.test(dir))
    .map((dir) => path.join(dir, "Microsoft/Windows/Start Menu/Programs"));
  const found = new Map<string, Entry>();
  const links = new Set<string>();
  const desktops = new Set<string>();
  if (discover) {
    for (const dir of [
      app.getPath("desktop"),
      process.env.PUBLIC && path.join(process.env.PUBLIC, "Desktop"),
    ]) {
      if (dir && /^[a-z]:\\/i.test(dir)) desktops.add(dir);
    }
    folders.push(...desktops);
  }
  for (let i = 0; i < folders.length && i < 512; i++) {
    signal.throwIfAborted();
    const dir = folders[i];
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!desktops.has(dir)) folders.push(file);
        continue;
      }
      if (!entry.isFile() || !/\.lnk$/i.test(entry.name) || !labels.has(key(entry.name.slice(0, -4))))
        continue;
      try {
        const { target, args } = shell.readShortcutLink(file);
        if (args?.trim() || !supported(target)) continue;
        if (desktops.has(dir) || !installedPath(target)) {
          if (links.size < 12 && target.length <= 512) links.add(target);
          continue;
        }
        const resolved = await realpath(target);
        if (installedPath(resolved)) found.set(key(resolved), { target: resolved });
      } catch {
        /* A broken or non-file shortcut is not a candidate. */
      }
    }
  }
  signal.throwIfAborted();
  if (!found.size && discover) {
    const matches = await installedPrograms([...labels], [...links], signal);
    for (const verified of matches) {
      signal.throwIfAborted();
      if (!supported(verified.file) || restricted.test(verified.originalName ?? "")) continue;
      const resolved = await realpath(verified.file).catch(() => "");
      if (supported(resolved) && resolved.toLowerCase() === verified.file.toLowerCase())
        found.set(key(resolved), {
          target: resolved,
          verified,
          linked: [...links].some((link) => key(link) === key(resolved)),
        });
    }
    // An icon may live in the versioned copy of the same program. Prefer the
    // entry also referenced by the exact shortcut, never a guessed filename.
    const confirmed = [...found.values()].filter(({ linked, verified }) => verified?.registered && linked);
    const identities = new Set(
      [...found.values()].map(({ target, verified }) => verified?.signer + "|" + key(path.basename(target))),
    );
    if (identities.size === 1 && confirmed.length === 1) return confirmed[0];
  }
  if (found.size !== 1)
    throw Object.assign(Error(found.size ? "有多个同名应用，不能代选" : "没有找到可直接启动的应用"), {
      code: found.size ? "AMBIGUOUS_APP" : "MISSING_APP",
    });
  return [...found.values()][0];
}

export async function resolveDesktopApp(name: string, signal: AbortSignal, original?: string) {
  signal.throwIfAborted();
  if (!isAppName(name)) throw Error("只接受应用名称");
  const builtin = builtins.find((item) => item.names.includes(key(name)));
  // Additional discovery is confined to the desktop workspace. A tool's
  // generated subtask cannot authorize a different program on its own.
  const requested =
    original !== undefined &&
    key(name).length >= 2 &&
    new RegExp("(?<![a-z0-9_])" + key(name).replace(/[.*+?^$(){}/|[\]\\]/g, "\\$&") + "(?![a-z0-9_])").test(
      key(original),
    );
  const { target, verified, linked }: Entry = builtin
    ? {
        target:
          builtin.exe === "mspaint.exe"
            ? paintPath()
            : path.join(process.env.SystemRoot!, "System32", builtin.exe),
      }
    : await shortcut(key(name), signal, original !== undefined);
  signal.throwIfAborted();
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
  // This is evidence for a separate scope check, never an approval. Nothing
  // from the Start menu, path, arguments or certificate ID goes to the model.
  const publisher = verifiedLabel(verified?.publisher);
  const product = verifiedLabel(verified?.productName) || verifiedLabel(verified?.description);
  const identityForReview: LaunchIdentity | undefined =
    verified && (linked || verified.registered) && publisher && product && verifiedLabel(label)
      ? { name: label, publisher, product }
      : undefined;
  return {
    label,
    target,
    processes,
    // Only a trusted Windows launcher may delegate to an MSIX process.
    store:
      builtin && process.env.ProgramFiles
        ? path.join(process.env.ProgramFiles, "WindowsApps") + "\\"
        : undefined,
    identityForReview,
    // Only local, argument-free launches. Other menu entries still need a
    // human if the label does not correspond to the installed application.
    automatic: verified
      ? requested && verified.product === true && verified.registered === true
      : !!builtin ||
        ["chrome.exe", "msedge.exe", "firefox.exe", "code.exe"].includes(processes[0]) ||
        key(path.basename(target, ".exe")) === key(label),
    async open() {
      signal.throwIfAborted();
      if (verified) {
        const fresh = await shortcut(key(name), signal, true);
        if (
          fresh.target !== target ||
          fresh.linked !== linked ||
          fresh.verified?.signer !== verified.signer ||
          fresh.verified.publisher !== verified.publisher ||
          fresh.verified.productName !== verified.productName ||
          fresh.verified.description !== verified.description ||
          fresh.verified.originalName !== verified.originalName ||
          fresh.verified.product !== verified.product ||
          fresh.verified.registered !== verified.registered
        )
          throw Error("应用身份在启动前已变化，已取消启动");
      }
      if ((await identity()) !== fingerprint || (!builtin && (await realpath(target)) !== target))
        throw Error("应用在启动前已变化，已取消启动");
      signal.throwIfAborted();
      const problem = await shell.openPath(target);
      if (problem) throw Error("未能启动应用，请检查安装状态");
    },
  };
}
