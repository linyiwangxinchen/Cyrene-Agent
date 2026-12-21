import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { catalog, check, directory, newWords } from "./life-reader/catalog.mjs";

// Do not turn boilerplate, a past quote, two adjacent fields or half a surrogate pair into evidence.
const measured=newWords([{user:"把门掩上",assistant:"你看几点了"},{
  user:"玻璃上的痕迹",assistant:"把门掩上，玻璃上的痕迹；又是𠮷，３２１。你看几点了",
  shadow:"长夜微光。写了一段小故事。",cue:"【手边一页】\n"+JSON.stringify({
    当时:"写了一段小故事",题名:"长夜",当时的想法:"微光",
    以实物为准:{我写的原文:"玻璃上的痕迹。今天又是𠮷321。明天把门掩上。你看几点了。"},
  }),
}],1);
check(measured.actual==="又是𠮷321" && measured.control==="","quotation bounds");

// Exercise the exact offline file the reader opens, including folded and mobile views.
const file=path.join(directory,"index.html"),url=pathToFileURL(file).href;
const index=JSON.parse(fs.readFileSync(path.join(directory,"summary.json"),"utf8"));
const data=catalog([...index.studies,...index.desktops,...index.checks].map(s=>s.label));
check(JSON.stringify(data.totals)===JSON.stringify(index.totals),"totals");
const browser=await chromium.launch({headless:true,...(process.env.CYRENE_READER_BROWSER?
  {executablePath:process.env.CYRENE_READER_BROWSER}:process.platform==="win32"?{channel:"chrome"}:{})});
try {
  for(const width of [1136,390,320]){
    const view=await browser.newPage({viewport:{width,height:830},serviceWorkers:"block"});
    const issues=[];
    view.on("pageerror",e=>issues.push("page error "+e.name+" "+e.message.slice(0,90)));
    view.on("console",msg=>{if(msg.type()==="error")issues.push("console error");});
    view.on("request",r=>{if(r.url().split("#")[0]!==url)issues.push("external dependency");});
    await view.route(/^https?:/,r=>r.abort());
    await view.goto(url);
    const routes=["home","facts","starts","later/unseen","later/alone","later/mentioned","later/all"];
    for(const s of data.studies){
      const prefix=s.stats.label+"/";
      routes.push("day/"+prefix+s.calendar[0].day,"day/"+prefix+s.calendar.at(-1).day);
      if(s.works.length)routes.push("work/"+prefix+"1/1");
      for(const [i,w] of s.works.entries()){
        for(const [n,page] of w.editions.entries())if(page.creation?.type==="sketch")
          routes.push("work/"+prefix+(i+1)+"/"+(n+1));
      }
      if(s.turns.length)routes.push("turn/"+prefix+s.turns.length);
      const declined=s.calendar.find(t=>t.putAway===0);
      if(declined)routes.push("day/"+prefix+declined.day);
      if(s.stats.days===365)routes.push("timeline/"+s.stats.label);
      if(s.stats.returns?.independent)routes.push("later/all/"+s.stats.label);
      if(s.stats.label==="soloA" && s.works[4]?.editions[5]?.creation?.type==="sketch")routes.push("compare/soloA/5/6");
      if(s.stats.label==="wanderB" && s.works[1]?.editions[11]?.day===87)routes.push("work/wanderB/2/12");
    }
    for(const s of data.studies.filter(s=>s.stats.branch)){
      for(const d of s.calendar)if(d.day>=s.stats.branch.day && (d.visit || d.desk && !d.closed) &&
        (width===390 || d.visit))routes.push("split/"+s.stats.label+"/"+d.day);
    }
    for(const s of data.desktops)routes.push("desktop/"+s.stats.label+"/1");
    for(const c of data.checks)for(const [i,t] of c.items.entries()){
      if(width===390 || !i || i===c.items.length-1 || t.now?.follow)routes.push("review/"+c.label+"/"+(i+1));
    }
    // Dispatch the same hashchange event as a link, one screen at a time. Using replaceState
    // avoids piling up hundreds of pending history events while checking the complete archive.
    for(let offset=0;offset<routes.length;offset+=24){
      const broken=await view.evaluate(list=>{
        for(const hash of list){
          history.replaceState(null,"","#"+hash);
          window.dispatchEvent(new HashChangeEvent("hashchange"));
          const book=document.getElementById("book");
          if(!book?.querySelector("h1") || /\[object (?:HTML\w+Element|Object)\]/u.test(book.textContent))
            return [hash,"unrendered"];
          if(book.querySelector("a:not([href^='#'])"))return [hash,"nonlocal link"];
          if(hash.startsWith("split/") && book.querySelectorAll(".lane").length!==2)return [hash,"branch missing"];
          if(hash==="work/wanderB/2/12" && (book.querySelectorAll("article.page .parts button").length!==3 ||
            !book.querySelector("article.page .parts").textContent.includes("16、24 拍")))return [hash,"written parts"];
          if(hash.startsWith("later/") && /undefined|NaN/u.test(book.querySelector(".box")?.innerText??""))
            return [hash,"bad count"];
          if(hash==="compare/soloA/5/6" && !book.querySelector('details[open] svg[aria-label="2 格颜色不同的位置"] path[fill="#B52050"]'))
            return [hash,"missing changed cells"];
          if(hash.startsWith("compare/") && book.querySelector("#paired-work").getBoundingClientRect().top+1<
            document.querySelector("header").getBoundingClientRect().bottom)return [hash,"comparison below header"];
          if(hash.startsWith("review/") && book.innerText.includes("把两件东西对调") &&
            book.querySelectorAll(".columns .box").length!==8)return [hash,"missing comparisons"];
          for(const el of book.querySelectorAll("details"))el.open=true;
          if(document.documentElement.scrollWidth>document.documentElement.clientWidth+1)return [hash,"overflow"];
        }
      },routes.slice(offset,offset+24));
      check(!broken && !issues.length,JSON.stringify({width,broken,issues:issues.slice(0,3)}));
    }
    await view.close();
    console.log("PASS",width,routes.length,"offline views");
  }
}finally{await browser.close();}
