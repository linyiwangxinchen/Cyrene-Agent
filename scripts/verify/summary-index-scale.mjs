import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "esbuild";

export const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MARKER = ".summary-index-scale-owner.json";
const TASK = "summary-index-scale";
const runningChildren = new Set();

export function parseOptions(argv) {
  const options = { run: false, sizes: [100, 1000, 10000], hot: 20,
    output: path.join(repositoryRoot, "artifacts/verification/summary-index-scale.json") };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--run") options.run = true;
    else if (argument === "--sizes") options.sizes = (argv[++index] ?? "").split(",").map(Number);
    else if (argument === "--hot") options.hot = Number(argv[++index]);
    else if (argument === "--output") options.output = path.resolve(argv[++index] ?? "");
    else throw new Error(`Unknown option: ${argument}`);
  }
  if (!options.sizes.length || options.sizes.some(size => !Number.isInteger(size) || size < 4 || size > 10000)
    || new Set(options.sizes).size !== options.sizes.length || !Number.isInteger(options.hot) || options.hot < 20 || options.hot > 1000) {
    throw new Error("Use distinct sizes from 4 to 10000 and at least 20 hot queries (maximum 1000).");
  }
  return options;
}

export async function createFixtureWorkspace() {
  const parent = path.join(repositoryRoot, ".build-temp");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, `${TASK}-`));
  const owner = { task: TASK, nonce: randomUUID(), directory, pid: process.pid };
  await fs.writeFile(path.join(directory, MARKER), JSON.stringify(owner));
  return owner;
}

export async function validateFixtureWorkspace(owner) {
  const directory = path.resolve(owner.directory);
  const parent = path.join(repositoryRoot, ".build-temp");
  if (path.dirname(directory) !== parent || !path.basename(directory).startsWith(`${TASK}-`)) throw new Error("SUMMARY_SCALE_UNSAFE_DIRECTORY");
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("SUMMARY_SCALE_UNSAFE_DIRECTORY");
  const marker = JSON.parse(await fs.readFile(path.join(directory, MARKER), "utf8"));
  if (marker.task !== TASK || marker.nonce !== owner.nonce || marker.directory !== directory) throw new Error("SUMMARY_SCALE_INVALID_OWNER");
  return directory;
}

export async function removeFixtureWorkspace(owner) {
  const directory = await validateFixtureWorkspace(owner);
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}

export async function buildRuntime(directory) {
  const main = path.join(directory, "summary-index-scale.cjs");
  const worker = path.join(directory, "conversation-database-worker.js");
  const electron = { name: "synthetic-electron-paths", setup(builder) {
    builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "synthetic" }));
    builder.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({ loader: "js", contents: `
      import path from 'node:path';
      const root=process.env.CYRENE_SUMMARY_SCALE_ROOT;
      if(!root || !path.isAbsolute(root)) throw new Error('SUMMARY_SCALE_SYNTHETIC_ROOT_REQUIRED');
      export const app={isPackaged:false,getName:()=> 'CyreneSyntheticScale',getVersion:()=> '0.0.0',
        getAppPath:()=>root,getPath:(name)=>name==='userData'?root:path.join(root,'headless-paths',name)};
      export const BrowserWindow={getAllWindows:()=>[]};
      export const ipcMain={handle:()=>{},on:()=>{}};
    ` }));
  } };
  const mainBuild = await build({ entryPoints: [path.join(repositoryRoot, "scripts/verify/summary-index-scale.ts")], outfile: main,
    bundle: true, platform: "node", format: "cjs", packages: "external", plugins: [electron], logLevel: "silent", metafile: true });
  const workerBuild = await build({ entryPoints: [path.join(repositoryRoot, "src/main/storage/conversation-database-worker.ts")], outfile: worker,
    bundle: true, platform: "node", format: "cjs", packages: "external", plugins: [electron], logLevel: "silent", metafile: true });
  const sha256 = file => fs.readFile(file).then(bytes => createHash("sha256").update(bytes).digest("hex"));
  const inputs = [...new Set([...Object.keys(mainBuild.metafile.inputs), ...Object.keys(workerBuild.metafile.inputs)])].filter(file => !file.startsWith("synthetic:"));
  const sources = await Promise.all(inputs.map(async file => ({ path: file.split(path.sep).join("/"), sha256: await sha256(path.resolve(repositoryRoot, file)) })));
  const commit = await promisify(execFile)("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot, windowsHide: true });
  await fs.writeFile(path.join(directory, "build-manifest.json"), JSON.stringify({ compiledAt: new Date().toISOString(),
    commit: commit.stdout.trim(), runtimeSha256: await sha256(main), workerSha256: await sha256(worker),
    sourceFingerprintsRecordedAfterBuild: sources }, null, 2));
  return main;
}

async function child(owner, runtime, datasetRoot, size, hot, stage) {
  await validateFixtureWorkspace(owner);
  if (path.dirname(datasetRoot) !== owner.directory || !/^dataset-\d+$/u.test(path.basename(datasetRoot))) throw new Error("SUMMARY_SCALE_UNSAFE_DATASET");
  await fs.mkdir(datasetRoot, { recursive: true });
  const output = path.join(owner.directory, `${size}-${stage}.json`);
  const args = { stage, root: datasetRoot, size, hot };
  const program = `const fs=require('node:fs/promises');
    require(process.argv[1]).runStage(JSON.parse(process.argv[2])).then(result=>fs.writeFile(process.argv[3],JSON.stringify({ok:true,result})))
    .catch(async error=>{await fs.writeFile(process.argv[3],JSON.stringify({ok:false,error:{message:error.message,stack:error.stack,evidence:error.evidence}}));process.exitCode=1;});`;
  const commandOutput = await new Promise((resolve, reject) => {
    const processChild = spawn(process.execPath, ["--no-warnings", "-e", program, runtime, JSON.stringify(args), output], {
      cwd: repositoryRoot, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CYRENE_SUMMARY_SCALE_ROOT: datasetRoot, CYRENE_PROMPT_DUMP: "0" },
    });
    runningChildren.add(processChild);
    let stdout = "", stderr = "";
    processChild.stdout.on("data", chunk => { stdout = (stdout + chunk).slice(-16000); });
    processChild.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-16000); });
    processChild.once("error", error => { runningChildren.delete(processChild); reject(error); });
    processChild.once("exit", (code, signal) => { runningChildren.delete(processChild); resolve({ code, signal, stdout, stderr }); });
  });
  const result = await fs.readFile(output, "utf8").then(JSON.parse).catch(() => ({ ok: false, error: { message: "SUMMARY_SCALE_CHILD_NO_REPORT" } }));
  if (!result.ok || commandOutput.code !== 0) throw Object.assign(new Error(result.error?.message ?? "SUMMARY_SCALE_CHILD_FAILED"),
    { evidence: { size, stage, child: result, commandOutput } });
  return result.result;
}

export async function runBenchmark(options) {
  const owner = await createFixtureWorkspace();
  let interrupted = false;
  const interrupt = () => { interrupted = true; for (const child of runningChildren) child.kill(); };
  process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt);
  const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), node: process.version, platform: process.platform,
    status: "running", sizes: options.sizes, hotQueriesPerSize: options.hot,
    methodology: {
      data: "Synthetic real CTA, one 800-character-limit summary and one immutable 1200-character-limit chapter per conversation, plus chapter hint files.",
      query: "Production loadSummaryMemoryContext then buildMemoryCompatibilityContext, including real worker SQL and source validation; no provider/model calls.",
      timing: "Fixture construction and esbuild excluded. Cold backfill timed separately. Restart uses a new Node process; OS filesystem caches are not flushed.",
      io: "Pass-through Node fs.promises and returned FileHandle/Dir calls under the synthetic dataset; native SQLite I/O and OS cache hits are not observable here.",
      thresholds: "No machine-specific millisecond threshold; raw samples and p50/p95 are retained. Unsupported symlinks are reported, not passed.",
      hotReadBounds: "Summary mode without a date: load opens at most 1 summary and 16 chapters; compatibility opens at most 5 summaries and 16 chapters; zero directory traversal. Wide-topic queries are reported separately.",
    }, datasets: [], failures: [] };
  try {
    const runtime = await buildRuntime(owner.directory);
    report.build = JSON.parse(await fs.readFile(path.join(owner.directory, "build-manifest.json"), "utf8"));
    for (const size of options.sizes) {
      const datasetRoot = path.join(owner.directory, `dataset-${size}`);
      const dataset = { size };
      report.datasets.push(dataset);
      for (const stage of ["seed", "cold", "warm", "corruption", "correctness", "revoked-restart"]) {
        if (interrupted) throw new Error("SUMMARY_SCALE_INTERRUPTED");
        console.log(`[summary-index-scale] ${size} conversations: ${stage}`);
        dataset[stage] = await child(owner, runtime, datasetRoot, size, options.hot, stage);
      }
    }
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.failures.push({ message: error.message, evidence: error.evidence });
  } finally {
    try { await removeFixtureWorkspace(owner); report.cleanup = "removed-synthetic-fixtures"; }
    catch (error) { report.cleanup = "failed"; report.status = "failed"; report.failures.push({ message: error.message, retainedDirectory: owner.directory }); }
    await fs.mkdir(path.dirname(options.output), { recursive: true });
    await fs.writeFile(options.output, JSON.stringify(report, null, 2) + "\n");
    process.removeListener("SIGINT", interrupt); process.removeListener("SIGTERM", interrupt);
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const options = parseOptions(process.argv.slice(2));
    if (!options.run) console.log("Run synthetic local validation: node scripts/verify/summary-index-scale.mjs --run [--sizes 100,1000,10000] [--hot 20]");
    else {
      const report = await runBenchmark(options);
      console.log(JSON.stringify({ status: report.status, output: options.output, sizes: options.sizes }));
      if (report.status !== "passed") process.exitCode = 1;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
