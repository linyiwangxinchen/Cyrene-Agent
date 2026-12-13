import { describe, expect, it } from "vitest";
import { HOUR, type SharedTurn } from "../relationship/continuity/shared";
import type { ContinuityView } from "../relationship/continuity/view";
import { buildProactiveComposeMessages, buildProactiveMessages } from "./proactive-prompt";
import { CONTINUITY_SOURCE, continuityOpportunity, type ContinuityHistory } from "./continuity-opportunity";
import { replyFollowupOpportunity } from "./reply-followup";

const timeZone="Asia/Shanghai", now=Date.parse("2026-12-12T20:13:00+08:00");
const text="给你准备了个惊喜，晚上再给你看。";
const turn=(user=text, assistant="哦？我都要好奇死了。", age=9): SharedTurn => ({
  conversation:"c", id:"pair-"+age, userEntryId:"u-"+age, user, assistant, at:now-age*HOUR,
});
const others = [turn("外面有只漂亮的狸花。","它在干嘛？",6),turn("在窗台上晒太阳。","好舒服呀。",2)];
function sample(first=turn(), extra:SharedTurn[]=others) {
  const turns=[first,...extra];
  const history:ContinuityHistory={conversationId:"c",careAllowed:true,proactive:[],visibleUserIds:turns.map(t=>t.userEntryId!),
    ordinary:turns.flatMap(t=>[
      {role:"user" as const,content:t.user,at:t.at-100,messageId:t.userEntryId},
      {role:"model" as const,content:t.assistant,at:t.at,replyComplete:true,replyEndedAt:t.at},
    ])};
  const view:ContinuityView={enabled:true,allowContact:true,spontaneous:true,storyRecall:true,habits:true,tastes:[],turns};
  return {history,view,scope:"peer:test-scope",channel:"wechat",timeZone,localHour:20,now};
}
describe("a remembered question is not a reminder or a retry of an unanswered message",()=>{
  it.each([
    text,"明天要去参加比赛。","我打算今晚修好那个打包的bug。","我还在纠结选红色还是蓝色。",
  ])("uses one digest per source, keeps all personal wording out of the ledger: %s",user=>{
    const first=turn(user,"我有点想知道后来会怎么样。",user.startsWith("明天")?30:9);
    const input=sample(first);
    const selected=continuityOpportunity(input)!;
    expect(selected.opportunity).toMatchObject({source:CONTINUITY_SOURCE,conversationId:"c",replyBurden:"question"});
    expect(selected.opportunity.sourceEventId).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(selected.opportunity)).not.toMatch(/打包|比赛|惊喜|红色|test-scope|pair-|u-/);
    expect(selected.context).toContain(user);
    expect(continuityOpportunity({...input,now:now+HOUR})?.opportunity.sourceEventId).toBe(selected.opportunity.sourceEventId);
    expect(continuityOpportunity({...input,scope:"peer:different"})?.opportunity.sourceEventId).not.toBe(selected.opportunity.sourceEventId);
  });
  it("checks the whole local day and keeps the original wording with its calendar date",()=>{
    const noEarlier=turn("给你准备了个惊喜，今天暂时不能告诉你。","我开始好奇了。");
    expect(continuityOpportunity(sample(noEarlier))).toBeUndefined();
    const prior=turn("明天参加比赛。","我开始好奇了。",30);
    const selected=continuityOpportunity(sample(prior));
    expect(selected?.context).toContain(prior.user);
    expect(selected?.context).toContain("那时的「明天」是今天");
  });
  it("gives both model steps the same factual, optional, read-only opening",()=>{
    const input=sample(), selected=continuityOpportunity(input)!;
    const common={localNow:new Date(now),timezone:timeZone};
    const plan=buildProactiveMessages({...common,basePersona:"昔涟",ordinaryHistory:[],proactiveHistory:[],sceneId:CONTINUITY_SOURCE,
      momentContext:selected.context,idleSec:4000,unansweredCount:0});
    const compose=buildProactiveComposeMessages({...common,persona:"昔涟",history:[],plan:"轻轻问一声",sourceContext:selected.context,continuity:true});
    for(const m of [plan,compose]){
      const p=m.map(t=>t.content).join("\n");
      expect(p).toContain(text);
      expect(p).toContain("具体地方");
      expect(p).not.toContain("[本轮接话追问]");
      expect(p).not.toContain("[moment_system]");
    }
  });
  it.each([
    "后来没打算说了","算了","先别问，等我主动说。","暂时不要提。","我改主意了。","别再催我。",
    "好，那个惊喜是我做的书签。","我现在很难受。","今天先聊到这","有事先走","我睡了","晚安","我要去开会",
  ])("lets later replies veto an interruption: %s", u=>{
    expect(continuityOpportunity(sample(turn(), [...others,turn(u,"知道啦。",1.4)]))).toBeUndefined();
  });
  it.each([
    "我明天要去医院等结果。","明天考试结果要出来了，等我主动告诉你。","我明天等体检结果。","同事明天去答辩。",
    "明天提醒我看看面试结果。","我准备等下送给朋友的礼物。","我明天等结果。","我纠结买哪一个，晚点我自己告诉你。",
    "明天等我回来再跟你说。","推荐你试试这首歌《春天》。","逗你玩的。","我准备了一个秘密。","我收到了惊喜。",
    "请翻译这句：我明天等结果。","给你准备了个惊喜，先别问。","我可能会给你准备一个惊喜。",
  ])("never borrows sensitive, third party, uncertain or unresolved timing: %s", u=>{
    expect(continuityOpportunity(sample(turn(u)))).toBeUndefined();
  });
  it("does not contact after a later related question, uncertain transcript, cancellation, pause, other scope, late hour or missing evidence",()=>{
    const input=sample(), {history,view}=input;
    for(const h of [
      {careAllowed:false},{conversationId:"d"},{visibleUserIds:["u-6","u-2"]},{visibleUserIds:["u-9","unpaired","u-6","u-2"]},
      {ordinary:history.ordinary.slice(0,-1)},{ordinary:[]},
      {ordinary:[...history.ordinary.slice(0,-1),{...history.ordinary.at(-1)!,replyComplete:false}]},
      {ordinary:[...history.ordinary.slice(0,-1),{...history.ordinary.at(-1)!,replyEndedAt:now-100}]},
      {proactive:[{role:"model" as const,at:now-4*HOUR,content:"你说的那个惊喜，能看了吗？"}]},
      {proactive:[{role:"model" as const,at:now-HOUR,content:"我想你了。"}]},
    ])expect(continuityOpportunity({...input,history:{...history,...h}})).toBeUndefined();
    for(const v of [{turns:[]},{current:()=>false},{enabled:false},{spontaneous:false},{allowContact:false},{allowContact:undefined}])
      expect(continuityOpportunity({...input,view:{...view,...v}})).toBeUndefined();
    for(const localHour of [3,8,22,23])expect(continuityOpportunity({...input,localHour})).toBeUndefined();
    expect(continuityOpportunity({...input,now:now+8*24*HOUR})).toBeUndefined();
    expect(continuityOpportunity(sample(turn(text,"知道了。")))).toBeUndefined();
  });
  it("does not reopen a direction to wait as a short silence follow-up",()=>{
    const {history}=sample(turn(),[turn("等我主动说","嗯。",1)]);
    expect(replyFollowupOpportunity(history.ordinary, [], "c", {now})).toBeUndefined();
  });
});
