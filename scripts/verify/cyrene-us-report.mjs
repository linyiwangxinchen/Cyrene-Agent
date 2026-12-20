// Offline reader. Only the sealed synthetic transcripts below may enter the page.
// Prompt bodies, explanations for model routing, partner notes and credentials stay out.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";

const here=path.dirname(fileURLToPath(import.meta.url));
const dir=path.resolve(here,"../../artifacts/cyrene-us-20261220");
const preview=process.argv.includes("--preview");
const model="gpt-6.1-sol",day=86400000;
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const raw={},files=[],proofs=new Map();
const locked={
  greetings:"9b210b63aa65e896d0c1572b251fc78ba11c90d6a1c426a5cba44cb50e5d8173",
  byDay:"60021e8f21b9d34c79b5ecf29b17000ab40cad0608971049addb03337941368d",
  revision:"1ebb1fbddfc3df8f4a523df66fa418ef5b07c120376f18289fe54dfc2f933eec",
  replayFinal:"079910d3fc6ab823e1ad50c9c73ed02a578f9445d73793e2da73466519b2988f",
  onwardG:"593c2611632ddcc1c404c0787ec64a9b6f87a0da7adfd43f7bf9c227300b51eb",
  onwardH:"a22dd829acad53775eb6ff6800e5c9ed2a0444eb76c67a1bb59c70bda731ce96",
  closing:"56a3cfe6364f5282d96a1c3e7482ce071cd18ba0483029983b7e07f9c72a82dc",
  followHfinal:"010e6183a948096235634318a8f0ece6797ea017d82978cd86b0f806b5b33cd2",
  followH:"f7fd473a191cdc84ceee2e6dc795e0d3fb74569d19a68f9f0c1d31f23538f350",
  followG:"c5c6c3e0d00357d5937d0ebb3c10775dcd3b64ba14a89377f1ee6b1a2d3be641",
  replayAll:"e8aca36d94428fd71994718a8b3ea263da6cba7a66e1f0e3af0079af9fc891e8",
  generation:"c79fb55317ae4c87760afd646e8893fc40926120ec5ac68ee0e07c37ba14cc26",
  replayLast:"1667a9f74fc27295f2d13907bf187bbdeedc98036e6c66db4246aa2d61275988",
  briefG:"f5efdbb8cbca5546f5b320837bfdf0d1c0809bfbcd3df2c19aa06fe8d1b5a4cc",
  briefH:"90f5071b0bc52c236a9c0a916642e2e1d00fe19bde7096b8e35c05ab3c190af1",
  audit:"d3b9a1d761d92d3cd2e0534bb0db2557dbb7b28e088c18af4a9b91bbcdd84e2f",
  readings:"839ddab3210dd65617ce2f4cc40426b47eb8b75d01837cf41cae460ae140dc02",
  readingsMore:"3d816e17cc3de29ad46ad4cee0ae415621b85e74cf1e368fea4cdd6cc1a669e5",
  replay:"29fee49d9850d2b98e7ea9ea6179c066c68d344f3ea3b37f3429c82413cc1d43",
  freeG:"49f54e4e7c2ab39683e41090cc0adbb70b426ab50ca93cafaedde47031e634a4",
  freeH:"67726398b88cbb33e2cde8f45d1860d600531b632644d59fee11d3db9181b31f",
  freeA:"ff6480fbbd8439281023a22a674af03f2a67cd7ce25a5e7bf6c91710f6fed4c3",
  freeB:"c938b5d7b10c67fddda1897dab21697384441bdd1a2f8f2b64f6ed2403a46cda",
  freeC:"1670222329aa21eb1c10f2d55e5108d71b0516bd561416afbf7e81b5c3bcbda8",
  freeD:"eb3dba54b87f93c67497b2244c9a2b3e6c8a775aa19213f7fed1718d3e6ffa80",
  freeEfinal:"41f9900162fb89e84d1d86fb9bda533ae22cb35aa5e02fd117dd05d7c4a8c8e7",
  freeF:"749accab87392e8bc0d72cfc17bf04bdd147cd3317d21b0586958f1b533adec5",
  afterF:"5c0d61313343220401d59c42073b7c4478dc3478208aa828b4a176488c90d2d3",
  contrast:"b3b7d37cbf717b72c5cda7674ba1f1355103801914f308b96d347ac5d1294c40",
  confirm:"00cf4d2aba076b5d47b4ad8c0df2c39e888ff3db9ddc533169cf63e78b0bebbf",
};
function read(name){
  const file=path.join(dir,name+".json");
  if(preview && !fs.existsSync(file))return;
  const buf=fs.readFileSync(file),hash=sha(buf),data=JSON.parse(buf.toString("utf8"));
  const prompts=name==="generation",partial=prompts || name==="followH";
  if(preview && data.status!=="complete" && !partial)return;
  assert.equal(hash,locked[name],name);
  assert.equal(data.status,partial?"interrupted":"complete",name);
  if(prompts)assert(!data.trials.length && data.calls.every(c=>c.key.startsWith("generate/")));
  assert.equal(data.sealed,sha(JSON.stringify({...data,sealed:undefined})),name+" seal");
  if(data.model)assert.equal(data.model,model);
  const calls=data.calls??[];
  assert(calls.every(c=>/^[a-f0-9]{64}$/u.test(c.hash) && (c.failure || c.text ||
    (data.results && c.input>0 && c.output>0))),name+" receipts");
  const good=calls.filter(c=>c.text);
  const byKey=new Map(good.map(c=>[c.key??c.profile,c]));
  assert.equal(byKey.size,good.length,name+" duplicate receipt");
  for(const reuse of data.reused??[]){
    const record=proofs.get(reuse.dataset??"confirm").get(reuse.origin);
    assert.equal(record.hash,reuse.hash);
    assert(!byKey.has(reuse.key));
    byKey.set(reuse.key,record);
  }
  proofs.set(name,byKey);
  files.push({name,hash,source:data.source,partial,carried:data.recovery?.calls??0,calls:calls.length-(data.recovery?.calls??0),errors:calls.filter(c=>c.failure).length,reused:data.reused?.length??0});
  raw[name]=data;
  return data;
}
const notes={
  A:["夜市和旧书","做互动设计，爱逛夜市、翻旧书。"],
  B:["一张奇怪的唱片","做软件测试，爱骑车，爱收集环境声。"],
  C:["一盏不肯熄的灯","新搬到一座城市，在社区剧场做道具。"],
  D:["零件的另一面","做后端开发，爱拼装、看展，偶尔做饭。"],
  E:["手帐上的方格","书店兼职，准备换专业，打羽毛球。"],
  F:["收藏盒里的住客","在博物馆做公众活动，喜欢折纸、桌游和小收藏。"],
  G:["校对的日子","给独立杂志做校对，骑车、拍街景、淘旧唱片。"],
  H:["面馆打烊以后","在家里的面馆帮忙，爱电影和听人讲小事。"],
};
const branches={},profiles={},totals={turns:0,visits:0,contacts:0,opportunities:0,maxDay:0};
const kind=cue=>cue?.match(/^【([^】]{1,24})】/u)?.[1]??"";
function compact(c){return {candidate:c.candidate,decision:c.decision,compose:c.compose,text:c.text};}
function conversation(key,name,part=0,branch=false){
  const data=read(name);
  if(!data)return;
  assert.equal(data.profile,key);
  if(data.recovery) {
    const previous=raw[data.recovery.file];
    assert.equal(data.recovery.sha,locked.followH);
    assert.equal(data.recovery.source,previous.source);
    assert.deepEqual(data.calls.slice(0,data.recovery.calls),previous.calls);
    assert.deepEqual(data.turns.slice(0,data.recovery.turns),previous.turns);
  }
  const store=branch?branches:profiles;
  const split=part===2?branches[key]:undefined;
  if(branch) {
    const original=profiles[key];
    if(split) {
      const prior=[...raw["free"+key].turns,...raw[split.name].turns];
      assert.equal(data.checks.length,prior.length);
      data.checks.forEach((c,i)=>{
        assert.equal(c.index,i);
        assert.equal(c.hash,prior[i].prompt);
        assert(c.equal);
      });
      store[key]={name:original.name,about:original.about,
        turns:[...original.turns.slice(0,split.from-1),...split.turns],
        visits:[...original.visits.filter(v=>v.n<split.from),...split.visits],
        sources:[original.sources[0],split.name]};
    }else store[key]={name:original.name,about:original.about,turns:original.turns.filter(t=>!t.part),
      visits:original.visits.filter(v=>v.day<=62),sources:original.sources.slice(0,1)};
  }
  const p=store[key]??={name:notes[key][0],about:notes[key][1],turns:[],visits:[],sources:[]};
  p.sources.push(name);
  const receipts=proofs.get(name);
  assert.equal(data.checkpoints.length,part===2?6:part?(key==="F"?14:8):16);
  assert.deepEqual([...new Set(data.turns.map(t=>t.day))],data.checkpoints);
  assert.equal(data.contacts.length,data.checkpoints.length-(part?0:1));
  let step;
  for(const t of data.turns){
    const prev=p.turns.at(-1);
    if(t.day!==prev?.day){
      step=0;
      assert(!prev||t.day>prev.day);
      const contact=data.contacts.find(c=>c.now===t.at-2*3600000);
      assert(!prev || typeof contact?.candidate==="boolean");
      p.visits.push({day:t.day,n:t.index+1,...(contact && {contact:compact(contact)})});
      if(!"AB".includes(key) && !(part && key!=="F"))assert(receipts.get(t.day+"/life")?.text);
    }
    const prefix=t.day+"/"+step++ + "/";
    assert.equal(receipts.get(prefix+"partner")?.text,t.user);
    assert.equal(receipts.get(prefix+"cyrene")?.text,t.assistant);
    assert.equal(t.index,p.turns.length);
    assert(!prev || prev.at<t.at);
    assert.equal(t.verified,p.turns.filter(e=>e.at+1000>=t.at-90*day && e.at+1000<=t.at && e.u.length<=500 && e.a.length<=500).slice(-500).length);
    assert(/^[0-9a-f]{64}$/u.test(t.prompt));
    const cue=t.cue??"";
    // Full string matches only. An included sentence is evidence that the
    // information was supplied, never evidence that it caused a reply.
    const links=p.turns.filter(e=>e.u.length<=500 && e.a.length<=500 && e.day<t.day && e.at+1000>=t.at-90*day &&
      [e.u,e.a].some(s=>s.length>=10 && cue.includes(s.trim().replace(/\s+/gu," ")))).map(e=>e.n);
    p.turns.push({n:t.index+1,at:t.at,day:t.day,u:t.user,a:t.assistant,
      available:t.verified,kind:kind(cue),links,part});
  }
  if(branch) {
    if(split) {
      assert.equal(p.visits.at(-1).day,120);
      store[key]={...split,more:name,verified:data.checks.length,
        turns:p.turns.slice(split.from-1),visits:p.visits.filter(v=>v.n>=split.from)};
      return;
    }
    const original=raw["brief"+key],prefix=(data.reused.length-1)/2;
    assert(Number.isInteger(prefix) && prefix>=0 && prefix<data.turns.length);
    assert.deepEqual(original.turns.slice(0,prefix),data.turns.slice(0,prefix));
    assert.equal(original.turns[prefix].user,data.turns[prefix].user);
    assert.notEqual(original.turns[prefix].prompt,data.turns[prefix].prompt);
    assert.equal(data.calls.filter(c=>c.key.endsWith("/cyrene") && c.text).length,data.turns.length-prefix);
    const from=data.turns[prefix].index+1;
    assert.equal(from,key==="G"?72:67);
    store[key]={turns:p.turns.slice(from-1),from,name,visits:p.visits.filter(v=>v.n>=from)};
    return;
  }
  totals.turns+=data.turns.length;
  totals.visits+=data.checkpoints.length;
  totals.contacts+=data.contacts.length;
  totals.opportunities+=data.contacts.filter(c=>c.candidate).length;
  totals.maxDay=Math.max(totals.maxDay,data.turns.at(-1).day);
}
for(const k of Object.keys(notes)) {
  conversation(k,k==="E"?"freeEfinal":"free"+k);
  if(k==="F")conversation(k,"afterF",1);
  if(k==="G" || k==="H") {
    conversation(k,"brief"+k,1);
    if(k==="H")read("followH");
    conversation(k,k==="H"?"followHfinal":"followG",1,true);
    if(branches[k])conversation(k,"onward"+k,2,true);
  }
}
if(!preview) {
  assert.equal(Object.keys(profiles).length,8);
  assert.equal(raw.freeG.source,raw.freeH.source);
  assert.equal(raw.briefG.source,raw.briefH.source);
  assert.equal(raw.followG.source,raw.followH.source);
  assert.equal(raw.onwardG.source,raw.onwardH.source);
  assert.equal(raw.followHfinal.recovery.turns,25);
  assert.equal(totals.turns,677);
  assert.equal(totals.visits,158);
  for(const k of ["G","H"])assert.equal(profiles[k].visits.at(-1).day,93);
  assert.equal(totals.contacts,150);
  assert.equal(profiles.F.turns.length,120);
}

read("generation");
const rounds={};
const dims=["overall","continuity","agency","natural","truth"];
const history=series=>series.map(h=>({d:h.day,u:h.user,a:h.assistant}));
for (const [name,size,count] of [["contrast",22,10],["confirm",27,12],["audit",45,12],["closing",65,12],["revision",73,8]]) {
  const d=read(name);
  if(!d)continue;
  assert.equal(d.trials.length,size);
  assert.equal(new Set(d.trials.map(t=>t.id)).size,size);
  assert.equal(d.trials.filter(t=>t.group==="new").length,count);
  assert.equal(d.contacts.length,4);
  assert.equal(d.matches.length,4);
  if(name!=="contrast")assert.equal(d.baseline,raw.contrast.baseline);
  const cache=[...proofs.get(name).values()].filter(c=>c.key.startsWith("reply/"));
  const hist=[],histIndex=new Map();
  const trials=d.trials.map(t=>{
    assert(t.history.every(h=>h.at<t.now));
    const id=sha(JSON.stringify(t.history));
    if(!histIndex.has(id)){histIndex.set(id,hist.length);hist.push(history(t.history));}
    const same=t.before.hash===t.after.hash;
    assert.equal(same,t.identical);
    assert.equal(t.votes.length,same?0:2);
    if(same)assert.equal(t.before.text,t.after.text);
    else assert.notEqual(t.votes[0].first,t.votes[1].first);
    for(const s of ["before","after"])assert(cache.some(r=>r.text===t[s].text),name+"/"+t.id);
    for(const v of t.votes)for(const dim of dims)assert(["before","after","tie"].includes(v[dim]));
    if(t.id.startsWith("short")){
      const k=t.id[5],n=Number(t.id.slice(6));
      assert.equal(t.group,"observed");
      assert.equal(t.history.length,n-1);
      assert.deepEqual(history(t.history),profiles[k].turns.slice(0,n-1).map(x=>({d:x.day,u:x.u,a:x.a})));
      assert.equal(t.text,profiles[k].turns[n-1].u);
      if(branches[k]?.from===n)assert.equal(t.after.hash,raw[branches[k].name].turns.find(x=>x.index===n-1).prompt);
    }
    if(/^(?:past|seen|tested)/u.test(t.id)){
      const prior=(t.id.startsWith("seen")?raw.confirm:t.id.startsWith("past")?raw.audit:raw.closing).trials.find(x=>x.id===t.id.replace(/^(?:past|seen|tested)/u,"new"));
      assert.equal(t.group,"observed");
      assert.deepEqual(prior.history,t.history);
      assert.equal(prior.text,t.text);
      assert.equal(prior.now,t.now);
    }
    return {id:t.id,label:t.label,group:t.group,h:histIndex.get(id),
      gap:t.history.length?Math.round((t.now-t.history.at(-1).at)/day):0,
      recent:t.recent??0,q:t.text,before:t.before.text,after:t.after.text,
      kind:[kind(t.before.cue),kind(t.after.cue)],identical:same,votes:t.votes,
      first:parseInt(sha(name+t.id).slice(-1),16)%2?"before":"after"};
  });
  rounds[name]={trials,hist,matches:d.matches,
    contacts:d.contacts.map(c=>({...compact(c),id:c.id,label:c.label,h:history(c.history)}))};
}
const readings={};
for(const name of ["readings","readingsMore"]){
  const d=read(name);
  if(!d)continue;
  assert.equal(d.results.length,name==="readings"?6:2);
  for(const r of d.results){
    const key=r.profile;
    assert(!readings[key]);
    assert.equal(r.source,files.find(f=>f.name===profiles[key].sources[0]).hash);
    assert(d.calls.some(c=>c.profile===key && c.hash===r.hash && !c.failure));
    for(const note of Object.values(r.reading))assert(note.turns.every(n=>n>=1 && n<=profiles[key].turns.length));
    readings[key]=r.reading;
  }
}
const priorReplay=read("replay");
const middle=read("replayLast");
const preRevision=read("replayAll");
const replay=read("replayFinal");
if(replay){
  assert.equal(priorReplay.rows.length,6);
  assert.equal(middle.rows.length,8);
  assert.equal(preRevision.rows.length,8);
  assert.equal(replay.rows.length,8);
  assert.deepEqual(replay.firstShort,{G:locked.briefG,H:locked.briefH});
  assert.equal(replay.tailHash,locked.afterF);
  for(const r of replay.rows){
    assert.equal(r.hash,locked[r.key]);
    const p=profiles[raw[r.key].profile];
    assert.equal(p.turns.length,r.turns);
    assert.equal(p.visits.length-1,r.contacts.length);
    const points=p.visits.filter(v=>v.n<=r.turns).slice(1);
    assert.deepEqual(points.map(v=>v.day),r.contacts.map(c=>c.day));
    for(const change of r.changes){
      const t=p.turns[change.index];
      assert(t && !t.replay);
      t.replay={kind:change.kind};
    }
    assert.equal(new Set(r.evenings.map(x=>x.day)).size,r.evenings.length);
    for(const site of r.evenings) {
      const n=points.find(x=>x.day===site.day).n;
      assert.equal((site.time+8*3600000)%day,18*3600000);
      assert(site.time>=p.turns[n-2].at+7201000 && site.time<p.turns[n-1].at);
    }
    const k=raw[r.key].profile;
    if(branches[k])assert.equal(r.changes[0].index+1,branches[k].from);
    p.checks={turns:r.turns,changes:r.changes.length,contacts:r.contacts.filter(c=>c.candidate).map(c=>c.day),
      windows:r.evenings.length,evenings:r.evenings.filter(c=>c.candidate).map(c=>c.day)};
  }
}
if(!preview){
  assert.equal(Object.keys(readings).length,8);
  assert.equal(Object.keys(rounds).length,5);
  assert(replay);
  assert(raw.audit.reused.length>0 && raw.closing.reused.length>0 && raw.revision.reused.length>0);
  for(const k of ["G","H"])assert.equal(branches[k].visits.at(-1).day,120);
  for(const old of raw.closing.trials){
    const current=raw.revision.trials.find(t=>t.id===old.id.replace(/^new/u,"tested"));
    assert.equal(current.text,old.text);
    assert.deepEqual(current.history,old.history);
    assert.equal(current.before.hash,old.before.hash);
    assert.equal(current.before.text,old.before.text);
  }
}
const byDay=read("byDay");
if(byDay){
  assert.equal(byDay.groups.length,10);
  const seen=new Set();
  for(const g of byDay.groups){
    const fork=g.first.startsWith("branch");
    const k=raw[g.inputs[0][0]].profile;
    assert(!seen.has(g.first));
    seen.add(g.first);
    const p=fork?branches[k]:profiles[k];
    assert.equal(g.first,fork?"branch"+k:p.sources[0]);
    assert.equal(g.from,fork?p.from:1);
    assert.deepEqual(g.inputs.map(([name])=>name),fork?["free"+k,p.name,p.more]:p.sources);
    const prior=g.inputs.flatMap(([name,hash])=>{
      assert.equal(hash,locked[name]);
      return raw[name].turns;
    });
    const changes=new Map(fork?[]:replay.rows.find(r=>r.key===g.first).changes.map(c=>[c.index,c.hash]));
    assert.equal(g.checks.length,p.turns.length);
    for(const [i,test] of g.checks.entries()){
      const t=p.turns[i],index=t.n-1;
      assert.equal(test.n,t.n);
      assert.equal(test.full,changes.get(index)??prior[index].prompt);
      assert(/^[a-f0-9]{64}$/u.test(test.today));
      if(!t.day)assert.equal(test.full,test.today);
      t.usesPast=test.full!==test.today;
    }
  }
  assert.equal(Object.values(branches).reduce((n,b)=>n+b.turns.length,0),100);
}
const greetings=read("greetings");
const openingChecks=[];
if(greetings){
  assert.equal(greetings.groups.length,8);
  assert.equal(new Set(greetings.lines).size,4);
  for(const row of greetings.groups){
    const k=raw[row.first].profile,p=profiles[k];
    assert.equal(row.first,p.sources[0]);
    assert.deepEqual(row.inputs.map(([n])=>n),p.sources);
    for(const [n,h] of row.inputs)assert.equal(h,locked[n]);
    assert.equal(row.firstLines.length,p.visits.length-1);
    row.firstLines.forEach((v,i)=>{
      assert.equal(v.day,p.visits[i+1].day);
      assert.equal(v.n,p.visits[i+1].n);
      assert(Number.isInteger(v.pursuits) && v.pursuits>=0);
      assert.equal(v.probes.length,greetings.lines.length);
      const changes=v.probes.map(candidate=>{
        assert([candidate.full,candidate.empty].every(x=>/^[0-9a-f]{64}$/u.test(x)));
        return candidate.full!==candidate.empty?(candidate.kind||"其他提示"):"";
      });
      openingChecks.push({k,n:v.n,day:v.day,ideas:v.pursuits,changes});
    });
  }
  assert.equal(new Set(openingChecks.map(v=>v.k+"/"+v.n)).size,totals.contacts);
}
const controls=raw.readingsMore?.controls;
if(!preview||controls){
  assert.equal(controls.length,6);
  assert.equal(controls[0].hash,raw.freeH.turns[50].prompt);
  for(const c of controls)for(const answer of c.answers){
    assert(raw.readingsMore.calls.some(x=>x.hash===c.hash && x.text===answer));
  }
}
const payload={model,profiles,branches,totals,rounds,readings,files,controls,preview,
  openings:openingChecks,openingLines:greetings?.lines};
const safe=JSON.stringify(payload).replace(/</gu,"\\u003c").replace(/>/gu,"\\u003e").replace(/&/gu,"\\u0026");
const template=fs.readFileSync(path.join(here,"cyrene-us-reader.html"),"utf8");
assert.equal(template.split("<!--RESULTS-->").length,2);
const html=template.replace("<!--RESULTS-->",()=>safe);
const output=path.join(dir,preview?"preview.html":"index.html");
fs.writeFileSync(output,html);
console.log(JSON.stringify({page:path.basename(output),bytes:Buffer.byteLength(html),files:files.length,...totals}));
