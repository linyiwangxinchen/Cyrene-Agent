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
  const compare=process.argv.includes("--contrast");
  const read=process.argv.includes("--reread");
  const replay=process.argv.includes("--replay");
  if([compare,read,replay].filter(Boolean).length>1) throw Error("FREE_ARGS");
  const entry=replay?"scripts/verify/cyrene-replay.ts":read?"scripts/verify/cyrene-reread.ts":compare?"scripts/verify/cyrene-contrast.ts":"scripts/verify/cyrene-free.ts";
  const built=await build({entryPoints:[path.join(root,entry)],bundle:true,
    platform:"node",format:"cjs",packages:"external",write:false,logLevel:"silent",plugins:[{name:"isolated",setup(b){
      b.onResolve({filter:/^electron$/},()=>({path:"electron",namespace:"headless"}));
      b.onLoad({filter:/.*/,namespace:"headless"},()=>({loader:"js",contents:
        "export const app={isPackaged:false,getPath(){throw Error('NO_PROFILE')},getAppPath(){return process.cwd()}};"}));
    }}]});
  // The transcript worker resolves its entry relative to this file in a source checkout.
  const file=path.join(root,"src/main/storage/.cyrene-free.cjs");
  const compiled=new Module(file);
  compiled.filename=file;
  compiled.paths=createRequire(file).resolve.paths("ai")??[];
  compiled._compile(built.outputFiles[0].text,file);
  const version=createHash("sha256").update(built.outputFiles[0].contents).digest("hex");
  const run=replay?compiled.exports.runReplay:read?compiled.exports.runReread:compare?compiled.exports.runContrast:compiled.exports.runFreeStudy;
  const result=await run(root,process.argv.slice(2),version,print);
  print(result);
} catch(error) {
  const code=String(error?.code??"");
  const detail=String(error?.message??"");
  print({error:/^(?:E_CANON_|FREE_)[A-Z_]+$/u.test(code)?code:/^FREE_[A-Z_]+$/u.test(detail)?detail:"FREE_ABORTED",
    ...(Array.isArray(error?.errors) && {source:error.errors.map(e=>[path.basename(e.location?.file??""),e.location?.line]).slice(0,4)})});
  process.exitCode=1;
}
