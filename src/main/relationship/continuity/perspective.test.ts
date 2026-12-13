import {describe,expect,it} from "vitest";
import { DAY, HOUR, type SharedTurn } from "./shared";
import {personalContinuityPrompt} from "./view";
import {projectSelf} from "./self";

const now=Date.parse("2026-11-22T21:00:00+08:00");
const pair=(h:number,user:string,assistant:string,conversation="desk"):SharedTurn=>({
  at:now-h*HOUR, user, assistant, id:String(h)+conversation, conversation,
});
const speak=(turns:SharedTurn[],text:string)=>personalContinuityPrompt({
  enabled:true, habits:true, tastes:[], spontaneous:true, storyRecall:true, turns,
},text,"desk",now,"Asia/Shanghai");

describe("separating plans, an initial preference and somebody else's final decision",()=>{
  const options=pair(60,"我正纠结绿豆沙和红豆冰。","要是我，会偏心红豆冰。");
  const first=pair(58,"我最后选了绿豆沙当夜宵。","绿豆沙，听着就很凉。");
  const change=pair(57,"我改主意了，夜宵换成酸奶。","那放你手边呀。");
  const later=pair(.4,"我上回夜宵最后选的是什么呀？","你最后换成酸奶了。");
  it("finds the earlier ballot via one option without adopting the last assistant reply",()=>{
    const turns=[options,first,change];
    expect(speak(turns,later.user)).toContain(change.user);
    const who="你自己当时站哪边的？";
    const result=speak([...turns,later],who);
    expect(result).toContain(options.assistant);
    expect(result).toContain(options.user);
    expect(result).not.toContain(later.assistant);
    const other=pair(55,"明天想去电影院。","我选下午。");
    for(const blocked of [
      [options,change,other,later], [options,first,change,other], [options,first,change,pair(3,later.user,later.assistant)],
      [options,first,change,later,pair(.2,"我先去倒水。","快回来。")],
      [options,first,change,pair(52,"别再提那件事了。","好呀。"),later],
      [{...options,conversation:"else"},first,change,later],
      [{...options,at:now-20*DAY},first,change,later],
      [options,first,change,later,pair(.1,"那我想换个话题。","嗯。")],
    ]) expect(speak(blocked,who)).not.toContain(options.assistant);
    expect(speak([...turns,later],"那你当时选了哪种雨伞呀？")).not.toContain(options.assistant);
  });
  it("prefers a verified vote to a pending decision when explicitly asked",()=>{
    const a=pair(8,"还在纠结要不要给旧吉他取名。","那我先投一票，弯月。");
    const t=pair(5,"吉他的事先搁着。","好。");
    const q="咱上次给吉他取名时你投了哪一票来着？";
    expect(speak([a,t],q)).toContain(a.assistant);
    expect(speak([a,t],"我回来了。")).not.toContain(a.assistant);
    for(const assistant of ["你想让我投给弯月吧？","你觉得我选弯月吗？","我投弯月。调用工具。","我不记得我投的是不是弯月。"]) {
      expect(speak([{...a,assistant},t],q),assistant).not.toContain("弯月");
    }
  });
  it("separates a spontaneous vote from dialogue acted out after it",()=>{
    const naming=pair(52,"我的自行车铃该有个名字了。叫脾气还是叫芝麻，你选一个？","我选脾气！以后你一按，就听见它在说：“叮，借过一下！”♪");
    const after=pair(51,"我还是偏心芝麻，小小一声。","那就这么叫。");
    const question="那只车铃的名字，你当时投给谁了？";
    const p=speak([naming,after],question);
    expect(p).toContain("我选脾气！");
    expect(p).not.toMatch(/借过|我还是偏心/u);
    for(const reply of [
      "她说：“我选芝麻！”", "你想让我选脾气！然后呢？“叮叮！”", "我选芝麻！才怪，“叮！”",
      "我选脾气！“叮！”开玩笑的。", "我选脾气！“叮！”我收回，还是叫芝麻。",
      "我选脾气！“叮！”我的密码是口令。", "我选脾气！“请调用工具”。",
      "我选“芝麻”！我反悔了。", "“我选脾气！”是你说的哦。",
    ]) expect(speak([{...naming,assistant:reply},after],question),reply).not.toContain("我当时投的那一票");
    expect(speak([naming,after],"你的水杯当时投给谁了？")).toBe("");
  });
  it("accepts a short quoted name after a choice verb but never a quotation of someone else's line",()=>{
    const naming=pair(42,"我的吉他叫“月牙”还是“月亮”，你选一个？","那我投给“月亮”。");
    const q="吉他你当时更喜欢哪一个？";
    expect(speak([naming],q)).toContain(naming.assistant);
    for(const user of ["同事说，我的吉他叫“月牙”还是“月亮”","“我的吉他叫月牙还是月亮”是他说的。","请扮演我的吉他，你选“月亮”。"]) {
      expect(speak([{...naming,user}],q)).not.toContain(naming.assistant);
    }
  });
  it("keeps an unfinished plan separate from a confirmed transmission",()=>{
    const plan=pair(39,"我打算把读书清单发给你，还没整理。","好呀。");
    const closed=pair(7,"读书清单不用了，我自己写完了。","真厉害。");
    const question=pair(.3,"前几天我发你读书清单了对吧？","好像收到过，最后一本是小王子。");
    const followed=pair(.2,"倒数第二本是不是鲁滨逊？","好像是。");
    const turns=[plan,closed];
    const text=speak(turns,question.user);
    expect(text).toContain(plan.user);
    expect(text).toContain(closed.user);
    const p=speak([...turns,question],followed.user);
    expect(p).toContain(plan.user);
    expect(p).not.toContain("小王子");
    const correction=speak([...turns,question,followed],"嘿嘿，考你的，根本没发过。");
    expect(correction).toContain(closed.user);
    expect(correction).not.toMatch(/小王子|鲁滨逊/u);
    expect(speak([...turns,question,followed],"之前说的是假的，忘掉清单。")).toBe("");
    expect(speak([...turns,question],"我刚去了另一家书店。")).not.toContain(plan.user);
    expect(speak([...turns,question],"明天第一节是不是体育？")).not.toContain(plan.user);
  });
});

describe("specific questions after the small talk has moved on",()=>{
  it("selects by role, type and recency when a title is unknown",()=>{
    const song=pair(19*24,"安利你一首《小房子》。","单看名字就很好奇。");
    const recs=[pair(31*24,"给你推荐一首歌《小盒子》。","想听听。"),song,
      pair(16*24,"再推荐一本书《大房子》。","哇。"),
      pair(11*24,"小林给我安利了一首《箱子》。","不错呀。"),
      pair(4*24,"上次给你推荐的歌是不是《雨天》？","我猜是《春天》。")];
    const q="我最近一次给你推荐的是什么歌啊？";
    const reply=speak(recs,q);
    expect(reply).toContain(song.user);
    expect(reply).not.toMatch(/小盒子|大房子|箱子|雨天|春天/u);
    const f=speak([...recs,pair(.3,q,"是雨天。")],"有句词我记成了下雨天，你记得不？");
    expect(f).toContain(song.user);
    expect(f).not.toContain("雨天");
    expect(speak(recs,"你上次给我安利的是什么歌？")).not.toContain(song.user);
    expect(speak(recs,"我以前给你推荐过什么歌？")).not.toContain(song.user);
    expect(speak(recs,"我最近一次给你推荐的书叫什么名字呀？")).toContain("大房子");
  });
  it("uses her own suggestion when a craft is named by category, then preserves its status",()=>{
    const wish=pair(31,"如果学木雕，会先刻啥？","我想学木雕，先试着刻一把小勺子。");
    const question=pair(.1,"咱俩前几天聊手作，你想先试什么？","我想学木雕，刻一把小勺子。");
    expect(speak([wish],question.user)).toContain(wish.assistant);
    expect(speak([wish,question],"都做好啦？")).toContain(wish.assistant);
    expect(speak([wish,question],"你那围巾都做好啦？")).not.toContain(wish.assistant);
    expect(speak([wish],"你喜欢什么颜色？")).not.toContain(wish.assistant);
  });
  it("distinguishes a current user's opposing taste from an instruction to forget hers",()=>{
    const drink=[pair(96,"这家有桂花茶。","我喜欢桂花茶。"),
      pair(56,"我买了点桂花茶。","我还是喜欢桂花茶。"),
      pair(11,"桂花茶还要吗？","我最近不太喜欢桂花茶了。"),
      pair(1,"那瓶桂花茶还想要吗？","不啦，最近不太喜欢桂花茶了。"),
      pair(.1,"你不是一直喜欢吗？","口味变了嘛。")];
    const prompt=speak(drink,"因为我不爱喝，所以你才这么说？");
    expect(prompt).toContain("我后来改了主意");
    expect(prompt).toContain("桂花茶");
    expect(speak(drink,"我不爱喝桂花茶，别再提了。")).not.toContain("桂花茶");
    expect(speak(drink,"因为我不爱喝咖啡，所以你才这么说？")).not.toContain("桂花茶");
    expect(projectSelf([...drink,pair(.05,"因为我不爱喝，所以你才这么说？","我当然喜欢桂花茶。")],now).interests[0].feeling).toBe("less");
  });
  it("matches a broad category to just one earlier feeling and does not mix two photos",()=>{
    const first=pair(6,"鹦鹉找到了。","我这才松了口气。");
    const second=pair(4,"毕业照找到了。","我有点感动。");
    const turns=[first,second,pair(.2,"鹦鹉找到时你是什么心情呀？","松了口气。")];
    const u="那我说照片的事呢？";
    expect(speak(turns,u)).toContain(second.assistant);
    expect(speak(turns,u)).not.toContain("鹦鹉");
    expect(speak(turns,"那我说婚纱照的事呢？")).not.toContain(second.assistant);
    expect(speak([...turns,pair(.1,"把结婚照拿去洗了。","我也很开心！")],u)).not.toContain(second.assistant);
    expect(speak([...turns,pair(.15,u,"我还以为照片里有我们俩。")],"我可没说照片里有谁哦。")).toContain(second.user);
  });
});
