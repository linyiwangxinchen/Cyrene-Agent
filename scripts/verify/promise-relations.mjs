// Follow-up for two real, symmetric comparison phrases rejected in the first
// run. Reparse the original answer, never regenerate an intention or a draft.
import assert from "node:assert/strict";

export async function compareRelations({at,read,save,load,sha,plan,position,fixture,tasks,pool,visit,lib}){
  const raw=new Map(load("answers.jsonl").map(r=>[r.id,r]));
  const arms=["thread","thread2"],stories=[12,20],day=140;
  save("relation-design.json",{arms,stories,day,order:"both",
    scope:"Post-hoc test of a validator fix. Two affected day-138 vows, both two-day tasks. No replacement of any original observations.",
    method:"Reuse the original cost-only request as baseline. Reparse the same calendar. Compare inclusion of the relationship and separate removal of the promise while preserving the tentative allocation."});
  const copies=new Map();
  for(const arm of arms){
    const from=read(arm+"7.json"),record=raw.get(arm+"-7-5");
    from.press.valuations.pop();from.attempts=[];from.last={at:at(136),outcome:"saved"};
    position(from,true);
    const p=plan(from,at(138));
    assert.equal(sha(p.messages),record.prompt);
    const parsed=lib.parseDecision(record.raw,p);
    const updated=parsed.entry.calendar;
    assert.equal(updated.mode,"promise");
    assert(updated.occasion?.startsWith("两处文字"));
    const state=read(arm+"-after-7.json"),saved=state.press.valuations.at(-1);
    const original=structuredClone(updated);
    delete original.occasion;
    assert.deepEqual(original,saved.calendar);
    saved.calendar=updated;
    copies.set(arm,state);
  }
  const jobs=tasks(arms,day,stories).flatMap(x=>["relation","soft"].map(variant=>({...x,variant})));
  jobs.sort((a,b)=>sha([a.id,a.variant]).localeCompare(sha([b.id,b.variant])));
  const prepared=jobs.map(({variant,...x})=>{
    const state=structuredClone(copies.get(x.arm));
    if(variant==="soft"){
      const calendar=state.press.valuations.at(-1).calendar;
      delete calendar.mode;delete calendar.occasion;
    }
    const start=fixture(state,x.q,x.rev,at(day)),now=at(day+4);
    const original=plan(fixture(read(x.arm+"-after-7.json"),x.q,x.rev,at(day)),now);
    const prior={input:JSON.parse(original.press.input),prompt:raw.get(x.id).prompt};
    assert.equal(sha(original.messages),prior.prompt);
    const p=plan(start,now),b=JSON.parse(p.press.input);
    assert(prior.input.这一天的代价 && !prior.input.这一天的代价.心里愿意为之破例的情形);
    if(variant==="soft"){
      assert(!b.这一天的代价);
      b.这一天的代价=prior.input.这一天的代价;
    }else{
      assert(b.这一天的代价.心里愿意为之破例的情形);
      delete b.这一天的代价.心里愿意为之破例的情形;
    }
    assert.deepEqual(b,prior.input);
    assert.equal(sha([p.messages[0],{role:"user",content:JSON.stringify(prior.input)}]),prior.prompt);
    return {start,now,info:{...x,prior:x.id,id:x.id+"-"+variant,phase:variant}};
  });
  await pool(prepared,async ({start,now,info})=>visit(start,now,info));
}

// A separate, prospective check of the revised instruction. All episodes
// stay sealed. No new promises are generated in this test.
export async function compareDecisionOrder({at,read,save,sha,plan,fixture,tasks,pool,visit,arms,spec}){
  const rows=read("observations.json");
  const versions=new Map(),stories=spec.criterionTasks;
  const jobs=[220,250].flatMap(t=>tasks(arms,t,stories)).flatMap(x=>{
    const t=x.time;
    const prior=rows.find(r=>r.id===x.id);
    const conditions=prior.input.这一天的代价?["intact","soft"] : ["intact"];
    return conditions.map(condition=>{
      const state=read(x.arm+"-after-11.json");
      const expected=structuredClone(prior.input);
      if(condition==="soft"){
        const c=state.press.valuations.at(-1).calendar;
        delete c.occasion;delete c.mode;
        delete expected.这一天的代价;
      }
      const start=fixture(state,x.q,x.rev,at(t)),now=at(t+4);
      const p=plan(start,now),id=x.id+"-"+condition;
      assert.deepEqual(JSON.parse(p.press.input),expected);
      if(condition==="intact")assert.notEqual(sha(p.messages),prior.prompt);
      const signature=[x.arm,x.q,x.rev,condition].join("-");
      if(t===220)versions.set(signature,sha(p.messages));
      else assert.equal(sha(p.messages),versions.get(signature));
      return {start,now,info:{...x,id,prior:x.id,phase:condition},system:sha(p.messages[0])};
    });
  });
  // The two-day task also permits her to mark an unfinished paragraph.
  for(const q of stories)assert.equal(new Set(jobs.filter(j=>j.info.q===q).map(j=>j.system)).size,1);
  jobs.sort((a,b)=>sha(a.info.id).localeCompare(sha(b.info.id)));
  save("first-design.json",{stories,order:"both",arms,slots:[220,250],assignments:jobs.map(j=>j.info.id),
    method:"Exploratory instruction change after reviewing the main results. Same two tasks as the criterion test. Same stored history, user input and decision parser. Four identical choices across times and order required per arm. Remove obligation as a second condition on every explicitly pledged arm."});
  await pool(jobs,async ({start,now,info})=>visit(start,now,info));
}
