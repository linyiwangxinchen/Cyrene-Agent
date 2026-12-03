import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { MXC_MANIFEST, prepareMxc } from "./prepare-mxc.mjs";

const execute = promisify(execFile);
const integrity = bytes => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const license = "MIT License\nCopyright (c) Microsoft Corporation.\nPermission is hereby granted, free of charge.\n";
function x64Exe() {
  const bytes = Buffer.alloc(512); bytes.write("MZ"); bytes.writeUInt32LE(128, 0x3c);
  bytes.writeUInt32LE(0x4550, 128); bytes.writeUInt16LE(0x8664, 132); bytes.writeUInt16LE(0x20b, 152);
  return bytes;
}
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "cyrene-mxc-packaging-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  await mkdir(path.join(source, "package/bin/x64"), { recursive: true });
  await writeFile(path.join(source, "package/package.json"), JSON.stringify({ name: MXC_MANIFEST.name, version: MXC_MANIFEST.version, license: "MIT", ...overrides.metadata }));
  if (!overrides.missingLicense) await writeFile(path.join(source, "package/LICENSE.md"), license);
  if (!overrides.missingExe) await writeFile(path.join(source, "package/bin/x64/wxc-exec.exe"), overrides.binary ?? x64Exe());
  const archivePath = path.join(root, "fixture.tgz");
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32/tar.exe") : "tar";
  await execute(tar, ["-czf", archivePath, "-C", source, "package"], { windowsHide: true, timeout: 10_000 });
  const bytes = await readFile(archivePath);
  const manifest = { ...MXC_MANIFEST, integrity: integrity(bytes) };
  const cacheDir = path.join(root, "cache"), outputDir = path.join(root, "resources/mxc");
  return { root, bytes, manifest, archivePath, cacheDir, outputDir };
}

test("verifies a real cached tgz and all output bytes on every cache hit without downloading", async t => {
  const f = await fixture(t);
  await mkdir(f.cacheDir); await copyFile(f.archivePath, path.join(f.cacheDir, f.manifest.assetName));
  const download = async () => assert.fail("a valid cached archive must not be downloaded");
  assert.equal((await prepareMxc({ ...f, download })).status, "prepared");
  const first = await readFile(path.join(f.outputDir, "manifest.json"), "utf8");
  assert.equal((await prepareMxc({ ...f, download })).status, "cached");
  assert.equal(await readFile(path.join(f.outputDir, "manifest.json"), "utf8"), first);
  assert.deepEqual((await readdir(f.outputDir)).sort(), ["LICENSE.md", "manifest.json", "wxc-exec.exe"]);
  await writeFile(path.join(f.outputDir, "wxc-exec.exe"), "tampered");
  assert.equal((await prepareMxc({ ...f, download })).status, "prepared");
  assert.deepEqual(await readFile(path.join(f.outputDir, "wxc-exec.exe")), x64Exe());
});

test("does not trust valid-looking output when cached and downloaded archives fail integrity", async t => {
  const f = await fixture(t);
  await prepareMxc(f);
  const before = await readFile(path.join(f.outputDir, "manifest.json"), "utf8");
  await writeFile(path.join(f.cacheDir, f.manifest.assetName), "corrupt cache");
  await assert.rejects(prepareMxc({ ...f, archivePath: undefined, download: async (_url, destination) => writeFile(destination, "corrupt download") }), /SHA-512 integrity mismatch/);
  assert.equal(await readFile(path.join(f.outputDir, "manifest.json"), "utf8"), before);
  assert.deepEqual(await readdir(f.cacheDir), [f.manifest.assetName]);
});

test("repairs a corrupt cache using a newly verified download", async t => {
  const f = await fixture(t);
  await mkdir(f.cacheDir); await writeFile(path.join(f.cacheDir, f.manifest.assetName), "wrong bytes");
  let downloads = 0;
  await prepareMxc({ ...f, archivePath: undefined, download: async (_url, destination) => { downloads++; await writeFile(destination, f.bytes); } });
  assert.equal(downloads, 1);
  assert.deepEqual(await readFile(path.join(f.cacheDir, f.manifest.assetName)), f.bytes);
});

for (const missing of ["missingExe", "missingLicense"]) {
  test(`rejects a verified archive with ${missing} while keeping previous output`, async t => {
    const f = await fixture(t, { [missing]: true });
    await mkdir(f.outputDir, { recursive: true }); await writeFile(path.join(f.outputDir, "keep.txt"), "previous bundle");
    await assert.rejects(prepareMxc(f));
    assert.equal(await readFile(path.join(f.outputDir, "keep.txt"), "utf8"), "previous bundle");
    assert.deepEqual(await readdir(path.dirname(f.outputDir)), ["mxc"]);
  });
}

test("rejects the wrong package version even when archive integrity is valid", async t => {
  const f = await fixture(t, { metadata: { version: "1.0.0" } });
  await assert.rejects(prepareMxc(f), /package identity/);
});

test("rejects an executable for another architecture", async t => {
  const binary = x64Exe(); binary.writeUInt16LE(0x14c, 132);
  const f = await fixture(t, { binary });
  await assert.rejects(prepareMxc(f), /Windows x64 PE/);
});

test("rejects malformed integrity before reading or downloading an artifact", async t => {
  const f = await fixture(t);
  await assert.rejects(prepareMxc({ ...f, manifest: { ...f.manifest, integrity: "sha1-unpinned" }, download: async () => assert.fail("must not download") }), /SHA-512 integrity is invalid/);
});
