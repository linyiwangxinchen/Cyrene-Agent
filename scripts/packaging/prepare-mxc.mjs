import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import path from "node:path";

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MXC_MANIFEST = Object.freeze({
  name: "@microsoft/mxc-sdk",
  version: "1.1.0",
  registry: "https://registry.npmjs.org/@microsoft%2fmxc-sdk/1.1.0",
  url: "https://registry.npmjs.org/@microsoft/mxc-sdk/-/mxc-sdk-1.1.0.tgz",
  assetName: "mxc-sdk-1.1.0.tgz",
  integrity: "sha512-tSOPZ14ddCiXHc4hVNQp5Yi22HSQEfXh58Z4O/tLzERi+23rfRmMrJoxVK5jZYhlll68u4eF/UlQSaXWyUMj4w==",
});
const archiveEntries = ["package/package.json", "package/LICENSE.md", "package/bin/x64/wxc-exec.exe"];
const outputFiles = ["LICENSE.md", "manifest.json", "wxc-exec.exe"];

export async function sha256File(file) { return hashFile(file, "sha256", "hex"); }
async function hashFile(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}
async function exists(file) {
  try { await lstat(file); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; }
}
async function validArchive(file, integrity) {
  try { return (await lstat(file)).isFile() && `sha512-${await hashFile(file, "sha512", "base64")}` === integrity; }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
}

/** Read current registry metadata, but never silently accept a republished version. */
export async function loadMxcManifest() {
  const response = await fetch(MXC_MANIFEST.registry, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`MXC registry request failed: ${response.status}`);
  const value = await response.json();
  if (value.name !== MXC_MANIFEST.name || value.version !== MXC_MANIFEST.version
    || value.dist?.integrity !== MXC_MANIFEST.integrity || value.dist?.tarball !== MXC_MANIFEST.url) {
    throw new Error("MXC registry metadata does not match the pinned 1.1.0 package and SHA-512 integrity");
  }
  return MXC_MANIFEST;
}

async function downloadFile(url, destination) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`MXC download failed: ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination, { flags: "wx" }));
}
async function extractArchive(archive, destination) {
  const tar = process.platform === "win32"
    ? path.join(process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  // Only these regular artifacts are packaged; no npm scripts, SDK, or optional VM runtimes run.
  await execFileAsync(tar, ["-xf", archive, "-C", destination, ...archiveEntries], { windowsHide: true, timeout: 60_000 });
}
async function inspectArtifacts(folder, manifest) {
  for (const relative of archiveEntries) {
    const stat = await lstat(path.join(folder, relative));
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size === 0) throw new Error(`MXC required artifact is not a regular nonempty file: ${relative}`);
  }
  const metadata = JSON.parse(await readFile(path.join(folder, "package/package.json"), "utf8"));
  if (metadata.name !== manifest.name || metadata.version !== manifest.version || metadata.license !== "MIT") throw new Error("MXC archive package identity or MIT license does not match");
  const license = await readFile(path.join(folder, "package/LICENSE.md"), "utf8");
  if (!license.includes("MIT License") || !license.includes("Microsoft Corporation") || !license.includes("Permission is hereby granted")) throw new Error("MXC MIT license is missing or incomplete");
  const binary = await readFile(path.join(folder, "package/bin/x64/wxc-exec.exe"));
  const pe = binary.length >= 64 ? binary.readUInt32LE(0x3c) : -1;
  if (binary.toString("ascii", 0, 2) !== "MZ" || pe < 64 || pe + 26 > binary.length
    || binary.readUInt32LE(pe) !== 0x4550 || binary.readUInt16LE(pe + 4) !== 0x8664 || binary.readUInt16LE(pe + 24) !== 0x20b) {
    throw new Error("MXC CLI is not a Windows x64 PE executable");
  }
}
async function sameOutput(outputDir, stagedDir) {
  if (!await exists(outputDir) || !(await lstat(outputDir)).isDirectory()) return false;
  if ((await readdir(outputDir)).sort().join("\n") !== outputFiles.join("\n")) return false;
  for (const file of outputFiles) {
    const target = path.join(outputDir, file), stat = await lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || await sha256File(target) !== await sha256File(path.join(stagedDir, file))) return false;
  }
  return true;
}

/** Verify the archive and all emitted bytes on every run, including cache hits. */
export async function prepareMxc(options) {
  const { cacheDir, outputDir } = options;
  const manifest = options.manifest ?? await loadMxcManifest();
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(manifest.integrity)) throw new Error("MXC SHA-512 integrity is invalid");
  const download = options.download ?? downloadFile;
  await mkdir(cacheDir, { recursive: true });
  const archive = path.join(cacheDir, manifest.assetName);
  if (!await validArchive(archive, manifest.integrity)) {
    const partial = path.join(cacheDir, `.mxc-${randomUUID()}.partial`);
    try {
      if (options.archivePath && await exists(options.archivePath)) await copyFile(options.archivePath, partial);
      else await download(manifest.url, partial);
      if (!await validArchive(partial, manifest.integrity)) throw new Error("MXC SHA-512 integrity mismatch; the archive was not extracted");
      await rm(archive, { force: true });
      await rename(partial, archive);
    } finally { await rm(partial, { force: true }); }
  }

  await mkdir(path.dirname(outputDir), { recursive: true });
  const staging = await mkdtemp(path.join(path.dirname(outputDir), ".mxc-stage-"));
  try {
    await extractArchive(archive, staging);
    await inspectArtifacts(staging, manifest);
    const prepared = path.join(staging, "prepared");
    await mkdir(prepared);
    await copyFile(path.join(staging, "package/bin/x64/wxc-exec.exe"), path.join(prepared, "wxc-exec.exe"));
    await copyFile(path.join(staging, "package/LICENSE.md"), path.join(prepared, "LICENSE.md"));
    const provenance = {
      name: manifest.name, version: manifest.version, architecture: "win32-x64", url: manifest.url,
      integrity: manifest.integrity, archiveSha256: await sha256File(archive),
      files: { "wxc-exec.exe": await sha256File(path.join(prepared, "wxc-exec.exe")), "LICENSE.md": await sha256File(path.join(prepared, "LICENSE.md")) },
    };
    await writeFile(path.join(prepared, "manifest.json"), `${JSON.stringify(provenance, null, 2)}\n`);
    if (await sameOutput(outputDir, prepared)) return { status: "cached", ...provenance };
    const previous = `${outputDir}.previous-${randomUUID()}`;
    const hadPrevious = await exists(outputDir);
    if (hadPrevious) await rename(outputDir, previous);
    try { await rename(prepared, outputDir); }
    catch (error) { if (hadPrevious) await rename(previous, outputDir); throw error; }
    if (hadPrevious) await rm(previous, { recursive: true, force: true });
    return { status: "prepared", ...provenance };
  } finally { await rm(staging, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--archive")) throw new Error("Usage: node scripts/packaging/prepare-mxc.mjs [--archive verified-package.tgz]");
  const result = await prepareMxc({ cacheDir: path.join(projectRoot, ".cache", "mxc"), outputDir: path.join(projectRoot, "resources", "bin", "mxc"), archivePath: args[1] ? path.resolve(args[1]) : undefined });
  console.log(`[MXC] ${result.status}: ${result.version} (win32-x64)\n[MXC] ${result.integrity}\n[MXC] wxc-exec.exe SHA-256 ${result.files["wxc-exec.exe"]}`);
}
