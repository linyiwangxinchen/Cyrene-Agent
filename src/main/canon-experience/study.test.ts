import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runStudy, studyOptions } from "../../../scripts/verify/cyrene-study";
import { EVERYDAY_SCENARIOS } from "../../../scripts/verify/cyrene-everyday-cases";
import { CROSS_DAY_SCENARIOS } from "../../../scripts/verify/cyrene-cross-day-cases";
import { FRESH_SCENARIOS } from "../../../scripts/verify/cyrene-fresh-cases";
import { NOVEL_SCENARIOS } from "../../../scripts/verify/cyrene-novel-cases";
import { HORIZON_SCENARIOS } from "../../../scripts/verify/cyrene-horizon-cases";
import { WISH_SCENARIOS } from "../../../scripts/verify/cyrene-wish-cases";
import { SHARING_SCENARIOS } from "../../../scripts/verify/cyrene-sharing-cases";
import { sessionSchedule } from "../../../scripts/verify/cyrene-continuity-cases";
import { prepareContinuityTurn } from "../../../scripts/verify/cyrene-continuity-cases";
import { createEvaluationPromptLoader } from "../../../scripts/verify/companion-multiturn-evaluation.ts";

const repo=process.cwd();
let dir:string,file:string;
beforeEach(()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-study-"));
  file=path.join(dir,"study.json");
});
afterEach(()=>fs.rmSync(dir,{recursive:true,force:true}));
const args=(max:number,...extra:string[])=>studyOptions(["--case","ROOF","--live","--max-calls",String(max),"--settings",path.join(dir,"unused.json"),"--output",file,...extra]);
function fake(text:(n:number)=>string) {
  const call=vi.fn(async()=>{
    const answer=text(call.mock.calls.length);
    return {text:answer,raw:"private provider data",thinking:"do not persist",finishReason:"stop",
      assistantMessage:{role:"assistant" as const,content:answer},toolCalls:[]};
  });
  return {model:"fixture",modelFingerprint:"fictional-profile",call};
}
const read=()=>JSON.parse(fs.readFileSync(file,"utf8"));
const vote=JSON.stringify({truth:"=",continuity:"A",ease:"=",character:"B",overall:"A",reason:"两侧选择有差异。",concernA:"",concernB:""});

describe("repeatable synthetic study",()=>{
  it("lists the corpus-independent decks offline without asking for settings or writing to a profile",async()=>{
    for (const [suite,count] of [["daily",22],["transfer",18],["everyday",25],["life",21],["across",12],["fresh",16],["wishes",12],["sharing",12],["growing",12],["novel",16],["horizon",16]] as const){
      const plan=await runStudy(studyOptions(["--suite",suite]),repo);
      expect(plan.selected).toHaveLength(count);
      expect(plan).toMatchObject({status:"preview",calls:0,sent:0});
    }
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(EVERYDAY_SCENARIOS.filter(s=>!s.archived)).toHaveLength(13);
  });
  it("keeps the independently written prompts, dates and rubrics fixed between runs",async()=>{
    expect(createHash("sha256").update(JSON.stringify(FRESH_SCENARIOS)).digest("hex"))
      .toBe("44614ef08e42258a22b6681a7c000ce0fc9fb33f0527c3de580c94f4e43d921e");
    expect(FRESH_SCENARIOS.filter(t=>t.returns?.length)).toHaveLength(12);
    const plan=await runStudy(studyOptions(["--suite","fresh","--compare","--judge"]),repo);
    expect(plan).toMatchObject({turns:80,maximumCalls:192,calls:0,sent:0});
  });
  it("replays the sealed six-turn deck without regenerating the questions",async()=>{
    expect(createHash("sha256").update(JSON.stringify(NOVEL_SCENARIOS)).digest("hex"))
      .toBe("d89857a244fac104369a2e9931077b103498fcddd0257dba45cf8183d7c61ee7");
    expect(NOVEL_SCENARIOS.filter(t=>t.returns?.length)).toHaveLength(12);
    const plan=await runStudy(studyOptions(["--suite","novel","--compare","--judge"]),repo);
    expect(plan).toMatchObject({turns:96,maximumCalls:224,calls:0,sent:0});
  });
  it("retains the entire second sealed deck, including unrelated follow-ups",async()=>{
    expect(createHash("sha256").update(JSON.stringify(HORIZON_SCENARIOS)).digest("hex"))
      .toBe("09781d46de6d0bccb023cf70c1ba6d99275a42bd698c60b4417f860b07d1cfbd");
    expect(HORIZON_SCENARIOS.filter(t=>t.returns?.length)).toHaveLength(11);
    const plan=await runStudy(studyOptions(["--suite","horizon","--compare","--reuse-prefix","--judge"]),repo);
    expect(plan).toMatchObject({turns:96,maximumCalls:224,calls:0,sent:0});
  });
  it("lets the first answer supply an unseeded choice across the empty window",async()=>{
    const plan=await runStudy(studyOptions(["--suite","wishes","--compare","--judge"]),repo);
    expect(plan).toMatchObject({turns:61,maximumCalls:146,calls:0,sent:0});
    for(const scene of WISH_SCENARIOS){
      expect(scene.visible).toBeUndefined();
      expect(scene.archived).toBeUndefined();
      expect(scene.returns?.length).toBeGreaterThanOrEqual(1);
      const start=scene.returns![0][0];
      const {load}=createEvaluationPromptLoader(repo);
      const prompt=prepareContinuityTurn(scene,[],load);
      expect(JSON.stringify(prompt.messages)).not.toContain(scene.turns[start]);
    }
  });
  it("keeps future turns, case labels and evaluation criteria out of chat",()=>{
    const {load}=createEvaluationPromptLoader(repo);
    for(const test of [...EVERYDAY_SCENARIOS,...CROSS_DAY_SCENARIOS,...FRESH_SCENARIOS,...SHARING_SCENARIOS]){
      const prepared=prepareContinuityTurn(test,[],load);
      const actual=JSON.stringify(prepared.messages);
      expect(actual).not.toContain(test.rubric[0]);
      expect(actual).not.toContain('"id":"'+test.id+'"');
      if(test.turns[1].length>=8) expect(actual).not.toContain(test.turns[1]);
      const user=prepared.messages.filter(m=>m.role==="user" && m.content===test.turns[0]);
      expect(user).toHaveLength(1);
    }
  });
  it.each(["--live","--settings fake.json","--max-calls 0","--suite __proto__","--case A,A","--resume","--key secret","--suite life --compare","--judge","--tone --tone"])("will not start an accidental call: %s",raw=>{
    expect(()=>studyOptions(raw.split(" "))).toThrow();
  });
  it("returns to the same verified history without putting it in the new visible window",()=>{
    const {load}=createEvaluationPromptLoader(repo);
    const s=CROSS_DAY_SCENARIOS.find(t=>t.id==="PEBBLE")!;
    const outputs=["那我先投一票，阿圆。","好呀。","妹妹还没选好吧？"];
    const p=prepareContinuityTurn(s,outputs,load);
    const visible=p.messages.filter(m=>m.role==="assistant");
    expect(visible).toHaveLength(0);
    expect(p.layers.runtimeContext).toContain(outputs[0]);
    expect(p.layers.runtimeContext).toContain("2026-06-19 17:30");
    expect(p.layers.runtimeContext).not.toContain(s.turns.at(-1)!);
    const next=prepareContinuityTurn(s,[...outputs,"回来的第一句话。"],load);
    expect(next.messages.filter(m=>m.role==="assistant").map(m=>m.content)).toEqual(["回来的第一句话。"]);
    for(const returns of [[[1,10],[1,20]],[[0,1]],[[2,1]],[[3,-1]],[[5.5,15]],[[10,80]]]) {
      expect(()=>sessionSchedule({...s,returns:returns as [number,number][]})).toThrow();
    }
  });
  it("can share just the equal prefix, keeping the two histories separate once they diverge",async()=>{
    for(const flags of [["--reuse-prefix"],["--suite","improv","--compare","--reuse-prefix"],["--suite","month","--compare","--reuse-prefix"]])
      expect(()=>studyOptions(flags)).toThrow();
    const options=(limit:number,...flags:string[])=>studyOptions(["--suite","novel","--case","V01,V14","--compare",
      "--judge","--live","--settings",path.join(dir,"unused.json"),"--output",file,"--max-calls",String(limit),...flags]);
    const model=fake(n=>n>16 ? vote : "让我想想。"+(n<9?"":n));
    const first=await runStudy(options(9,"--reuse-prefix"),repo,model);
    expect(first).toMatchObject({status:"limit",calls:9,completed:1});
    const same=read();
    expect(same.results[0]).toMatchObject({id:"V01",shared:6,attentionVotes:{unchanged:true}});
    expect(same.results[0].control).toEqual(same.results[0].current);
    expect(same.answers.map((a:{key:string})=>a.key)).toEqual([
      ...Array.from({length:6},(_,i)=>"V01/"+i+"/control"),
      "V14/0/control","V14/1/control","V14/2/control",
    ]);
    await expect(runStudy(options(9,"--resume"),repo,model)).rejects.toThrow();
    expect(model.call).toHaveBeenCalledTimes(9);
    const later=await runStudy(options(9,"--reuse-prefix","--resume"),repo,model);
    expect(later).toMatchObject({status:"complete",calls:9,totalCalls:18,completed:2});
    expect(read().answers[9].key).toBe("V14/2/current");
    expect(read().results[1]).toMatchObject({shared:2,attentionVotes:{picks:{overall:"split"}}});
    expect((await runStudy(options(1,"--reuse-prefix","--resume"),repo,model)).calls).toBe(0);
  });
  it("resumes between the two orientation votes and never sends the scenario rubric to a player",async()=>{
    const model=fake(n=>n>6?vote:"第"+n+"答。");
    const first=await runStudy(args(7,"--compare","--judge"),repo,model);
    expect(first).toMatchObject({status:"limit",calls:7,completed:0});
    const next=await runStudy(args(2,"--compare","--judge","--resume"),repo,model);
    expect(next).toMatchObject({status:"complete",calls:1,completed:1,totalCalls:8});
    const record=read();
    expect(record.results[0].attentionVotes.picks).toMatchObject({truth:"tie",overall:"split"});
    expect(record.answers).toHaveLength(8);
    expect(JSON.stringify(record)).not.toMatch(/private provider data|do not persist|unused\.json/);
    const requests=model.call.mock.calls as unknown as [{messages:{content:string}[]}][];
    for (const [request] of requests.slice(0,6)) expect(JSON.stringify(request)).not.toContain("评读要点");
    for (const [request] of requests.slice(-2)) expect(JSON.stringify(request)).toContain("评读要点");
    expect((await runStudy(args(1,"--compare","--judge","--resume"),repo,model)).calls).toBe(0);
  });
  it("picks up a rewrite at the exact step and only branches history after a real change",async()=>{
    const text=["回复初稿。",'{"needsRewrite":true}',"现在这句才让你看。","原来的第二次。","改完的第二次。",
      '{"needsRewrite":false}',"原来的第三次。","改完的第三次。",'{"needsRewrite":false}'];
    const model=fake(n=>text[n-1]);
    expect((await runStudy(args(2,"--tone"),repo,model)).status).toBe("limit");
    expect((await runStudy(args(8,"--tone","--resume"),repo,model)).status).toBe("complete");
    const record=read();
    expect(record.results[0].reviewStatus).toEqual(["rewritten","accepted","accepted"]);
    expect(record.results[0].reviewed[0]).toBe(text[2]);
    expect(JSON.stringify(model.call.mock.calls[3])).toContain(text[0]);
    expect(JSON.stringify(model.call.mock.calls[4])).not.toContain(text[0]);
    expect(JSON.stringify(model.call.mock.calls[4])).toContain(text[2]);
  });
  it("does not keep an invalid vote as an unrecoverable checkpoint",async()=>{
    const model=fake(n=>n<7?"回答"+n+"。":n===7?"错了":vote);
    await expect(runStudy(args(9,"--compare","--judge"),repo,model)).rejects.toThrow();
    expect(read().answers).toHaveLength(6);
    expect((await runStudy(args(2,"--compare","--judge","--resume"),repo,model)).status).toBe("complete");
  });
  it("rejects model drift, prompt drift and accidental overwrites before contacting a model",async()=>{
    const model=fake(()=>"嗯。");
    await runStudy(args(1),repo,model);
    await expect(runStudy(args(3),repo,model)).rejects.toThrow();
    await expect(runStudy(args(3,"--resume"),repo,{...model,modelFingerprint:"other"})).rejects.toThrow();
    await expect(runStudy(args(3,"--resume"),repo,model,undefined,"other-build")).rejects.toThrow();
    const data=read();
    data.answers[0].requestSha256="d".repeat(64);
    fs.writeFileSync(file,JSON.stringify(data));
    await expect(runStudy(args(3,"--resume"),repo,model)).rejects.toThrow();
    fs.writeFileSync(file,"{}");
    await expect(runStudy(args(3,"--resume"),repo,model)).rejects.toThrow();
    expect(fs.readFileSync(file,"utf8")).toBe("{}");
    expect(model.call).toHaveBeenCalledOnce();
  });
  it("does not reuse an altered last answer or overwrite another resumed run",async()=>{
    const model=fake(()=>"一行原文。");
    await runStudy(args(1),repo,model);
    const original=fs.readFileSync(file);
    const data=read();
    data.answers[0].text="被人替换的一行。";
    fs.writeFileSync(file,JSON.stringify(data));
    await expect(runStudy(args(2,"--resume"),repo,model)).rejects.toThrow();
    expect(model.call).toHaveBeenCalledOnce();
    fs.writeFileSync(file,original);
    const other=fake(()=>{
      fs.writeFileSync(file,JSON.stringify(data));
      return "下一条。";
    });
    await expect(runStudy(args(2,"--resume"),repo,other)).rejects.toThrow();
    expect(other.call).toHaveBeenCalledOnce();
    expect(read()).toEqual(data);
  });
  it("keeps a zero-delivery preview even when a model wants to contact someone",async()=>{
    const plan=studyOptions(["--suite","life","--case","secret,wait,night","--live","--settings","unused.json","--max-calls","3","--output",file]);
    const model=fake(n=>n===1 ? '{"decision":"send","text":"我还想知道那个惊喜。"}' : "我还惦记你说的那个惊喜呢。");
    expect((await runStudy(plan,repo,model)).sent).toBe(0);
    expect(read().results.filter((r:{blocked:boolean})=>r.blocked)).toHaveLength(2);
    expect(read().results[0].preview?.kind).toBe("preview");
    expect(model.call).toHaveBeenCalledTimes(2);
  });
});

describe("an unscripted branch uses the same durable budget",()=>{
  const plan=(n:number,...extra:string[])=>studyOptions(["--suite","improv","--case","HIDDEN","--live","--max-calls",String(n),
    "--settings",path.join(dir,"unused.json"),"--output",file,...extra]);
  it("can resume after the simulated partner has spoken and before the reply",async()=>{
    const model=fake(n=>"第"+n+"句。");
    expect(await runStudy(plan(2),repo,model)).toMatchObject({status:"limit",calls:2,completed:0});
    expect(read().answers[1].key).toMatch(/partner/);
    expect(await runStudy(plan(8,"--resume"),repo,model)).toMatchObject({status:"complete",calls:8,completed:1,totalCalls:10});
    const r=read().results[0];
    expect(r.user).toHaveLength(6);
    expect(r.user[1]).toBe("第2句。");
    expect(r.current[1]).toBe("第3句。");
    expect(r.user[3]).toBe("忙完啦，我来找你了。");
    expect(r.controlUser).toBeUndefined();
    expect((await runStudy(plan(1,"--resume"),repo,model)).calls).toBe(0);
    expect(model.call).toHaveBeenCalledTimes(10);
    expect(JSON.stringify(read())).not.toContain("private provider data");
  });
  it("does not persist a transcript as a user message after a malformed partner result",async()=>{
    await expect(runStudy(plan(4),repo,fake(n=>n===2?"小橘：啊！":"在听呢。"))).rejects.toThrow();
    expect(read().answers).toHaveLength(1);
    expect(read().status).toBe("failed");
    expect((await runStudy(plan(9,"--resume"),repo,fake(()=>"嗯，好呀。"))).status).toBe("complete");
    expect(read().results[0].user[1]).toBe("嗯，好呀。");
  });
});
