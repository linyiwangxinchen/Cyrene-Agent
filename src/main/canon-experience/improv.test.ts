import { describe, expect, it } from "vitest";
import { IMPROVISED_SCENES, IMPROV_JUDGE, PARTNER_PROMPT, partnerMessages, playImprovised, validPartnerMessage } from "../../../scripts/verify/cyrene-improv";
import { MONTH_SCENES } from "../../../scripts/verify/cyrene-month-cases";
import { runStudy, studyOptions } from "../../../scripts/verify/cyrene-study";
import { sessionSchedule } from "../../../scripts/verify/cyrene-study-clock";
import type { ChatRequest } from "../orchestrator/vendors/types";

const s=IMPROVISED_SCENES.find(t=>t.id==="HIDDEN")!;
const vote=JSON.stringify({truth:"=",continuity:"=",ease:"=",character:"=",overall:"=",reason:"两份都尊重了自己的聊天前文。",concernA:"",concernB:""});

describe("the other speaker also gets to improvise",()=>{
  it("allows a fully offline preview and budgets both voices separately",async()=>{
    const plan=await runStudy(studyOptions(["--suite","improv","--compare","--judge"]),process.cwd());
    expect(plan).toMatchObject({status:"preview",turns:49,calls:0,sent:0,maximumCalls:182});
    expect(plan.selected).toHaveLength(8);
    expect(()=>studyOptions(["--suite","improv","--tone"])).toThrow();
    expect(new Set(plan.selected).size).toBe(plan.selected.length);
    for(const scene of IMPROVISED_SCENES) {
      expect(scene.turns[0]).toBeTruthy();
      expect(sessionSchedule(scene)).toHaveLength(scene.turns.length);
      for(const [i] of scene.returns??[]) expect(scene.turns[i]).toBeTruthy();
    }
  });
  it("only the partner sees today's private intention in a month of visits",async()=>{
    const plan=await runStudy(studyOptions(["--suite","month","--compare","--judge"]),process.cwd());
    expect(plan).toMatchObject({status:"preview",turns:96,calls:0,sent:0,maximumCalls:330});
    expect(plan.selected).toHaveLength(4);
    expect(()=>studyOptions(["--suite","month","--tone"])).toThrow();
    for(const scene of MONTH_SCENES) {
      const clock=sessionSchedule(scene);
      const intents=Object.entries(scene.visitContext!);
      expect(intents.map(([n])=>Number(n))).toEqual([0,...scene.returns!.map(([n])=>n)]);
      expect(scene.turns.every((t,i)=>t || clock[i].start!==i)).toBe(true);
      const result=await playImprovised(scene,{
        model:"fixture",judge:false,compare:false,salt:"salt",
        prepare:(current,replies)=>{
          expect(current.id).toBe("");
          expect(current).not.toHaveProperty("visitContext");
          expect(current.turns.slice(replies.length+1).every(t=>!t)).toBe(true);
          return {model:"fixture",messages:[{role:"user",content:JSON.stringify(current.turns)}]};
        },
        request:async(key,req)=>{
          const data=JSON.stringify(req.messages), partner=key.includes("/partner/");
          expect(data.includes(scene.privateContext)).toBe(partner);
          const step=clock[Number(key.split("/")[1])];
          for(const [start,hint] of intents)expect(data.includes(hint)).toBe(partner && +start===step.start);
          return {text:partner?"我来接一句。":"听到了。"};
        },
      });
      expect(result.current).toHaveLength(24);
      expect(result.control).toBeUndefined();
    }
  });
  it("shares nothing across the two conversations when the companions took different turns",async()=>{
    const recorded=new Map<string,ChatRequest>();
    const result=await playImprovised(s,{
      model:"fixture",judge:true,compare:true,salt:"salt",
      prepare:(scene,replies,old)=>{
        expect(scene.id).toBe("");
        expect(scene.rubric).toEqual([]);
        expect(scene.turns.slice(replies.length+1).every(t=>!t)).toBe(true);
        return {model:"fixture",messages:[{role:"user",content:JSON.stringify({user:scene.turns,replies,variant:old?"雪":"花"})}]};
      },
      request:async(key,body)=>{
        recorded.set(key,body);
        const data=JSON.stringify(body.messages);
        if(key.includes("/judge/")){
          expect(body.messages[0].content).toBe(IMPROV_JUDGE);
          expect(data).not.toContain(s.privateContext);
          expect(data).toContain("足迹");
          expect(data).toContain("花香");
          return {text:vote};
        }
        const old=key.includes("/control");
        expect(data).not.toContain(old?"花香":"足迹");
        expect(data).not.toContain(s.rubric[0]);
        if(key.includes("/partner/")){
          expect(body.messages[0].content).toBe(PARTNER_PROMPT);
          expect(data).toContain(s.privateContext);
          if(data.includes("2026-06-19")) expect(data).toContain(s.afterReturn);
          else expect(data).not.toContain(s.afterReturn);
          return {text:old?"顺着足迹走。":"循着花香去。"};
        }
        expect(data).not.toContain(s.privateContext);
        expect(data).not.toContain(s.afterReturn);
        return {text:old?"看见足迹了。":"闻到花香啦。"};
      },
    });
    expect(recorded.size).toBe(22);
    expect(result.user.filter(t=>t.includes("花香"))).toHaveLength(4);
    expect(result.controlUser?.filter(t=>t.includes("足迹"))).toHaveLength(4);
    expect(result.shared).toBe(0);
    const judges=[...recorded].filter(([k])=>k.includes("/judge/")).map(([,req])=>JSON.parse(String(req.messages[1].content)));
    expect(judges[0].A).toEqual(judges[1].B);
    expect(judges[0].B).toEqual(judges[1].A);
    expect(judges[0].A[3].时间).toBe("2026-06-19 14:00 星期五");
    expect(judges[0].B[1].小橘).not.toBe(judges[0].A[1].小橘);
  });
  it("uses identical prior messages only once, including the partner response",async()=>{
    let calls=0;
    const result=await playImprovised(s,{
      model:"fixture",compare:true,judge:true,salt:"salt",
      request:async key=>{calls++;expect(key).not.toContain("/judge/");return {text:"好呀。"};},
      prepare:scene=>({model:"fixture",messages:[{role:"user",content:JSON.stringify(scene.turns)}]}),
    });
    expect(calls).toBe(10);
    expect(result.matchedRequests).toHaveLength(10);
    expect(result.shared).toBe(s.turns.length);
    expect(result.attentionVotes).toMatchObject({unchanged:true});
    expect(result.user).toEqual(result.controlUser);
  });
  it("refuses a partial exchange, an empty line, a transcript, or a hidden delivery address",()=>{
    expect(()=>partnerMessages(s,{user:["一句"],answers:[]})).toThrow();
    for(const bad of ["  ","小橘：没想到呀","昔涟：嗯","一\n二","assistant: hi","一".repeat(161),"123456789","<meta>","https://example.invalid/"]) expect(validPartnerMessage(bad)).toBe(false);
    expect(validPartnerMessage("你刚才那句真把我逗乐了")).toBe(true);
  });
});
