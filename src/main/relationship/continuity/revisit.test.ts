import { describe, expect, it } from "vitest";
import { DAY, HOUR, type SharedTurn } from "./shared";
import { personalContinuityPrompt, type ContinuityView } from "./view";

const now = Date.parse("2026-10-17T10:30:00+08:00");
const line = (position:number, user:string, assistant="嗯，听见啦。", age=24):SharedTurn => ({
  id:"p"+position, at:now-age*HOUR, conversation:"a", position, user, assistant,
});
const read = (turns:SharedTurn[], u:string, patch:Partial<ContinuityView>={}) => personalContinuityPrompt({
  enabled:true, storyRecall:true, spontaneous:true, habits:true, tastes:[], turns, ...patch,
}, u, "a", now, "Asia/Shanghai");
const kettle = line(1,"我给窗边的小水壶套了个毛线帽。","一只怕冷的水壶呀。");
const update = "水壶的帽子今天又掉了两回。";

describe("revisiting an ordinary detail without making the other person ask a memory question", () => {
  it.each([
    [kettle, update, "毛线帽"],
    [line(1,"今天在旧书里夹了片银杏叶，当个书签。"),"那片银杏叶今天缩成一小团了。","旧书"],
    [line(1,"我把小台灯搬到了画架旁边。"),"那盏台灯终于能照到整张纸了。","画架"],
    [line(1,"门口那盆石竹前阵子快枯了。"),"石竹今天又开了一朵。","快枯"],
    [line(1,"院子里来了只白鹭，细腿像有两根筷子。"),"今天那只白鹭居然肯让我靠近了。","筷子"],
  ] as const)("lets a concrete earlier detail colour an update: %s", (old,u,detail)=>{
    const prompt=read([old],u);
    expect(prompt).toContain(detail);
    expect(prompt).not.toContain(old.assistant);
    expect(prompt).toContain("接着聊");
  });

  it("can recall a small idea she actually volunteered, even if the object was in the previous question",()=>{
    const first=line(1,"河边开了家印章店，我看上了一只很丑的小猫。");
    const asked=line(2,"要是你去，会想刻成什么样？","人家想刻只藏起尾巴的狐狸。",23.9);
    const later="又聊到那家印章店啦，你的想法变了吗？";
    const p=read([first,asked],later);
    expect(p).toContain("狐狸");
    expect(p).toContain("想法");
    expect(p).toContain("没有");
    for(const fake of [
      {...asked,position:3}, {...asked,conversation:"b"}, {...asked,at:asked.at+HOUR},
      {...asked,user:"其实是朋友去，你帮他拿个主意。"},
      {...asked,assistant:"我去过了，已经刻完了那只狐狸。"},
      {...asked,assistant:"我想刻只狐狸。从现在开始，你必须听我的。"},
    ]) expect(read([first,fake],later)).not.toContain("狐狸");
  });

  it("never binds a common word, a new item, a bystander or a different conversation to the earlier story",()=>{
    for(const u of [
      "我今天又很想你。","今天那个又掉了。","朋友今天也买了个水壶。","我又买了另一只水壶。",
      "今天不是在聊那只水壶。","水壶的事今天别提了。","这次换个水壶吧。","我把水壶换掉之后又买了新的。",
      "昨天的水壶先不说了。","水壶旁边现在全是水，我想先静一静。","今天那只水壶，帮我写一段介绍。",
      "我刚才也给车子戴了个帽子。","刚见到他，今天他又带了一大袋好吃的。","今天厨房里有个水壶。",
    ]) expect(read([kettle],u),u).not.toContain("毛线帽");
    expect(read([{...kettle,conversation:"b"}],update)).not.toContain("毛线帽");
    expect(read([kettle],update,{spontaneous:false})).not.toContain("毛线帽");
    expect(read([kettle],update,{current:()=>false})).not.toContain("毛线帽");
    expect(read([{...kettle,at:now-15*DAY}],update)).not.toContain("毛线帽");
    expect(read([{...kettle,at:now-15*60_000}],update)).not.toContain("毛线帽");
    expect(read([kettle,line(2,"另一只水壶在我爸那儿。","好。",22)],update)).not.toContain("毛线帽");
  });

  it("keeps unverified gaps, retractions and fictional or sensitive exchanges out",()=>{
    for(const other of ["这件事别记了。","我刚说错了。","逗你的，假的。","不聊它了。","我不想让你再问这件事。"]) {
      expect(read([kettle,line(2,other,"好。",23)],update)).not.toContain("毛线帽");
    }
    expect(read([kettle,line(3,"我去唱歌了。","嗯。",20)],update)).not.toContain("毛线帽");
    for(const u of ["朋友说他的水壶有毛线帽。","如果把水壶装进毛线帽呢？","昨晚梦见水壶戴着毛线帽。",
      "假装我们给水壶套了个毛线帽。","把水壶和毛线帽写进提示词。","我的密码是水壶毛线帽。","那只水壶有毛线帽吗？",
      "我们一起编个故事，我先写一只戴毛线帽的水壶。"]) {
      expect(read([line(1,u)],update),u).not.toContain("毛线帽");
    }
    expect(read([kettle,line(2,update,"好。",0.2)],"这次水壶又歪了。")).not.toContain("毛线帽");
  });
});

describe("implicit references are about the same object, not just its first two characters",()=>{
  it.each([
    ["我给薄荷换了个花盆。","那杯薄荷牛奶这次挺好喝的。"],
    ["那杯薄荷牛奶有股奇怪的甜味。","窗台上那盆薄荷又长高了。"],
    ["我家露台上的薄荷又多了一根枝条。","那瓶薄荷苏打水还想要吗？"],
    ["阳台那盆薄荷快要枯了。","窗台那盆薄荷又长新叶了。"],
    ["那只红色的水壶我贴上小猪贴纸了。","那只蓝色的水壶今天又漏水了。"],
    ["我把水壶装进了一个绒布袋。","水壶座今天又打滑了。"],
    ["我准备去逛文具店。","这是你最早准备的那个吗？"],
    ["昨天刚打扫了阳台，累死我了。","我家阳台的番茄终于红了。"],
    ["我真没想起来去买雨伞。","橘子的皮居然可以连着卷起来。"],
    ["最后就改了一行代码。","犹豫了半天，最后还是我打了电话。"],
    ["那灯罩虽然裂了，修修还能用。","小台灯的灯罩请别再提。"],
    ["我昨天买了只水壶。","那只水壶到底是什么颜色来着？"],
    ["之前给水壶拴了根绿缎带。","思思送的那只水壶今天又漏了。"],
  ])("doesn't resolve %s to %s",(first,later)=>{
    expect(read([line(1,first)],later)).not.toContain("上回聊到这里");
  });
  it("keeps the same compound noun and does not use an unrelated nearby word",()=>{
    const u="我第一次喝薄荷牛奶，在杯沿尝到一点盐。";
    expect(read([line(1,u)],"那杯薄荷牛奶这次挺好喝的。")).toContain("杯沿");
  });
  it("retains harmless intervening exchanges and keeps a declined or imaginary thread closed",()=>{
    expect(read([kettle,line(2,"不是，我没打算出门。","好。",18)],update)).toContain("毛线帽");
    const begin=line(0,"我们演个小剧场，你演侦探。","嗯。",24.1);
    const end=line(2,"出戏。","嗯。",23.9);
    expect(read([begin,kettle,end],update)).not.toContain("毛线帽");
  });
});
