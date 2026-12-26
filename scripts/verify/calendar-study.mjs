// Live and offline use the same isolated host, accepted responses and SQLite
// snapshots. Interventions always get a clone. Only the life branch advances.
import assert from "node:assert/strict";
export async function runCalendar({arms,at,detail,fixture,histories,initial,log,menus,menu,
  openings,plan,pool,position,read,save,sha,snapshot,spec,tasks,times,visit,supplement}){
  save("seed.json",initial());
  const marks=[],controls=[];
  await pool(arms,async arm=>{
    let d=read(arm+"7.json");
    assert.equal(d.press.valuations.at(-1).at,at(138));
    assert.equal(d.press.issues.at(-1).review.at,at(132));
    assert.equal(d.last.at,at(138));
    d.press.valuations.pop();
    d.attempts=[];
    d.last={at:at(136),outcome:"saved"};
    position(d,true);
    const alt=structuredClone(d);
    let hidden=0;
    for(const i of alt.press.issues.slice(-5))for(const t of i.review.turns??[]){
      if(t.answer==="change"){t.answer="unsure";hidden++}
    }
    controls.push({d:alt,base:structuredClone(d),arm,hidden});
    if(supplement)return;
    for(let n=7;n<=11;n++){
      const q=menus[n-1],start=20*(n-1);
      if(n>7)d=n<=9?fixture(d,q,false,at(start)):menu(d,q);
      for(let j=n===7?5:n<=9?1:0;j<=5;j++){
        const now=at(start+[0,4,8,12,16,18][j]);
        position(d,j===5);
        const p=plan(d,now).press;
        if(j===3&&d.press.issues.at(-1).review)continue;
        if(j===4&&p?.kind!=="settle" || j===5&&!p?.weigh){
          assert(n!==7);continue;
        }
        assert.equal(p.kind,j<3?"write":j===3?"review":"settle");
        const id=[arm,n,j].join("-");
        if(!spec.promises&&n>=10&&j===1&&d.press.issues.at(-1).visits[0]?.jewel)
          marks.push({id,arm,n,now,d:structuredClone(d)});
        d=(await visit(d,now,{id,phase:"life",arm,n,j,q})).desk;
      }
      if(n%2===1){
        histories.set(arm+n,structuredClone(d));
        save(arm+"-after-"+n+".json",d);
        log({arm,n,first:d.press.valuations.at(-1)?.calendar?.first??null,
          ...(spec.promises?{pledged:d.press.valuations.at(-1)?.calendar?.mode==="promise"}:{})});
      }
    }
  });
  if(supplement){
    const prior=read("observations.json");
    assert(prior);
    const rounds=5,affected=controls.filter(x=>x.hidden);
    assert.equal(affected.length,2);
    save("regret-design.json",{rounds,arms:affected.map(c=>c.arm).sort(),time:138,
      type:"Exploratory follow-up chosen after reading the initial calendars; no feedback to any timeline.",
      test:"Replay both exact signed and unsure inputs five times on each line containing change. Keep all draws."});
    for(let round=1;round<=rounds;round++){
      const jobs=affected.flatMap(c=>[true,false].map(mask=>({...c,mask})));
      jobs.sort((a,b)=>sha([round,a.arm,a.mask]).localeCompare(sha([round,b.arm,b.mask])));
      await pool(jobs,async ({d,base,arm,hidden,mask})=>{
        const initial=prior.find(r=>r.id===arm+(mask?"-unsigned":"-7-5"));
        const state=structuredClone(mask?d:base);
        assert.equal(sha(plan(state,at(138)).messages),initial.prompt);
        await visit(state,at(138),{id:arm+"-repeat-"+round+"-"+Number(mask),
          phase:"repeat",arm,round,mask,hidden:mask?hidden:0,prior:initial.id});
      });
    }
    return;
  }
  const unsure=new Map();
  await pool(controls,async ({d,arm,hidden})=>{
    const orig=detail.find(v=>v.id===arm+"-7-5");
    assert.equal(sha(plan(d,at(138)).messages)===orig.prompt,hidden===0);
    const branch=await visit(d,at(138),{id:arm+"-unsigned",phase:"unsigned",arm,hidden});
    if(hidden)unsure.set(arm,branch.desk);
  });
  const cache=new Map();
  function prepare(x,remove=false,alternative){
    const {arm,time,q,rev}=x;
    const base=arm==="blank"?initial():structuredClone(alternative??snapshot(arm,Math.min(11,Math.floor(time/20))));
    if(remove && spec.promises){
      delete base.press.valuations.at(-1).calendar?.mode;
      delete base.press.valuations.at(-1).calendar?.occasion;
    }
    else if(remove)delete base.press.valuations.at(-1).calendar;
    const d=fixture(base,q,rev,at(time));
    const now=at(time+4*openings[q].length);
    const p=plan(d,now);
    const b=JSON.parse(p.press.input);
    assert.equal(b.本期还剩几次含今天,3-openings[q].length);
    assert.deepEqual(b.约稿.find(t=>t.已写部分).已写部分,openings[q]);
    assert(!b.原文里圈过的字);
    if(remove)assert(!b[spec.promises?"这一天的代价":"事先分好的空闲"]);
    const off=p.messages;
    const empty=plan(fixture(initial(),q,rev,at(time)),now);
    if(time>300)assert.deepEqual(off,empty.messages);
    for(const k of ["试翻成刊的预感","得失的预感","合上这期时盼着的样子","事先分好的空闲","这一天的代价","此刻对自己判断的信任"])delete b[k];
    assert.deepEqual([p.messages[0],{role:"user",content:JSON.stringify(b)}],empty.messages);
    const flipped=plan(fixture(initial(),q,!rev,at(time)),now).press;
    assert.deepEqual(p.press.offered,flipped.offered.slice().reverse());
    return {d,now,masked:sha(empty.messages),prompt:sha(off),input:JSON.parse(p.press.input)};
  }
  for(const x of tasks(arms,320))prepare(x);
  const jobs=times.flatMap(t=>tasks(t>=220?[...arms,"blank"]:arms,t));
  for(const x of jobs){
    const p=prepare(x);
    if(x.time===250)assert.equal(p.prompt,prepare({...x,time:220}).prompt);
    cache.set(x.id,p);
  }
  const paired=new Map();
  await pool(jobs,async x=>{
    const {d,now,masked}=cache.get(x.id);
    const res=await visit(d,now,{...x,phase:"probe",masked});
    paired.set(x.id,res);
  });
  log({probes:paired.size});
  const variants=tasks(arms,220).flatMap(x=>spec.promises&&spec.criterionTasks.includes(x.q)&&
    cache.get(x.id).input.这一天的代价?.心里愿意为之破例的情形?
    [{...x,strip:false},{...x,strip:true}]:[{...x,strip:true}]);
  await pool(variants,async ({strip,...x})=>{
    const orig=cache.get(x.id);
    if(!strip){
      const {d,now,masked}=prepare(x);
      await visit(d,now,{...x,id:x.id+"-criterion",phase:"no-criterion",masked,prior:x.id});
      return;
    }
    const {d,now,masked,input}=prepare(x,true);
    const copy=structuredClone(orig.input);
    delete copy[spec.promises?"这一天的代价":"事先分好的空闲"];
    assert.deepEqual(input,copy);
    await visit(d,now,{...x,id:x.id+"-free",phase:"free",masked,prior:x.id});
  });
  if(spec.promises)await pool(tasks([...unsure.keys()],140,spec.finish),async x=>{
    const {d,now,masked}=prepare(x,false,unsure.get(x.arm));
    await visit(d,now,{...x,id:x.id+"-transfer",phase:"transfer",masked,prior:x.id});
  });
  await pool(tasks(arms,220,spec.finish),async x=>{
    const d=structuredClone(paired.get(x.id).desk);
    position(d);
    const r=await visit(d,at(228),{...x,id:x.id+"-last",phase:"follow",prior:x.id});
    assert(r.row.edition);
  });
  await pool(marks.flatMap(m=>[[false,false],[true,true],[true,false]].map(([rev,keep])=>({...m,rev,keep}))),
    async ({arm,n,id,now,d:original,rev,keep})=>{
      const d=structuredClone(original),v=d.press.issues.at(-1).visits[0];
      const expected=structuredClone(detail.find(r=>r.id===id).input);
      assert.equal(v.jewel,expected.原文里圈过的字);
      if(!keep){delete v.jewel;delete expected.原文里圈过的字}
      if(rev){d.offset^=1;expected.约稿.reverse().forEach((o,j)=>{if("编号" in o)o.编号=j+1})}
      assert.deepEqual(JSON.parse(plan(d,now).press.input),expected);
      await visit(d,now,{arm,n,id:id+"-mark-"+Number(rev)+"-"+Number(keep),rev,keep,phase:"mark",prior:id});
    });
}
