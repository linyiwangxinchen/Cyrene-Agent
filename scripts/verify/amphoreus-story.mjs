// Run from the project root. Only uses the user's local Markdown library.
import assert from "node:assert/strict";
import path from "node:path";
import { build } from "esbuild";

const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./src/main/amphoreus-world/story"; export * from "./src/main/amphoreus-world/story-source";',
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: "node", format: "esm",
});
const { STORY_TASKS, STORY_CHAPTERS, readStoryPage } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64")
);
const root = process.argv[2] || process.env.CYRENE_STORY_ROOT || "../hsr-story-corpus";
const ids = Array.from({ length: 70 }, (_, i) => i + 1).filter(n => n < 39 || n > 41);
assert.deepEqual([...STORY_TASKS.keys()], [...ids, 81]);
assert.equal(STORY_CHAPTERS.length, 9);
let ranges = 0, episodes = 0, tags = 0;
for (const chapter of STORY_CHAPTERS) {
  assert.ok(chapter.tasks.length, chapter.version);
  for (const task of chapter.tasks) {
    const page = await readStoryPage(task.page, [path.resolve(root)]);
    assert.ok(page, `Missing or changed file for ${task.page} ${task.title}`);
    const lines = page.text.split(/\r?\n/u);
    assert.equal(lines[0], "# " + task.title);
    assert.ok(lines[2].includes(task.page === 81 ? "冒险任务" : "开拓任务"), task.title);
    if (task.page !== 81) assert.ok(lines[2].includes(chapter.version), task.title);
    assert.ok(task.summary && task.tags.length && task.lines.some(([a]) => a > 7), task.title);
    for (const tag of task.tags) {
      assert.ok(page.text.includes(tag), `${task.title} — ${tag}`);
      tags++;
    }
    for (const note of [task, ...task.episodes]) {
      for (const [a, b] of note.lines) {
        assert.ok(Number.isInteger(a) && Number.isInteger(b) && a > 0 && a <= b && b <= lines.length
          && lines.slice(a - 1, b).join("").trim(), `${note.title} ${a}–${b}`);
        ranges++;
      }
    }
    episodes += task.episodes.length;
  }
}
console.log(`Verified ${ids.length} main tasks + 1 supplement, ${episodes} perspectives, ${ranges} line ranges, ${tags} tags.`);
