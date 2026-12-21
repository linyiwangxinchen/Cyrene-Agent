import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, Module } from "node:module";
import { createHash } from "node:crypto";
import { build } from "esbuild";

// Evaluation has no Electron profile, channel, file tools, or prompt dumps.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
process.env.CYRENE_PROMPT_DUMP="0";
const print=(data)=>process.stdout.write(JSON.stringify(data)+"\n");
console.warn=console.info=console.log=console.error=()=>{};
try {
  const check=process.argv[2]==="--check";
  const review=process.argv[2]==="--review";
  const desktop=process.argv[2]==="--window";
  const entry=desktop?"scripts/verify/cyrene-life-transport.ts":check?"scripts/verify/cyrene-life-replay.ts":review?"scripts/verify/cyrene-life-review.ts":"scripts/verify/cyrene-life.ts";
  const built=await build({entryPoints:[path.join(root,entry)],bundle:true,
    platform:"node",format:"cjs",packages:"external",write:false,logLevel:"silent",plugins:[{name:"isolated",setup(b){
      b.onResolve({filter:/^electron$/},()=>({path:"electron",namespace:"headless"}));
      b.onLoad({filter:/.*/,namespace:"headless"},()=>({loader:"js",contents:
        "export const app={isPackaged:false,getPath(){throw Error('NO_PROFILE')},getAppPath(){return process.cwd()}};"}));
    }}]});
  // The transcript worker resolves its entry relative to this file in a source checkout.
  const file=path.join(root,"src/main/storage/.cyrene-life.cjs");
  const compiled=new Module(file);
  compiled.filename=file;
  compiled.paths=createRequire(file).resolve.paths("ai")??[];
  compiled._compile(built.outputFiles[0].text,file);
  const version=createHash("sha256").update(built.outputFiles[0].contents).digest("hex");
  const run=check?compiled.exports.runLifeChecks:review?compiled.exports.runLifeReview:compiled.exports.runLifeStudy;
  const result=desktop
    ? await (await import("./cyrene-life-window.mjs")).runWindow(root,process.argv.slice(3),version,print,compiled.exports.transport)
    : await run(root,process.argv.slice(check || review?3:2),version,print);
  print(result);
} catch(error) {
  const code=String(error?.code??"");
  const detail=String(error?.message??"");
  print({error:/^(?:E_CANON_|(?:FREE|LIFE)_)[A-Z_]+$/u.test(code)?code:/^(?:LIFE|FREE)_[A-Z_]+$/u.test(detail)?detail :"LIFE_ABORTED",
    ...(Array.isArray(error?.errors) && {source:error.errors.map(e=>[path.basename(e.location?.file??""),e.location?.line]).slice(0,4)})});
  process.exitCode=1;
}
