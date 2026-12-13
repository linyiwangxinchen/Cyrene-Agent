import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, Module } from "node:module";
import { createHash } from "node:crypto";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.env.CYRENE_PROMPT_DUMP = "0";
try {
  const study = process.argv[2] === "study";
  const entry = study ? "cyrene-study" : "canon-experience";
  const built = await build({ entryPoints: [path.join(root, "scripts/verify", entry+".ts")], bundle: true,
    platform: "node", format: "cjs", write: false, packages: "external", plugins: [{ name: "isolated-headless", setup(builder) {
      builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "headless" }));
      builder.onLoad({ filter: /.*/, namespace: "headless" }, () => ({ loader: "js", contents:
        "export const app={isPackaged:false,getPath(){throw Error('E_HEADLESS_PATH_DISABLED')},getAppPath(){return process.cwd()}};" }));
    } }] });
  const filename = path.join(root, "scripts/verify/.canon-experience.cjs");
  const compiled = new Module(filename);
  compiled.filename = filename;
  compiled.paths = createRequire(filename).resolve.paths("ai") ?? [];
  compiled._compile(built.outputFiles[0].text, filename);
  const result = study
    ? await compiled.exports.runStudyCli(process.argv.slice(3), root, createHash("sha256").update(built.outputFiles[0].contents).digest("hex"))
    : await compiled.exports.runCanonExperienceCli(process.argv.slice(2), root);
  console.log(JSON.stringify(result));
  if (result.status === "failed" || result.status === "cancelled") process.exitCode = 1;
} catch (error) {
  const code = typeof error?.code === "string" && /^(?:E_)?CANON_[A-Z0-9_]+$/u.test(error.code) ? error.code : "E_CANON_EXPERIMENT_FAILED";
  console.error(code);
  process.exitCode = 1;
}
