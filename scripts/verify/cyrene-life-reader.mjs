import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { catalog, check, directory, safe } from "./life-reader/catalog.mjs";
import { buildSync } from "esbuild";

const labels=process.argv.slice(2);
if(!labels.length){
  process.stderr.write("node scripts/verify/cyrene-life-reader.mjs <完整实测名称> [更多实测或对照名称...]\n");
  process.exit(1);
}

const data=catalog(labels);
check(data.studies.length,"需要至少一份已完成的实测");
const meta={...data,studies:data.studies.map(s=>s.stats),desktops:data.desktops.map(d=>d.stats),
  checks:data.checks.map(({items,...info})=>({...info,count:items.length}))};
const style=fs.readFileSync(new URL("./life-reader/style.css",import.meta.url),"utf8");
// Bundle the same bounded rasterizer as the desktop. No model strings are interpolated in the script.
const body=buildSync({stdin:{contents:"import { readNotebook } from './life-reader/view.mjs';"+
  "readNotebook(JSON.parse(document.getElementById('study').textContent));",resolveDir:import.meta.dirname},
  bundle:true,write:false,platform:"browser",format:"iife",target:"es2022",legalComments:"none",
  charset:"utf8",minifyWhitespace:true}).outputFiles[0].text;
const hash=crypto.createHash("sha256").update(body.replace(/\r\n?/g,"\n")).digest("base64");
const policy="default-src 'none'; base-uri 'none'; form-action 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-"+hash+"'";
const json=JSON.stringify(data).replaceAll("<","\\u003c").replaceAll("&","\\u0026");
check(safe(json) && !/<\/script/i.test(body),"输出包含敏感数据或标签");
const html=`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<title>昔涟的独处时间</title>
<style>${style}</style>
</head>
<body>
<header><nav aria-label="试读导航"><a class="brand" href="#home">
<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M2 6Q11 5 16 10Q21 5 30 6V26Q21 25 16 29Q11 25 2 26Z" fill="#f0e6f6" stroke="#5a457e" stroke-width="1.4"/><path d="M16 10V28M6 12Q10 12 13 15M6 17Q10 17 13 20" stroke="#5a457e" stroke-width="1.4" stroke-linecap="round"/><path d="M22 1v9l3-2 3 2V1Z" fill="#b4718d"/></svg>
昔涟的独处时间</a><div><a href="#home">试读</a>${data.checks.length?'<a href="#review">对照</a>':""}<a href="#facts">方法</a></div></nav></header>
<main id="book" tabindex="-1"><noscript>请在本地浏览器中开启 JavaScript 阅读。无需联网。</noscript></main>
<footer><span>独立测试存档　·　仅含虚构人物对话</span><span>← →　翻日、翻版或逐条比较</span></footer>
<script id="study" type="application/json">${json}</script>
<script>${body}</script>
</body></html>`;
for(const [name,content] of [["summary.json",JSON.stringify(meta,null,2)+"\n"],["index.html",html]]){
  const file=path.join(directory,name);
  if(fs.existsSync(file))check(!fs.lstatSync(file).isSymbolicLink(),"拒绝改写链接");
  const tmp=file+"."+process.pid+".tmp";
  fs.writeFileSync(tmp,content,{flag:"wx",mode:0o600});
  fs.renameSync(tmp,file);
}
console.log(JSON.stringify({labels,totals:data.totals,bytes:Buffer.byteLength(html)}));
