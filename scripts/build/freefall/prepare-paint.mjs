// Build a separate, user-editable RPaint. No changes to Windows Paint or the
// installed system toolchain. The complete corresponding source ships alongside.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, copyFile, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

if (process.platform !== "win32" || process.arch !== "x64") throw Error("独立画图需要 Windows x64");
const root = resolve(import.meta.dirname, "../../..");
const cache = join(root, ".build-temp/freefall"),
  out = join(root, "resources/bin/freefall");
await mkdir(cache, { recursive: true });
await mkdir(out, { recursive: true });
const zip = join(cache, "rpaint.zip");
const hash = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
const rev = "825ab84c3f23400c084f310e8b492b654ab064f6";
const expected = "73db19ce1b76d9a5b5983505e94fd18d94061a4e41b54a57b5ab37ac882d86cd";
const run = (file, args, cwd = root) =>
  execFileSync(file, args, { cwd, windowsHide: true, stdio: "inherit" });
if ((await hash(zip).catch(() => "")) !== expected)
  run("curl.exe", [
    "-fsSL",
    "--retry",
    "2",
    "-o",
    zip,
    "https://codeload.github.com/katahiromz/RPaint/zip/" + rev,
  ]);
if ((await hash(zip)) !== expected) throw Error("RPaint 源码校验失败");
const dir = await mkdtemp(join(cache, "pencil-"));
const tar = join(process.env.SystemRoot, "System32/tar.exe");
const ps = join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
async function change(file, edits) {
  const path = join(dir, file);
  let s = (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
  for (const [from, to] of edits) {
    if (s.split(from).length !== 2) throw Error(file + " 的版本与补丁不匹配");
    s = s.replace(from, to);
  }
  await writeFile(path, "// Modified for Cyrene: independent pencil input, 2026-12-28\n" + s);
}
try {
  run(tar, ["-xf", zip, "--strip-components=1", "-C", dir]);
  await copyFile(join(import.meta.dirname, "pencil.h"), join(dir, "pencil.h"));
  await copyFile(join(import.meta.dirname, "compile-paint.ps1"), join(dir, "compile-paint.ps1"));
  await change("main.cpp", [
    ["// entry point", '#include "pencil.h"\n// entry point'],
    [
      "registrySettings.Load(nCmdShow);",
      'if (__argc!=2 || wcscmp(__targv[1], L"--pencil")) return 2;\n    registrySettings.Load(SW_SHOWNOACTIVATE);',
    ],
    [
      "if (__argc < 2 || !DoLoadImageFile(mainWindow, __targv[1], TRUE))\n        InitializeImage(NULL, NULL, FALSE);",
      "InitializeImage(NULL, NULL, FALSE);\n    if (!StartInk(mainWindow)) return 3;",
    ],
    [
      "mainWindow.ShowWindow(registrySettings.WindowPlacement.showCmd);",
      "mainWindow.ShowWindow(SW_SHOWNOACTIVATE);\n    mainWindow.ShowWindow(SW_SHOWNOACTIVATE);",
    ],
    ["registrySettings.Store();", "// This instance has no persistent settings."],
    ["WS_OVERLAPPEDWINDOW, WS_EX_ACCEPTFILES", "WS_OVERLAPPEDWINDOW, WS_EX_NOACTIVATE"],
  ]);
  await change("registry.cpp", [
    [
      "LoadPresets(nCmdShow);",
      "LoadPresets(nCmdShow);\n    BMPWidth=728; BMPHeight=536;\n    WindowPlacement.rcNormalPosition={36,48,876,754};\n    return;",
    ],
  ]);
  await change("mouse.cpp", [
    [
      "m_bShiftDown = (::GetKeyState(VK_SHIFT) & 0x8000);",
      "m_bShiftDown = ::IsWindowEnabled(mainWindow) && (::GetKeyState(VK_SHIFT) & 0x8000);",
    ],
  ]);
  await change("canvas.cpp", [
    [
      "toolsModel.OnDrawOverlayOnCanvas(hdcMem0);",
      "toolsModel.OnDrawOverlayOnCanvas(hdcMem0);\n    extern void DrawInkTip(HDC);\n    DrawInkTip(hdcMem0);",
    ],
  ]);
  await copyFile(join(dir, "LICENSE.txt"), join(out, "RPaint-LICENSE.txt"));
  run(tar, ["-czf", join(out, "RPaint-source.tar.gz"), "-C", dir, "."]);
  run(
    ps,
    ["-NoProfile", "-NonInteractive", "-Command", await readFile(join(dir, "compile-paint.ps1"), "utf8")],
    dir,
  );
  const exe = join(out, "cyrene-paint.exe");
  await copyFile(join(dir, "cyrene-paint.exe"), exe);
  await writeFile(join(out, "RPaint-SHA256"), (await hash(exe)) + "\n");
} finally {
  if (dir.startsWith(cache + "\\pencil-")) await rm(dir, { recursive: true, force: true });
}
