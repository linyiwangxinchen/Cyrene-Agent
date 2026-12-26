import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Stats } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeSummaryFileAtomic } from "./summary-memory-store";

let root: string;
let target: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "cyrene-summary-atomic-"));
  target = path.join(root, "summaries", "session.md");
  await writeSummaryFileAtomic(target, "原先有效摘要", 100, root);
});
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });
const failure = (code: string) => Object.assign(new Error("fixture rename error"), { code });

it.each(["directory", "file", "link"] as const)("rechecks a competing %s before creating nested summary directories", async kind => {
  const shared = path.join(root, "first-write");
  const nested = path.join(shared, "nested", "session.md");
  const lstat = fs.lstat.bind(fs);
  let created = false;
  // Force another writer to win between the initial ENOENT and mkdir.
  vi.spyOn(fs, "lstat").mockImplementation((async (value: string) => {
    if (value !== shared) return lstat(value);
    if (!created) {
      created = true;
      if (kind === "file") await fs.writeFile(shared, "existing", { flag: "wx" });
      else await fs.mkdir(shared);
      throw failure("ENOENT");
    }
    if (kind === "link") return { isSymbolicLink: () => true, isDirectory: () => true } as Stats;
    return lstat(value);
  }) as typeof fs.lstat);
  const write = writeSummaryFileAtomic(nested, "新摘要", 100, root);
  if (kind === "directory") {
    await write;
    expect(await fs.readFile(nested, "utf8")).toBe("新摘要");
  } else {
    await expect(write).rejects.toThrow("SUMMARY_MEMORY_UNSAFE_DIRECTORY");
    if (kind === "file") expect(await fs.readFile(shared, "utf8")).toBe("existing");
    else expect(await fs.readdir(shared)).toEqual([]);
  }
});

it.each(["EPERM", "EBUSY"])("retries transient %s without removing the committed summary or regenerating content", async code => {
  const rename = fs.rename.bind(fs);
  let attempts = 0;
  const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    expect(await fs.readFile(target, "utf8")).toBe("原先有效摘要");
    if (++attempts <= 2) throw failure(code);
    await rename(from, to);
  });
  const shouldCommit = vi.fn(() => true);
  await writeSummaryFileAtomic(target, "新摘要内容", 100, root, shouldCommit);
  expect(spy).toHaveBeenCalledTimes(3);
  expect(shouldCommit).toHaveBeenCalledTimes(3);
  expect(await fs.readFile(target, "utf8")).toBe("新摘要内容");
  expect(await fs.readdir(path.dirname(target))).toEqual(["session.md"]);
});

it("rechecks source validity between attempts and keeps the old summary after withdrawal", async () => {
  let valid = true;
  const rename = vi.spyOn(fs, "rename").mockImplementation(async () => { valid = false; throw failure("EPERM"); });
  await expect(writeSummaryFileAtomic(target, "已撤回来源生成的摘要", 100, root, () => valid)).rejects.toThrow("SUMMARY_MEMORY_CANCELLED");
  expect(rename).toHaveBeenCalledOnce();
  expect(await fs.readFile(target, "utf8")).toBe("原先有效摘要");
  expect(await fs.readdir(path.dirname(target))).toEqual(["session.md"]);
});

it.each(["parent", "target"] as const)("revalidates %s safety after a transient failure without touching the original", async changed => {
  const lstat = fs.lstat.bind(fs);
  let replaced = false;
  vi.spyOn(fs, "lstat").mockImplementation((async (value: string) => {
    if (replaced && value === (changed === "parent" ? path.dirname(target) : target)) {
      return { isSymbolicLink: () => true, isFile: () => true, isDirectory: () => true } as Stats;
    }
    return lstat(value);
  }) as typeof fs.lstat);
  const rename = vi.spyOn(fs, "rename").mockImplementation(async () => { replaced = true; throw failure("EBUSY"); });
  await expect(writeSummaryFileAtomic(target, "不能覆盖", 100, root, () => true))
    .rejects.toThrow(changed === "parent" ? "SUMMARY_MEMORY_UNSAFE_DIRECTORY" : "SUMMARY_MEMORY_UNSAFE_FILE");
  expect(rename).toHaveBeenCalledOnce();
  expect(await fs.readFile(target, "utf8")).toBe("原先有效摘要");
});

it.each([{ code: "EPERM", attempts: 4 }, { code: "EIO", attempts: 1 }, { code: "EACCES", attempts: 1 }])(
  "bounds attempts for $code and preserves the last committed content", async ({ code, attempts }) => {
    const rename = vi.spyOn(fs, "rename").mockRejectedValue(failure(code));
    await expect(writeSummaryFileAtomic(target, "不能覆盖", 100, root)).rejects.toMatchObject({ code });
    expect(rename).toHaveBeenCalledTimes(attempts);
    expect(await fs.readFile(target, "utf8")).toBe("原先有效摘要");
    expect(await fs.readdir(path.dirname(target))).toEqual(["session.md"]);
  },
);
