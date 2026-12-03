import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire, Module } from "node:module";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// Headless read-only evaluation. Electron application state is never opened or written.
export async function loadEvaluationModule(sourceRoot = root) {
 sourceRoot = path.resolve(sourceRoot);
 const built = await build({ entryPoints: [path.join(root, "scripts/verify/companion-multiturn-evaluation.ts")], bundle: true,
  platform: "node", format: "cjs", write: false, metafile: true, packages: "external", plugins: [{ name: "production-source-root", setup(builder) {
    // One current evaluation driver, two complete production source trees. A prompt-only
    // override cannot stand in for the old expression, evidence or learning implementation.
    builder.onResolve({ filter: /^\.\.\/\.\.\/src\// }, args => ({ path: resolveSource(path.join(sourceRoot, args.path.slice(6))) }));
    // Bundling must not relocate the real SQLite worker's development entry point.
    builder.onLoad({ filter: /conversation-database-client\.ts$/ }, args => ({ loader: "ts",
      contents: fs.readFileSync(args.path, "utf8").replace(/\b__dirname\b/g, JSON.stringify(path.dirname(args.path))) }));
  } }, { name: "headless-electron", setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "headless" }));
    builder.onLoad({ filter: /.*/, namespace: "headless" }, () => ({ contents: "export const app={getPath:()=>'',isPackaged:false};", loader: "js" }));
  } }] });
 const filename = path.join(root, "scripts/verify/.companion-evaluation.cjs");
 const compiled = new Module(filename);
 compiled.filename = filename; compiled.paths = createRequire(filename).resolve.paths("ai") ?? [];
 compiled._compile(built.outputFiles[0].text, filename);
 compiled.exports.sourceFingerprint = fingerprintSourceTree(sourceRoot);
 return compiled.exports;
}

function fingerprintSourceTree(sourceRoot) {
 const hash = createHash("sha256");
 const visit = directory => {
  for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
   if (item.isSymbolicLink()) continue;
   const file = path.join(directory, item.name);
   if (item.isDirectory()) visit(file);
   else if (/\.(?:ts|tsx|js|mjs|json|md)$/.test(item.name)) {
    hash.update(path.relative(sourceRoot, file).split(path.sep).join("/")); hash.update("\0"); hash.update(fs.readFileSync(file)); hash.update("\0");
   }
  }
 };
 // Includes runtime-compiled SQLite workers, not merely esbuild's static imports.
 for (const folder of ["src/main", "src/shared", "prompts"]) visit(path.join(sourceRoot, folder));
 for (const name of ["package.json", "pnpm-lock.yaml"]) if (fs.existsSync(path.join(sourceRoot, name))) hash.update(fs.readFileSync(path.join(sourceRoot, name)));
 return hash.digest("hex");
}

function resolveSource(file) {
 for (const candidate of [file, `${file}.ts`, `${file}.tsx`, `${file}.js`, path.join(file, "index.ts")]) {
  if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
 }
 throw new Error("EVALUATION_SOURCE_MODULE_MISSING");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
 try {
  const argv = process.argv.slice(2);
  const value = (flag, fallback) => argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : fallback;
  const live = argv.includes("--live");
  const output = path.resolve(value("--output", path.join(root, "artifacts", "companion-multiturn", live ? "live.json" : "dry-run.json")));
  const settingsPath = value("--settings", path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "Cyrene", "model-settings.json"));
  process.env.CYRENE_PROMPT_DUMP = "0";
  const sourceRoot = path.resolve(value("--source-root", root));
  const module = await loadEvaluationModule(sourceRoot);
  const report = await module.runEvaluation({ root: sourceRoot, settingsPath, output, live,
    sourceFingerprint: module.sourceFingerprint, label: value("--label", "working-tree"), stream: argv.includes("--stream"), resume: argv.includes("--resume"),
    modelProfileId: value("--profile", undefined),
    maxTurns: value("--max-turns", undefined) === undefined ? undefined : Number(value("--max-turns")),
    variants: value("--variants", "production").split(","),
    caseIds: value("--cases", "").split(",").filter(Boolean),
    promptOverrides: value("--prompt-overrides", undefined),
    timeoutMs: Number(value("--timeout-ms", "90000")), retryCount: Number(value("--retry-count", "1")) });
  const failedCalls = report.cases.flatMap(item => item.turns).filter(item => item.error).length;
  console.log(JSON.stringify({ output, live, scenarios: report.cases.length,
    completed: report.cases.filter(item => item.completed).length, failedCalls,
    failedChecks: report.structuralReview?.failedChecks ?? 0, limited: report.cases.some(item => item.limited) }));
  if (failedCalls || report.structuralReview?.failedChecks) process.exitCode = 1;
 } catch {
  // Configuration parsing errors may quote source text; never print them.
  console.error("EVALUATION_SETUP_FAILED: check scenario names, paths and saved model configuration.");
  process.exitCode = 1;
 }
}
