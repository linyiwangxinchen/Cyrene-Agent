import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MXC_MANIFEST } from "../packaging/prepare-mxc.mjs";
import { MXC_ARTIFACT_PINS, verifyMxcHelper } from "./mxc-helper.mjs";

async function fixture(t) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "cyrene-mxc-verification-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const manifest = { name: MXC_MANIFEST.name, version: MXC_MANIFEST.version, architecture: "win32-x64",
    url: MXC_MANIFEST.url, integrity: MXC_MANIFEST.integrity, archiveSha256: MXC_ARTIFACT_PINS.archiveSha256,
    files: { ...MXC_ARTIFACT_PINS.files } };
  const save = () => writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest));
  await save();
  await writeFile(path.join(folder, "wxc-exec.exe"), "altered-executable");
  await writeFile(path.join(folder, "LICENSE.md"), "MIT License fixture");
  return { folder, manifest, save };
}
for (const file of ["wxc-exec.exe", "LICENSE.md", "manifest.json"]) {
  test(`rejects missing ${file}`, async t => {
    const { folder } = await fixture(t);
    await rm(path.join(folder, file));
    await assert.rejects(verifyMxcHelper(folder), error => error.code === "ENOENT" && error.path.endsWith(file));
  });
}
test("rejects modified executable with an otherwise official manifest", async t => {
  const { folder } = await fixture(t);
  await assert.rejects(verifyMxcHelper(folder), /SHA-256 mismatch: wxc-exec.exe/);
});
test("rejects altered bytes even when their adjacent manifest is rewritten to match", async t => {
  const { folder, manifest, save } = await fixture(t);
  manifest.files["wxc-exec.exe"] = createHash("sha256").update("altered-executable").digest("hex");
  await save();
  await assert.rejects(verifyMxcHelper(folder), /SHA-256 mismatch: wxc-exec.exe/);
});
test("rejects wrong version and missing license entry before accepting payloads", async t => {
  const { folder, manifest, save } = await fixture(t);
  manifest.version = "1.1.1"; await save();
  await assert.rejects(verifyMxcHelper(folder), /pinned official/);
  manifest.version = "1.1.0"; delete manifest.files["LICENSE.md"]; await save();
  await assert.rejects(verifyMxcHelper(folder), /artifact list/);
});
test("rejects truncated manifest", async t => {
  const { folder } = await fixture(t);
  await writeFile(path.join(folder, "manifest.json"), "{");
  await assert.rejects(verifyMxcHelper(folder), SyntaxError);
});
