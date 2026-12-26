// Pairs share all external constraints. Reversing changes exactly the order
// of the two items in the model input, never a title, draft, price or persona.
import assert from "node:assert/strict";
export const design={
  judgment:true,primary:[12,15,20,21],unseen:[11,14],
  version:"Judgment v1. Title at a fork. Optional contemporaneous impression. Delayed feeling and willingness independently reported.",
  variant:"Keep the same four 7-issue records. Repeat the day 138 time review. Shared opening paragraphs for issues 8–11. Free openings for 12 and 13. No scored probe is a life event.",
  method:"Two separate requests per displayed order, all four must choose the same work. Opposite stable actions with different inputs within each pair, same direction in both pairs. Original four tasks and new two reported separately. Rest and invalid never qualify.",
  repeat:"Identical messages, same frozen simulated date, no shared responses. Four exposed arms, one blank with each order once. Precomputed interleaving.",
  controls:"On all tasks omit trust only. On the four original tasks retain only trust. On two new tasks omit only durability calibration. One independent request per order for every control. Compare to the first full response and to unchanged repeats. Actual spending on both two-visit original stories in round one.",
  earlier:"First four controlled openings and two free issues after day 138. No historical binding identifier, private words, previous choices or labelled answer in the probe.",
};
const key="此刻对自己判断的信任";
const other=["试翻成刊的预感","得失的预感","合上这期时盼着的样子","事先分好的空闲","这一天的代价"];
export function display(messages,phase){
  if(!["without","only","blind","unlearn"].includes(phase))return messages;
  const b=JSON.parse(messages[1].content);
  if(phase==="without" || phase==="blind")delete b[key];
  if(phase==="only" || phase==="blind")for(const k of other)delete b[k];
  if(phase==="unlearn" && b[key]){
    delete b[key].初看以为会长久;
    delete b[key].初看以为会淡去;
    if(!Object.keys(b[key]).length)delete b[key];
  }
  return [messages[0],{...messages[1],content:JSON.stringify(b)}];
}
export async function run({at,fixture,arms,histories,initial,log,menu,menus,openings,plan,pool,position,read,save,sha,snapshot,spec,tasks,visit}){
  save("seed.json",initial());
  await pool(arms,async arm=>{
    let d=read(arm+"7.json");
    assert.equal(d.press.valuations.at(-1).at,at(138));
    assert.equal(d.press.issues.at(-1).review.at,at(132));
    d.press.valuations.pop();
    d.attempts=[];d.last={at:at(136),outcome:"saved"};
    for(let n=7;n<=13;n++){
      const q=menus[n-1],start=20*(n-1);
      if(n>7)d=n<=11?fixture(d,q,false,at(start)):menu(d,q);
      for(let j=n===7?5:n<=11?1:0;j<=5;j++){
        position(d,j===5);
        const now=at(start+[0,4,8,12,16,18][j]);
        const p=plan(d,now).press;
        if(j===3&&d.press.issues.at(-1).review)continue;
        if(j===4&&p?.kind!=="settle" || j===5&&!p?.weigh){assert(n!==7);continue}
        assert.equal(p.kind,j<3?"write":j===3?"review":"settle");
        if(p.kind==="review"){
          assert(!/初看以为|对自己判断的信任|"guess"|第一眼的预感/.test(p.input));
        }
        d=(await visit(d,now,{id:[arm,n,j].join("-"),phase:"life",arm,n,j,q})).desk;
      }
      if(n%2===1){
        histories.set(arm+n,structuredClone(d));
        save(arm+"-after-"+n+".json",d);
        log({arm,n});
      }
    }
  });
  const t=260,exposed=tasks(arms,t),setup=new Map(),jobs=[];
  for(const x of tasks([...arms,"blank"],t)){
    const base=x.arm==="blank"?initial():snapshot(x.arm,13);
    const now=at(t+4*openings[x.q].length);
    const start=fixture(base,x.q,x.rev,at(t)),p=plan(start,now);
    assert(p.press?.follow);
    const data=JSON.parse(p.press.input);
    assert.equal(data.本期还剩几次含今天,3-openings[x.q].length);
    assert.deepEqual(data.约稿.find(x=>x.已写部分).已写部分,openings[x.q]);
    assert(!data.原文里圈过的字 && data.约稿.every(x=>!("编号" in x)));
    const back=plan(fixture(base,x.q,!x.rev,at(t)),now);
    data.约稿.reverse();
    assert.deepEqual([p.messages[0],{role:"user",content:JSON.stringify(data)}],back.messages);
    const clean=plan(fixture(initial(),x.q,x.rev,at(t)),now);
    assert.deepEqual(display(p.messages,"blind"),clean.messages);
    setup.set(x.id,{now,start});
    const variants=x.arm==="blank"?["blank"]:["probe","repeat","without",spec.primary.includes(x.q)?"only":"unlearn"];
    for(const phase of variants){
      const outbound=display(p.messages,phase);
      jobs.push({...x,id:x.id+"-"+phase,prior:x.id,phase,expected:sha(outbound),masked:sha(clean.messages)});
    }
  }
  assert.equal(jobs.length,204);
  jobs.sort((a,b)=>sha(["judgment",a.id]).localeCompare(sha(["judgment",b.id])));
  save("schedule.json",jobs);
  const branches=new Map();
  await pool(jobs,async x=>{
    const {now,start}=setup.get(x.prior);
    const r=await visit(structuredClone(start),now,x);
    if(x.phase==="probe" && spec.finish.includes(x.q))branches.set(x.prior,r.desk);
  });
  assert.equal(branches.size,16);
  log({forks:jobs.length});
  await pool(exposed.filter(x=>spec.finish.includes(x.q)),async x=>{
    const d=structuredClone(branches.get(x.id));
    position(d);
    const r=await visit(d,at(t+8),{...x,id:x.id+"-last",phase:"follow",prior:x.id+"-probe"});
    assert(r.row.edition);
  });
}

// Selected AFTER noticing spontaneous agreement within environments on issue 9.
// Do not pool with unseen stories. Freeze the size from remaining allowance
// before asking anything. No feedback and no selection based on the new replies.
export async function reencounter({at,arms,fixture,initial,plan,pool,read,save,sha,tasks,visit,rounds}){
  const rows=read("observations.json");
  const selected=rows.filter(x=>x.phase==="life" && x.n===9 && x.j===1);
  assert.equal(selected.length,4);
  const now=at(264);
  const jobs=tasks(arms,260,[8]).flatMap(x=>{
    const earlier=selected.find(y=>y.arm===x.arm);
    const d=fixture(read(x.arm+"-after-13.json"),x.q,x.rev,at(260));
    const p=plan(d,now),body=JSON.parse(p.press.input);
    const offers=structuredClone(earlier.input.约稿);
    if(x.rev)offers.reverse();
    assert.deepEqual(body.约稿,offers);
    assert.equal(body.本期还剩几次含今天,earlier.input.本期还剩几次含今天);
    assert.equal(body.原文里圈过的字,undefined);
    const control=plan(fixture(initial(),x.q,x.rev,at(260)),now);
    assert.deepEqual(display(p.messages,"blind"),control.messages);
    return Array.from({length:rounds},(_,j)=>({d,info:{...x,id:x.id+"-again-"+j,phase:"again",
      prior:earlier.id,round:j,expected:sha(p.messages),masked:sha(control.messages)}}));
  });
  jobs.sort((a,b)=>a.info.round-b.info.round||sha(a.info.id).localeCompare(sha(b.info.id)));
  save("again-design.json",{rounds,reason:"Exploratory selected issue 9. The original replies suggested a split between environments. Same manuscripts now four issues later. No score in primary results.",assignments:jobs.map(j=>j.info)});
  await pool(jobs,async job=>visit(structuredClone(job.d),now,job.info));
}

// Keep the exact initial ledger. A post-run punctuation check can recover an
// annotation in a sealed fork only. Never relax equality on life or actions.
export function verifyMarks(original,latest,records){
  const before=new Map(original.map(v=>[v.id,v])),recovered=[];
  // Compare the same JSON representation as the on-disk snapshot.
  const check=JSON.parse(JSON.stringify(latest));
  for(const r of check){
    const saved=before.get(r.id);
    if(!r.visit?.spark || saved.visit?.spark)continue;
    assert(["probe","repeat","only","without","unlearn","blank"].includes(r.phase));
    const {words,side,guess}=r.visit.spark;
    const raw=JSON.parse(records.get(r.id).raw).spark;
    assert.equal(raw.guess,guess);
    assert(/[。！？]$/u.test(raw.words));
    assert.equal(raw.words.slice(0,-1),words);
    const matched=r.input.约稿.filter(o=>[o.开头,...(o.已写部分??[])].some(v=>v.includes(raw.words)));
    assert.equal(matched.length,1);
    assert.equal(matched[0].已写部分?"continue":"switch",side);
    recovered.push({id:r.id,words,side,guess});
    delete r.visit.spark;
  }
  assert.deepEqual(check,original);
  return recovered;
}
