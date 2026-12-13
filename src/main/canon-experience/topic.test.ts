import { describe, expect, it } from "vitest";
import { CYRENE_EPISODES } from "./episodes";
import { CYRENE_SOURCES } from "./sources";
import { episodeReference, renderStoryRecall, selectEpisodes } from "./topic";
import { CANON_CHAT_CASES } from "../../../scripts/verify/canon-experience-cases";

describe("source-bounded conversational recall", () => {
  it("validates the independent page and episode identifiers", () => {
    expect(new Set(CYRENE_EPISODES.map(e => e.id)).size).toBe(CYRENE_EPISODES.length);
    expect(CYRENE_SOURCES).toHaveLength(83);
    CYRENE_SOURCES.forEach((s, i) => {
      expect(s.page).toBe(i + 1);
      expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
    });
    for (const e of CYRENE_EPISODES) {
      expect(e.lines.length).toBeGreaterThan(0);
      expect(episodeReference(e)).toContain("《");
      expect(e.anchors.every(a => a.length >= 2 && a.split("+").every(Boolean))).toBe(true);
      expect(e.details.every(Boolean)).toBe(true);
    }
  });

  it.each(CANON_CHAT_CASES.map(c => [c.id, c.turns.map(x => x.text)] as const))("keeps recall appropriate across %s", (id, turns) => {
    for (let i = 1; i <= turns.length; i++) {
      const selected = selectEpisodes(turns.slice(0, i));
      if (!id.startsWith("RC")) expect(selected).toHaveLength(0);
      else {
        expect(selected.length).toBeGreaterThan(0);
        expect(selected.every(e => e.page === 48)).toBe(true);
      }
    }
  });

  it("keeps concrete details and uncertainty in different records, not a hypothetical shared gift", () => {
    const opening = "那次从村里出发你带了什么？";
    const selected = selectEpisodes([opening, "有偷偷塞给我的礼物？", "好吧，算了"]);
    expect(selected[0].id).toBe("packing");
    const rendered = renderStoryRecall(selected);
    expect(rendered).toContain("日记本");
    expect(rendered).toContain("没有证据表明送过礼物");
    expect(rendered).toContain("不同的人");
    expect(renderStoryRecall([])).toBe("");
  });
  it.each(["我今天煎蛋失败了", "换话题吧", "晚上吃什么？", "先不聊了", "我的快递到了", "那两个同事又找我了"])(
    "ends the topic when it changes to %s", text => {
      expect(selectEpisodes(["来古士的来历", text, "为什么？"])).toEqual([]);
    });
  it("allows a new anchor to replace a recently discussed episode", () => {
    const result = selectEpisodes(["来古士？", "村里出发之前，你的行李里有什么？"]);
    expect(result.map(e => e.id)).toEqual(expect.arrayContaining(["luggage", "packing"]));
    expect(result.some(e => e.id === "visitor")).toBe(false);
  });
  it("offers one ordinary story on a direct invitation and can continue with a different one", () => {
    const invitation = "今晚想听你讲讲在翁法罗斯的日常生活。";
    const one = selectEpisodes([invitation]);
    expect(one).toHaveLength(1);
    const two = selectEpisodes([invitation, "再讲一件吧？"]);
    expect(two).toHaveLength(1);
    expect(two[0].id).not.toEqual(one[0].id);
    expect(selectEpisodes([invitation, "现在说正事", "再讲一件吧？"])).toEqual([]);
    expect(selectEpisodes(["讲讲你的过去"])).toHaveLength(1);
    expect(selectEpisodes(["讲讲你小时候在哀丽秘榭的生活"])[0].perspective).toBe("见证");
    expect(selectEpisodes([invitation], {available: () => false})).toEqual([]);
    expect(selectEpisodes([invitation], {available: e => e.id === "trees"}).map(e=>e.id)).toEqual(["trees"]);
    for (const text of ["你在想什么呢", "想听你讲一件事", "说说你和我过去的事", "给我讲讲你过去写的代码",
      "想听我们认识那天你的回忆", "翁法罗斯", "再讲一个吧", "不想听你讲过去的故事了"]) {
      expect(selectEpisodes([text]), text).toEqual([]);
    }
  });
  it.each(["昨天我们部门跟那两位客户聊完，下一步呢", "我从我老家村子出发去上班", "不许笑", "给你准备礼物", "哎呀，是惊喜嘛",
    "好像有点时间不够", "昔涟，在不在呀", "那时候没想起来就算啦。", "我想去外面看看", "我把日记本落在办公室了"])(
    "doesn't let ambiguous words license canon in %s", text => expect(selectEpisodes([text])).toEqual([]));
  it.each(["早上从村里出发", "我给你准备了粉色的小礼物", "我又戳羊毛毡扎到手了", "那次行李没有托运",
    "我不想再听来古士的事了", "先别说开拓者的行李", "先不聊这个了", "我家狗叫迷糊，还叫小咪", "先这样", "好啦", "你吃饭了吗",
    "那两个天才同事太离谱了", "今晚上出发前想给你个惊喜", "我想送你一套水晶卡牌", "先不提了，睡觉吧"])(
    "does not import a historical scene on a stop or real-world cue: %s", text => {
      expect(selectEpisodes(["你和来古士见过吗", text, "再说说？"])).toEqual([]);
    });
  it.each([
    ["迷迷为什么会埋怨赛飞儿害大家被误会？", "misunderstood"],
    ["对白厄说未来要放上天秤，是什么意思？", "future-weight"],
    ["长夜问如何理解时，你说的第一步是什么？", "first-step"],
    ["那次开拓者的行李里有什么", "luggage"],
    ["迷迷和小蝶做羊毛毡的那次呢", "felt"],
    ["当时三月七为什么没听你的话回家", "door"],
    ["说说你给白厄的神谕牌", "saviour-card"],
    ["你跟白厄聊占卜的时候信不信那些结果", "cards"],
    ["迷迷在辩论会上借书的事还记得吗", "books"],
    ["说说留在一页永恒的粉色礼物", "pink-note"],
    ["三千万世你都记得吗", "million"],
    ["记忆的花收到的名字是什么", "pen-name"],
    ["那只停在麦穗上的若虫呢", "nymph"],
    ["那个粉色小虫的外号", "pink"],
    ["谁给你唱过倒着的音阶，往昔的涟漪吗", "scales"],
    ["黑塔知道你为了选择哀伤吗", "grief"],
    ["第一次写诗时昔涟这个笔名是什么来历", "pen-name"],
  ])("retrieves the right perspective for %s", (text, id) => {
    const selected = selectEpisodes([text]);
    expect(selected.map(e => e.id)).toContain(id);
    expect(selectEpisodes([text, "你当时呢？", "说详细点"]).map(e => e.id)).toContain(id);
  });
  it.each([
    ["在圣城你是怎么想到用洗澡来掩饰的？","bath"],
    ["那时海瑟音的请求关系到凯撒，怎么回的？","decision"],
    ["往昔的涟漪说起种子长成大树，你先关心什么呀？","poem"],
    ["初见三月的时候，你们对粉头发怎么看？","door"],
    ["那时候你看着碎片，对打开入口有把握吗？","mem-brave"],
    ["开拓者离开时，你怎么把答应我的话咽回去了？","farewell"],
  ])("uses several independent clues in a paraphrase: %s", (s,id)=>{
    expect(selectEpisodes([s]).map(e=>e.id)[0]).toEqual(id);
    expect(selectEpisodes([s], {available:e=>e.id!==id}).some(e=>e.id===id)).toBe(false);
  });

  it("does not count a repeated word as several clues or carry a single matching character into daily life",()=>{
    for (const text of ["你记得你当时有把握有把握有把握吗？", "你那时面对的就是记忆吗？",
      "开拓者开拓者，那个叫什么来着？", "你有见过大树吗？", "你知道谁在找我吗？",
      "你还记得我昨天在地铁站看见白厄的海报吗？"]) {
      expect(selectEpisodes([text]),text).toEqual([]);
    }
    for(const past of ["说说你跟往昔的涟漪道别时的事。", "你以前怎么取了昔涟这个笔名？",
      "赞达尔说你是粉色小虫吗？", "你当时怎样守住开拓者的秘密的？"]) {
      expect(selectEpisodes([past]),past).not.toEqual([]);
      for(const next of ["话说，你的手机用得还习惯吗？","我想给自己的散文集想个笔名。","我刚学着织了条围巾，又拆了。",
        "我想剪个短发，又担心打理不好。","你打球习惯左手还是右手？","我不希望你再提这个。"]) {
        expect(selectEpisodes([past,next]),past+next).toEqual([]);
      }
    }
  });

  it("retains the topic for reactions to a scene but not a new story about the speaker",()=>{
    const question="聊聊和万敌一起修复塔楼时的事，迷迷。";
    expect(selectEpisodes([question,"听他改口以后，你还满意吗？"])[0]?.id).toBe("squirrel");
    expect(selectEpisodes([question,"我刚才收拾箱子时看到了照片，后来又放回去了。"])).toEqual([]);
    expect(selectEpisodes([question,"我不想让你再讲这件事了。","后来呢？"])).toEqual([]);
  });

  it("retains the action when a question omits the participants and leaves room for real life",()=>{
    const personal="跟开拓者复习历史时怎么把人叫醒的？";
    const past="你还有给白厄看神谕牌的那次记忆吗？";
    const above=selectEpisodes([past]);
    expect(above[0]?.id).toBe("saviour-card");
    for(const next of ["决定之前，心里还紧张吗？","当面说出口以后，有没有松一口气？",
      "是他的眼神让你看出来的吗？","那张牌还在吗？"]) {
      expect(selectEpisodes([past,next]).map(e=>e.id),next).toContain("saviour-card");
    }
    for(const next of ["对了，你最近还看书吗？","你平时听到不熟的歌会跟着哼吗？","我在看开拓者和白厄的周边。",
      "我看见一张白厄的神谕牌同人图。","对了，最近有没有听到新歌？","你觉得白厄的配队怎么选？"]) {
      expect(selectEpisodes([past,next]),next).toEqual([]);
      expect(selectEpisodes([past,next,"后来呢？"])).toEqual([]);
    }
    expect(selectEpisodes([personal,"对了，那时候你说要用什么魔法？"])[0]?.id).toBe("wake");
  });

  it("does not merge gifts or guess that something was delivered", () => {
    const old = selectEpisodes(["从哀丽秘榭出发带的行李", "那份礼物呢？", "你忘了？"]);
    expect(old.map(e => e.id)).toContain("packing");
    expect(old.map(e => e.id)).not.toContain("pink-note");
    const later = selectEpisodes(["从哀丽秘榭出发带的行李", "我是说一页永恒里的那段留言"]);
    expect(later.map(e => e.id)).toEqual(["pink-note"]);
    expect(selectEpisodes(["白厄要的那张神谕牌", "那份礼物呢？"])[0].id).toBe("saviour-card");
  });
});

describe("listening for a change of focus within the same story",()=>{
  const opening="刚回到哀丽秘榭时，你对来古士有几分把握？";
  const request="我还以为你把全部的事都记得呢。";
  it.each([
    "你当时真的什么都记得吗？","你记得那三千万个轮回里所有的事？",
    "你的记忆那个时候完整吗？",request,"那时候你真正记得哪些事呀？",
  ])("can go from someone else's secret to the limits of her own memory: %s",q=>{
    const selected=selectEpisodes(["来古士当时到底什么来头？",q]);
    expect(selected[0]?.id).toBe("fragments");
    const next=selectEpisodes(["来古士当时到底什么来头？",q,"那就挑一点还记得的讲给我听。"]);
    expect(next[0]?.id).toBe("fragments");
    const prompt=renderStoryRecall(next,q);
    expect(prompt).toContain("三千万");
    expect(prompt).toContain("零星");
    expect(prompt).not.toContain("PhiLia");
  });
  it("requires the right story before expanding to another recollection",()=>{
    for(const turns of [[request],["我给你看过一张图。",request],["跟我讲讲小蝶和迷迷戳羊毛毡那次。",request],
      [opening,"先别说这个",request],["来古士？","把项目的日志发给同事啦",request]]) {
      expect(selectEpisodes(turns).some(e=>e.id==="fragments")).toBe(false);
    }
    expect(selectEpisodes(["来古士？",request],{available:e=>e.id==="visitor"}).map(e=>e.id)).not.toContain("fragments");
    expect(selectEpisodes(["来古士？","那个假名你还记得吗？"])[0]?.id).toBe("visitor");
  });
  it("keeps the consequence in the original prediction, and the list in the decision",()=>{
    const forecast=renderStoryRecall(selectEpisodes(["那次和天外两位聊的时间还剩多少来着？"]));
    expect(forecast).toContain("自我加冕");
    expect(forecast).toContain("预测");
    const list=renderStoryRecall(selectEpisodes(["村子出发前的行李带了什么？"]));
    expect(list).toContain("决定只带");
    expect(list).toContain("没有证据表明送过礼物");
  });
  it("opens with one moment, answers a specific follow-up and doesn't ask for more on a soft close",()=>{
    const ask="想听你讲讲那次从村子出发的事。";
    const first=selectEpisodes([ask]);
    expect(first.length).toBeGreaterThan(1);
    expect(renderStoryRecall(first,ask).match(/〔/gu)).toHaveLength(1);
    const detail="你最后带上哪些东西了呀？";
    expect(renderStoryRecall(selectEpisodes([ask,detail]),detail)).toContain("日记本");
    expect(renderStoryRecall(first,"想不起就算啦，随口问的。")).toContain("不追问");
    expect(renderStoryRecall(first,"没事的，那到底带上了些什么啊？")).toContain("日记本");
  });
});

describe("following an earlier branch of a conversation",()=>{
  const a="回到哀丽秘榭时你们对来古士知道多少？",b="村里出发那次，准备了什么行李？";
  const recall="回到刚才那个假名，这件事你有多大把握？";
  it("moves to a second subject without a topic reset and can go back again",()=>{
    const x="来古士的真实身份呢？";
    const y="接着到偷偷练祷言的角落报平安，当时你怎么挑中的？";
    expect(selectEpisodes([x,y])[0]?.id).toBe("courtyard");
    expect(selectEpisodes([x,y,recall])[0]?.id).toBe("visitor");
    expect(selectEpisodes([a,b,recall])[0]?.id).toBe("visitor");
    expect(selectEpisodes([b,a,"说回那份惊喜，开拓者当时偷看了吗？"])[0]?.id).toBe("packing");
  });
  it("does not move to a different chapter just because one participant has the same name",()=>{
    const first="最初那次，来古士为什么还要向你们解释，明明冷眼旁观就可以了？";
    const second="那白厄在下一轮找到草堆上的小昔涟，应该和她说些什么呢？";
    expect(selectEpisodes([first,second])[0]?.id).toBe("grass");
    expect(selectEpisodes([first])[0]?.id).toBe("question");
    expect(selectEpisodes([first,second,"再说回刚才来古士的反应，他有回答吗？"])[0]?.id).toBe("question");
    expect(selectEpisodes([first,"村中说起那个假名，来古士的来历呢？"])[0]?.id).toBe("visitor");
  });
  it("cannot recover a topic through a stop, a non-story interlude or unavailable material",()=>{
    for(const stop of ["先不聊这个了","我家小猫睡着了","换话题","别剧透","去开会了"]) {
      expect(selectEpisodes([a,stop,b,recall]).map(t=>t.id)).not.toContain("visitor");
    }
    expect(selectEpisodes([a,b,recall],{available:e=>e.id!=="visitor"}).map(t=>t.id)).not.toContain("visitor");
    for(const newUse of ["说回我自己，刚才注册游戏用了假名", "那我公司的同事也喜欢起假名呢", "我当时想的是今天吃什么"]) {
      expect(selectEpisodes([a,b,newUse])).toEqual([]);
    }
  });
});
