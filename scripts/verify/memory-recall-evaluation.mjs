import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire, Module } from "node:module";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
try {
  const argv = process.argv.slice(2);
  const value = (flag, fallback) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback;
  const output = path.resolve(value("--output", path.join(root, "artifacts/verification/memory-live-recall.json")));
  const built = await build({ entryPoints: [path.join(root, "scripts/verify/memory-recall-evaluation.ts")], bundle: true,
    platform: "node", format: "cjs", write: false, packages: "external", plugins: [{ name: "headless-electron", setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "headless" }));
      builder.onLoad({ filter: /.*/, namespace: "headless" }, () => ({ contents: "export const app={getPath:()=>'',isPackaged:false};", loader: "js" }));
    } }] });
  const filename = path.join(root, "scripts/verify/.memory-recall-evaluation.cjs");
  const compiled = new Module(filename);
  compiled.filename = filename; compiled.paths = createRequire(filename).resolve.paths("ai") ?? [];
  compiled._compile(built.outputFiles[0].text, filename);
  process.env.CYRENE_PROMPT_DUMP = "0";
  const report = await compiled.exports.runMemoryRecallEvaluation({ root, output, live: argv.includes("--live"),
    fixtures: path.resolve(value("--fixtures", path.join(root, "artifacts/verification/memory-fixtures"))),
    settingsPath: value("--settings", path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "Cyrene", "model-settings.json")) });
  console.log(JSON.stringify({ output, live: report.live, cases: report.cases.length, failedCalls: report.cases.filter(item => item.error).length }));
  if (report.cases.some(item => item.error)) process.exitCode = 1;
} catch {
  console.error("MEMORY_EVALUATION_FAILED: verify synthetic fixtures and saved model profile.");
  process.exitCode = 1;
}
