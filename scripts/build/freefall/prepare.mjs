// Build the upstream Windows client, Rust safety gate and private Cyrene
// transport. The unpacked archive and all build inputs have fixed versions.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const rev = "9c899c04a16f013cac4e5ec325580dcf4c4253e4";
const digest = "4dcfe1c13d7fab37851e00594fcb5e9f6df1898dc4f0382128c23507a14eb47f";
if (process.platform !== "win32" || process.arch !== "x64") throw Error("请在 Windows x64 上编译");
const root = resolve(import.meta.dirname, "../../..");
const out = join(root, "resources/bin/freefall");
const cache = join(root, ".build-temp/freefall");
await mkdir(cache, { recursive: true });
const file = join(cache, "source.zip");
const hash = async (f) =>
  createHash("sha256")
    .update(await readFile(f))
    .digest("hex");
if ((await hash(file).catch(() => "")) !== digest) {
  execFileSync(
    "curl.exe",
    [
      "-fsSL",
      "--max-time",
      "180",
      "--retry",
      "2",
      "-o",
      file,
      "https://codeload.github.com/walidboulanouar/freefall/zip/" + rev,
    ],
    { windowsHide: true },
  );
}
if ((await hash(file)) !== digest) throw Error("Freefall 来源校验失败");
const work = await mkdtemp(join(cache, "build-"));
const base = join(work, "freefall-" + rev);
const cwd = join(base, "clients");
const target = join(cache, "t");
async function edit(name, before, after) {
  const path = join(cwd, name);
  const text = await readFile(path, "utf8");
  if (text.split(before).length !== 2) throw Error("Freefall 版本不匹配 " + name);
  await writeFile(path, text.replace(before, after));
}
try {
  execFileSync(join(process.env.SystemRoot, "System32/tar.exe"), ["-xf", file, "-C", work], {
    windowsHide: true,
  });
  // Reuse existing locked workspace dependencies, including the brain's gate.
  await edit(
    "windows/Cargo.toml",
    "[dependencies]",
    [
      "[[bin]]",
      'name = "cyrene-freefall"',
      'path = "src/bin/cyrene.rs"',
      "",
      "[dependencies]",
      "freefall-gate.workspace = true",
      "serde_json.workspace = true",
      'data-encoding = "=2.11.1"',
    ].join("\n"),
  );
  const section = 'name = "freefall-windows"\nversion = "0.3.1"\ndependencies = [\n "freefall-client-core",';
  await edit(
    "Cargo.lock",
    section,
    section.replace(
      ' "freefall-client-core",',
      ' "data-encoding",\n "freefall-client-core",\n "freefall-gate",\n "serde_json",',
    ),
  );
  await edit("core/src/privacy.rs", "pub(crate) fn private_display(", "pub fn private_display(");
  await edit(
    "windows/Cargo.toml",
    '"Win32_System_Threading",',
    '"Win32_System_Threading",\n    "Win32_System_StationsAndDesktops",',
  );
  // A press on an edit control can otherwise be translated to UIA SetFocus.
  await edit(
    "windows/src/win/ax.rs",
    "UiaAct::Focus => live.SetFocus(),",
    'UiaAct::Focus => return Err("unsupported: focus".into()),',
  );
  await copyFile(join(import.meta.dirname, "client.rs"), join(cwd, "windows/src/bin/cyrene.rs"));
  await copyFile(join(import.meta.dirname, "input_guard.rs"), join(cwd, "windows/src/bin/input_guard.rs"));
  await copyFile(join(import.meta.dirname, "foreground.rs"), join(cwd, "windows/src/bin/foreground.rs"));
  await edit(
    "windows/Cargo.toml",
    '"Win32_System_Memory",',
    '"Win32_System_Memory",\n    "Win32_System_DataExchange",',
  );
  // Cancel between paced UTF-16 characters, including when the pipe is closed.
  await edit(
    "windows/src/win/input.rs",
    "impl WinInput {\n    fn drive(",
    "pub static CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);\nimpl WinInput {\n    fn drive(",
  );
  await edit(
    "windows/src/win/input.rs",
    "                watch.check(held)",
    '                if CANCEL.load(std::sync::atomic::Ordering::Acquire) { return Err("takeover".into()) }\n                watch.check(held)',
  );
  // Use the same validated Store frame -> CoreWindow identity as the
  // capture/selection code. A frame host alone is never a valid target.
  await edit(
    "windows/src/win/input.rs",
    "probe::pid_of(h) == target.pid && probe::start_time(target.pid)",
    "probe::owner_of(h).0 == target.pid && probe::start_time(target.pid)",
  );
  const cargo = (args) =>
    execFileSync("cargo", args, {
      cwd,
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, CARGO_TARGET_DIR: target, CARGO_PROFILE_RELEASE_LTO: "false" },
    });
  cargo(["build", "--locked", "--release", "-p", "freefall-windows", "--bin", "cyrene-freefall"]);
  if (process.argv.includes("--test"))
    cargo(["test", "--locked", "--release", "-p", "freefall-windows", "--lib", "--bin", "cyrene-freefall"]);
  if (process.argv.includes("--smoke")) {
    // Stagger only the disposable test fixture, never a user window.
    await edit(
      "windows/src/bin/fixture.rs",
      "WS_POPUP | WS_BORDER | WS_VISIBLE,\n                120,",
      'WS_POPUP | WS_BORDER,\n                if std::env::args().nth(1).as_deref() == Some("--offset") { 300 } else { 120 },',
    );
    // A newly started background process need not get the foreground.
    // Establish the test's actual z-order before reporting ready. Show only
    // this disposable HWND and leave focus and the normal window band intact.
    await edit(
      "windows/src/bin/fixture.rs",
      "let _ = ShowWindow(hwnd, SW_SHOW);",
      `{
                use windows::Win32::UI::WindowsAndMessaging::{
                    SetWindowPos, HWND_TOPMOST, HWND_NOTOPMOST,
                    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW
                };
                let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
                SetWindowPos(hwnd, Some(HWND_TOPMOST), 0, 0, 0, 0, flags)?;
                SetWindowPos(hwnd, Some(HWND_NOTOPMOST), 0, 0, 0, 0, flags)?;
            }`,
    );
    cargo(["build", "--locked", "--release", "-p", "freefall-windows", "--bin", "freefall-fixture"]);
    const { verify } = await import("./verify.mjs");
    await verify(join(target, "release"));
  }
  await mkdir(out, { recursive: true });
  const exe = join(out, "cyrene-freefall.exe");
  await copyFile(join(target, "release/cyrene-freefall.exe"), exe);
  await copyFile(join(base, "LICENSE"), join(out, "LICENSE.txt"));
  await writeFile(
    join(out, "NOTICE.txt"),
    "Freefall 0.3.1, MIT. https://github.com/walidboulanouar/freefall/tree/" +
      rev +
      "\nCyrene uses the private-window Windows backends, client core and safety gate with its own local transport, model loop and UI.\n",
  );
  await writeFile(join(out, "SHA256"), await hash(exe));
  await import("./prepare-paint.mjs");
  await import("./prepare-color.mjs");
  console.log("Freefall 0.3.1", await hash(exe));
} finally {
  await rm(work, { recursive: true, force: true });
}
