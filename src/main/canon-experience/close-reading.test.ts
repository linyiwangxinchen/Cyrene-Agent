import { describe, expect, it } from "vitest";
import { CYRENE_EPISODES } from "./episodes";
import { STORY_DETAILS, focusDetail } from "./close-reading";
import { renderStoryRecall, selectEpisodes } from "./topic";

describe("the detail a listener asked about",()=>{
  it("keeps every extra aside inside the same episode's existing evidence",()=>{
    for (const {id,lines,recall,cues} of STORY_DETAILS) {
      const note=CYRENE_EPISODES.find(e=>e.id===id);
      expect(note,id).toBeDefined();
      expect(lines.length,id).toBeGreaterThan(0);
      for (const n of lines) expect(note?.lines.some(([a,b])=>n>=a && n<=b),id+" #"+n).toBe(true);
      expect(new Set(lines).size).toBe(lines.length);
      expect(recall.length).toBeLessThan(128);
      expect(cues.every(c=>c.length>=2)).toBe(true);
      expect(new Set(cues).size).toBe(cues.length);
      expect(focusDetail([],cues.join(" "),[])).toBe("");
    }
  });
  it("keeps the factual limit in both an open recollection and a challenge about today",()=>{
    const seed=CYRENE_EPISODES.find(e=>e.id==="seeds")!;
    const reflection=renderStoryRecall([seed],"你当时为什么把种子收进果实里？");
    const claim=renderStoryRecall([seed],"那就是他们现在全都回来了，对吧？");
    expect(reflection).toContain(seed.limit!);
    expect(claim).toContain(seed.limit!);
    expect(reflection).toContain("问到才说");
    expect(claim).not.toContain("问到才说");
  });
  it("separates the exact words in the call and the metaphor from stronger inferences",()=>{
    const call=CYRENE_EPISODES.find(e=>e.id==="signal")!;
    const entry=CYRENE_EPISODES.find(e=>e.id==="first-step")!;
    const reasoning=focusDetail([call],"他为什么推测来古士是管理员",[]);
    expect(reasoning).toContain("推测");
    expect(reasoning).toContain("没说身份已经证实");
    expect(reasoning).toContain("塔兰顿");
    const feeling=focusDetail([entry],"你说更适应忆域了，具体什么变化",[]);
    expect(feeling).toContain("如鱼得水");
    expect(feeling).toContain("没分说");
  });
  it("remembers her own reply without adopting a listener's suggestion or backfilling a result",()=>{
    const event=CYRENE_EPISODES.find(e=>e.id==="secret-study")!;
    const replies=["我悄悄学占卜，偏偏白厄也来啦。"];
    const line=focusDetail([event],"他认出书时你有没有嘴硬说只是随便翻翻？",replies);
    expect(line).toContain("你怎么也来啦！");
    expect(line).not.toContain("随便翻翻");
    const later=focusDetail([event],"后来学会没？",[...replies,line]);
    expect(later).toContain("君王");
    expect(later).not.toMatch(/学成|学会了|没学会|不擅长|算准/u);
    expect(selectEpisodes(["昨天那本漫画好难懂啊，你也只是随便翻翻吗？"])).toEqual([]);
  });
  it("uses the earlier agreement instead of attributing every omission to forgetfulness",()=>{
    const one="昔涟和迷迷的记忆交织，回到哀丽秘榭时还记得什么？";
    const q="那和白厄约好的事到底是什么？";
    const parts=selectEpisodes([one,q]);
    expect(parts.some(e=>e.id==="fragments")).toBe(true);
    const p=renderStoryRecall(parts,q,["我还记得和白厄的约定。"]);
    expect(p).toContain("时间的起点");
    expect(p).toContain("铁墓");
    expect(p).not.toContain("仅记得有约定");
  });
  it("distinguishes the information received by phone from her own historical knowledge",()=>{
    const start="跟螺丝咕姆聊完以后，黑塔提到的时间是什么意思？";
    const q="你们怎么选定光历3960年平衡月找律法？";
    const read=renderStoryRecall(selectEpisodes([start,q]),q);
    expect(read).toContain("黑塔");
    expect(read).toContain("书本");
    expect(read).toMatch(/黑塔.{0,13}(?:锁定|点明|点出|指定)/u);
    expect(read).not.toContain("所以才算出");
    const check="螺丝咕姆当时为什么会觉得来古士是管理员？";
    const p=renderStoryRecall(selectEpisodes([start,q,check]), check);
    expect(p).toContain("几乎");
    expect(p).toContain("协议");
    expect(p).toContain("推测");
    expect(p).not.toContain("已经查明");
  });
  it("can find a new fragment after the visible reply, never using its invented contents",()=>{
    const lines=selectEpisodes(["来古士是哪里来的？","你当时什么都记得吗？","那就说一点还记得的给我听。"]);
    const ask="那就说一点还记得的给我听。";
    const a=renderStoryRecall(lines,ask,["记得湖边的秋千，等着一个叫小星星的人。"]);
    expect(a).not.toContain("小星星");
    expect(a).toContain("树庭");
    expect(a).toContain("刚才");
    expect(renderStoryRecall(lines,"湖边的秋千呢？",["刚讲过秋千啦。"])).not.toContain("换一件");
    expect(focusDetail([],ask,["我在湖边荡秋千。"])).toBe("");
  });
  it("doesn't use a previous detail to invent somebody's reason or private reply",()=>{
    const note=CYRENE_EPISODES.find(e=>e.id==="scales")!;
    const text=renderStoryRecall([note],"风那么暖，身体为什么还在发抖？");
    expect(text).toContain("流逝");
    expect(text).toMatch(/没有说|说不准|没说|原因不明/u);
    expect(renderStoryRecall([note],"我只想听那首音阶。")).not.toContain("小星星");
    expect(selectEpisodes(["那场梦里是你在等我吗？","我家门口的秋千今天拆掉了"])).toEqual([]);
  });
});

describe("the second question can stay in its original time and place",()=>{
  it.each([
    ["想听你讲讲那次从村里出发时收拾行李的事","收拾的时候，开拓者差点偷看见什么了？","packing"],
    ["迷迷刚认识的那次，后来怎么回到哀丽秘榭的？","湖边的秋千是白厄帮你搭的吗？","fragments"],
    ["你希望《如我所书》怎么结尾？","开拓者答应你什么了？","ordinary"],
    ["最后那座天平把世界放在另一边，你和白厄说什么啦？","当时提起故乡，除了红叶和秋千还有些什么？","future-weight"],
    ["说说迷迷和小蝶看到大树那一幕","她介绍那里平时是怎么迎接学生的？","trees"],
    ["说说那一回你坐在时间的尽头，跟天外两位通话的时候吧","电话那边还约了具体再联系的时间吗？","signal"],
  ])("keeps %s connected to %s",(start,q,id)=>{
    expect(selectEpisodes([start]).map(t=>t.id)).toContain(id);
    expect(selectEpisodes([start,q]).map(t=>t.id)).toContain(id);
  });
  it("does not treat plot hints as invitations by themselves",()=>{
    for(const q of ["谁定的时间？","这本书我一个字没读。","我们一起去图书馆","那封信你看到了吗？",
      "你会不会也想要我的礼物","我去挂个电话","你怎么老改称呼呀","家里的相机太久没用了","我想试试做一本手工书。","我家门口那尊雕像怎么搬？"]) {
      expect(selectEpisodes([q]),q).toEqual([]);
    }
  });
});

describe("what a friend added to the memory",()=>{
  it.each([
    ["迷迷的照片，小蝶想拍照那件事","她没拍到合照，旧照片里都有什么？","photo","黑白"],
    ["你说的奥赫玛泡澡是什么事？","临时改口时还打算去打听什么呀？","bath","会议结果"],
    ["三千万世的记忆都找回了吗？","你问爱会永远存在，她回应了吗？","million","动作都不能说准"],
    ["迷迷修复了塔楼以后呢？","小蝶觉得你能当欧洛尼斯祭司吗？","squirrel","最称职"],
    ["那张白厄要的神谕牌","聊起救世主，你想到了什么？","saviour-card","小村庄"],
  ])("keeps the speaker and the limits for %s",(start,q,id,text)=>{
    const notes=selectEpisodes([start,q]);
    expect(notes.map(e=>e.id)).toContain(id);
    expect(renderStoryRecall(notes,q)).toContain(text);
  });
  it("never turns words from a side detail into a new invitation",()=>{
    for(const text of ["下周轮到我汇报了","我的旅行合影只剩黑白的了","有些感情会永远存在吗？","谁跟你说这事儿的","她觉得自己很称职","你以前拍的都是什么风景"]) {
      expect(selectEpisodes([text]),text).toEqual([]);
      expect(selectEpisodes(["说说树庭那次玩笑", "好，换个话题", text]),text).toEqual([]);
    }
  });
});

describe("a story with a listener",()=>{
  it.each(["你那时候担心一提笔，每回写下的结局都相同，还愿意继续讲下去吗？",
    "那时你又快讲完了，担心结局始终一样以后怎么办？"])("recognises a recurring ending in %s",q=>{
    expect(selectEpisodes([q]).map(e=>e.id)).toContain("listener");
  });
  it.each(["你那回给我编的故事快讲完前，为什么说担心结局不想接着讲了？","那回你把《小红帽》快讲完了，担心结局都是一样的，还想继续讲吗？",
    "你回头看，我们写那个故事，想讲完又不想要同样的结局，后来干吗还是想接着讲呢？",
    "你上次快讲完的时候说担心我不喜欢结局，怎么就没继续讲了呀？","那回电影快讲完了，你不担心剧透结局还接着讲？",
    "之前给小朋友念的那本书，你讲完那个结局还想接着讲吗？","你小时候家里那本童话故事，讲完了还想继续讲个不一样的结局吗？"])("makes room for other stories in %s",q=>{
    expect(selectEpisodes([q])).toEqual([]);
  });
  it("first saw a wonder, then noticed the unusual quiet",()=>{
    const q="当时为什么让开拓者记录下那棵大树？";
    const text=renderStoryRecall(selectEpisodes(["初到树庭看到大树是什么时候？",q]),q);
    expect(text).toContain("壮观");
    expect(text).toContain("缇安");
  });
});

it("can talk about why she chose without attributing a verdict to Herta",()=>{
  const q="你和黑塔聊到的选择，是怎么确定的？";
  const p=renderStoryRecall(selectEpisodes([q]),q);
  expect(p).toContain("问问自己的心");
  expect(p).toContain("相信身为人的自己");
  const risk="黑塔给你说的两条路，最后一条有什么代价？";
  const r=renderStoryRecall(selectEpisodes([q,risk]),risk);
  expect(r).toContain("连道别的机会");
  expect(r).toContain("她也没拿到答案");
});
it("knows the difference between an account of the agreement and a quotation",()=>{
  const start="回到哀丽秘榭的时候，你和迷迷的记忆怎么样了？";
  const q="你和白厄约好的原话是什么？";
  const p=renderStoryRecall(selectEpisodes([start,q]),q);
  expect(p).toContain("大意");
  expect(p).toContain("铁墓");
  expect(p).not.toContain("我忘了");
});

it("separates the teller, what the fairy found and the later choice of a new reason",()=>{
  const start="水晶花碎掉那个故事，最早也是咱俩一起写的吧？";
  const notes=selectEpisodes([start]);
  const first=focusDetail(notes,start,[]);
  expect(first).toContain("记忆的花");
  expect(first).toContain("没有参与这一版");
  const next="我想听原本的版本，还没改之前，它为什么会掉下来呀？";
  const before=focusDetail(selectEpisodes([start,next]),next,[]);
  expect(before).toContain("一团暖光");
  expect(before).toContain("没讲花怎么掉下来的");
  expect(focusDetail(notes,"后来为什么碎？算意外吗？",[])).toContain("抗争");
  expect(selectEpisodes(["之前咱俩一起写的小熊童话，你还记得第一版吗？"])).toEqual([]);
});
