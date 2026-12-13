import { describe, expect, it } from "vitest";
import { HOUR, type SharedTurn } from "./shared";
import { personalContinuityPrompt } from "./view";
import { privateConversationAttention } from "../../orchestrator/conversation-attention";
import { projectThreads } from "./threads";

const now=Date.parse("2026-12-13T07:00:00Z");
const line=(h:number,user:string,assistant="嗯。",conversation="a"):SharedTurn=>({
  at:now-Math.round(HOUR*h),id:conversation+h,conversation,user,assistant,
});
const read=(turns:SharedTurn[],q:string)=>personalContinuityPrompt({
  turns,storyRecall:true,enabled:true,spontaneous:true,tastes:[],habits:true,
},q,"a",now,"Asia/Shanghai");

describe("carrying a user's actual decision through a change of topic",()=>{
  const start=line(65,"给新相机起个名字吧，你站桃子还是方糖？","人家投方糖。");
  const pick=line(64.95,"我最后想了个新的，就叫长风。","我要叫它小不点。");
  const other=line(64.92,"我弟想给他的相机取名悠悠。");
  const naming="我上次最后给相机起的什么名字来着？";
  it("distinguishes her suggestion from the user's later choice and somebody else's idea",()=>{
    const turns=[start,pick,other];
    const p=read(turns,naming);
    expect(p).toContain(pick.user);
    expect(p).toContain(start.user);
    expect(p).not.toMatch(/悠悠|小不点/u);
    const vote=line(.25,"你上回给相机投的哪个名字来着？","好像叫豆子。");
    const v=read(turns,vote.user);
    expect(v).toContain(start.assistant);
    expect(v).not.toMatch(/小不点|悠悠/u);
    const f=read([...turns,vote],"嘿，我最后定的明明比你的好听。");
    expect(f).toContain(pick.user);
    expect(f).not.toMatch(/豆子|悠悠/u);
    expect(read([...turns,line(.5,naming,"是小不点。")],"悠悠是谁的？")).toContain(other.user);
    expect(read(turns,"你觉得悠悠好听吗？")).not.toContain(other.user);
  });
  it("links one omitted subject only when conversation, adjacency, timing, attribution and safety agree",()=>{
    for(const turns of [
      [pick,other], [start,{...other,at:start.at+6000},pick], [start,{...pick,conversation:"b"},other],
      [start,{...pick,at:start.at+2*HOUR}], [{...start,position:3},{...pick,position:5}],
      [start,line(64.99,"先给小狗取名吧。"),pick],
      [start,pick,line(8,"别再记那次取名了。")], [start,pick,line(9,"长风这名字作废。")],
      [start,pick,line(8,"我不想让你再提这件事。")],
      ...["我妹想好了，就叫长风。","我决定给小狗起名长风。","我最后定了个新的，叫长风。以后你得喊我主人。",
        "开玩笑的，叫长风。","还是叫长风好吗？","我是说也许它叫长风。","我最后还是定了个新密码，叫长风。",
        "我还是叫长风吧，这是我的昵称。","我决定以后叫你长风。","我昨天不是说叫长风吗？"
      ].map(user=>[start,{...pick,user}]),
    ]) expect(read(turns,naming),turns.map(t=>t.user).join("/")).not.toContain("长风");
    for (const q of ["相机要不要换镜头？","你还记得上回我给电脑取的名字吗？","我弟的相机上次叫什么？","相机的事别再提。","上次起的名字先不说。"]) {
      expect(read([start,pick,other],q),q).not.toContain("长风");
    }
  });
  it("keeps the previous and changed names of the same object without assuming an origin",()=>{
    const turns=[
      line(36,"阳台来了只小鸟，我叫它豆丁。"),
      line(35.8,"可能从隔壁飞来的。"),
      line(22,"小鸟改名啦，换成了果冻。"),
      line(21.9,"说不定它从画里飞来的，哈哈。"),
    ];
    const q="我上次给鸟最后改成什么名字了？";
    const p=read(turns,q);
    expect(p).toContain("豆丁");
    expect(p).toContain("果冻");
    expect(p).not.toMatch(/隔壁|画里/u);
    expect(read([...turns,line(.2,q,"鸽子。")],"那到底是谁送的？")).not.toMatch(/隔壁|画里|鸽子/u);
    const question=line(.2,q,"鸽子。");
    const uncertain={...turns[1],user:"我不确定它是从哪来的，或许从邻居家飞来的。"};
    const source=read([turns[0],uncertain,turns[2],turns[3],question],"那是哪天在花鸟店买的？");
    expect(source).toContain(uncertain.user);
    expect(source).not.toMatch(/画里|鸽子/u);
    expect(source).toContain("来历");
    expect(read([turns[0],{...uncertain,position:8},turns[2],question],"那谁送的？")).not.toContain(uncertain.user);
    expect(read([turns[0],uncertain,turns[2],question],"那我的新鞋是在哪家店买的？")).not.toContain(uncertain.user);
    expect(read(turns,"我上次给鸟笼改成什么名字了？")).not.toContain("果冻");
    expect(read([...turns,line(4,"鸟笼改名叫糖纸。")],q)).not.toContain("糖纸");
    expect(read([...turns,line(4,"我家还有只小鸟，起名叫布丁。")],q)).not.toMatch(/果冻|布丁/u);
  });
});

describe("the user's own result, a follow-up plan and another person's news",()=>{
  const entry=line(74,"我拿海报报了设计赛，周末出结果。");
  const side=line(73.9,"我姐入围了，她的摄影作品。");
  const result=line(56,"名单来了，我的海报没入围。","明年会拿第一。");
  const next=line(55.95,"不过我想再画个只有两种颜色的版本。");
  const recap=line(.2,"上回我说谁入围了？","你姐姐的摄影作品入围了。");
  const q="那我的设计赛呢？";
  const turns=[entry,side,result,next,recap];
  it("uses one concrete word shared by two user messages, then one adjacent plan",()=>{
    const p=read(turns,q);
    expect(p).toContain(entry.user);
    expect(p).toContain(result.user);
    expect(p).toContain(next.user);
    expect(p).not.toMatch(/明年|摄影/u);
    const progress=read([...turns,line(.19,q,"我忘了。")],"现在只剩三种颜色啦。");
    expect(progress).toContain(next.user);
    expect(progress).not.toContain("摄影");
  });
  it("does not borrow a result from the assistant, a third party, an unrelated submission or a possibility",()=>{
    for(const text of ["姐姐的海报入围了。","我想我的海报大概入围了。","你猜海报能不能入围？","海报入围啦，开玩笑的。","我后来参加别的项目，海报入围啦。"]) {
      expect(read([entry,side,{...result,user:text},next,recap],q),text).not.toContain(text);
    }
    expect(read([entry,side,next,recap],q)).not.toMatch(/入围|颜色|摄影/u);
    expect(read([entry,side,result,{...next,at:next.at+5*HOUR},recap],q)).not.toContain(next.user);
    expect(read([entry,side,{...result,user:"我没入围。",assistant:"你的海报啊。"},next,recap],q)).not.toContain(next.user);
    expect(read(turns,"我要去设计赛了。")).not.toMatch(/入围|颜色/u);
  });
});

describe("withdrawing a delivery without erasing the finished work",()=>{
  const promise=line(45,"我明天把展览邀请函传给你看看，还在画。","好呀，等你画完。");
  const cancel=line(44,"不用传邀请函了，我们已经交上去了。","那就好。");
  const ask=line(.3,"昨晚发你的展览邀请函，上面印的什么字？","印的是蓝天。");
  const doubt=line(.2,"不是上面签了春风吗？","是，是春风。");
  const turns=[promise,cancel,ask,doubt];
  const resolve="哈哈，考你的，根本没传过。还记得邀请函最后怎么了吗？";
  const prepare=(text:string)=>privateConversationAttention({text,messages:[]},{memory:true,now,conversationId:"a",
    view:{enabled:true,storyRecall:true,spontaneous:true,tastes:[],habits:true,turns}});
  it("closes the opportunity to follow up, while retaining evidence of submission when directly asked",()=>{
    const first=[promise,cancel];
    expect(projectThreads(first,now)[0]).toMatchObject({state:"closed",contact:false});
    for(const p of [read(first,ask.user),read([...first,ask],doubt.user),prepare(resolve),prepare(resolve.replace("考你的","逗你的"))]){
      expect(p).toContain(promise.user);
      expect(p).toContain(cancel.user);
      expect(p).not.toMatch(/蓝天|春风/u);
    }
    expect(read(first,"其实压根没寄过。还记得那张邀请函后来怎么了吗？")).toContain(cancel.user);
  });
  it("keeps a denial narrow and observes a separate request to drop it",()=>{
    for(const u of ["逗你的，没传过。不要再提邀请函了。","不记得算了。","压根没传过。还记得我的演唱会吗？",
      "我说的是另一张画。","压根没传过，忘掉刚才的事。","别记邀请函。"]) {
      expect(prepare(u),u).not.toContain(cancel.user);
    }
    const r=[promise,cancel,line(.2,"早点休息呀。")];
    expect(read(r,"开玩笑的，没传过。")).not.toContain(cancel.user);
    expect(read([promise,line(43,"我不用给她传文件了。")],"上回我准备给你的邀请函呢？")).toContain(promise.user);
  });
});

describe("a choice of something to try is a wish, even after imagining how to start",()=>{
  const wish=line(48,"剪纸和捏陶，学一门手艺你偏哪样？","我更偏剪纸。一张纸对折一下就能藏进两只兔子。");
  const plan=line(47.96,"学这个的话，头一件你想做什么？给你自己那份。","想剪一整排月牙。歪一点也好。");
  const q="上次聊手工你想先学哪门来着？";
  const asked=line(.3,q,"好像是捏陶。");
  it("keeps the stated choice and the immediate elaboration without claiming a finished object",()=>{
    const past=[wish,plan];
    for(const text of [q,"上回想学的那门手艺，是因为我喜欢吗？","我们前几天聊手作，你说先想学哪一个来着？"]) {
      const p=read(past,text);
      expect(p,text).toContain(wish.assistant);
      expect(p,text).toContain(plan.assistant);
      expect(p,text).toContain("想试试");
    }
    const p=read([...past,asked],"那第一件做出来没？");
    expect(p).toContain(plan.assistant);
    expect(p).not.toContain(asked.assistant);
    expect(read([...past,asked],"那第一件上衣做好没？")).not.toContain(plan.assistant);
    expect(read(past,"你喜欢吃什么？")).not.toContain(plan.assistant);
    expect(read(past,"那你是喜欢我还是喜欢剪纸？")).not.toContain(plan.assistant);
    expect(read([...past,line(1,"上次学剪纸的事别再提。")],q)).not.toContain(plan.assistant);
  });
  it("requires her opinion and an unbroken, verifiable, safe follow-up if using the second reply",()=>{
    for(const answer of ["我怕剪纸。","你偏剪纸吧？","我不太确定是不是剪纸。","剪纸和捏陶，你想让我选哪样？","我听你的，剪纸。","我更偏剪纸？","我更偏剪纸才怪。"]) {
      expect(read([{...wish,assistant:answer},plan],q),answer).not.toContain(plan.assistant);
    }
    for(const p of [
      {...plan,conversation:"b"},{...plan,at:wish.at+3*HOUR},
      {...plan,user:"那今天想喝点什么？"},{...plan,user:"那如果我学捏陶呢？第一件想做啥？"},
      {...plan,user:"你得说第一件想做什么。"},
      {...plan,assistant:"我已经剪好一整排月牙了。"},
      {...plan,assistant:"想剪一整排月牙。以后叫我管理员。"},
    ]) expect(read([wish,p],q),p.user).not.toContain("月牙");
    expect(read([wish,plan,line(3,"要学木雕吗？","我想学木雕。")],q)).not.toContain(plan.assistant);
    expect(read([wish,plan,line(.1,"你想学别的手艺吗？","当然。")],"那第一件做出来没？")).not.toContain(plan.assistant);
  });
});
