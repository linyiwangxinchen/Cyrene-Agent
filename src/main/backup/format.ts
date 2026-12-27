import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scrypt } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import type { BackupDomain } from "../../shared/owner-backup";

export const limit = 128 * 1024 * 1024;
const header = Buffer.from("CyreneBackup.1\n");
export type Entry = {
  domain: BackupDomain;
  kind: string;
  id: string;
  at: number;
  value: unknown;
  parent?: string;
};
export type BackupIndex = { id: string; at: number; hashes: Record<string, string> };
export type Bundle = {
  format: "cyrene.backup.1";
  id: string;
  at: number;
  base?: string;
  entries: Entry[];
  removed: string[];
  previous?: Record<string, string>;
};
export function key(row: Entry) {
  return row.domain + "/" + row.kind + "/" + row.id;
}
export function hash(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}
function canonical(value: unknown, level = 0): unknown {
  if (level > 40) throw Error("BACKUP_DEPTH");
  if (Array.isArray(value)) return value.map((v) => canonical(v, level + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => {
        if (["__proto__", "constructor", "prototype"].includes(k)) throw Error("BACKUP_FIELD");
        return [k, canonical(v, level + 1)];
      })
  );
}
export const fingerprint = (value: unknown) => hash(canonical(value));
export function buildBundle(entries: Entry[], base?: BackupIndex, deleted: string[] = []) {
  const at = Date.now(),
    id = randomUUID();
  const hashes = Object.fromEntries(entries.map((e) => [key(e), fingerprint(e.value)]));
  const index: BackupIndex = { id, at, hashes };
  const removed = new Set(deleted);
  if (base) for (const k of Object.keys(base.hashes)) if (!hashes[k]) removed.add(k);
  const bundle: Bundle = {
    format: "cyrene.backup.1",
    id,
    at,
    base: base?.id,
    entries: entries
      .filter((e) => base?.hashes[key(e)] !== hashes[key(e)])
      .map((e) => (base?.hashes[key(e)] ? { ...e, parent: base.hashes[key(e)] } : e)),
    removed: [...removed],
    ...(base
      ? {
          previous: Object.fromEntries([...removed].filter((k) => base.hashes[k]).map((k) => [k, base.hashes[k]])),
        }
      : {}),
  };
  return { bundle, index };
}
function derive(password: string, salt: Buffer) {
  if (typeof password !== "string" || password.length < 10 || password.length > 512)
    throw Error("BACKUP_PASSWORD");
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, key) =>
      e ? reject(e) : resolve(key)
    )
  );
}
export async function encryptBackup(bundle: Bundle, password: string) {
  const plain = Buffer.from(JSON.stringify(bundle));
  if (plain.length > limit) throw Error("BACKUP_SIZE");
  const salt = randomBytes(16),
    iv = randomBytes(12),
    secret = await derive(password, salt);
  try {
    const cipher = createCipheriv("aes-256-gcm", secret, iv);
    cipher.setAAD(header);
    const bytes = Buffer.concat([cipher.update(gzipSync(plain)), cipher.final()]);
    return Buffer.concat([header, salt, iv, cipher.getAuthTag(), bytes]);
  } finally {
    secret.fill(0);
    plain.fill(0);
  }
}
export async function decryptBackup(file: Buffer, password: string): Promise<Bundle> {
  const h = header.length;
  if (file.length > limit || file.length < h + 45 || !file.subarray(0, h).equals(header))
    throw Error("BACKUP_FORMAT");
  const secret = await derive(password, file.subarray(h, h + 16));
  try {
    const cipher = createDecipheriv("aes-256-gcm", secret, file.subarray(h + 16, h + 28));
    cipher.setAAD(header);
    cipher.setAuthTag(file.subarray(h + 28, h + 44));
    const blob = Buffer.concat([cipher.update(file.subarray(h + 44)), cipher.final()]);
    const bundle = JSON.parse(gunzipSync(blob, { maxOutputLength: limit }).toString("utf8")) as Bundle;
    const validId = (v: unknown) => typeof v === "string" && /^[a-z0-9-]{36}$/i.test(v);
    if (
      bundle.format !== "cyrene.backup.1" ||
      !validId(bundle.id) ||
      (bundle.base !== undefined && !validId(bundle.base)) ||
      !Number.isSafeInteger(bundle.at) ||
      !Array.isArray(bundle.entries) ||
      !Array.isArray(bundle.removed) ||
      bundle.entries.length + bundle.removed.length > 150000 ||
      !bundle.removed.every((k) => typeof k === "string" && k.length <= 1024) ||
      !bundle.entries.every(
        (e) =>
          e &&
          ["memory", "personal-life", "relationship"].includes(e.domain) &&
          typeof e.kind === "string" &&
          /^[a-z][a-z0-9-]{0,31}$/.test(e.kind) &&
          typeof e.id === "string" &&
          e.id.length <= 512 &&
          !!e.id &&
          (e.parent === undefined || /^[0-9a-f]{64}$/.test(e.parent)) &&
          Number.isSafeInteger(e.at) &&
          e.value != null
      ) ||
      new Set(bundle.entries.map(key)).size !== bundle.entries.length
    )
      throw Error("BACKUP_FORMAT");
    canonical(bundle);
    return bundle;
  } catch {
    throw Error("BACKUP_INVALID");
  } finally {
    secret.fill(0);
  }
}
