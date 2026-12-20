import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConversationDatabase } from "../../storage/conversation-database-client";
import { createCompanionSourceAuthority } from "../companion-source-authority";
import { RelationshipLogStore, type RelationshipTurnInput } from "../relationship-log-core";
import type { CompanionSourceAuthority } from "../../../shared/companion-sources";
import { personalContinuityPrompt, type ContinuityRequest } from "./view";

describe("continuity from current visible conversation pairs", () => {
  let root: string, file: string, store: RelationshipLogStore, authority: CompanionSourceAuthority;
  const userText = "我给你准备了个东西，暂时不能告诉你。";
  const assistantText = "你这样一说，我更好奇了。";
  const db = () => getConversationDatabase(root);
  const bind = () => { authority = createCompanionSourceAuthority(root); store = new RelationshipLogStore(file, { sourceAuthority: authority }); };
  beforeEach(()=>{
    root = fs.mkdtempSync(path.join(os.tmpdir(),"cyrene-pair-"));
    file = path.join(root,"relationship-log.json");
    bind();
  });
  afterEach(async ()=>{
    await db().close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  const request = (overrides: Partial<ContinuityRequest> = {}): ContinuityRequest => ({
    conversationId:"first", scope:"owner", channel:"desktop", memory:true, now:Date.now(), ...overrides,
  });
  const view = (overrides: Partial<ContinuityRequest> = {}) => store.getContinuity(request(overrides));
  async function append(turn = "t", patch: Partial<RelationshipTurnInput> = {}, extra: Record<string,unknown> = {}) {
    const conversationId = patch.conversationId ?? "first";
    await db().call("transcript.append", conversationId, { id:"user-"+turn, turnId:turn, kind:"user", revision:1,
      at:Date.now(), payload:{text:patch.userText ?? userText} });
    await db().call("transcript.append", conversationId, { id:"answer-"+turn, kind:"assistant", at:Date.now(),
      payload:{role:"assistant", content:patch.assistantText ?? assistantText}, ...extra });
    return store.recordTurn({ mode:"chat", channel:"desktop", privateContext:true, speechScope:"owner", conversationId, companionTurnId:turn,
      sourceEventId:"answer-"+turn, userText, assistantText, cyreneFeeling:"平静", ...patch });
  }
  it("reconstructs a linked episode after restart and drops a forgotten bridge on the next read",async()=>{
    const history=["我把旧相机取名叫小枫。","我今天洗了衣服。","小枫的镜头卡住了，送去一家店，店名是蓝桥。","蓝桥说已经修好了，花了两天。"];
    const records=[];
    for(const [i,text] of history.entries()) records.push(await append("tr"+i,{userText:text,assistantText:"哦。"}));
    await db().close();
    bind();
    const find=async()=>personalContinuityPrompt(await view(),"还记得那台相机后来怎么样了吗？","first",Date.now());
    expect(await find()).toContain("花了两天");
    await store.command({type:"delete_record",id:records[2]!.id,expectedRevision:store.getControls().revision});
    expect(await find()).not.toContain("花了两天");
    expect((await view()).turns).toHaveLength(3);
  });
  it("survives restart with a traceable answer, while keep_user invalidates only the old response", async ()=>{
    await append();
    await db().close();
    bind();
    const initial = await view();
    expect(initial.turns).toMatchObject([{assistant:assistantText,user:userText,conversation:"first"}]);
    expect(personalContinuityPrompt(initial, "还好奇吗？", "first", Date.now())).toContain(userText);
    await db().call("transcript.append", "first", { id:"retry",kind:"turn_rewind",turnId:"t",at:Date.now(),
      payload:{anchorUserTurnId:"t",disposition:"keep_user",reason:"regenerate"} });
    expect(await authority.checkMany([{conversationId:"first",userTurnId:"t"}])).toMatchObject([{state:"active"}]);
    expect((await view()).turns).toEqual([]);
    await db().call("transcript.append","first",{ id:"answer-new",kind:"assistant",at:Date.now(),payload:{role:"assistant",content:"好。"} });
    expect((await view()).turns).toEqual([]);
  });
  it("reconstructs a shared shorthand only while both exact sources remain visible after restart",async()=>{
    await store.updatePreferences({relationshipMode:"partner",recordHistory:true,learnConversationStyle:true});
    const a=await append("sign",{userText:"给我们的小剧场起个名吧。",assistantText:"我想叫它「半块月亮」。"});
    await append("yes",{userText:"好喜欢半块月亮，窗户也只开一半。",assistantText:"剩下那半留给明天。"});
    const cue=async()=>personalContinuityPrompt(await view(),"咱们又去半块月亮吧。","first",Date.now());
    await db().close(); bind();
    expect(await cue()).toContain("我想叫它「半块月亮」");
    expect(await cue()).toContain("窗户也只开一半");
    const cached=await view();
    await store.command({type:"delete_record",id:a!.id,expectedRevision:store.getControls().revision});
    expect(cached.current?.()).toBe(false);
    expect(await cue()).not.toContain("我想叫它「半块月亮」");
  });
  it.each(["edit","delete","record","history","userForget","assistantForget","broken"] as const)("blocks stale pairs after %s",async method=>{
    const session = await db().call<{id:string}>("chats.createSession",{ mode:"chat" });
    const conversationId = session.id;
    const record = await append("t",{conversationId});
    expect((await view({conversationId})).turns).toHaveLength(1);
    switch (method) {
      case "edit":
        await db().call("transcript.append",conversationId,{id:"edit",kind:"turn_rewind",turnId:"t",revision:2,at:Date.now(),
          payload:{anchorUserTurnId:"t",disposition:"replace_user",reason:"edit",replacementUser:{text:"没有这回事。"}}});
        break;
      case "delete": await db().call("chats.deleteSession",conversationId); break;
      case "record": await store.command({type:"delete_record",id:record!.id,expectedRevision:store.getControls().revision}); break;
      case "history": await store.command({type:"clear_history",expectedRevision:store.getControls().revision}); break;
      case "broken": fs.writeFileSync(path.join(root,"memory.json"),"incomplete"); break;
      default:
        fs.writeFileSync(path.join(root,"memory.json"),JSON.stringify({ forgetting:{
          [method==="userForget"?"sourceKeys":"derivedSourceKeys"]:[JSON.stringify([conversationId,method==="userForget"?"user-t":"answer-t"])]
        }}));
    }
    expect((await view({conversationId})).turns).toEqual([]);
    await db().close();
    bind();
    expect((await view({conversationId})).turns).toEqual([]);
  });
  it("keeps recommendations tied to their recipient even after an identity link, with no retroactive sharing", async()=>{
    const scope="peer:wechat-user";
    const target = {scope,channel:"wechat" as const};
    await append("a",{channel:"wechat",speechScope:scope});
    expect((await view()).turns).toHaveLength(0);
    expect((await view(target)).turns).toHaveLength(1);
    expect((await view({...target,conversationId:"another"})).turns).toEqual([]);
    await store.updatePreferences({conversationContinuity:"recipient",learnPrivateExpressions:true});
    await append("b",{channel:"wechat",speechScope:scope,mode:"work"});
    const elsewhere = await view({...target,conversationId:"another"});
    expect(elsewhere.turns).toHaveLength(1);
    expect(elsewhere.turns[0].id).toContain("answer-b");
    expect((await view({...target,conversationId:"another",localOnly:true})).turns).toEqual([]);
    expect(personalContinuityPrompt(elsewhere,"无聊","another",Date.now())).toBe("");
    expect(personalContinuityPrompt(elsewhere,"你还记得我说的惊喜吗？","another",Date.now())).toContain("另一次");
    for (const override of [{channel:"qq" as const},{scope:"owner"},{scope:"peer:another-user"},{scope:""},{memory:false}]) {
      expect((await view({...target,...override})).turns).toEqual([]);
    }
  });
  it("excludes hidden replies, user-only feedback, task turns, groups and cross-history runs",async()=>{
    await append("private", {}, {payload:{role:"assistant",content:assistantText,visibility:"internal"}});
    await append("derived", {}, {historySourcesIncomplete:true});
    await append("public", {privateContext:false});
    await append("task", {mode:"work"});
    await append("no", {companionTurnId:undefined});
    await append("noScope", {speechScope:undefined});
    await append("uncertain", {sourceEventId:undefined});
    await append("disabled", {excludeContinuity:true});
    expect((await view()).turns).toEqual([]);
    await append("normal");
    expect((await view()).turns).toHaveLength(1);
  });
  it("reconstructs a shared reply only from opted-in and still visible days",async()=>{
    const match={userText:"小船靠岸啦",assistantText:"码头亮灯♪"};
    const day=86_400_000, start=Date.now()-8*day, date=vi.spyOn(Date,"now").mockReturnValue(start);
    const answer=async(conversationId="first")=>personalContinuityPrompt(await view({conversationId}),"小船靠岸",conversationId,Date.now(),"UTC");
    try {
      await store.updatePreferences({conversationContinuity:"recipient",learnConversationStyle:false,learnPrivateExpressions:false});
      await append("off",match);
      date.mockReturnValue(start+day);
      await store.updatePreferences({learnConversationStyle:true});
      await append("local",match);
      expect(await answer()).not.toContain("码头亮灯");
      await store.updatePreferences({learnPrivateExpressions:true});
      date.mockReturnValue(start+2*day);
      await append("share",match);
      expect(await answer()).toContain("码头亮灯");
      expect(await answer("another")).not.toContain("码头亮灯");
      date.mockReturnValue(start+3*day);
      await append("share2",match);
      await db().close(); bind();
      expect(await answer("another")).toContain("码头亮灯");
      await store.updatePreferences({learnPrivateExpressions:false});
      expect(await answer("another")).not.toContain("码头亮灯");
      await store.updatePreferences({learnConversationStyle:false});
      expect(await answer()).not.toContain("码头亮灯");
      await store.updatePreferences({learnConversationStyle:true,learnPrivateExpressions:true});
      const old=await view({conversationId:"another"});
      await db().call("transcript.append","first",{id:"edit-response",kind:"turn_rewind",turnId:"share2",at:Date.now(),
        payload:{anchorUserTurnId:"share2",disposition:"keep_user",reason:"regenerate"}});
      expect(await answer("another")).not.toContain("码头亮灯");
      await store.command({type:"clear_history",expectedRevision:store.getControls().revision});
      expect(personalContinuityPrompt(old,"小船靠岸","another",Date.now(),"UTC")).toBe("");
      expect(await answer()).toBe("");
    } finally {date.mockRestore();}
  });
  it("requires both original texts, not just a pair of real message ids", async () => {
    await append("forged-answer", {}, { payload: { role: "assistant", content: "其实不知道。" } });
    await append("truncated", { userText: userText.repeat(48) + "不过还是取消吧。" });
    await append("wrong-user", { userText: "", assistantText });
    await db().call("transcript.append", "first", { id:"u4", turnId:"t4", kind:"user", revision:1,
      at:Date.now(), payload: {text:"这是别人的礼物。"} });
    await db().call("transcript.append", "first", { id:"a4", kind:"assistant", at:Date.now(),
      payload:{role:"assistant", content:assistantText} });
    await store.recordTurn({mode:"chat", channel:"desktop", privateContext:true, speechScope:"owner",
      conversationId:"first", companionTurnId:"t4", sourceEventId:"a4", userText, assistantText, cyreneFeeling:"平静"});
    expect((await view()).turns).toEqual([]);
    await append("whitespace", { userText: "你看，\n  我给你准备了个东西。" });
    expect((await view()).turns.map(t => t.user)).toEqual(["你看， 我给你准备了个东西。"]);
  });
  it("preserves a gap when a user turn between verified pairs is absent from the relationship log",async()=>{
    await append("a",{userText:"咱俩接龙写个故事，第一句我来。小熊长了一双翅膀。",assistantText:"它却一头扎进了湖里。"});
    await append("x",{userText:"给另一篇诗收个尾。",assistantText:"好呀。"});
    await append("b",{userText:"结尾换成「两朵橘子花」。",assistantText:"那年秋天，开了两朵橘子花。"});
    fs.writeFileSync(path.join(root,"memory.json"),JSON.stringify({forgetting:{
      sourceKeys:[JSON.stringify(["first","user-x"])]
    }}));
    await db().close();
    bind();
    const selected=await view();
    expect(selected.turns.map(t=>t.position)).toEqual([0,2]);
    const prompt=personalContinuityPrompt(selected, "咱俩上次接龙写的小熊故事，结尾还记得吗？", "first", Date.now());
    expect(prompt).toContain("翅膀");
    expect(prompt).not.toContain("橘子花");
  });
  it("persists controls, invalidates a prepared answer and never imports the off period on reactivation",async()=>{
    const rev = store.getControls().learningRevision;
    await append();
    const previous = await view();
    expect(previous.current!()).toBe(true);
    await store.updatePreferences({storyRecall:false,conversationContinuity:"off"});
    expect(previous.current!()).toBe(false);
    expect(store.getControls().learningRevision).toBeGreaterThan(rev);
    await append("disabled");
    bind();
    expect(await view()).toMatchObject({storyRecall:false,turns:[]});
    await store.updatePreferences({storyRecall:true,conversationContinuity:"conversation"});
    expect((await view()).turns).toHaveLength(1);
    await store.updatePreferences({paused:true});
    expect(await view()).toMatchObject({enabled:false,storyRecall:false,turns:[]});
    await store.updatePreferences({paused:false,recordHistory:false});
    expect(await view()).toMatchObject({storyRecall:true,turns:[]});
    await expect(store.updatePreferences({conversationContinuity:["recipient"] as never})).rejects.toThrow();
    await expect(store.updatePreferences({storyRecall:"yes" as never})).rejects.toThrow();
  });
  it("fails closed for incomplete batches, untrusted sources and settings changes during a read",async()=>{
    await append();
    for(const checkPairs of [undefined,async()=>[],async()=>{throw Error("unavailable");},async()=>{
      await store.updatePreferences({conversationContinuity:"off"});
      return [{position:0}];
    }]){
      const other = new RelationshipLogStore(file,{sourceAuthority:{checkMany:authority.checkMany,checkPairs}});
      expect((await other.getContinuity(request())).turns).toEqual([]);
    }
  });
});
