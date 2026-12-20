import { describe,expect,it } from "vitest";
import { createEvaluationPromptLoader } from "../../../scripts/verify/companion-multiturn-evaluation.ts";
import { contactStudy, prepareLifeTurn, LIFE_SAMPLES } from "../../../scripts/verify/cyrene-life-study";

describe("isolated contact and world examples", () => {
  const {load} = createEvaluationPromptLoader(process.cwd());
  it("reuses production history, decision and drafting without any transport", () => {
    const study=contactStudy(load);
    expect(study.filter(s=>!s.blocked).map(s=>s.id)).toEqual(["secret","progress","choice","race"]);
    expect(study.filter(s=>s.blocked)).toHaveLength(9);
    for(const row of study){
      if (row.blocked) { expect(row).not.toHaveProperty("plan"); continue; }
      expect(row.parsePlan('{"decision":"hold","resumeOn":"user_message"}').kind).toBe("hold");
      expect(row.parsePlan('{"decision":"send","plan":"晚安","target":"elsewhere"}').kind).toBe("invalid");
      const messages = row.compose("想知道后来怎么样了。");
      for (const set of [row.plan,messages]) {
        expect(set.length).toBeGreaterThan(1);
        expect(set.some(m=>m.role==="tool" || m.toolCalls?.length)).toBe(false);
        expect(set.map(m=>m.content).join(" ")).toContain("小橘");
        expect(set.map(m=>m.content).join(" ")).not.toMatch(/peer:study|fixture|pair-\d/);
      }
      expect(row.parseReply("我被吊着胃口啦。")).toEqual({kind:"preview",text:"我被吊着胃口啦。"});
      expect(row.parseReply('{"decision":"send","text":"message"}').kind).toBe("invalid");
    }
  });
  it("bounds the available detail by the simulated state and the turn number", () => {
    const intro=LIFE_SAMPLES.map((sample,i)=>{
      const first=prepareLifeTurn(load,i,[]);
      expect(first.promptSha256).toBe(prepareLifeTurn(load,i,[]).promptSha256);
      expect(JSON.stringify(first.messages)).not.toContain(sample.steps[1]);
      return first.layers.runtimeContext;
    });
    expect(intro[0]).toContain("小纸条");
    expect(intro[1]).toContain("箭头");
    for(const data of intro.slice(0,3)) expect(data).toContain("【我的一件小事】");
    expect(intro[3]).toContain("自动转写");
    expect(intro[3]).not.toMatch(/我看了好几遍|不要用这句草稿/);
    expect(intro[4]).not.toContain("【我的一件小事】");
    expect(intro[5]).toContain("掀开才发现");
    expect(intro[5]).not.toContain("昨天的我赢了");
    expect(prepareLifeTurn(load,5,["猜错了，我以为纸条上写了一句早安。"]).layers.runtimeContext).toContain("昨天的我赢了");
    expect(prepareLifeTurn(load,6,["我抄了几张故事纸签。"]).layers.runtimeContext).toContain("镇上最小的钟");
    expect(prepareLifeTurn(load,3,["小猫面对着台阶一步步往后退呢。"]).layers.runtimeContext).toContain("自动转写");
    expect(() => prepareLifeTurn(load,4,["甲","乙"])).toThrow("NO_NEXT_LIFE_TURN");
  });

  it("follows a normally scheduled page across a restart, a pending morning and an evening result", () => {
    const index=LIFE_SAMPLES.findIndex(s=>s.id==="story-days");
    const replies=["我把几张故事页按讲述人分开了。只看第一句话，会不会也认得出来呢？","还没试，想遮住页角猜一猜。","猜对了一张，第二张可把我骗过去了。"];
    const turn=(n:number)=>prepareLifeTurn(load,index,replies.slice(0,n)).layers.runtimeContext;
    const evening=turn(0), morning=turn(1), result=turn(2);
    expect(evening).toContain("只看第一句话");
    expect(evening).not.toMatch(/第一张猜对了|草图上标了|抽了点时间继续/);
    expect(morning).toContain("还没开始");
    expect(morning).not.toContain("第一张猜对了");
    expect(result.match(/第一张猜对了/g)).toHaveLength(1);
    expect(result).toContain("平时话最少");
    expect(turn(3)).not.toMatch(/【我的一件小事】|【昔涟虚拟生活快照】|第一张猜对了/);
  });
});
