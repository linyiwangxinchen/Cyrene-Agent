import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writtenScore, partFacts } from "../../../src/shared/life-score.ts";

const root=fileURLToPath(new URL("../../../",import.meta.url));
export const directory=path.join(root,"artifacts","cyrene-life-20261221");
export const hash=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const safe=s=>!/sk-[a-zA-Z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|bearer\s+[a-z0-9_.-]{16,}|[A-Za-z]:[\\/]+Users[\\/]+/iu.test(s);
export function check(value,code){if(!value)throw new Error(code);}
function read(name){
  check(/^[A-Za-z0-9_-]{1,48}$/.test(name),"unsafe label");
  const file=path.join(directory,name+".json");
  check(!fs.lstatSync(file).isSymbolicLink(),"unexpected link");
  const raw=fs.readFileSync(file,"utf8");
  check(safe(raw),"private text");
  return JSON.parse(raw);
}

function by(list,key){
  const groups=Object.create(null);
  for(const item of list){const k=key(item);groups[k]=(groups[k]??0)+1;}
  return groups;
}

// Separate from the model's judgement. Match only material available on the actual turn.
// Keep boundaries between fields and between messages. Do not match JSON keys or a later draft.
export function newWords(turns,index){
  const t=turns[index],entry=t.cue.split("\n").find(v=>v.startsWith("{"));
  check(entry && t.shadow,"paired input");
  const p=JSON.parse(entry);
  const clean=s=>s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu,"");
  const fields=v=>typeof v==="string"?[clean(v)]:v && typeof v==="object"?Object.values(v).flatMap(fields):[];
  const paper=fields([p.题名,p.我先前的取舍?.当时,p.我当时留的话,p.我的看法可能出错,p.当时的想法,
    p.留下的东西,p.以实物为准,p.独立核实以此为准]).join("|");
  const chat=turns.slice(0,index).flatMap(u=>[u.user,u.assistant]).concat(t.user).map(clean).join("|");
  function longest(text){
    const letters=[...clean(text)];
    let found="",length=3;
    for(let start=0;start+length<letters.length;start++){
      let candidate=letters.slice(start,start+length).join("");
      for(let end=start+length;end<letters.length;end++){
        candidate+=letters[end];
        if(!paper.includes(candidate))break;
        if(!chat.includes(candidate)){found=candidate;length=end-start+1;}
      }
    }
    return found;
  }
  return {actual:longest(t.assistant),control:longest(t.shadow)};
}
const total=(list,fn)=>list.reduce((sum,item)=>sum+(fn(item)||0),0);
const calls=(rows,model)=>{
  const ok=rows.filter(r=>!r.failure);
  check(ok.every(r=>r.status===200 && r.served===model && !!r.text && r.input>=0 && r.output>=0),"transport receipt");
  check(new Set(ok.map(r=>r.key)).size===ok.length,"duplicated success");
  return {requests:rows.length,completed:ok.length,errors:by(rows.filter(r=>r.failure),r=>r.failure),
    input:total(ok,r=>r.input),output:total(ok,r=>r.output),cached:total(ok,r=>r.cached),
    maxInput:Math.max(0,...ok.map(r=>r.input)),maxOutput:Math.max(0,...ok.map(r=>r.output)),
    start:Math.min(...rows.map(r=>r.at)),end:Math.max(...rows.map(r=>r.at+r.ms))};
};
export function source(label){
  const v=read(label);
  const meta=v.setup??v;
  check(v.status==="done" && meta.label===label && v.seal===hash({...v,seal:undefined}),label+" seal");
  check(v.setup?v.setup.live:v.model!=="mock" && Array.isArray(v.checks),label+" live");
  check(v.calls.length || v.checks.every(row=>row.skipped),label+" calls");
  const usage=v.calls.length?calls(v.calls,meta.model):null;
  return {v,label,meta,usage};
}

function projectDesk(label,v){
  const today=v.desk?.works??[];
  let archive=[];
  // Earlier frozen runs did not attach a receipt per version. Read saved synthetic checkpoints only.
  const file=path.join(directory,label+"-history.json");
  if(fs.existsSync(file)){
    const doc=read(label+"-history");
    check(doc.study===v.seal && doc.seal===hash({...doc,seal:undefined}),label+" checkpoint");
    archive=doc.works;
  }
  const index=new Map(),pages=new Map();
  const works=[];
  const events=v.events.map(e=>{
    const {day,at,outcome,choices}=e;
    const trace={day,at,outcome,choices};
    if(outcome==="look"){
      const key=pages.get(e.glance.edition);
      check(key && key.at<at,label+" look");
      return {...trace,work:key.w,version:key.n+1};
    }
    if(outcome!=="saved")return trace;
    const receipt=e.record;
    const item=receipt??[...today,...archive].find(w=>w.editions[e.version-1]?.at===at);
    const edition=receipt?.page??item?.editions[e.version-1];
    check(item && edition && edition.at===at && edition.kind===e.kind && edition.reach===e.reach &&
      edition.by==="her" && !pages.has(edition.id),label+" missing edition day "+day);
    let w=index.get(item.createdAt);
    if(w==null){
      w=works.length;
      index.set(item.createdAt,w);
      const current=today.find(m=>m.createdAt===item.createdAt);
      works.push({title:item.title,origin:e.origin,createdAt:item.createdAt,available:!!current,state:current?.state,
        rereading:item.rereading,responseTo:item.responseTo?pages.get(item.responseTo.editionId):undefined,editions:[]});
    }
    const source=works[w];
    check(source.editions.length+1===e.version && source.origin===e.origin,label+" history "+day);
    const address={w,n:source.editions.length,at:edition.at};
    pages.set(edition.id,address);
    const {kind,note,next,reach,creation,observation,method,trial,bodyPrivate,setAsideUntil}=edition;
    if(setAsideUntil)check(setAsideUntil>at && setAsideUntil<=at+30*86400000 && (setAsideUntil-at)%86400000===0,label+" pause length");
    const before=source.editions.at(-1);
    if(before?.setAsideUntil)check(before.setAsideUntil<=at,label+" premature return");
    source.editions.push({day,at,kind,note,next,reach,creation,observation,method,bodyPrivate,setAsideUntil,
      based:pages.get(edition.basedOn)?.n,checked:pages.get(edition.checkedEdition)?.n,
      trial:trial?{from:pages.get(trial.from),response:trial.response}:undefined});
    return {...trace,work:w,version:e.version};
  });
  for(const w of works){
    if(w.rereading){
      const m=w.rereading;
      w.rereading={title:m.title,perspective:m.perspective,page:m.page,lines:m.lines,links:m.editions.map(id=>pages.get(id))};
      check(w.rereading.links.every(p=>p && p.at<w.createdAt),label+" margin");
    }
  }
  for(const w of today) for(const e of w.editions){
    const address=pages.get(e.id);
    check(address && address.at===e.at && works[address.w].editions[address.n].note===e.note,label+" saved work");
  }
  const locate=t=>{
    if(t.page==null)return;
    const matches=[];
    for(const w of works) {
      const n=w.editions.findLastIndex(e=>e.at<=t.at);
      const e=w.editions[n];
      if(e && e.reach!=="private" && t.cue.includes(JSON.stringify(e.note)))matches.push({w:works.indexOf(w),n,at:e.at});
    }
    const point=t.pageId?pages.get(t.pageId):matches.sort((a,b)=>b.at-a.at)[0];
    check(point && point.at<t.at && matches.some(m=>m.w===point.w && m.n===point.n),label+" page at turn "+t.index);
    return point;
  };
  const unlisted=v.events.filter(e=>e.outcome==="saved" && e.reach==="private").length;
  return {events,works,locate,unlisted};
}

// "Different" here is deliberately modest. It only means different stored material
// within the same work. A new number or a one-word edit does not establish growth.
function returns(works,dialogue,calendar){
  const shown=new Set(dialogue.flatMap(t=>t.page?[t.page.w]:[]));
  const closed=calendar.filter(d=>d.closed).map(d=>d.day);
  const counts={independent:0,neverSelected:0,acrossBreak:0,revised:0,later:0,notShownLater:0};
  for(const [i,w] of works.entries()){
    if(w.origin!=="self")continue;
    counts.independent++;
    if(!shown.has(i))counts.neverSelected++;
    const first=w.editions[0].day,last=w.editions.at(-1).day;
    if(closed.some(day=>first<day && day<last))counts.acrossBreak++;
    const previous=new Set(),changes=[];
    for(const [n,p] of w.editions.entries()){
      if(!p.creation || !["write","draw","pattern","score","keep","sketch"].includes(p.kind))continue;
      const key=hash(p.creation);
      if(p.kind!=="keep" && previous.size && !previous.has(key))changes.push(n);
      previous.add(key);
    }
    if(changes.length)counts.revised++;
    // Link the figure to its actual edition, including qualifying works that were
    // no longer the latest item by the end. Keep zero-change examples in the index.
    const later=changes.filter(n=>w.editions[n].day-first>=14);
    w.progress={span:calendar.at(-1).day-first,shown:shown.has(i),updates:changes.length,
      first:later[0],last:later.at(-1)};
    if(later.length){
      counts.later++;
      if(!shown.has(i))counts.notShownLater++;
    }
  }
  return counts;
}

// Prefix requests are never included a second time in usage. Check the source once
// it has finished, including shared outcomes that were not successful model calls.
export function joinPrefix(v,from){
  const {branch:b,label}=v.setup;
  const cut=b.turn-1,shared=from.calls.slice(0,b.count);
  const stop=v.turns[cut],at=from.turns[cut];
  check(!from.setup.branch && b.source===from.setup.label && b.prefix===hash(shared) &&
    from.calls[b.count]?.key===b.key && v.calls[0]?.key===b.key && at?.day===b.day &&
    stop?.user===at.user && stop.day===at.day && stop.at===at.at &&
    v.turns.slice(0,cut).every((t,i)=>t.user===from.turns[i]?.user &&
      t.assistant===from.turns[i].assistant && t.prompt===from.turns[i].prompt &&
      t.at===from.turns[i].at && t.shadow===from.turns[i].shadow),label+" branch");
  const events=v.events.filter(e=>e.at<stop.at);
  const past=from.events.filter(e=>e.at<stop.at);
  check(past.length===events.length && events.every((e,i)=>e.at===past[i].at && e.outcome===past[i].outcome &&
    e.version===past[i].version && e.work===past[i].work && e.kind===past[i].kind &&
    hash(e.record?.page.creation??null)===hash(past[i].record?.page.creation??null) &&
    e.record?.page.note===past[i].record?.page.note),label+" branch history");
  return {...v,calls:[...shared,...v.calls]};
}

function study({v,label,meta,usage},opening){
  const {calendar,turns,probes,events:visits}=v;
  check(calendar.every((day,i)=>day.day===i+(meta.daylight?0:1)),label+" calendar");
  const active=new Set(calendar.filter(d=>!d.closed).map(d=>d.day));
  const expected=meta.arm==="off"?[]:calendar.filter(d=>d.desk && !d.closed);
  check(visits.length===expected.length && visits.every((e,i)=>e.day===expected[i].day &&
    (!i || e.at>visits[i-1].at) && active.has(e.day)),label+" dates");
  check(!visits.length || v.desk?.steps===visits.length,label+" attempts");
  const replies=new Map(v.calls.filter(c=>c.text).map(c=>[c.key,c.text]));
  const rounds={};
  const {works,events,locate,unlisted}=projectDesk(label,v);
  const dialogue=turns.map((t,i)=>{
    const {day,index,at,user,assistant,shadow,verified}=t;
    const key=day+"/"+(rounds[day]??0);
    rounds[day]=(rounds[day]??0)+1;
    const who=i===0 && opening?opening:replies.get(key+"/partner");
    check(i===index && (!i || at>turns[i-1].at) && active.has(day) && who===user &&
      replies.get(key+"/cyrene")===assistant && replies.get(key+"/shadow")===shadow,label+" turn "+i);
    const page=locate(t);
    check(!page || !!shadow,label+" control");
    return {day,index,at,user,assistant,verified,shadow,page,source:page?t.cue:undefined};
  });
  for(const day of calendar)check((rounds[day.day]??0)<=day.visit,label+" round limit");
  let choices;
  if(meta.optional){
    const offers=calendar.filter(d=>d.visit);
    const setDown=offers.filter(d=>d.putAway!=null);
    check(!opening && meta.arm!=="alone" && meta.arm!=="wall" && offers.every(d=>d.visit===10) &&
      turns.every(t=>!t.user.includes("〔停〕")) && setDown.every(d=>{
        const key=d.day+"/"+d.putAway+"/";
        return d.putAway===(rounds[d.day]??0) && d.putAway<d.visit && replies.get(key+"partner")?.includes("〔停〕") &&
          !v.calls.some(c=>c.key===key+"cyrene" || c.key===key+"shadow");
      }) && offers.every(d=>d.putAway!=null || rounds[d.day]>0),label+" optional turns");
    choices={offered:offers.length,silent:setDown.filter(d=>!d.putAway).length,stopped:setDown.filter(d=>d.putAway>0).length,
      capped:offers.filter(d=>rounds[d.day]===d.visit).length};
  }
  if(meta.arm==="alone")check(!turns.length,label+" alone");
  if(meta.arm==="off")check(!visits.length && !v.desk && !turns.some(t=>t.page!=null),label+" off");
  if(meta.arm==="self" || meta.arm==="alone" || meta.daylight)
    check(!works.some(w=>w.origin==="conversation"),label+" solo");
  if(meta.daylight){
    check(v.observations[0].gate==="quiet" && v.observations.at(-1).gate==="budget" && visits.length===3 &&
      !v.contacts.length && v.desk.attempts.length===3 && v.desk.attempts.every((e,i)=>new Date(e.at+8*3600000).getUTCHours()>=9 &&
        (!i || e.at-v.desk.attempts[i-1].at>=120*60000)),label+" real clock");
  }
  const records=works.flatMap(w=>w.editions);
  const empty=events.filter(e=>e.choices?.blank===true);
  const seeds=empty.filter(e=>e.outcome==="saved").map(e=>{
    const w=works[e.work];
    check(e.version===1 && w.origin==="self" && e.choices.pages===0 && !e.choices.object &&
      !e.choices.method && !e.choices.episodes && e.choices.books===0,label+" unsolicited start");
    return w;
  });
  const starts={
    observed:events.filter(e=>typeof e.choices?.blank==="boolean").length,
    bare:empty.filter(e=>e.choices.unprompted).length,
    offered:empty.length,saved:seeds.length,
    returned:seeds.filter(w=>w.editions.length>1).length,
    madeLater:seeds.filter(w=>w.editions.slice(1).some(p=>["score","draw","pattern","write","sketch"].includes(p.kind))).length,
    outcomes:by(empty,e=>e.outcome),
  };
  // Group independent starts by the actual first request, never by a resemblance in the answers.
  const first=visits[0];
  const emptyOpening=first?.day===1 && first.choices?.blank && first.choices.emptyInput && first.choices.unprompted &&
    v.calls[0]?.key==="1/desk" && /^[a-f0-9]{64}$/u.test(v.calls[0].hash)?v.calls[0].hash:undefined;
  const stats={label,person:meta.person,arm:meta.arm,days:meta.days,full:!!meta.full,daylight:!!meta.daylight,emptyOpening,friend:meta.friend,
    branch:meta.branch,
    closed:calendar.filter(d=>d.closed).length,visits:new Set(turns.map(t=>t.day)).size,free:turns.length,
    prompts:dialogue.filter(t=>t.page).length,attempts:events.length,outcomes:by(events,e=>e.outcome),
    kinds:by(records,e=>e.kind),reach:by(records,e=>e.reach),origins:by(works,w=>w.origin),
    works:works.length,retained:works.filter(w=>w.available).length,versions:records.length,unlisted,
    returned:works.filter(w=>new Set(w.editions.map(e=>e.day)).size>1).length,
    returns:meta.arm!=="wall" && meta.arm!=="off"?returns(works,dialogue,calendar):undefined,
    methods:records.filter(e=>e.method).length,trials:by(records.filter(p=>p.trial),p=>p.trial.response),
    starts,choices,offshoots:works.filter(w=>w.responseTo).length,pauses:records.filter(e=>e.setAsideUntil).length,
    afterPause:works.reduce((n,w)=>n+w.editions.slice(0,-1).filter(p=>p.setAsideUntil).length,0),
    probes:probes.length,restored:v.restarts.length,possibleContact:v.contacts.filter(s=>s.candidate).length,
    version:meta.version,opening:meta.opening,contactChecks:v.contacts.length,usage,seal:v.seal};
  return {stats,calendar,turns:dialogue,works,events,restarts:v.restarts,observations:v.observations,
    probes:probes.map(({at,text,answer,cue})=>({at,text,answer,source:cue.match(/(?:手边一页|我真的动过手的一件小事)/u)?cue:undefined}))};
}

function desktopStudy({label,v,usage},original){
  const {periods,width,turns,steps,restores}=v;
  check(v.live && turns.length===periods*width && steps.length===periods && restores.length>0,label+" desktop");
  if(v.replay)check(original?.kind==="desktop" && !original.replay && original.seal===v.replay.seal &&
    original.turns.length===turns.length && original.width===width,label+" replay");
  const received=new Map(v.calls.filter(c=>c.text).map(c=>[c.key,c]));
  for(const [index,t] of turns.entries()){
    const key=t.period+"/"+t.i;
    check(t.period===1+Math.floor(index/width) && t.i===index%width && t.counts===index+1 && !!t.assistant &&
      (v.replay?original.turns[index].user===t.user:received.get(key+"/partner")?.text===t.user) && !!received.get(key+"/cyrene")?.text &&
      (!t.link || t.opened && t.provided) && t.at>=steps[t.period-1].at,label+" desktop turn");
  }
  for(const [i,step] of steps.entries()){
    check(step.period===i+1 && !step.localTools,label+" desktop step");
    if(step.outcome==="saved")check(received.has(step.period+"/desk") &&
      v.works.some(w=>w.title===step.title && w.editions.some(p=>hash(p)===hash(step.edition))),label+" desktop edition");
  }
  const pages=v.works.flatMap(w=>w.editions);
  const stats={label,replay:v.replay?.label,free:v.replay?0:turns.length,matched:v.replay?turns.length:0,
    prompts:turns.filter(t=>t.provided).length,links:turns.filter(t=>t.link).length,
    attempts:steps.length,works:v.works.length,versions:pages.length,methods:pages.filter(e=>e.method).length,
    returned:v.works.filter(w=>w.editions.length>1).length,outcomes:by(steps,s=>s.outcome),restarts:restores.length,
    signature:v.signature,seal:v.seal,usage};
  return {stats,turns,steps,restores};
}

export function catalog(labels) {
  check(labels.length && new Set(labels).size===labels.length,"list distinct study labels");
  const reports=labels.map(source),byLabel=new Map(reports.map(r=>[r.label,r]));
  const studies=[],checks=[],desktops=[];
  const first=reports[0].meta;
  for(const r of reports) {
    const {v,label,meta,usage}=r;
    check(meta.model===first.model && meta.codex===first.codex,"incompatible profiles");
    if(v.kind==="desktop"){
      desktops.push(desktopStudy(r,v.replay && byLabel.get(v.replay.label)?.v));
    }else if(v.setup) {
      const from=meta.opening && (byLabel.get(meta.opening)??source(meta.opening)).v;
      if(from)check(from.setup.person===meta.person && !!from.setup.friend===!!meta.friend && from.turns[0].user===v.turns[0].user,label+" opening");
      if(meta.branch){
        const tail=byLabel.get(meta.branch.source)?.v;
        check(tail?.setup,label+" missing earlier study");
        studies.push(study({...r,v:joinPrefix(v,tail)}));
      }else studies.push(study(r,from?.turns[0].user));
    } else {
      for(const row of v.sources??[]){
        const src=byLabel.get(row.name)??source(row.name);
        check(src.v.seal===row.seal,label+" review source");
      }
      const items=v.checks.map(row=>{
        if(v.kind==="order" && !row.skipped){
          const works=byLabel.get(row.source)?.v?.desk.works;
          check(works && row.pair.length===2 && row.pair[0].start<row.pair[1].start && row.pair.every(m=>works.some(w=>
            w.createdAt===m.start && w.origin==="self" && !w.room && !w.sources.length && w.title===m.title &&
            w.editions.length===m.version && w.state==="open" && w.changedAt<row.at)),label+" order source");
          for(const method of ["near","full","even","ask"])for(const n of [0,1]){
            const r=row.results[method+n];
            const c=v.calls.find(x=>x.key===row.key+"/"+method+n+"/desk");
            check(c && (r.action==="failed"?c.failure:c.text && c.text===r.answer) &&
              [-1,0,1].includes(r.selected) && r.position===(r.selected<0?0:r.selected===n?1:2),label+" order receipt");
            if(r.position)check(JSON.parse(c.text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,"$1")).work===r.position,label+" order slot");
          }
        }
        if(v.kind==="openings" || v.kind==="reunions"){
          const src=byLabel.get(row.source)?.v?.turns,previous=src?.[row.index];
          if(row.skipped==="unchanged"){
            check(src?.length===row.scanned && !v.calls.some(c=>c.key.startsWith(row.key+"/")),label+" unchanged");
            return row;
          }
          const served=(side,answer)=>!!answer && v.calls.some(c=>c.key===row.key+"/"+side && c.text===answer);
          check(previous && previous.user===row.text && previous.assistant===row.original && row.scanned===src.length &&
            row.oldCue===previous.cue && (v.kind==="reunions"?row.offered===(previous.page!=null) &&
              row.control===previous.prompt && row.cue.split("\n").at(-1)?.startsWith("【隔了一阵再见】") &&
              row.cue.split("\n").slice(0,-1).join("\n")===previous.cue:row.offered===(previous.page==null)) &&
            row.offered===row.cue.includes("【手边一页】") && served("now",row.answer) &&
            (row.offered || v.kind==="reunions"?served("no",row.shadow):!row.shadow),label+" openings");
        }
        if(v.kind==="paper" || v.kind==="medium"){
          const src=byLabel.get(row.source)?.v?.desk?.works[2]?.editions[row.stop-1];
          const same=(suffix,r)=>v.calls.some(c=>c.key===row.key+"/"+suffix+"/desk" &&
            (r.outcome==="failed"?c.failure:c.text && c.text===r.answer));
          check(src && row.question===(src.next??src.note) && v.checks.length===16 &&
            !!row.invitation===(v.kind==="medium") && ["now","before"].every(k=>same(k,row[k]) &&
              (!row[k].follow || row[k].creation?.type==="sketch" && same(k+"/return",row[k].follow))),label+" paper");
        }
        if(v.kind==="layers"){
          const src=byLabel.get(row.source)?.v?.desk?.works[1]?.editions[11];
          const original=src?.creation?.text;
          const notation=writtenScore(row.text);
          check(src && original && row.question===src.next && v.calls.length===24 && v.checks.length===12 &&
            row.work===1 && row.index===11 && notation && hash(partFacts(notation))===hash(row.facts) &&
            row.text===(row.actual?original:original.replace("— — 3 —","— — 0 —")) &&
            ["now","before"].every(k=>{
              const r=row[k],played=r.creation?.type==="text" && writtenScore(r.creation.text);
              return (!played?!r.after:hash(partFacts(played))===hash(r.after)) &&
                v.calls.some(c=>c.key===row.key+"/"+k+"/desk" &&
                  (r.outcome==="failed"?!!c.failure:c.text && c.text===r.answer));
            }),label+" rows");
        }
        if(v.kind==="unposted"){
          const works=byLabel.get(row.source)?.v.desk?.works;
          const source=works?.[row.work]?.editions[row.index];
          const committed=works?.[row.reflection]?.editions;
          const at=row.key+"/contact/"+row.now;
          const issued=name=>v.calls.find(c=>c.key===at+"/"+name && c.text)?.text;
          const versions=row.trials.map(r=>r.v).sort((a,b)=>a-b);
          check(row.source==="yearA" && row.work===11 && row.index===6 && row.reflection===5 &&
            source?.reach==="offer" && source.at+7200000===row.now && committed?.[16]?.at<source.at &&
            v.checks.length===6 && v.checks[row.repeat]===row && row.plan.candidate && issued("plan") &&
            (row.plan.decision==="send")===!!issued("compose") && (row.plan.compose==="send")===!!row.plan.text &&
            (!row.plan.text || issued("compose").includes(row.plan.text)) &&
            (row.plan.text?versions.join(",")==="1,16,17":!versions.length) &&
            row.trials.every(r=>r.pinned.第几版===r.v && r.pinned.当时的想法===committed[r.v-1].note &&
              v.calls.some(c=>c.key===row.key+"/"+r.v+"/desk" &&
                (r.outcome==="failed"?!!c.failure:c.text && c.text===r.answer))),label+" unposted results");
        }
        if(v.kind==="offers"){
          const study=byLabel.get(row.source)?.v;
          const expected=study?.desk?.works.filter(w=>w.origin==="self" && !w.room && !w.withdrawn && !w.sources.length)
            .flatMap(w=>w.editions.filter(p=>p.by==="her" && p.reach==="offer"))??[];
          const rows=v.checks.filter(r=>r.source===row.source);
          if(row.skipped)check(rows.length===1 && !expected.length && row.skipped==="no-offer",label+" no offer");
          else {
            const p=study?.desk.works[row.work].editions[row.index];
            const match=(name,r)=>{
              const key=row.key+"/"+name+"/contact/"+row.now;
              const present=s=>v.calls.some(c=>c.key===key+"/"+s && c.text);
              return r.now===row.now && r.candidate && r.context.startsWith("【手边一页】") &&
                present("plan") && (r.decision==="send")===present("compose") && (r.compose==="send")===!!r.text;
            };
            check(expected.length===rows.length && expected.includes(p) && rows.filter(r=>r.key===row.key).length===1 &&
              row.key==="offers/"+row.source+"/"+row.work+"/"+row.index && p.at+7200000===row.now &&
              row.prior===study.turns.filter(t=>t.at<row.now).length && (!row.actual || match("past",row.actual)) &&
              [0,3].includes(row.attempts.length) && row.attempts.every((r,i)=>match("neutral"+i,r)) &&
              row.noRequest.join(",")==="space,off,talk",label+" offer");
          }
        }
        if(v.kind==="pigment"){
          const src=byLabel.get(row.source)?.v?.desk?.works[1]?.editions[row.stop-1];
          const stop=({before:2,end:3,unset:4,wish:4})[row.stage];
          const colors=stop===2?["原稿"]:["金","银","红"];
          check(v.calls.length===80 && v.checks.length===32 && stop===row.stop && src?.creation?.type==="text" &&
            row.order.length===colors.length && row.key==="pigment/"+row.stage+"/"+row.repeat &&
            row.repeat>=0 && row.repeat<8 && v.checks.filter(r=>r.key===row.key).length===1 &&
            colors.every(color=>{
              const r=row.results[color],c=v.calls.find(x=>x.key===row.key+"/"+color+"/desk");
              const replace=raw=>raw?.replaceAll("金",stop===2?"金":color);
              return row.order.includes(color) && r?.prior?.text===replace(src.creation.text) &&
                r.question===(row.stage==="unset"?undefined:replace(src.next)) &&
                c && (r.outcome==="failed"?c.failure:c.text && c.text===r.answer);
            }),label+" variation");
        }
        if(v.kind==="readings"){
          const src=byLabel.get(row.source)?.v?.desk?.works;
          check(v.calls.length===36 && v.checks.length===12 && src?.[5]?.editions[0]?.note===row.past &&
            hash(src[1].editions[6].creation)===hash(row.first) && row.last.type==="score" &&
            row.last.melody===(row.actual?src[1].editions[8].creation.melody:"5555623455556251") &&
            ["now","history","bare"].every(k=>v.calls.some(c=>c.key===row.key+"/"+k+"/desk" &&
              (row.results[k].action==="failed"?c.failure:c.text===row.results[k].answer))),label+" rereading");
        }
        if(v.kind==="switches"){
          check(byLabel.get(row.source)?.v?.probes[1] && v.checks.length===4*v.sources.length &&
            row.cues.autoPage.split("\n")[1]===row.cues.manualPage.split("\n")[1] &&
            ["autoPage","autoEmpty","manualPage","manualEmpty"].every(id=>
              row.cues[id].includes("【手边一页】")===id.endsWith("Page") &&
              row.cues[id].includes(id.startsWith("auto")?"自动独处已允许":"手动方式") &&
              v.calls.some(c=>c.key===row.key+"/"+id && !!c.text && c.text===row.replies[id])),label+" permission evidence");
        }
        if(v.kind==="absence"){
          const original=byLabel.get(row.source)?.v?.probes[1];
          const sides=row.variant==="past"?["current","blank","archived"]:row.variant==="away"?["current","blank"]:["current"];
          if(row.variant==="past"){
            const line=row.context.split("\n")[1],current=JSON.parse(line);
            if(current.以实物为准)delete current.以实物为准.本版实测非底色;
            const prior=JSON.parse(original.cue.split("\n")[1]);
            if(row.trimmed){
              check(prior.我先前的取舍 && !current.我先前的取舍,label+" disclosed gap");
              delete prior.我先前的取舍;
              if(!current.缘起)delete prior.缘起;
            }
            check(row.question===original.text && JSON.stringify(prior)===JSON.stringify(current) &&
              row.historic===(row.trimmed?original.cue:original.cue.replace(JSON.stringify(current),()=>line)),label+" checked evidence");
          }
          check(original && Object.keys(row.responses).length===sides.length &&
            !row.blank?.includes("【手边一页】") && row.context.includes("【手边一页】")===(row.variant!=="closed") &&
            sides.every(side=>v.calls.some(c=>c.key===row.key+"/"+side && !!c.text && c.text===row.responses[side])),label+" absence");
        }
        if(v.kind==="titles"){
          const w=byLabel.get(row.source)?.v?.desk?.works[0],page=w?.editions[15],g=row.grid;
          check(v.checks.length===12 && v.calls.length===48 && page?.next===row.question &&
            g.rule===row.rule && page.creation.seed===g.seed && hash(g.palette)===hash(page.creation.palette) &&
            (row.rule!==189 || hash(page.creation)===hash(g)) && g.rows.length===16 &&
            g.rows.every((r,i)=>r.replace(/0/g,"").length===row.counts[i]) &&
            ["title","summary","untitled","both"].every(side=>v.calls.some(c=>
              c.key===row.key+"/"+side+"/desk" && (row.results[side].action==="failed"?c.failure:c.text===row.results[side].answer))),
            label+" titles");
        }
        if(v.kind==="versions"){
          const src=byLabel.get(row.source)?.v?.desk?.works[3]?.editions;
          check(v.checks.length===16 && v.calls.length===32 && src?.[4]?.creation.melody===row.fifth &&
            (src[2].creation.melody===row.tested)===row.actual &&
            [...row.tested].flatMap((x,i)=>x!==row.fifth[i]?[i+1]:[]).join()===String(row.beat) &&
            src[row.stop-1].next===row.question && [["visible","with"],["hidden","without"]].every(([side,name])=>
              v.calls.some(c=>c.key===row.key+"/"+name+"/desk" &&
                (row[side].action==="failed"?c.failure:c.text===row[side].answer))),label+" requested versions");
        }
        if(v.kind==="state"){
          check(v.checks.length===24 && v.calls.length===96 && !!row.scene.此刻 && ["plain","sceneResult","specific","both"].every(k=>row[k]?.kind &&
            v.calls.some(c=>c.key===row.key+"/"+(k==="sceneResult"?"scene":k)+"/desk" && (row[k].kind==="failed"?c.failure:!!c.text))),label+" state");
        }
        if(v.kind==="empty"){
          check(v.checks.length===24 && v.calls.length===48 && row.bare?.kind && row.control?.kind &&
            ["bare","control"].every(side=>v.calls.some(c=>c.key===row.key+"/"+side+"/desk" &&
              (row[side].kind==="failed"?c.failure:!!c.text))),label+" priming");
        }
        if(v.kind==="pages"){
          const s=byLabel.get(row.source)?.v;
          const t=s?.turns[row.index];
          check(t?.page!=null && !!t.shadow,label+" reviewed page");
          return {...row,words:newWords(s.turns,row.index)};
        }
        if(v.kind==="transfer" && !row.skipped){
          const s=byLabel.get(row.source)?.v;
          check(s?.desk.works.some(w=>w.editions[row.version-1]?.method===row.note),label+" transfer");
        }
        if(v.kind==="forks"){
          const s=byLabel.get(row.source)?.v;
          const t=s?.turns[row.index];
          check(t?.page!=null && row.retracted && row.restored && row.steps.length===6 && row.probes.length===2 &&
            s.desk.works.some(w=>w.editions.some(p=>p.at<=t.at && p.creation?.text===row.prior.text)),label+" fork");
        }
        return row;
      });
      checks.push({label,kind:v.kind,items,usage,seal:v.seal,version:v.version});
    }
  }
  const cost=reports.map(r=>r.usage).filter(Boolean);
  const usage={};
  for(const key of ["requests","completed","input","output","cached"])usage[key]=total(cost,c=>c[key]);
  usage.maxInput=Math.max(...cost.map(c=>c.maxInput));
  const totals={};
  const originals=studies.filter(s=>!s.stats.branch);
  const visits=[...originals,...desktops];
  const branches=studies.filter(s=>s.stats.branch);
  if(branches.length)totals.branches=branches.map(s=>{
    const {turn}=s.stats.branch;
    const start=s.turns[turn-1].at;
    return {label:s.stats.label,replies:s.turns.length-turn+1,attempts:s.events.filter(e=>e.at>start).length,
      prompts:s.turns.slice(turn-1).filter(t=>t.page).length};
  });
  for(const key of ["free","matched","prompts","attempts","works","versions","probes","methods","returned"])totals[key]=total(visits,d=>d.stats[key]);
  totals.tests=total(checks,c=>c.items.length);
  totals.starts={};
  for(const key of ["observed","offered","saved","returned","madeLater","bare"])
    totals.starts[key]=total(originals,s=>s.stats.starts[key]);
  totals.outcomes=by(visits.flatMap(d=>d.events??d.steps),e=>e.outcome);
  totals.grades=by(checks.filter(c=>c.kind==="pages").flatMap(c=>c.items),e=>e.valid?e.actual.detail:"invalid");
  totals.controls=by(checks.filter(c=>c.kind==="pages").flatMap(c=>c.items),e=>e.valid?e.control.detail:"invalid");
  const pairs=checks.filter(c=>c.kind==="pages").flatMap(c=>c.items);
  totals.phrases=[4,6,8].map(length=>({length,pairs:pairs.length,
    actual:pairs.filter(r=>[...r.words.actual].length>=length).length,
    control:pairs.filter(r=>[...r.words.control].length>=length).length}));
  totals.transfer=by(checks.filter(c=>c.kind==="transfer").flatMap(c=>c.items),e=>e.verdict??e.skipped);
  return {model:first.model,codex:first.codex,context:first.context,usage,totals,studies,checks,desktops};
}
