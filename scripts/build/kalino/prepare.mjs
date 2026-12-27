// Reproducible source inputs for the Windows-only approval host. No microphone
// models or user settings are included. Only touched when preparing Windows.
import { mkdir, cp, copyFile, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { patch } from "./patch.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
const cache = path.resolve(process.env.CYRENE_KALINO_BUILD_CACHE || path.join(root, ".build-temp/kalino"));
const dest = path.join(root, "resources/bin/kalino");
const wheels = JSON.parse(await readFile(path.join(root, "src/main/kalino/release.json"), "utf8"));
if (process.platform !== "win32" || process.arch !== "x64") throw Error("请在 Windows x64 上编译");
await mkdir(cache, { recursive: true });
const work = await mkdtemp(path.join(cache, "compile-"));
async function unpack(name, url, expected) {
  const file = path.join(cache, name + ".zip");
  let body;
  try {
    body = await readFile(file);
  } catch {
    execFileSync("curl.exe", ["-fsSL", "--max-time", "180", "--retry", "2", "-o", file, url], {
      windowsHide: true,
    });
    body = await readFile(file);
  }
  if (createHash("sha256").update(body).digest("hex") !== expected) throw Error("来源文件校验失败 " + name);
  execFileSync(path.join(process.env.SystemRoot, "System32/tar.exe"), ["-xf", file, "-C", work], {
    windowsHide: true,
  });
}
try {
  await unpack(
    "ref",
    "https://codeload.github.com/anycua/kalino/zip/refs/tags/v0.2.1",
    "4a268e8d2dd344626714704d7e8982726436d73564609b9ca6d380442bce3383",
  );
  await unpack("wheel", wheels.url, wheels.sha256);
  const crates = path.join(work, "kalino-0.2.1/crates");
  patch(crates);
  const target = path.join(cache, "kalino-target");
  execFileSync("cargo", ["build", "--locked", "--release", "-p", "kalino", "--bin", "kalino"], {
    cwd: crates,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, CARGO_TARGET_DIR: target, CARGO_PROFILE_RELEASE_LTO: "false" },
  });
  execFileSync("cargo", ["test", "--locked", "--release", "-p", "kalino-engine", "--lib", "cyrene_one_step"], {
    cwd: crates,
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, CARGO_TARGET_DIR: target, CARGO_PROFILE_RELEASE_LTO: "false" },
  });
  await mkdir(dest, { recursive: true });
  await cp(path.join(work, "kalino-0.2.1.dist-info/licenses"), path.join(dest, "licenses"), { recursive: true });
  await copyFile(path.join(target, "release/kalino.exe"), path.join(dest, "cyrene-kalino.exe"));
  await writeFile(
    path.join(dest, "NOTICE.txt"),
    "Kalino v0.2.1, https://github.com/anycua/kalino, Apache-2.0. Modified by Cyrene-Agent for private pipes, Windows process cleanup and explicit one-step consent. See licenses and scripts/build/kalino.\n",
  );
} finally {
  if (path.dirname(work) === cache && path.basename(work).startsWith("compile-"))
    await rm(work, { recursive: true, force: true });
}
