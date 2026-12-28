import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..", "..");

await build({
  entryPoints: ["learn-exam-page", "freefall-overlay"].map(name => path.join(repoRoot, "src", "preload", name + ".ts")),
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  external: ["electron"],
  outdir: path.join(repoRoot, "dist", "preload", "preload"),
  logLevel: "info",
});

console.log("[preload] bundled learn-exam-page.js");
