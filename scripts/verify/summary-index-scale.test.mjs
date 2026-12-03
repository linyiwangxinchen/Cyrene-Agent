import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { buildRuntime, createFixtureWorkspace, removeFixtureWorkspace, validateFixtureWorkspace, parseOptions } from "./summary-index-scale.mjs";

let owner, api, root;
const priorRoot = process.env.CYRENE_SUMMARY_SCALE_ROOT;
before(async () => {
  owner = await createFixtureWorkspace();
  root = path.join(owner.directory, "counter-fixture");
  await fs.mkdir(root);
  process.env.CYRENE_SUMMARY_SCALE_ROOT = root;
  api = createRequire(import.meta.url)(await buildRuntime(owner.directory));
});
after(async () => {
  if (priorRoot === undefined) delete process.env.CYRENE_SUMMARY_SCALE_ROOT;
  else process.env.CYRENE_SUMMARY_SCALE_ROOT = priorRoot;
  if (owner) await removeFixtureWorkspace(owner);
});

test("requires an explicit run and retains all three real scales by default", () => {
  assert.deepEqual(parseOptions([]).sizes, [100, 1000, 10000]);
  assert.equal(parseOptions([]).run, false);
  assert.equal(parseOptions(["--run"]).run, true);
  for (const args of [["--hot", "19"], ["--sizes", "100,100"], ["--sizes", "0"], ["--sizes", "10001"], ["--unknown"]]) {
    assert.throws(() => parseOptions(args));
  }
});

test("counts real FileHandle reads, actual bytes, directories and substage attribution without replacing data", async () => {
  const directory = path.join(root, "summary-memory", "sessions");
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, "example.md");
  await fs.writeFile(file, "真实内容abc");
  const originalOpen = fs.open, originalReadFile = fs.readFile;
  const counter = api.installFileCounters(root);
  try {
    counter.segment("loadSummaryMemoryContext");
    await fs.lstat(file);
    const handle = await fs.open(file, "r");
    assert.throws(() => counter.reset(), /OPEN_FILES/);
    const buffer = Buffer.alloc(4);
    const result = await handle.read(buffer, 0, 4, 0);
    assert.equal(result.bytesRead, 4);
    await handle.close();
    counter.segment("buildMemoryCompatibilityContext");
    assert.equal(await fs.readFile(file, "utf8"), "真实内容abc");
    assert.deepEqual(await fs.readdir(directory), ["example.md"]);
    const dir = await fs.opendir(directory);
    assert.equal((await dir.read()).name, "example.md");
    await dir.close();
    const report = counter.snapshot();
    assert.equal(report.activeHandles, 0);
    assert.equal(report.maximumOpenHandles, 1);
    assert.equal(report.categories.summary.calls.open, 1);
    assert.equal(report.categories.summary.calls.openSuccess, 1);
    assert.equal(report.categories.summary.calls.handleRead, 1);
    assert.equal(report.categories.summary.calls.readFile, 1);
    assert.equal(report.categories.summary.bytesRead, 4 + Buffer.byteLength("真实内容abc"));
    assert.equal(report.categories.summary.uniqueOpenedPaths, 1);
    assert.equal(report.categories.summary.uniqueReadPaths, 1);
    assert.equal(report.categories["loadSummaryMemoryContext/summary"].calls.readFile, undefined);
    assert.equal(report.categories["buildMemoryCompatibilityContext/summary"].calls.open, undefined);
    assert.equal(report.categories.other.calls.readdir, 1);
    assert.equal(report.categories.other.calls.opendir, 1);
    assert.equal(report.categories.other.calls.directoryRead, 1);
    counter.reset();
    assert.deepEqual(counter.snapshot().categories, {});
  } finally { counter.restore(); }
  assert.equal(fs.open, originalOpen);
  assert.equal(fs.readFile, originalReadFile);
});

test("ignores sibling I/O and reports failed open attempts without claiming a live handle", async () => {
  const sibling = path.join(owner.directory, "untracked.txt");
  await fs.writeFile(sibling, "outside measured root");
  const counter = api.installFileCounters(root);
  try {
    await fs.readFile(sibling);
    await assert.rejects(fs.open(path.join(root, "missing.md"), "r"), { code: "ENOENT" });
    const report = counter.snapshot();
    assert.equal(report.activeHandles, 0);
    assert.equal(report.maximumOpenHandles, 0);
    assert.equal(report.categories.other, undefined);
    assert.equal(report.categories.summary.calls.open, 1);
    assert.equal(report.categories.summary.calls.openSuccess, undefined);
    assert.equal(report.categories.summary.uniqueOpenedPaths, 0);
    assert.equal(report.categories.summary.calls.handleRead, undefined);
  } finally { counter.restore(); }
});

test("cleanup refuses wrong owner and paths outside its named task directory", async () => {
  await assert.rejects(removeFixtureWorkspace({ ...owner, nonce: "different-owner" }), /INVALID_OWNER/);
  await assert.rejects(removeFixtureWorkspace({ ...owner, directory: path.dirname(owner.directory) }), /UNSAFE_DIRECTORY/);
  assert.equal(await validateFixtureWorkspace(owner), owner.directory);
  assert.ok((await fs.stat(root)).isDirectory());
});

test("reports nearest-rank p50/p95 without mutating raw samples", () => {
  const values = Array.from({ length: 20 }, (_, number) => 20 - number);
  assert.deepEqual(api.distribution(values), { count: 20, min: 1, p50: 10, p95: 19, max: 20, mean: 10.5 });
  assert.equal(values[0], 20);
  assert.throws(() => api.distribution([]), /INVALID_SAMPLES/);
});
