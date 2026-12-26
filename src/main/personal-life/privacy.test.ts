import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import type { CompanionSourceAuthority } from "../../shared/companion-sources";
import { RelationshipLogStore, type RelationshipTurnInput } from "../relationship/relationship-log-core";
import { privateConversationAttention } from "../orchestrator/conversation-attention";
import { PersonalLife } from "./service";
import { continuityOpportunity } from "../proactive/continuity-opportunity";
import { HOUR,DAY } from "../relationship/continuity/shared";
import { pageInReply, resolveSharedPage, type ResolveLifePage } from "./sharing";
import { isCompanionReferenceList } from "../../shared/companion-references";
import { declinedMentions, mentioned } from "./response";
import { describePage } from "./chat";
import { compose, weave } from "./materials";
import type { ContinuityRequest } from "../relationship/continuity/view";

const base=Date.parse("2026-05-10T09:30:00+08:00");
const dirs:string[]=[];
const dayRequest=(now:number):ContinuityRequest=>({channel:"desktop",scope:"owner",conversationId:"one",memory:true,now});
const write=(reach:string="talk")=>JSON.stringify({action:"write",title:"拱门的背面",text:"第十二个拱门朝向海上",note:"我把两条长廊接在一起，折回了出发点",next:"这一句永远不进私聊",reach});
async function scenario(options:{accept?:boolean;include?:boolean}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"desk-private-"));dirs.push(dir);
  const controls={now:base,memory:true,bad:"",revoked:false,ordinal:0,accepted:[],answer:write()} as {
    now:number;memory:boolean;bad:string;revoked:boolean;ordinal:number;accepted:string[];answer:string;
  };
  vi.spyOn(Date,"now").mockImplementation(()=>controls.now);
  const authority:CompanionSourceAuthority={
    checkMany:async sources=>sources.map(s=>({state:"active",userEntryId:s.userEntryId??"in-"+s.userTurnId,userRevision:1})),
    checkPairs:async pairs=>{
      if(controls.bad==="error")throw Error("offline");
      if(controls.bad==="short")return [];
      return pairs.map(p=>controls.revoked?false:{position:controls.accepted.indexOf(p.userTurnId)});
    },
  };
  const rel=new RelationshipLogStore(path.join(dir,"rel.json"),{sourceAuthority:options.accept===false?undefined:authority});
  await rel.updatePreferences({innerLifeEnabled:true,proactiveLifeEnabled:true,relationshipMode:"friend",
    paused:false,recordHistory:true,conversationContinuity:"conversation"});
  const logs:string[]=[];
  const service=new PersonalLife(rel.lifeStore,{
    runtime:()=>({now:controls.now,privacy:rel.lifeAllowed(),memory:controls.memory,idleMs:HOUR,busy:false,locked:false,battery:false,
      model:"m",epoch:"ok",timeZone:"Asia/Shanghai"}),
    soul:()=>"昔涟",evidence:(d,t)=>rel.lifeEvidence(d,t),
    generate:async messages=>{logs.push(String(messages.at(-1)!.content));return controls.answer;},
  });
  const configure=async (enabled=true,include=true)=>service.command({type:"configure",revision:rel.lifeStore.read().revision,
    patch:{enabled,automatic:enabled,includeConversations:include,dailyCalls:12,intervalMinutes:15}});
  const add=async(text:string,extra:Partial<RelationshipTurnInput>={})=>{
    const id="u"+(++controls.ordinal);
    controls.now+=60000;
    controls.accepted.push(id);
    const entry=await rel.recordTurn({mode:"chat",conversationId:"one",sourceEventId:"reply-"+id,companionTurnId:id,userText:text,
      assistantText:"我愿意为它留下一个停顿",privateContext:true,speechScope:"owner",channel:"desktop",cyreneFeeling:"平静",...extra});
    return entry;
  };
  await configure(true,options.include??true);
  const step=async(answer=write())=>{
    controls.now+=30*60000;controls.answer=answer;
    const result=await service.command({revision:rel.lifeStore.read().revision,type:"step"});
    expect(result.outcome).toBe("saved");
    return result;
  };
  const view=(patch:Partial<ContinuityRequest>={})=>rel.getContinuity({...dayRequest(controls.now),...patch});
  const cue=async(text="你自己最近在忙些什么？",patch:Partial<ContinuityRequest>={})=>
    privateConversationAttention({text,messages:[{role:"user",content:text}]},{view:await view(patch),conversationId:"one",
      now:controls.now,timeZone:"Asia/Shanghai",memory:true});
  return {rel,service,controls,add,configure,step,view,logs,cue};
}
afterEach(()=>{
  vi.restoreAllMocks();
  for(const dir of dirs.splice(0)){
    if(path.dirname(dir)!==os.tmpdir() || !path.basename(dir).startsWith("desk-private-") || fs.lstatSync(dir).isSymbolicLink())throw Error("unsafe path");
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

it("can miss the other person without charging them for an absence or treating a quote as evidence",async()=>{
  const s=await scenario({include:false});
  await s.step();
  const marker="【隔了一阵再见】";
  const ask="今天印厂排班还算顺，正好想听你说说这十来天过得怎么样。";
  const busy="这句我记住了。被发现少了一颗，确实比“有人等你回家”更扎心；我这十来天也不是没想起你，只是忙得懒得开口。";
  const regret="那我认罚，确实该早点把你找回来。今晚先把这颗补上，别再让你在抽屉里少着了。";
  expect(await s.cue(ask)).toContain("【手边一页】");
  for (const text of [ask,busy,regret,"好久没来找你啦","有半个月没和你说话了"]) expect(await s.cue(text)).toContain(marker);
  expect(await s.cue(busy)).not.toMatch(/【手边一页】|拱门|少了一颗|有人等/u);
  expect(await s.cue(busy)).not.toMatch(/罚|补偿|记账|认错|追究/u);
  expect(await s.cue(regret)).toContain("下次相见");
  for (const text of ["「我好久没来找你」这几个字怎么样","我好久没来找你，翻译一下","我好久没来找你，先别提了",
    "我们约好了今天见，是我迟到了，应该早点过来。","愿赌服输，我认罚，确实该早点把你找回来。",
    "帮我改一下「我好久没来找你」","我好久没来找你，晚安","你这几天忙啥呢？","「这段时间没来找你",
    "这十来天没开口唱歌了","今天确实应该早点回来","我好久没来找你，帮我写个程序"]) expect(await s.cue(text)).not.toContain(marker);
  expect(await s.cue(regret,{conversationId:"other"})).not.toContain(marker);
  await s.configure(false,false);
  expect(await s.cue(busy)).not.toContain(marker);
});

it("recognizes a request for her own topic after changing one's mind about silence, without overriding a later refusal",async()=>{
  const s=await scenario({include:false});
  await s.step();
  const request="最近有没有什么小事，突然让你觉得还不错？";
  const accepted=[
    "隔了几天，今晚又打开这里坐一会儿。你不用等我先聊。"+request,
    "今晚不想只安静坐着了。"+request,
    "今天不想再安静待着啦，想听听你最近的小事。",
    "好，坐一会儿。你随便说点什么给我听吧，哪怕一句没头没尾的也行。",
    "你现在想说什么？我来听。",
    "我在等你说话，讲讲你最近的小事吧。",
    "那件事等你想说了再说。现在，讲讲你最近的小事吧。",
    "你最近有没有遇到什么让你觉得顺眼的小东西？",
    "这阵子你有没有发现一件自己看着就开心的小东西？",
  ];
  const withheld=[
    "今晚只想安静坐着。"+request,
    "今晚不想只安静坐着了。"+request+" 算了，不用说了。",
    "讲讲你的事？算了。",
    "你随便说点什么给我听吧。今天我好累，还是陪我安静一会儿。",
    "我不想你随便说点什么给我听。",
    "你最近有没有听见小鸟叫？",
    "我最近有没有遇到让你觉得挺顺眼的小东西？",
    "那就番茄蛋汤吧，今晚想喝点热乎的。你要是把蛋花煮得厚一点，我连晚班后的那口也替你惦记着。",
    "最近不想只安静坐着了，先别给我讲你的事。",
    "那就再靠一会儿，等你想说话了再说。",
    "我也在，安稳靠着吧。等你想说话时再说，账不跑。",
    "那我也把嘴暂时关上，陪你听一会儿。等你想说了，再把灯慢慢打开。",
    "你想讲的时候再讲吧，我在这儿。",
    "那就等你愿意说了再说，好吗？",
  ];
  const mismatches=[];
  for(const text of accepted)if(!(await s.cue(text)).includes("朝向海上"))mismatches.push("miss "+text);
  for(const text of withheld)if((await s.cue(text)).includes("朝向海上"))mismatches.push("extra "+text);
  expect(mismatches).toEqual([]);
});

it("links only the offered object, without persisting a draft, and rechecks availability at opening",async()=>{
  const s=await scenario({include:false});
  await s.step();
  const read=async()=>{
    const view=await s.view();
    let reference:ResolveLifePage|undefined;
    const text="你最近自己在忙些什么呀？";
    privateConversationAttention({text,messages:[{role:"user",content:text}]},{view,conversationId:"one",
      memory:true,now:s.controls.now,onPage:p=>{reference=pageInReply(p,"one",()=>view.desk!.current());}});
    if(!reference)throw Error("no page");
    return reference;
  };
  const resolve=await read();
  expect(resolve("晚上好。")).toBeUndefined();
  expect(resolve("《拱门的背面》先不拿出来。")).toBeUndefined();
  for(const line of [
    "《拱门的背面》……我今天只想自己留着。",
    "我把《拱门的背面》收起来了，等改完再给你看。",
    "《拱门的背面》只讲个开头就好，全文我还没准备好分享。",
    "提到《拱门的背面》，我不打算公开这一稿。",
    "《拱门的背面》就让我再改改吧，晚点给你看。",
  ])expect(resolve(line),line).toBeUndefined();
  const ref=resolve("我写了《拱门的背面》。")!;
  const first=s.rel.lifeStore.read().works[0].editions[0];
  expect(ref).toEqual({kind:"life-page",conversationId:"one",pageId:first.id});
  expect(isCompanionReferenceList([ref])).toBe(true);
  for(const patch of [{pageId:"../../bad"},{note:"私人正文"},{title:"不要保存"},{userTurnId:"fake"},{conversationId:""}])
    expect(isCompanionReferenceList([{...ref,...patch}])).toBe(false);
  const view=await s.view();
  expect(resolveSharedPage(ref,view)).toEqual({title:"拱门的背面",creation:first.creation,at:first.at});
  expect(resolveSharedPage(ref,await s.view({conversationId:"other"}))).toBeNull();
  expect(resolveSharedPage(ref,await s.view({memory:false}))).toBeNull();
  await s.configure(false,false);
  expect(resolve("我写了《拱门的背面》。")).toBeUndefined();
  expect(resolveSharedPage(ref,view)).toBeNull();
  expect(resolveSharedPage(ref,await s.view())).toBeNull();
  await s.configure(true,false);
  const before=s.rel.lifeStore.read();
  s.controls.answer=JSON.stringify({action:"write",work:1,text:"新的一稿",note:"添一扇门",reach:"talk"});
  await s.service.command({type:"step",invitation:{workId:before.works[0].id,editionId:first.id},revision:before.revision});
  expect(resolveSharedPage(ref,await s.view())).toBeNull();
  expect(resolveSharedPage((await read())("再看《拱门的背面》。")!,await s.view())?.creation).toMatchObject({text:"新的一稿"});
});

it("gives the actual ending of a long shared draft and reserves the whole for explicit reading",async()=>{
  const s=await scenario({include:false});
  const text="一号门。"+"行走".repeat(190)+"中间藏了一扇小门。"+"山峰".repeat(190)+"最后一行是风。";
  await s.step(JSON.stringify({...JSON.parse(write()),text}));
  const any=await s.cue();
  expect(any).toContain("最后一行是风。");
  expect(any).not.toContain("中间藏了一扇小门。");
  const complete=await s.cue("我想看看《拱门的背面》的原文");
  expect(complete).toContain(text);
});

it("separates an actual response to an authored page from later small talk, including on withdrawal",async()=>{
  const s=await scenario();
  await s.step(write());
  const before=s.rel.lifeStore.read().works[0];
  await s.add("最近在做什么呀",{assistantText:"写了篇《拱门的背面》。第十二个拱门朝向海上。"});
  await s.add("我倒想让最后一道门朝屋里开。",{assistantText:"屋里那一边会有什么呢？"});
  await s.add("晚上吃了芝麻饼",{assistantText:"里面是甜馅的吗？"});
  await s.step(JSON.stringify({action:"write",work:1,note:"让海面映出屋里",text:"拱门还是朝海。海里有一扇窗。",reach:"talk"}));
  const input=JSON.parse(s.logs.at(-1)!);
  expect(input.同一私聊节选).toHaveLength(2);
  expect(s.logs.at(-1)).toContain("我倒想让最后");
  expect(s.logs.at(-1)).not.toMatch(/芝麻饼|这一句永远/);
  const current=s.rel.lifeStore.read();
  const [parent,child]=current.works;
  expect(parent).toEqual(before);
  expect(child.responseTo).toEqual({workId:parent.id,editionId:parent.editions[0].id});
  expect(child.origin).toBe("conversation");
  expect(child.room).toBeTruthy();
  const visible=(await s.view()).desk?.items??[];
  const desk=(await s.view()).desk!;
  const branch=visible.find(e=>!e.self)!;
  expect(desk.sourceTurns?.(branch.id).map(t=>t.user)).toEqual(["最近在做什么呀","我倒想让最后一道门朝屋里开。"]);
  expect(desk.sourceTurns?.(visible.find(e=>e.self)!.id)).toEqual([]);
  expect((await s.view({conversationId:"other"})).desk?.sourceTurns?.(branch.id)).toEqual([]);
  const attribution=await s.cue("《拱门的背面》让门朝屋里开，这是谁提的？");
  expect(attribution).toContain("我倒想让最后一道门朝屋里开").toContain("海里有一扇窗");
  expect(await s.cue("我想看《拱门的背面》的第一稿")).toContain("第十二个拱门朝向海上");
  expect(await s.cue("《拱门的背面》是谁提的？",{conversationId:"other"})).not.toContain("我倒想让");
  const original=describePage(visible.find(e=>e.self)!,s.controls.now);
  const alternative=describePage(visible.find(e=>!e.self)!,s.controls.now);
  expect(original).toContain("我自己起头");
  expect(original).not.toContain("我倒想让最后");
  expect(alternative).toContain("另稿");
  expect(alternative).not.toContain("我倒想让最后");
  expect(alternative).toContain("文中的人");
  expect((await s.view()).desk?.items.some(p=>p.note.includes("映出屋里"))).toBe(true);
  expect((await s.view({conversationId:"other"})).desk?.items.some(p=>p.note.includes("映出屋里"))).toBe(false);
  expect((await s.view({localOnly:true})).desk?.items.some(p=>p.note.includes("映出屋里"))).toBe(false);
  const invitation={workId:child.id,editionId:child.editions[0].id};
  s.controls.now+=60000;
  s.controls.answer=JSON.stringify({action:"revisit",work:1,note:"窗还留着。"});
  const next=await s.service.command({type:"step",revision:current.revision,invitation});
  expect(next.outcome).toBe("saved");
  expect(s.rel.lifeStore.read().works[0]).toEqual(before);
  await s.configure(true,false);
  expect(s.rel.lifeStore.read().works).toEqual([before]);
  expect(desk.sourceTurns?.(branch.id)).toEqual([]);
});

it.each([
  ["试了规则 １５０，三种蓝绿色排出的细线挺有意思。",true],
  ["试了规则 15，三种蓝绿色排出的细线挺有意思。",false],
  ["说到图案，我看了规则 1500。",false],
  ["试了规则 150 的图案，但今天只想自己留着。",false],
  ["试了规则 150 的图案。我给你看一眼。",true],
  ["一共有150份规则要读。",false],
  ["两个图案都在，规则150和规则180。",false],
] as const)("identifies an actual numbered pattern when sharing without its working title (%s)",async (line,expected)=>{
  const s=await scenario();
  await s.step(JSON.stringify({action:"pattern",title:"随便玩一玩",palette:["#355C7D","#4F819D","#78A6A8"],
    seed:"01200120",rule:150,note:"换用规则150，保留这组三种蓝绿色，观察潮汐般的细线能否继续传播。",reach:"talk"}));
  await s.add("晚上好，最近做什么？",{assistantText:line});
  await s.add("那组三种蓝绿色听着就很有潮汐味。晚饭我选咖喱饭。");
  const proof=await s.rel.lifeEvidence(s.rel.lifeStore.read(),s.controls.now);
  expect(!!proof.conversation?.echo).toBe(expected);
});

it("clears related private offshoots when the parent is removed, even with a still valid transcript",async()=>{
  const s=await scenario();
  await s.step(write());
  await s.add("有新稿吗",{assistantText:"《拱门的背面》里又添了一扇门。"});
  await s.add("这版我会把门推开");
  await s.step(JSON.stringify({action:"revisit",work:1,note:"我倒想把它关上。",reach:"private"}));
  const state=s.rel.lifeStore.read();
  expect(state.works).toHaveLength(2);
  const r=await s.service.command({type:"remove",id:state.works[0].id,revision:state.revision});
  expect(r.view.workCount).toBe(0);
  expect(s.rel.lifeStore.read().references).toBeUndefined();
});

it.each(["ambiguous","unreleased","refused","ineligible","different"] as const)("does not turn %s material into a confirmed match",async why=>{
  const s=await scenario();
  await s.step(write(why==="unreleased"?"private":"talk"));
  if(why==="ambiguous")await s.step(write());
  await s.add("有什么新鲜的",{assistantText:why==="different"?"刚看了一篇短文。":"写了篇《拱门的背面》。"});
  await s.add("这篇我也喜欢",why==="ineligible"?{mode:"work"}:{});
  if(why==="refused")await s.add("别再提起这篇了");
  const proof=await s.rel.lifeEvidence(s.rel.lifeStore.read(),s.controls.now);
  expect(proof.conversation?.echo).toBeUndefined();
});

it("keeps a concrete disagreement available as feedback while honoring an actual refusal",async()=>{
  const s=await scenario();
  await s.step(write());
  expect(await s.cue("这篇《拱门的背面》我没兴趣。")).not.toContain("朝向海上");
  await s.add("有新稿吗",{assistantText:"我刚才写了《拱门的背面》。"});
  await s.add("结尾我不喜欢，不如把海面换成铺满积雪的街道。");
  expect((await s.rel.lifeEvidence(s.rel.lifeStore.read(),s.controls.now)).conversation?.echo?.page.title).toBe("拱门的背面");
  await s.add("算了，这篇我已经没兴趣。");
  expect((await s.rel.lifeEvidence(s.rel.lifeStore.read(),s.controls.now)).conversation).toBeUndefined();
});

it("batch matching identifies the same quotations as sharing and never applies a refusal to future pages",()=>{
  const title="等晴天再说";
  const items=[
    {at:12,title,note:"空房间里落进一朵雪白的云彩。"},
    {at:22,title,note:"这次想留长一点",creation:compose("531500113",82)},
    {at:27,title,note:"中间那几行有点变化",creation:weave(["#000000","#ABCDEF"],"0001",17)},
    {at:32,title,note:"写一段",creation:{type:"text" as const,text:"白色墙边开了两朵淡黄色的槐花。"}},
  ];
  const statements=["我写了《等晴天再说》","空房间里落进一朵，雪白的云彩！","谱子是 5315 00 113。",
    "图案换成规则 17 以后", "规则 170 的图案", "白色墙边开了两朵淡黄色的槐花","换个话头吧"];
  for(const at of [10,22,29,42])for(const text of statements){
    const lines=[{at,text},{at:2,text:"《等晴天再说》"},{at:51,text:"我准备睡了"}];
    const test=declinedMentions(lines);
    for(const item of items)expect(test(title,item)).toBe(lines.some(l=>l.at>=item.at && mentioned(item,l.text)));
  }
});

it("recognizes a declined work by a previously sent passage even after the entire ending changes",async()=>{
  const s=await scenario({include:false});
  const phrase="山脚下那口旧井倒映着一对燕子";
  await s.step(JSON.stringify({...JSON.parse(write()),text:phrase+"。"}));
  const w=s.rel.lifeStore.read().works[0];
  await s.add("想听听开头。",{assistantText:"第一句我写的是"+phrase+"。"});
  await s.add("这篇没兴趣，别再提了。",{assistantText:"好，那就到这里。"});
  s.controls.answer=JSON.stringify({action:"write",work:1,note:"这次打算从巷子那边开始",text:"杂货铺打烊时，门口还留着一只灯笼。",reach:"offer"});
  s.controls.now+=1_800_000;
  const result=await s.service.command({type:"step",revision:s.rel.lifeStore.read().revision,
    invitation:{workId:w.id,editionId:w.editions[0].id}});
  expect(result.outcome).toBe("saved");
  expect(s.rel.lifeStore.read().works[0].editions).toHaveLength(2);
  expect(await s.cue("最近有什么新鲜的？")).not.toContain("杂货铺");
  expect((await s.view()).desk?.items).toHaveLength(0);
  expect((await s.view({conversationId:"two"})).desk?.items).toHaveLength(1);
  expect((await s.view()).desk?.items).toHaveLength(0);
  s.controls.accepted.pop();
  expect((await s.view()).desk?.items).toHaveLength(1);
});

it("keeps independent pages behind the personal switches, does not condition on the partner's taste",async()=>{
  const s=await scenario({include:false});
  await s.rel.updatePreferences({tasteNotes:["只对石榴感兴趣"]});
  await s.add("我很喜欢穿过雨中的走廊");
  await s.step();
  expect(s.logs.join("")).not.toMatch(/石榴|雨中的走廊/);
  expect(await s.cue()).toContain("朝向海上");
  expect(await s.cue()).not.toContain("这一句永远");
  expect(await s.cue("今天还好吗？")).toContain("朝向海上");
  expect(await s.cue("最近的日子有点难过，陪我安静一会")).not.toContain("朝向海上");
  expect(await s.cue("别再提了，换个话题")).not.toContain("朝向海上");
  expect(await s.cue("帮我写代码讲讲这个，今天怎么样？")).not.toContain("朝向海上");
  for(const request of [{channel:"qq",scope:"qq:someone"},{scope:"another"},{memory:false},{channel:"web",webPair:()=>false}] as const)
    expect((await s.view(request)).desk).toBeUndefined();
  const current=(await s.view()).desk!.current;
  await s.configure(false,false);
  expect(current()).toBe(false);
  expect((await s.view()).desk).toBeUndefined();
  await s.configure(true,false);
  await s.rel.updatePreferences({relationshipMode:"assistant"});
  expect((await s.view()).desk).toBeUndefined();
  expect((await s.service.view(true)).works).toBeUndefined();
});
it("no source authority never supplies a desk to the conversational prompt",async()=>{
  const s=await scenario({accept:false,include:false});
  await s.step();expect((await s.view()).desk).toBeUndefined();
});
it("does not stamp a prewritten daily routine onto a real or empty desk",async()=>{
  const s=await scenario({include:false});
  await s.rel.buildContext("one",true,"刚刚在做什么？");
  expect((await s.rel.snapshot()).records.filter(e=>e.kind==="diary")).toHaveLength(0);
  await s.step();
  s.controls.now+=DAY;
  await s.rel.buildContext("one",true,"晚上好");
  expect((await s.rel.snapshot()).records.filter(e=>e.kind==="diary")).toHaveLength(0);
});
it("looks up the original for an explicit follow-up, never just because someone asked for closeness",async()=>{
  const s=await scenario({include:false});
  await s.step(JSON.stringify({action:"score",title:"小小的回声",note:"最后一拍换成休止，保留高音探出和两次停顿",
    melody:"10502730",bpm:120,reach:"talk"}));
  const chat=async (text:string,last="我记了一段小小的回声，末尾留了三拍休止。")=>privateConversationAttention(
    {text,messages:[{role:"user",content:"今天过得怎么样？"},{role:"assistant",content:last},{role:"user",content:text}]},
    {view:await s.view(),conversationId:"one",now:s.controls.now,timeZone:"Asia/Shanghai",memory:true});
  const line="那我来接上这三拍：我也想你了。记的是什么曲子？";
  const response=await chat(line);
  expect(response).toContain("10502730");
  expect(response).toContain('"末尾连续休止拍数":1');
  expect(await chat("我也想你了。")).not.toContain("10502730");
  expect(await chat("不想听啦，我想你，抱抱。")).not.toContain("10502730");
  expect(await chat(line,"海鸥唱完了。")).not.toContain("10502730");
  expect(await chat("我想你了，你看的那本书怎么样？")).not.toContain("10502730");
});
it("answers whether she can do things alone before reviving a different unfinished choice",async()=>{
  const s=await scenario({include:false});
  await s.add("晚上好，昔涟。隔了几天又见，我刚打开聊天就想找你了。今晚继续聊甜点，还是换个轻松的？",
    {assistantText:"今晚先聊甜点吧，我想听听你最近有没有馋上的口味。"});
  await s.add("最近有点馋冰冰的柠檬挞，酸得利落。",{assistantText:"柚子芝士我也喜欢。"});
  await s.add("给你一小勺。",{assistantText:"第一口归小橘。"});
  await s.add("那就说定了，第一口我先尝。",{assistantText:"成交。"});
  s.controls.now+=22*HOUR;
  const question="我没来聊天的时候，你也有自己的事做吗？";
  const automatic=await s.cue(question);
  expect(automatic).toContain("自动独处已允许");
  expect(automatic).not.toMatch(/甜点|手边一页/);
  await s.service.command({type:"configure",revision:s.rel.lifeStore.read().revision,patch:{automatic:false}});
  const manual=await s.cue(question);
  expect(manual).toContain("手动方式");
  expect(manual).toContain("给她一点时间");
  expect(manual).toContain("打开聊天或发消息本身不会开始独处");
  expect(manual).not.toMatch(/甜点|自动独处已允许|手边一页/);
  expect(await s.cue("我退出客户端以后，你还会自己做点东西吗？")).toContain("没有运行");
  expect(await s.cue(question+"算啦，暂时不用回答。只想安静待着。")).not.toContain("手动方式");
});
it("answers capability from the current permission even with nothing to share and no activity to infer",async()=>{
  const s=await scenario({include:false});
  const request="我没来聊天的时候，你也有自己的事做吗？";
  const first=await s.cue(request);
  expect(first).toContain("自动独处已允许");
  expect(first).not.toMatch(/手边一页|谱子|之前做过/);
  expect(await s.cue("我不说话的时候，你还会做自己的东西吗？")).toContain("设备空闲");
  expect(await s.cue("昔涟，你有属于自己的生活吗？")).toContain("自动独处已允许");
  expect(await s.cue("你在我没来聊天的时候，也会自己做点什么吗？")).toContain("自动独处已允许");
  await s.service.command({type:"configure",revision:s.rel.lifeStore.read().revision,patch:{automatic:false}});
  expect(await s.cue(request)).toContain("手动方式");
  const recent=await s.cue("我不在的时候你做过什么呀，想听一件你自己觉得有意思的小事。");
  expect(recent).toContain("聊眼前");
  expect(recent).not.toMatch(/手动方式|设备空闲|谱子|图案|规则/);
  await s.step();
  expect(await s.cue(request)).toContain("手动方式");
  expect(await s.cue(request)).toContain("拱门");
  expect(await s.cue(request)).toContain("我不会自动开始独处");
  expect(await s.cue(request+"不说了，想安静一会。")).not.toContain("手动方式");
  expect(await s.cue("你有没有自己的事做？",{scope:"shared"})).not.toContain("手动方式");
});
it("distinguishes a person being away from the application actually being closed",async()=>{
  const s=await scenario({include:false});
  await s.step();
  const valid=await s.cue("我没来聊天的时候，你也有自己的事做吗？");
  expect(valid).toContain("第十二个拱门朝向海上");
  expect(valid).toContain("确实做过");
  for(const q of ["电脑关机期间你都做了些什么？","我把客户端退出的那几天，你自己忙些什么呀？"]){
    const stopped=await s.cue(q);
    expect(stopped,q).not.toContain("拱门");
    expect(stopped,q).toContain("没有运行");
  }
  expect(await s.cue("我没来聊天的时候，你也有自己的事做吗？算了，先安静待一会。")).not.toContain("拱门");
});
it("a question about one specific day cannot pick an item from a different day",async()=>{
  const s=await scenario({include:false});
  s.controls.now=Date.parse("2026-05-10T22:55:00+08:00");
  await s.step();
  s.controls.now+=HOUR;
  await s.step(JSON.stringify({action:"write",title:"树梢上",note:"沿着一片新叶的边缘走",text:"两只蚂蚁绕了一圈。",reach:"talk"}));
  const earlier=await s.cue("你昨天在忙什么呀？");
  expect(earlier).toContain("拱门");
  expect(earlier).not.toContain("蚂蚁");
  expect(await s.cue("你今天做了什么？")).toContain("蚂蚁");
  const empty=await s.cue("前天你自己在做什么？");
  expect(empty).not.toMatch(/拱门|蚂蚁/);
  expect(empty).toContain("别编");
  expect(await s.cue("昨天我连夜改东西，你最近在忙些什么？")).toContain("蚂蚁");
  expect(await s.cue("问你一句：昨天过得怎么样？")).toContain("拱门");
  expect(await s.cue("我昨天过得不错，你最近在忙些什么？")).toContain("蚂蚁");
  expect(await s.cue("昨晚过得如何？")).toContain("拱门");
  expect(await s.cue("问你一句：前天过得怎么样？")).not.toContain("手边一页");
  s.controls.now+=3*DAY;
  expect(await s.cue("今晚先不抢，问你一句：今天过得怎么样？")).not.toContain("手边一页");
  expect(await s.cue("今天我很闲，今晚过得怎么样？")).not.toContain("手边一页");
  expect(await s.cue("今天有什么想分享的吗，你自己最近在忙些什么？")).toContain("蚂蚁");
});
it("understands a short recent-days question without assuming every subject is her",async()=>{
  const s=await scenario({include:false});
  await s.step();
  for(const q of ["这几天忙啥呢？","最近你都在忙什么呀？","这两天在做啥","近来可好？","有阵子没见了，最近捣鼓了些什么？",
    "昔涟这阵子忙啥呀？","那你最近几天过得怎样呢？"])expect(await s.cue(q),q).toContain("拱门");
  for(const q of ["他这几天忙啥呢？","猜猜我最近都在做啥","我问他这几天忙啥呢？","小李最近在忙什么呀？",
    "你猜我最近忙啥呢","我忘了自己这两天忙些什么了。","这几天忙啥呢？算了，不用说了。",
    "帮我翻译「这几天忙啥呢？」","这几天忙啥呢？别再说你写的东西。"])
    expect(await s.cue(q),q).not.toContain("拱门");
  s.controls.now+=2*DAY;
  expect(await s.cue("最近这两天在忙些什么？")).not.toContain("拱门");
  expect(await s.cue("这几天忙啥呢？")).toContain("拱门");
  s.controls.now+=5*DAY;
  expect(await s.cue("这几天忙啥呢？")).not.toContain("拱门");
  expect(await s.cue("最近你忙啥呢？")).toContain("拱门");
});

it("restricts a specific period to the owner's local clock, even with several pages today",async()=>{
  const s=await scenario({include:false});
  await s.step();
  s.controls.now=Date.parse("2026-05-10T18:40:00+08:00");
  await s.step(JSON.stringify({action:"write",title:"灯塔",text:"云落在灯塔后面。",note:"我把远处那座灯塔缩小了一点。",reach:"talk"}));
  expect(await s.cue("今早你都做了什么？")).toContain("拱门");
  expect(await s.cue("你今天上午过得怎么样？")).toContain("拱门");
  expect(await s.cue("那你下午呢，今天下午过得如何？")).not.toContain("手边一页");
  expect(await s.cue("你今晚过得怎么样？")).toContain("灯塔");
  expect(await s.cue("你今早在忙些什么呀？")).not.toContain("灯塔");
});
it("keeps a first-person image inside the writing when a note is visible but its draft is withheld",async()=>{
  const s=await scenario({include:false});
  await s.step(JSON.stringify({action:"write",title:"树下",text:"我刚看见一朵花落在书脊上。",
    note:"我想把那朵花多留一会儿",reach:"talk"}));
  s.rel.lifeStore.update(d=>{d.works[0].editions[0].bodyPrivate=true;return true;});
  const cue=await s.cue("你最近有没有遇到什么让你觉得顺眼的小东西？");
  expect(cue).toContain("我想把那朵花多留一会儿");
  expect(cue).toContain("笔下的想象");
  expect(cue).not.toContain("书脊");
  expect(cue).not.toContain("我写的原文");
  const item=(await s.view()).desk!.items[0];
  expect(item.medium).toBeUndefined();
  expect(item.creation).toBeUndefined();
});
it("no recitation when there is only a private page or no successful action",async()=>{
  const s=await scenario();await s.step(write("private"));
  expect((await s.view()).desk?.items).toHaveLength(0);
  const cue=await s.cue("我不在的时候你做了什么？");
  expect(cue).not.toContain("拱门");expect(cue).toContain("别编");
  expect(JSON.stringify(await s.service.view())).not.toContain("拱门");
});
it("rebuilds only same-room sources, hides loss of authority, physically retracts known withdrawals",async()=>{
  const s=await scenario();
  await s.add("蓝白格和绿格子要不要叠在一块");
  await s.step();
  expect(s.logs[0]).toContain("蓝白格");
  expect((await s.service.view(true)).works?.[0].origin).toBe("conversation");
  expect(JSON.stringify(s.rel.lifeStore.read())).not.toContain("蓝白格");
  expect(await s.cue()).toContain("拱门");
  expect((await s.view({conversationId:"two"})).desk?.items).toHaveLength(0);
  expect((await s.view({channel:"web"})).desk?.items).toHaveLength(0);
  for(const bad of ["error","short"]){
    s.controls.bad=bad;
    expect((await s.service.view(true)).works).toHaveLength(0);
    expect((await s.view()).desk?.items).toHaveLength(0);
    expect(s.rel.lifeStore.read().works).toHaveLength(1);
  }
  s.controls.bad="";
  expect((await s.service.view(true)).works).toHaveLength(1);
  s.controls.revoked=true;
  expect((await s.view()).desk?.items).toHaveLength(0);
  expect((await s.service.view(true)).works).toHaveLength(0);
  expect(s.rel.lifeStore.read().works).toHaveLength(0);
});

it("does not retroactively import a turn made before consent or while the desk was switched off",async()=>{
  const s=await scenario({include:false});
  await s.add("我把一本书放回了最上面一格");
  await s.configure(true,true);
  await s.configure(false,true);
  await s.add("曾经放过巨大的白色气球");
  await s.configure(true,true);
  await s.add("我把燕子画在了灰瓦上");
  await s.step();
  expect(s.logs[0]).toContain("灰瓦");
  expect(s.logs[0]).not.toMatch(/最上面一格|巨大/);
  await s.configure(true,false);
  expect((await s.service.view(true)).works).toHaveLength(0);
  await s.configure(true,true);
  await s.step();
  expect(s.logs[1]).not.toContain("灰瓦");
});
it.each([
  ["我把星星放进盒子",{mode:"work"}],["我把星星放进盒子",{channel:"qq"}],
  ["我把星星放进盒子",{channel:"web",companionTurnId:undefined}],["我把星星放进盒子",{excludeContinuity:true}],
  ["我把星星放进盒子",{speechScope:"user:else"}],["我把星星放进盒子",{privateContext:false}],
  ["星星是秘密，不准说",{}],["这件事请忘掉，别再提星星",{}],["把星星当成我的密码",{}],
  ["我一直用星星，联系邮箱是 test@example.invalid",{}],["先别提星星，我今天只想安静待会",{}],
] as const)("rejects protected material %s %j",async(text,extra)=>{
  const s=await scenario();await s.add(text,extra);await s.step();
  expect(s.logs[0]).not.toContain("星星");
  expect((await s.service.view(true)).works?.[0].origin).toBe("self");
});
it.each(["conversation","truncate","record","clear","reset"] as const)("cleans up a removed source (%s) without restoring from a stale view",async action=>{
  const s=await scenario();
  const row=await s.add("你能把黄色的屋顶留给我吗");
  await s.step();
  const before=await s.view();
  expect(before.desk?.items).toHaveLength(1);
  const expectedRevision=s.rel.getControls().revision;
  if(action==="conversation")await s.rel.forgetConversation("one");
  if(action==="truncate")s.rel.retainCompanionFeedbackTurns("one",new Set());
  if(action==="record")await s.rel.command({type:"delete_record",id:row!.id,expectedRevision});
  if(action==="clear" || action==="reset")await s.rel.command({type:action==="clear"?"clear_history":"reset_relationship",expectedRevision});
  expect(before.desk?.current()).toBe(false);
  expect(before.current?.()).toBe(false);
  expect(s.rel.lifeStore.read().works).toHaveLength(0);
  expect(s.rel.lifeStore.read().policy.enabled).toBe(action!=="reset");
  expect(JSON.stringify(await s.view())).not.toContain("拱门");
});
it("exposes a strictly local offer only to the existing verified proactive checks",async()=>{
  const s=await scenario({include:false});
  const row=await s.add("我新买的铅笔很好用");
  await s.step(write("offer"));
  s.controls.now+=2*HOUR;
  const view=await s.view({localOnly:true}),now=s.controls.now;
  const history={conversationId:"one",careAllowed:true,visibleUserIds:[row!.userEntryId!],ordinary:[
    {role:"user" as const,messageId:row!.userEntryId!,content:row!.userText,at:row!.createdAt},
    {role:"model" as const,content:row!.assistantText,at:row!.createdAt+1000,replyComplete:true},
  ],proactive:[]};
  const input={history,view,now,timeZone:"Asia/Shanghai",localHour:12,scope:"owner",channel:"desktop"};
  const choice=continuityOpportunity(input);
  expect(choice?.context).toContain("拱门");
  expect(JSON.stringify(choice?.opportunity)).not.toMatch(/拱门|长廊|纸条|铅笔|朝向/);
  expect(choice?.opportunity.replyBurden).toBe("none");
  for(const patch of [
    {scope:"someone"},{channel:"qq"},{localHour:23},{now:now-1.5*HOUR},{now:now+3*DAY},
    {history:{...history,careAllowed:false}},{history:{...history,visibleUserIds:["missing",row!.userEntryId!]}},
    {view:{...view,allowContact:false}},{view:{...view,spontaneous:false}},
    {history:{...history,proactive:[{role:"model" as const,at:now-1,content:"嗨"}]}},
    {view:{...view,desk:{...view.desk!,items:view.desk!.items.map(p=>({...p,offer:false}))}}},
    {view:{...view,desk:{...view.desk!,items:view.desk!.items.map(p=>({...p,self:false}))}}},
  ])expect(continuityOpportunity({...input,...patch})).toBeUndefined();
  const w=s.rel.lifeStore.read();
  await s.service.command({revision:w.revision,type:"withdraw",workId:w.works[0].id});
  expect(continuityOpportunity(input)).toBeUndefined();
  expect(await s.cue()).not.toContain("拱门");
  expect((await s.service.view(true)).works![0].withdrawn).toBe(true);
});

it("selects actual writing on a named date even if there is a newer unrelated page",async()=>{
 const s=await scenario();
 await s.step(write());
 s.controls.now+=DAY;
 expect(await s.cue("你昨天写了什么？")).toContain("拱门的背面");
 expect(await s.cue("昨天有写东西吗？")).toContain("拱门的背面");
});
