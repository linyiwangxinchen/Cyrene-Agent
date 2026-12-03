import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire, Module } from "node:module";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Headless read-only evaluation. Electron application state is never opened or written.
export async function loadEvaluationModule() {
 const built = await build({ entryPoints: [path.join(root, "scripts/verify/companion-multiturn-evaluation.ts")], bundle: true,
  platform: "node", format: "cjs", write: false, packages: "external", plugins: [{ name: "headless-electron", setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "headless" }));
    builder.onLoad({ filter: /.*/, namespace: "headless" }, () => ({ contents: "export const app={getPath:()=>'',isPackaged:false};", loader: "js" }));
  } }] });
 const filename = path.join(root, "scripts/verify/.companion-evaluation.cjs");
 const compiled = new Module(filename);
 compiled.filename = filename; compiled.paths = createRequire(filename).resolve.paths("ai") ?? [];
 compiled._compile(built.outputFiles[0].text, filename);
 return compiled.exports;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
 try {
  const argv = process.argv.slice(2);
  const value = (flag, fallback) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback;
  const live = argv.includes("--live");
  const output = path.resolve(value("--output", path.join(root, "artifacts", "companion-multiturn", live ? "live.json" : "dry-run.json")));
  const settingsPath = value("--settings", path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "Cyrene", "model-settings.json"));
  process.env.CYRENE_PROMPT_DUMP = "0";
  const module = await loadEvaluationModule();
  const report = await module.runEvaluation({ root, settingsPath, output, live,
    variants: value("--variants", "production").split(","),
    caseIds: value("--cases", "").split(",").filter(Boolean),
    promptOverrides: value("--prompt-overrides", undefined),
    timeoutMs: Number(value("--timeout-ms", "90000")), retryCount: Number(value("--retry-count", "1")) });
  const failedCalls = report.cases.flatMap(item => item.turns).filter(item => item.error).length;
  console.log(JSON.stringify({ output, live, scenarios: report.cases.length,
    completed: report.cases.filter(item => item.completed).length, failedCalls }));
  if (failedCalls) process.exitCode = 1;
 } catch {
  // Configuration parsing errors may quote source text; never print them.
  console.error("EVALUATION_SETUP_FAILED: check scenario names, paths and saved model configuration.");
  process.exitCode = 1;
 }
}
