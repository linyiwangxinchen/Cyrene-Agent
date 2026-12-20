import { describe, expect, it } from "vitest";
import { DAY, HOUR, type SharedTurn } from "./shared";
import { personalContext, withdrawn } from "./personal-material";
import { sharedWay } from "./shared-ways";
import { privateConversationAttention } from "../../orchestrator/conversation-attention";
import type { ContinuityView } from "./view";

const now=Date.parse("2026-12-10T22:15:00+08:00"), zone="Asia/Shanghai", id="local";
const view=(turns:SharedTurn[],p:Partial<ContinuityView>={}):ContinuityView=>({
  turns,tastes:[],storyRecall:true,enabled:true,habits:true,spontaneous:true,...p,
});
function when(turns:SharedTurn[],text="睡不着。",p:Partial<ContinuityView>={}) {
  return sharedWay(personalContext(view(turns,p),id,now,zone),text);
}
const pair=(n:number,user:string,assistant:string,age=12-n*5):SharedTurn=>({
  at:now-age*DAY,position:n,id:"e"+n,conversation:id,style:true,user,assistant,
});
const folded=[
  pair(0,"咱们折个纸船玩吧。","好呀，纸船的船舱里我想藏朵小花。"),
  pair(1,"今晚借你的纸船打个盹。","来我的纸船上，摇摇晃晃，不去远方。"),
  pair(2,"我的纸船漏水啦，你救不救？","我可不许这条纸船自己开溜，拉它上岸♪"),
];
const guessing=[
  pair(0,"咱们猜猜屋顶上那群麻雀在吵什么？","我猜麻雀正在讨论一枚瓜子。"),
  pair(1,"我给你猜，麻雀又来抢什么了？","我选饼干，麻雀肯定喜欢脆响。"),
  pair(2,"你猜麻雀开会完了要去哪儿？","让我猜猜麻雀的小心思。肯定去找你。"),
];
const signal="【相处时的小默契】";
describe("small things learned over more than one visit",()=>{
  it("recalls different ways to spend an identical open moment",()=>{
    for(const [history,detail,other] of [[folded,"纸船","麻雀"],[guessing,"麻雀","纸船"]] as const) {
      const text="睡不着。";
      const cue=privateConversationAttention({text,replyMode:"light",messages:[{role:"user",content:text}]},
        {memory:true,conversationId:id,view:view(history),timeZone:zone,now});
      expect(cue).toContain(signal);
      expect(cue).toContain(detail);
      expect(cue).not.toContain(other);
      expect(cue).not.toContain(history[0].assistant);
      expect(cue).toContain(history[2].assistant);
    }
  });
  it("takes distinct active days, two speakers and permission for each example",()=>{
    const [a,b,c]=folded;
    for(const bad of [
      [a,b],[a,{...b,conversation:"away"},c],[a,{...b,style:false},c],
      [a,b,{...c,assistant:"嗯。"}],[a,b,{...c,user:"我在呢。"}],
      [a,b,{...b,at:c.at,id:c.id}], [a,b,{...c,at:b.at+4*HOUR}],
      [a,b,{...c,user:"不喜欢纸船了，今天你自己玩吧。"}],
      [a,b,{...c,user:"你还记得以前那只纸船吗？"}],
      [...folded,pair(3,"那就这样。","想听我说纸船的事吗？",1)],
      folded.map(m=>({...m,at:m.at-17*DAY})),
    ]) expect(when(bad)).toBe("");
    for(const patch of [{habits:false},{current:()=>false},{spontaneous:false},{enabled:false},
      {phraseAllowed:(s:string)=>!s.includes("船舱")}]) expect(when(folded,"睡不着。",patch)).toBe("");
  });
  it("does not make the pair repeat the same gesture when silence, refusal or a real request takes precedence",()=>{
    for(const q of ["我回来了。","今天很难受。","睡不着，别说话。","今天只想安静。","我们来玩别的。","你之前说过什么？","听我说完。",
      "我只是想要人陪。","你今天过得怎么样？","你想想怎么帮我改代码。","再也别提纸船了。"]) expect(when(folded,q),q).toBe("");
    expect(when([...folded,pair(3,"那事别提了。","好。",1)])).toBe("");
    expect(when([...folded,pair(3,"今天先别折纸船了。","好。",0.25)])).toBe("");
    expect(when([...folded,pair(3,"聊点什么？","我有点想法。",0.5)])).toBe("");
  });
  it("learns how they make a game across visits with no common topic",()=>{
    const samples=[
      ["路上那辆公交车今天像是睡着了。","公交车还缺一个负责叫醒它的闹钟。"],
      ["给闹钟装个小锤子，让它敲车窗。","好呀，车窗一响，咱们就坐第一排。"],
      ["厨房的柚子居然在漏气。","柚子大概在偷练口哨呢。"],
      ["口哨刚才走调了，得请个老师。","就让我来当老师，先教它吹半句。"],
      ["月亮看起来像是带着伤。","那我给月亮盖一床毯子吧。"],
      ["毯子今晚就用屋顶的炊烟织好了。","炊烟那么轻，我想给它绣朵小花。"],
    ].map(([u,a],i)=>pair(i,u,a,12-5*Math.floor(i/2)-i/1000));
    const game="【彼此接过的玩法】";
    const cue=when(samples);
    expect(cue).toContain(game);
    expect(cue).toContain("口哨");
    expect(cue).toContain("炊烟");
    expect(cue).not.toContain("车窗");
    for(const q of ["今天很累。","想你了。","睡不着，别说话。","失眠了好几天。","你今天过得怎么样？","怎么睡？","换个话题。","不要陪我玩。"]) {
      expect(when(samples,q),q).not.toContain(game);
    }
    for(const patch of [{spontaneous:false},{enabled:false},{habits:false},{current:()=>false},
      {phraseAllowed:(s:string)=>!s.includes("漏气")}])expect(when(samples,"睡不着。",patch)).not.toContain(game);
    for(const patch of [{position:8},{style:false},{conversation:"over"},{user:"今天天气挺好。"},
      {assistant:"别再提了。"},{user:"我的账号没有口哨。"}]){
      expect(when(samples.map((t,i)=>i===3?{...t,...patch}:t))).not.toContain(game);
    }
    expect(when(samples.slice(1))).toBe("");
    expect(when(samples.map((t,i)=>({...t,at:now-DAY+i*HOUR/10})))).toBe("");
    expect(when([...samples,pair(6,"今天先安静一会儿。","嗯。",1)])).toBe("");
    expect(when([...samples,pair(6,"别再提那件事了。","好。",1)])).toBe("");
  });
  it("does not let a joke about something else revoke all past conversations",()=>{
    for(const q of ["风在催我别再加班。","要不要继续？","我的车票当场作废了。","我继续拼模型。"]) {
      expect(withdrawn(q)).toBe(false);
      expect(when([...folded,pair(3,q,"好。",1)])).toContain(signal);
    }
    for(const q of ["那就作废。","以后别再提那件事。","这些话都作废。","风在催我别再加班。忘掉那件事。"]) {
      expect(withdrawn(q)).toBe(true);
      expect(when([...folded,pair(3,q,"好。",1)])).toBe("");
    }
  });
});
