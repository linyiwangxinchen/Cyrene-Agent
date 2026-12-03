import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MXC_MANIFEST } from "../packaging/prepare-mxc.mjs";

// Independent release pins: changing the adjacent manifest cannot bless altered bytes.
export const MXC_ARTIFACT_PINS = Object.freeze({
  archiveSha256: "22806bcc1ff61768c47c8463905129cd479a96bcfcd54c9acf93f316e4b82e19",
  files: Object.freeze({
    "wxc-exec.exe": "6d466c6b0109bab4bcace6738e11f886d801ea977346db49707488fcbd3afc8a",
    "LICENSE.md": "d9a1b1e30d633d5732ea18e3cba9538d293ebc53e1a9e4e96ab739e0c5c4f1cb",
  }),
});

async function regularBytes(directory, name) {
  const file = path.join(directory, name), info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size === 0) throw new Error(`MXC artifact is not a regular nonempty file: ${name}`);
  return readFile(file);
}

/** Offline package verification; never executes the helper or changes machine state. */
export async function verifyMxcHelper(directory) {
  const manifest = JSON.parse(await regularBytes(directory, "manifest.json"));
  if (manifest.name !== MXC_MANIFEST.name || manifest.version !== MXC_MANIFEST.version
    || manifest.architecture !== "win32-x64" || manifest.url !== MXC_MANIFEST.url
    || manifest.integrity !== MXC_MANIFEST.integrity || manifest.archiveSha256 !== MXC_ARTIFACT_PINS.archiveSha256) {
    throw new Error("MXC manifest does not match the pinned official Windows x64 package 1.1.0");
  }
  if (!manifest.files || Object.keys(manifest.files).sort().join("\n") !== Object.keys(MXC_ARTIFACT_PINS.files).sort().join("\n")) {
    throw new Error("MXC manifest artifact list is incomplete or unexpected");
  }
  const artifacts = await Promise.all(Object.entries(MXC_ARTIFACT_PINS.files).map(async ([file, expected]) => ({
    file, expected, bytes: await regularBytes(directory, file),
  })));
  for (const { file, expected, bytes } of artifacts) {
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (manifest.files[file] !== expected || actual !== expected) throw new Error(`MXC artifact SHA-256 mismatch: ${file}`);
  }
  return { version: manifest.version, sha256: MXC_ARTIFACT_PINS.files["wxc-exec.exe"] };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyMxcHelper(path.resolve(process.argv[2] ?? "resources/bin/mxc"))
    .then(result => console.log(`[mxc] verified ${result.version} SHA-256 ${result.sha256}`))
    .catch(error => { console.error(`[mxc] verification failed: ${error.message}`); process.exitCode = 1; });
}
