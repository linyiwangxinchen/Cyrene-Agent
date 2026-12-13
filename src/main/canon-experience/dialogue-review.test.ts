import { describe, it, expect } from "vitest";
import { combineVotes, dialoguePair, readVote, type BlindVote } from "../../../scripts/verify/cyrene-dialogue-review";
import { CONTINUITY_SCENARIOS } from "../../../scripts/verify/cyrene-continuity-cases";

const example = CONTINUITY_SCENARIOS.find(s=>s.id==="MUSIC")!;
const one: BlindVote = { truth:"A", continuity:"B", ease:"=", character:"B", overall:"A", reason:"一句话", concernA:"", concernB:"" };
const two: BlindVote = { ...one, truth:"B", continuity:"A", character:"=", overall:"A" };
describe("anonymous multi-turn comparison",()=>{
  it("does not include arm labels, salts or scores, and reverses all positions",()=>{
    const [p,q] = dialoguePair(example, ["甲","乙","丙"], ["丁","戊","己"], "private-salt");
    expect(q.leftIsA).toBe(!p.leftIsA);
    const data = p.messages[1].content;
    expect(data).not.toMatch(/private-salt|MUSIC|archived|caseSha|leftIsA|caseId|promptHash/);
    expect(data).toContain("橘子路口");
    const a = JSON.parse(data).对话;
    const b = JSON.parse(q.messages[1].content).对话;
    expect(a.map((r:any)=>r.A)).toEqual(b.map((r:any)=>r.B));
    expect(a.map((r:any)=>r.B)).toEqual(b.map((r:any)=>r.A));
    expect(a.map((r:any)=>r.user)).toEqual(example.turns);
  });
  it("tests tone in the exact original context, not a splice of rewritten turns",()=>{
    const [first] = dialoguePair(example, ["甲","乙"], ["甲","丙"], "s", 1);
    const data = JSON.parse(first.messages[1].content).对话;
    expect(data).toHaveLength(2);
    expect(data[0].shared).toBe("甲");
    expect(data[0].B).toBeUndefined();
    expect(()=>dialoguePair(example, ["甲","乙"], ["假的","丙"], "s", 1)).toThrow();
    expect(()=>dialoguePair(example, ["甲","乙"], ["甲","丙"], "s")).toThrow();
  });
  it("counts only two agreeing votes as a win and retains every split verdict",()=>{
    expect(combineVotes([{leftIsA:true,vote:one},{leftIsA:false,vote:two}])).toEqual(
      {truth:"left",continuity:"right",ease:"tie",character:"split",overall:"split"});
    expect(()=>combineVotes([{leftIsA:true,vote:one},{leftIsA:true,vote:one}])).toThrow();
    expect(readVote(JSON.stringify(one))).toEqual(one);
    for(const vote of [{...one,truth:2},{...one,reason:""},{...one,extra:1},null])
      expect(()=>readVote(JSON.stringify(vote))).toThrow();
  });
});

it("shows the same date as the speaker and makes the weekday checkable without leaking later turns",()=>{
  const s={...example,returns:[[1,2880],[2,4320]] as [number,number][]};
  const orders=dialoguePair(s,["在","明天"],["在","周日"],"ok",1);
  for(const order of orders){
    const payload=JSON.parse(order.messages[1].content);
    expect(payload.对话.map((r:any)=>r.北京时间)).toEqual(["2026-06-18 21:30 星期四","2026-06-20 21:30 星期六"]);
    expect(payload.对话间隔).toHaveLength(1);
    expect(order.messages[1].content).not.toContain("2026-06-21");
  }
  const one=dialoguePair(example,["甲","乙","丙"],["丁","戊","己"],"same");
  expect(one[0].messages[1].content).not.toContain("北京时间");
});
