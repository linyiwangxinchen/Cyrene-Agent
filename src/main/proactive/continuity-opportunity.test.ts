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
  it("can offer an idea of her own once, with no question or private material in the queue",()=>{
    const a=turn("随你挑件想学的事吧。","我想学陶艺。想给陶杯加一只翅膀。",26);
    const b=turn("那就接着讲，我喜欢陶杯的翅膀。","我想先做纸样，看看翅膀放在哪儿。",25.95);
    const input=sample(a,[b,...others]);
    const fresh=continuityOpportunity(input)!;
    expect(fresh.opportunity).toMatchObject({source:CONTINUITY_SOURCE,motive:"interesting",replyBurden:"none"});
    expect(JSON.stringify(fresh.opportunity)).not.toMatch(/陶艺|翅膀|纸样|杯子|pair-|test-scope/u);
    expect(fresh.context).toContain("纸样");
    expect(fresh.context).not.toContain(b.user);
    expect(continuityOpportunity({...input,now:now+HOUR})?.opportunity.sourceEventId).toBe(fresh.opportunity.sourceEventId);
    const {history,view}=input;
    expect(continuityOpportunity({...input,view:{...view,turns:[a,...others]}})).toBeUndefined();
    expect(continuityOpportunity({...input,view:{...view,allowContact:false}})).toBeUndefined();
    expect(continuityOpportunity({...input,history:{...history,visibleUserIds:[a.userEntryId!,"gap",...history.visibleUserIds.slice(1)]}})).toBeUndefined();
    expect(continuityOpportunity({...input,history:{...history,proactive:[{role:"model",at:now-8*HOUR,content:"陶艺的那个想法……"}]}})).toBeUndefined();
    expect(continuityOpportunity({...input,localHour:1})).toBeUndefined();
    expect(continuityOpportunity({...input,now:now+7*24*HOUR})).toBeUndefined();
    expect(continuityOpportunity(sample(a))).toBeUndefined();
    expect(continuityOpportunity(sample(a,[{...b,user:b.user+"这还是个秘密。"},...others]))).toBeUndefined();
    for(const u of ["别再提那件事了。","先放下吧。","以后等我自己开口。","还是算了。","我没兴趣了。"]){
      expect(continuityOpportunity(sample(a,[b,turn(u,"好。",16),...others]))).toBeUndefined();
    }
  });
  it("distinguishes accepting one detail from an adjacent unrelated preference",()=>{
    const a=turn("你现在想聊什么？","我想学陶艺。第一只杯子要留个指印，就留在把手内侧。",26);
    const b=turn("我也喜欢这个位置，握住的时候刚刚好。","我想试一下，能不能把那道指印做成一小弯月亮。",25.95);
    expect(continuityOpportunity(sample(a,[b,...others]))?.context).toContain("一小弯月亮");
    for(const changed of [
      {...b,user:"我不喜欢这个位置。"},
      {...b,user:"我也喜欢这个位置，对了，你吃什么？",assistant:"我想吃一片西瓜。"},
      {...b,position:4},
    ]) expect(continuityOpportunity(sample(a,[changed,...others]))).toBeUndefined();
  });
  it("keeps a multi-day joint work as a one-way suggestion bound to its whole history",()=>{
    const a={style:true,...turn("以后我们做一本《窗边来信》。第一篇写麻雀，我写字。","好呀，我给窗边来信的第一篇起名叫《小偷》。",60)};
    const b={style:true,...turn("下一篇给窗边来信加一张邮票，你来选。","我想给邮票画一片羽毛。",32)};
    const input=sample(a,[b,...others]);
    const out=continuityOpportunity(input)!;
    expect(out.opportunity).toMatchObject({replyBurden:"none",motive:"interesting"});
    expect(out.context).toContain("窗边来信");
    expect(out.context).toContain("羽毛");
    expect(JSON.stringify(out.opportunity)).not.toMatch(/窗边|麻雀|小偷|邮票|羽毛/u);
    const {view}=input;
    for(const change of [{allowContact:false},{turns:[a,...others]},{turns:[b,...others]},{habits:false},
      {phraseAllowed:(w:string)=>!w.includes("羽毛")},{current:()=>false}]){
      expect(continuityOpportunity({...input,view:{...view,...change}})).toBeUndefined();
    }
    expect(continuityOpportunity(sample(a,[b,turn("以后别提了。","知道啦。",12),...others]))).toBeUndefined();
  });
});
