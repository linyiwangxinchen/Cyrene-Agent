import {describe,it,expect} from "vitest";
import {projectThreads,ready,threadPrompt} from "./threads";
import {DAY,HOUR,type SharedTurn} from "./shared";
import {cameBack, readyToTell} from "./return-visit";
import {personalContinuityPrompt} from "./view";

const zone="Asia/Shanghai", at=Date.parse("2026-07-12T10:00:00+08:00");
function pair(position:number,user:string,assistant:string):SharedTurn {
  return {id:"id"+position,at:at+position*60_000,position,user,assistant,conversation:"ours"};
}
const surprise=pair(3,"给你准备了一份惊喜，今天暂时不能告诉你。","我都开始好奇了，今天先不问，留着你亲口揭晓。");
const agreement=pair(4,"明天揭晓的时候可不许笑呀，我可得意了。","好，明天争取忍住。");
const playful=pair(5,"先别期待得太正经，准备的时候我自己都笑了。","我可没答应你不笑哦。");
const back="忙完啦，我来找你了。";
function prompt(recent:SharedTurn[],text=back,now=at+DAY,allowSpontaneous=true) {
  return threadPrompt(projectThreads(recent,now,zone),text,now,{
    recent,timeZone:zone,allowSpontaneous,conversation:"ours",
  });
}

describe("returning on an agreed day",()=>{
  it("distinguishes a playful instruction from a withdrawal and re-dates both lines",()=>{
    const turns=[surprise,agreement,playful];
    const answer=prompt(turns);
    expect(answer).toContain(surprise.user);
    expect(answer).toContain(agreement.user);
    expect(answer).toContain("那时的「今天」是昨天");
    expect(answer).toContain("那时的「明天」是今天");
    expect(answer).toContain("由他揭晓");
    expect(projectThreads(turns,at+DAY,zone).every(t=>!t.contact)).toBe(true);
    expect(prompt(turns,back,at+10*HOUR)).toBe("");
    expect(prompt(turns,back,at+DAY,false)).toBe("");
    expect(prompt([surprise,agreement,playful,{...pair(6,back,"等着看好戏呢。"),at:at+DAY}],back,at+DAY+4*HOUR)).toBe("");
  });
  it("only after the stated time, even when an unrelated message follows",()=>{
    const first={...surprise,assistant:"我都开始好奇了。"};
    const filler=[pair(4,"去吃饭。","好。"),pair(5,"吃饱啦。","嗯。")];
    const t=projectThreads([first,...filler],at+9*HOUR,zone)[0];
    expect(ready(t,at+13*HOUR,zone)).toBe(false);
    expect(prompt([first,...filler],back,at+13*HOUR)).toBe("");
    const evening={...agreement,user:"明晚揭晓！",assistant:"成交，明晚见。"};
    expect(prompt([surprise,evening])).toBe("");
    expect(prompt([surprise,evening],back,at+DAY+10*HOUR)).toContain("今天晚上");
  });
  it.each(["先别问","先别提这事了","先别笑，还是别问了","等我主动说。","我不想说了。","改天再说。",
    "别把这件事记下来。","请你忘掉这件事","我改主意了。","我给你看过了。","其实是我做的木雕。","先别笑，换个话题吧。"])(
    "does not infer an invitation after %s",u=>{
      expect(prompt([surprise,agreement,pair(5,u,"好。")])).toBe("");
    });
  it("spends one chance on one reveal, even if the news ends with a question",()=>{
    const news=pair(6,"昨天的惊喜给你揭晓啦，我画了张寻宝图！够不够隆重？","哈哈，我要先猜猜。");
    const turns=[surprise,agreement,playful,news];
    expect(projectThreads(turns,at+DAY,zone).filter(t=>t.kind==="surprise" || t.kind==="outcome").map(t=>t.state)).toEqual(["answered"]);
    expect(prompt(turns)).toBe("");
  });
  it("respects literal sources, scope, gaps, replies and ambiguity",()=>{
    for(const turns of [
      [surprise], [surprise,{...agreement,position:5}], [surprise,{...agreement,conversation:"other"}],
      [surprise,{...agreement,user:"要是明天揭晓呢？"}],
      [surprise,{...agreement,user:"我朋友说明天给你看。"}],
      [surprise,{...agreement,user:"明天不告诉你。"}],
      [surprise,{...agreement,assistant:"我就等你主动告诉我。"}],
      [{...surprise,user:"忘掉刚才说的，给你准备了一份惊喜，暂时不能告诉你。"},agreement],
    ]) expect(prompt(turns),JSON.stringify(turns)).toBe("");
  });
  it.each(["我回来啦，今天工作不顺。","我来找你帮我跑一下测试。","我回来要开会。","我好想你啊","我来找你是有事",
    "这事等我回来了再说","我在看你回来没","我回来啦，给我留口水。","先不说这个，一会再来找你。"])(
    "lets a specific topic win over the greeting in %s",text=>{
      expect(cameBack.test(text)).toBe(false);
      expect(prompt([surprise,agreement,playful],text)).toBe("");
    });
});

describe("when the person who asked for time is ready",()=>{
  const waiting=pair(1,"我给你留了一件好玩的事，现在还不想说。先别问，等我自己揭晓。","我偷偷猜一只小鸭子。");
  const unrelated=pair(2,"电视的遥控器找到了，是我自己放错了。","你藏在哪里了？");
  const clue="还记得我说要自己揭晓的那件事吗？现在可以告诉你啦。";
  const when=at+12*DAY;
  const ask=(turns:SharedTurn[],q=clue)=>personalContinuityPrompt({enabled:true,habits:true,spontaneous:true,storyRecall:true,tastes:[],turns},q,"ours",when,zone);
  it("recognizes only the earlier invitation to wait, never the content or the assistant's guess",()=>{
    const rows=[waiting,unrelated];
    const answer=ask(rows);
    expect(answer).toContain("等他自己说");
    expect(answer).not.toMatch(/遥控器|小鸭子|好玩的事/u);
    expect(ask(rows,"那件我要亲口说的事，今天可以告诉你了。")).toContain("等他自己说");
    expect(ask([unrelated])).not.toMatch(/等他自己说|遥控器/u);
    expect(projectThreads(rows,when,zone).filter(t=>t.contact)).toEqual([]);
    for(const u of ["我回来啦。","那件事还没想好，别问。","还记得那件事吗？","我现在还不能告诉你等我自己揭晓的那件事。",
      "他自己揭晓的那件事，现在可以告诉你了。","之前我自己说的那个故事，今天可以告诉你了。"]) {
      expect(readyToTell(rows,u,when),u).toBeUndefined();
      expect(ask(rows,u),u).not.toContain("等他自己说");
    }
  });
  it("never treats a deleted, stale, multiple, private or revoked reference as the agreement",()=>{
    for(const u of ["这件事作废。","别再提这件事。","算了吧，我不准备说了。",clue,"惊喜就是纸企鹅！","忘掉它。",
      "我给你留了一个惊喜，先保密，等我主动告诉你。"]) {
      expect(ask([waiting,unrelated,pair(3,u,"好啦。")]),u).not.toContain("等他自己说");
    }
    for(const change of [{conversation:"other"},{at:when-31*DAY},{user:waiting.user+"我的密码是黄鹂。"},
      {user:"同事留了件事，先别问，等我自己揭晓。"}, {user:"我给你留了一件事，先别问，等我自己揭晓。别再提。"}]){
      expect(ask([{...waiting,...change},unrelated])).not.toContain("等他自己说");
    }
  });
});
