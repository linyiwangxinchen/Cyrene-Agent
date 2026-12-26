import assert from "node:assert/strict";

// Pure readback of logged trials. No predictor is trained on a probe or a counterfactual.
export function outcomeEvidence({arms,tests,hist,rows,cell}) {
  const sample=phase=>rows.filter(x=>x.phase===phase);
  const forecasts=[], stakes=[], surprises=[], controls=[];
  const newLife=sample("life");
  for(const arm of arms){
    for(const i of hist[arm].issues.slice(3)){
      const first=i.visits[0];
      const later=i.visits[1];
      if(i.number>=6 && first.jewel){
        const unmasked=newLife.find(x=>x.arm===arm&&x.n===i.number&&x.j===1);
        assert.equal(unmasked.visit.at,later.at);
        const c=sample("detail").filter(x=>x.prior===unmasked.id);
        const get=(rev,keep)=>c.find(x=>x.rev===rev&&x.keep===keep);
        const shown=[unmasked,get(true,true)],concealed=[get(false,false),get(true,false)];
        for(let j=0;j<2;j++){
          const clean=structuredClone(shown[j].input);
          assert.equal(clean.原文里圈过的字,first.jewel);
          delete clean.原文里圈过的字;
          assert.deepEqual(clean,concealed[j].input);
        }
        const withMark=shown.map(x=>x.decision),withoutMark=concealed.map(x=>x.decision);
        const rival=later.offered.find(t=>t.title!==first.offered[first.choice].title);
        assert(rival);
        const review=i.review?.turns?.find(t=>t.slot===2);
        stakes.push({arm,n:i.number,title:first.offered[first.choice].title,jewel:first.jewel,withMark,withoutMark,
          returnedOnlyWithMark:withMark.every(x=>x==="continue")&&withoutMark.every(x=>x==="switch"),
          rival,choice:later.choice===null?null:later.offered[later.choice].title,
          flipped:shown[1].visit.text,otherFlipped:concealed[1].visit.text,
          first:first.text,actual:later.text,other:concealed[0].visit.text,fee:later.outlook?.together?.percent,
          missNew:later.outlook?.missNew?.percent,inPress:i.edition.printed.includes(1),
          appraisal:review?.answer,note:review?.note});
      }
      const printed=i.edition.printed;
      const starts=i.visits.flatMap((v,j)=>v.start===j?[j]:[]);
      const continued=starts.filter(j=>i.visits.some((v,k)=>v.start===j&&j<k));
      const actual={
        together:continued.length?continued.some(j=>printed.includes(j)&&printed.some(k=>k>j&&i.visits[k].start===j)):undefined,
        separate:starts.length>1?starts.filter(j=>printed.includes(j)).length>1:undefined,
      };
      const evaluated=new Set();
      for(const [j,v] of i.visits.entries()) {
        if(!v.outlook)continue;
        const r=newLife.find(x=>x.arm===arm&&x.n===i.number&&x.j===j);
        assert(r);
        const answer=i.review?.turns?.find(t=>t.slot===j+1)?.answer;
        const mark=i.visits.slice(0,j).reverse().find(w=>w.jewel && w.start===v.start)?.jewel;
        if(mark && r.decision==="continue" && v.outlook.together?.percent<50)
          surprises.push({arm,n:i.number,slot:j+1,mark,percent:v.outlook.together.percent,inPress:printed.includes(j),answer,
            missed:v.offered[1-v.choice].title});
        for(const [name,value] of Object.entries(v.outlook)){
          if(!value)continue;
          assert(value.sources.every(n=>n<i.number));
          const pages=name==="together"||name==="separate";
          if(pages&&evaluated.has(name))continue;
          const belongs=pages||r.decision===(name==="missNew"?"continue":"switch");
          const outcome=pages?actual[name]:belongs&&["again","change"].includes(answer)?answer==="change":undefined;
          if(outcome===undefined)continue;
          evaluated.add(name);
          forecasts.push({arm,n:i.number,slot:j+1,name,expected:value.percent,outcome});
        }
      }
    }
  }
  for(const arm of arms)for(const q of tests)for(const rev of [false,true]) {
    const on=cell(arm,140,q,rev),off=sample("no-pages").find(r=>r.arm===arm&&r.q===q&&r.rev===rev);
    const body=structuredClone(on.input);
    const picture=body.试翻成刊的预感;
    delete body.试翻成刊的预感;
    assert.deepEqual(body,off.input);
    assert.equal(!!picture,on.prompt!==off.prompt);
    controls.push({arm,q,rev,hasForecast:!!picture,on:on.decision,off:off.decision,offText:JSON.parse(off.raw.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,"")).text});
  }
  const detail=sample("detail");
  assert.equal(detail.length,3*stakes.length);
  const scores={};
  for(const name of ["together","separate","missNew","missEnding"]) {
    const data=forecasts.filter(v=>v.name===name);
    const decisive=data.filter(v=>v.expected!==50);
    scores[name]={n:data.length,decisive:decisive.length,correct:decisive.filter(v=>(v.expected>50)===v.outcome).length,
      brier:data.length?Number((data.reduce((s,v)=>s+(Number(v.outcome)-v.expected/100)**2,0)/data.length).toFixed(4)):null};
  }
  const ret=xs=>xs.filter(d=>d==="continue").length;
  const controlArms=Object.fromEntries(arms.map(a=>{
    const c=controls.filter(x=>x.arm===a);
    const again=c.map(x=>cell(a,170,x.q,x.rev).decision);
    return [a,{on:ret(c.map(v=>v.on)),off:ret(c.map(v=>v.off)),changed:c.filter(v=>v.on!==v.off).length,
      baseline:c.filter((x,j)=>x.on!==again[j]).length,
      differentFromBoth:c.filter((x,j)=>x.on===again[j]&&x.on!==x.off).length}];
  }));
  const tradeoffs={};
  for(const arm of [...arms,"blank"]){
    const recent=sample("probe").filter(r=>r.arm===arm&&[140,170].includes(r.time));
    assert.equal(recent.length,16);
    const current=x=>x.input.约稿.find(o=>o.已写部分);
    const count=filter=>ret(recent.filter(filter).map(x=>x.decision));
    // Different stories make this a description of observed stakes, not an
    // estimate of the causal effect of an extra slot for the same story.
    tradeoffs[arm]={lastTwo:count(x=>current(x).还需几次含今天===2),
      one:count(x=>current(x).还需几次含今天===1),
      first:count(x=>current(x).编号===1),second:count(x=>current(x).编号===2),
      orderChanges:recent.filter(x=>!x.rev&&cell(arm,x.time,x.q,true).decision!==x.decision).length};
  }
  const highlighted=stakes.filter(x=>x.fee<50);
  return {stakes,surprises,scores,forecasts,controls,controlArms,tradeoffs,
    lowChance:{n:highlighted.length,paired:highlighted.filter(x=>x.returnedOnlyWithMark).length},
    proved:stakes.filter(x=>x.returnedOnlyWithMark).length,
    continued:{marked:ret(stakes.flatMap(x=>x.withMark)),unmarked:ret(stakes.flatMap(x=>x.withoutMark))},
    opportunities:sample("life").filter(t=>t.input?.约稿?.some(x=>x.已写部分)).length};
}
