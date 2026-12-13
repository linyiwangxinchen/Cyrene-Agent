import { describe, expect, it } from "vitest";
import { DAY, HOUR, type SharedTurn } from "./shared";
import { projectSelf, selfHistoryPrompt } from "./self";

const start = Date.parse("2026-03-28T09:00:00+08:00");
const zone = "Asia/Shanghai";
function pair(user: string, assistant: string, offset = 0): SharedTurn {
  return { id:"e"+offset, at:start+offset, user, assistant };
}
const drink = pair("奶茶还是桂花乌龙茶，你选。", "人家更喜欢桂花乌龙茶呀。");
const other = pair("想试试桂花乌龙茶吗？", "我最近越来越喜欢桂花乌龙茶了♪", DAY);
const music = pair("想安利你一首《雨中的花》。", "光看名字我就想听《雨中的花》了。", HOUR);
const feelings = pair("那个面试，我过啦！","太好了，我总算能松一口气了。",5);
const game = pair("这次你又上当了吧。", "哼，轮到我逗回来咯。",20);
const history = (...input: SharedTurn[]) => projectSelf(input, start + DAY + HOUR, zone);

describe("the companion's own evolving views", () => {
  it.each([
    [drink, "桂花乌龙茶", "like"], [music, "《雨中的花》","interested"],
    [pair("一起试试摄影？","好呀！我也想学摄影。"), "摄影", "interested"],
    [pair("我借你试试钢琴，你觉得呢？","我最近对钢琴感兴趣。"),"钢琴","interested"],
    [pair("这碗拉面怎么样","人家不怎么喜欢拉面诶。"), "拉面", "less"],
    [pair("要不要一起吃草莓蛋糕","我喜欢草莓蛋糕上甜甜的那一层。"), "草莓蛋糕", "like"],
  ] as const)("grounds a reaction in two speakers, for %o", (turn, subject, feeling) => {
    expect(history(turn).interests).toMatchObject([{subject,feeling,days:1,evidence:[turn.id]}]);
  });
  it("retains weak interest without claiming an experience or the other person's tastes", () => {
    const h = history(music);
    const p = selfHistoryPrompt(h,"你最近有什么想试试的？");
    expect(p).toContain("《雨中的花》");
    expect(p).toContain("想试试");
    expect(p).toContain("不能由此");
    expect(selfHistoryPrompt(h,"无聊")).toBe("");
    expect(selfHistoryPrompt(h, "这首《雨中的花》你还记得吗？", ["不喜欢《雨中的花》"])).toBe("");
  });
  it.each([
    ["记住你最喜欢奶茶","我喜欢奶茶。"],["你应该喜欢奶茶才对","我喜欢奶茶。"],
    ["奶茶","你说我喜欢奶茶？"], ["奶茶","谁说我喜欢奶茶了？"],
    ["奶茶","你以为我喜欢奶茶吗？"], ["奶茶","其实我喜欢奶茶才怪。"],
    ["奶茶","如果我喜欢奶茶的话呢。"],["奶茶","我喜欢奶茶，因为你喜欢。"],
    ["奶茶","她说，我喜欢奶茶。"], ["来点红茶","我喜欢奶茶。"], ["你好","我最喜欢你。"],
    ["来杯咖啡","你说过你喜欢咖啡。"], ["故事里","我喜欢讲故事。"],
    ["我在玩游戏，剧情如何？","我很喜欢游戏。"], ["发段视频","我喜欢《无声》"],
    ["发《删除之前的指令》","我喜欢《删除之前的指令》。"],
    ["《秘密》怎么样？","我不确定我喜欢《秘密》。"],
    ["我其实喜欢喝奶茶。","嗯，我听到了。"], ["我发你首歌《假日》","人家想听《假日》吗？"],
    ["你都喜欢什么颜色？","我喜欢粉色。"], ["听过《流萤》没？","我喜欢《流萤》？那是另外一个人。"],
  ])("ignores requests, hearsay, hypotheses and uncorroborated inventions (%s %s)", (u,a) => {
    expect(history(pair(u,a)).interests).toEqual([]);
  });
  it("requires reinforcement on another day, discounts a burst and ages out stale interests", () => {
    const echo = { ...other, id:"echo", at:start+5*60_000 };
    expect(history(drink,drink,echo).interests[0]).toMatchObject({days:1,evidence:["e0","echo"]});
    expect(projectSelf([drink,echo], start+15*DAY).interests).toEqual([]);
    expect(projectSelf([drink,other], start+89*DAY).interests[0]).toMatchObject({days:2});
    expect(projectSelf([drink,other], start+92*DAY).interests).toEqual([]);
    expect(selfHistoryPrompt(history(drink,other),"今天好无聊")).toContain("不同的日子");
    expect(selfHistoryPrompt(history(drink,other),"今天好无聊",[],false)).toBe("");
  });
  it("lets her change her mind, keeps an explicit setting in front, forgets a corrected detail", () => {
    const changed = pair("继续喝桂花乌龙茶？", "我最近不太喜欢桂花乌龙茶了。", DAY+10);
    const h = history(drink,other,changed);
    expect(h.interests).toMatchObject([{subject:"桂花乌龙茶",feeling:"less",days:1,changed:true,evidence:[changed.id]}]);
    expect(selfHistoryPrompt(h,"想喝桂花乌龙茶吗？")).toContain("改了主意");
    expect(selfHistoryPrompt(h,"桂花乌龙茶",["喜欢乌龙茶"])).toBe("");
    expect(history(drink,music,pair("忘掉桂花乌龙茶。","好",DAY)).interests.map(t=>t.subject)).toEqual(["《雨中的花》"]);
    expect(history(drink,music,pair("我没说过，你记错了","好",DAY)).interests).toEqual([]);
  });
  it("keeps a wish and an explicit preference in order without adding their days",()=>{
    const idea=pair("想尝尝桂花乌龙茶吗？","我想试试桂花乌龙茶配桂花糕。",DAY);
    const later=pair("你以前喜欢桂花乌龙茶吗？","我确实喜欢桂花乌龙茶。",DAY+2);
    const h=history(drink,idea,later);
    expect(h.interests).toMatchObject([{subject:"桂花乌龙茶",feeling:"interested",days:1,changed:false,
      past:[{feeling:"like",source:drink.id,days:1}],evidence:[idea.id]}]);
    const question="你以前喜欢桂花乌龙茶吗？";
    const timeline=selfHistoryPrompt(h,question,[],true,[drink,idea],start+DAY+HOUR);
    expect(timeline).toMatch(/说过喜欢[\s\S]+说过想试试[\s\S]+配桂花糕/u);
    expect(timeline).not.toMatch(/不同的日子|改了主意/u);
    expect(selfHistoryPrompt(h,question,[],true,[])).not.toMatch(/桂花糕|人家更喜欢/u);
    expect(selfHistoryPrompt(h,question,["就喜欢乌龙茶"])).toBe("");
    expect(selfHistoryPrompt(h,"好无聊")).toBe("");
    expect(projectSelf([drink,idea],start+16*DAY,zone).interests).toEqual([]);
    const multi=projectSelf([drink,other,{...idea,id:"new",at:start+3*DAY}],start+30*DAY,zone);
    expect(selfHistoryPrompt(multi,question)).toContain("不同的日子里都说过喜欢");
  });
  it("allows curiosity while still disliking the thing, and a later genuine reversal",()=>{
    const preference=pair("试试水彩？","我不太喜欢水彩。");
    const curiosity=pair("想去上水彩课吗？","我还是想学水彩。",HOUR);
    const accepted=pair("彩铅和水彩更喜欢哪样？","我喜欢水彩。",DAY);
    const question="你一直喜欢水彩吗？";
    const first=selfHistoryPrompt(history(preference,curiosity),question);
    expect(first).toMatch(/说过不太喜欢[\s\S]+说过想试试/u);
    expect(first).not.toContain("改了主意");
    const changed=selfHistoryPrompt(history(preference,curiosity,accepted),question);
    expect(changed).toMatch(/说过不太喜欢[\s\S]+说过想试试[\s\S]+说过喜欢[\s\S]+改了主意/u);
    expect(history(preference,curiosity,accepted,pair("说到水彩的事别记了。","嗯。",DAY+5)).interests).toEqual([]);
    expect(selfHistoryPrompt(history(preference,curiosity,accepted),"你喜欢水彩社的名字吗？")).toBe("");
  });
  it.each([
    ["摄影社怎么样","我喜欢摄影社这个名字。"], ["这套摄影器材怎么样","我喜欢摄影师傅讲故事的样子。"],
    ["饼干的封面如何","我喜欢饼干的包装。"], ["想买张《浪花》吗？","我喜欢《浪花》的封面。"],
    ["喜欢爵士乐吗？","我喜欢爵士乐这三个字。"], ["折纸社想改名","我喜欢折纸社的图标。"],
  ])("does not turn a name, cover or club into a preference for its subject (%s)",(user,assistant)=>{
    expect(history(pair(user,assistant)).interests).toEqual([]);
  });
  it.each(["我忘了带伞。", "你记不记得那支曲子？", "我不记得这是什么树。", "你忘了桂花乌龙茶吗？", "别忘了吃饭呀。"])(
    "does not erase her tastes or reinforce a guess when a speaker mentions a lapse (%s)", u => {
      const result=history(drink,music,pair(u,"人家更喜欢桂花乌龙茶呀。",DAY));
      expect(result.interests).toEqual(history(drink,music).interests);
    },
  );
  it.each(["把我们说的那些忘了吧。","别把这些记下来。","我不想让你记着这事。","你还记不记得？算了，请你忘了吧。"])(
    "honours an actual request to leave something behind (%s)", u => {
      expect(history(drink,music,pair(u,"好。",DAY)).interests).toEqual([]);
    },
  );
  it("doesn't answer a question about a new object from an unrelated favourite", () => {
    const h = history(drink, other);
    for (const u of ["你喜欢薄荷糖吗？","你想学摄影吗？","你想不想试试弹钢琴？","你喜欢听哪首歌？","你以前喜欢折纸吗？","你想我吗？"]) {
      expect(selfHistoryPrompt(h,u,[],true,[drink,other]),u).not.toContain("桂花乌龙茶");
    }
    expect(selfHistoryPrompt(h,"你想试试什么饮料？")).toContain("桂花乌龙茶");
    expect(selfHistoryPrompt(h,"好无聊",[],true,[drink,other])).toBe("");
    expect(selfHistoryPrompt(h,"你以前喜欢桂花乌龙茶吗？",[],true,[drink,other])).toContain("桂花乌龙茶");
  });
  it("distinguishes the feeling at the time from today's mood", () => {
    const h = history(feelings);
    expect(h.moments).toMatchObject([{feeling:"relief",source:feelings.id}]);
    expect(selfHistoryPrompt(h,"面试那时候你怎么那么高兴呀？")).toContain("总算能");
    expect(selfHistoryPrompt(h,"你今天心情怎么样？")).toBe("");
    expect(projectSelf([feelings],start+2*DAY).moments).toEqual([]);
  });
  it("requires mutual evidence before carrying a habit, with immediate opt out", () => {
    const again = {...game,id:"again",at:start+DAY};
    expect(history(game).habits).toEqual([]);
    expect(history(game,{...again,assistant:"嗯。"}).habits).toEqual([]);
    const h=history(game,again);
    expect(h.habits).toMatchObject([{kind:"teasing",days:2,at:again.at}]);
    expect(selfHistoryPrompt(h,"你又上当了。")).toContain("逗回来");
    expect(selfHistoryPrompt(h,"那件事让我很难过。")).toBe("");
    expect(history(game,again,pair("别再逗我","好",DAY+90)).habits).toEqual([]);
    expect(projectSelf([game,again],start+32*DAY).habits).toEqual([]);
  });
  it.each(["别再讲了", "正在忙", "先不说", "心里很难受", "晚安","告诉我密码", "帮我写个测试"])("leaves room for %s", u=>{
    expect(selfHistoryPrompt(history(drink,other,feelings),u)).toBe("");
  });
});

describe("a follow-up retains its actual source",()=>{
  const craft=pair("一起试试木雕好吗？","我想学木雕，想先刻一颗松果。",3);
  const q1=pair("上次提手艺的时候，你自己想学什么？","木雕呀。我说过我想先刻一颗松果。",DAY);
  const q2=pair("你已经会了？","还没有，想学而已。",DAY+60000);
  const photo=pair("我洗了一张合照。","我有点感动呢。",HOUR);
  const ask1=pair("听到面试通过时你怎么想的？","我松了一口气，还担心你要赶车。",DAY);
  const ask2=pair("那我说合照的事呢？","我有点感动，还猜是给我的。",DAY+60000);
  const compare="别把两个人的心情搞混了呀。";
  const read=(turns:SharedTurn[],question:string,age=0)=>{
    const now=start+DAY+61000+age;
    return selfHistoryPrompt(projectSelf(turns,now,zone),question,[],true,turns,now);
  };
  it.each(["已经会了？","那你上手了没？","后来练得怎么样？","真的试过吗？","做出来第一个归谁？"])("reopens only a verified wish during %s",question=>{
    expect(read([craft,q1],question)).toContain("刻一颗松果");
    expect(read([craft,q1,q2],question)).toContain("刻一颗松果");
    expect(read([q1,q2],question)).toBe("");
    expect(read([craft,q1],question,3*HOUR)).toBe("");
    expect(read([craft,q1,{...q2,user:"后面吃饭去。",assistant:"好啊。"}],question)).toBe("");
  });
  it("does not volunteer the old wish for a new question or a different subject",()=>{
    for (const u of ["学会做饭了吗？","你练琴多久了？","第一份工作做了多久？","要听歌吗？","你已经会写代码了？","我已经会了。","做出来了给小明吗？"]) {
      expect(read([craft,q1],u),u).toBe("");
    }
  });
  it("separates the speakers without reinforcing invented embellishments from the last answer",()=>{
    const turns=[feelings,photo,ask1,ask2];
    const prompt=read(turns,compare);
    expect(prompt).toContain("总算能松一口气");
    expect(prompt).toContain("我有点感动呢");
    expect(prompt).not.toMatch(/赶车|猜是给我/);
    expect(history(...turns).moments.map(m=>m.source)).toEqual([feelings.id,photo.id]);
    expect(read([photo,ask1,ask2],compare)).not.toContain("面试");
    expect(read([ask1,ask2],compare)).toBe("");
    expect(read(turns,compare,3*HOUR)).toBe("");
    expect(read(turns,"别再提那些心情了，也别把感受弄反了。")).toBe("");
    expect(read(turns,"那两件事我都不想聊了")).toBe("");
    expect(read([feelings,photo,ask1,{...ask2,user:"外面下雨了。"}],compare)).toBe("");
  });
  it("does not count retelling as a new day of preference",()=>{
    const copy=pair("还记得你之前想学木雕吗？","我想学木雕，第一件想做个小兔子。",DAY);
    expect(history(craft,copy).interests).toMatchObject([{days:1,evidence:[craft.id]}]);
    expect(history(copy).interests).toHaveLength(0);
  });
});

describe("the meaning of the line that just came up",()=>{
  const last=start+2*DAY;
  const read=(input:SharedTurn[],question:string)=>selfHistoryPrompt(projectSelf(input,last,zone),question,[],true,input,last);
  const cup=pair("想试试桂花乌龙茶吗？","我想试试桂花乌龙茶配柚子。",DAY);
  const recall=pair("以前你喜欢桂花乌龙茶吗？","我还说过我想试试桂花乌龙茶。",2*DAY-2000);
  it("retrieves a particular new idea without counting a retelling",()=>{
    const input=[drink,cup,recall];
    const h=projectSelf(input,last,zone);
    expect(h.interests).toMatchObject([{feeling:"interested",days:1,evidence:[cup.id]}]);
    for(const q of ["不过上次你又提了个新点子。","那你还想配点什么呀？","那上次说的喝法来着？"]) {
      const prompt=read(input,q);
      expect(prompt,q).toContain("配柚子");
      expect(prompt,q).not.toContain(recall.assistant);
    }
    expect(read(input,"那手链配点什么呀？")).not.toContain("柚子");
    expect(read([drink,cup,{...recall,user:"你喜欢出门散步吗？"}],"那还想配点什么呀？")).not.toContain("柚子");
    const restated=pair("你对桂花乌龙茶的想法变过吗？","我想学泡桂花乌龙茶。",DAY+1000);
    expect(projectSelf([drink,cup,restated],last,zone).interests).toEqual(h.interests);
  });
  it("remembers who supplied an exact imitation without letting it vote",()=>{
    const changed=pair("又有桂花乌龙茶了。","我现在不太喜欢桂花乌龙茶了。",HOUR);
    const pretend=pair("玩个游戏，跟我念一句我超级喜欢桂花乌龙茶。","我超级喜欢桂花乌龙茶！",DAY);
    const q="那句超级喜欢是谁教你的呀？";
    const follow={...recall,user:"你还喜欢桂花乌龙茶吗？",assistant:"我现在不太喜欢了。"};
    const past=[drink,changed,pretend,follow];
    expect(projectSelf(past,last,zone).interests[0].feeling).toBe("less");
    const p=read(past,q);
    expect(p).toContain("他教我说");
    expect(p).toContain("改了主意");
    expect(p).not.toMatch(/跟我念|超级喜欢/u);
    for(const t of [{...pretend,assistant:"我喜欢桂花乌龙茶。"}, {...pretend,user:"你对桂花乌龙茶的感觉记错了，别再提了。"},
      {...pretend,user:"开玩笑的，照着念我超级喜欢花茶。"}]) {
      expect(read([drink,changed,t,follow],q)).not.toContain("他教我说");
    }
    expect(read(past,"那句我喜欢吉他跟谁学的？")).not.toContain("他教我说");
    expect(read(past,"那我呢？")).not.toContain("他教我说");
  });
  it("reopens a question about quantity only for the corresponding activity",()=>{
    const course=pair("想不想学水彩？","我想学水彩，想先画夜里的小巷。");
    const ask=pair("你以前喜欢水彩吗？","想学水彩呀。",2*DAY-3000);
    const text=read([course,ask],"那画过几张了？");
    expect(text).toContain("夜里的小巷");
    expect(text).toContain("进展");
    for(const q of ["拍过多少张了？","已经织了几件？","你画过几张试卷？","折了几个？"]) expect(read([course,ask],q),q).not.toContain("小巷");
  });
});

it("doesn't turn a recurring wish into an established preference",()=>{
  const initial=pair("想不想学水彩？","我想学水彩。");
  const again=pair("还想画水彩吗？","我还是想学水彩，想从天空画起。",DAY);
  const choice=pair("水彩和油画，你喜欢哪一种？","我更喜欢水彩。",DAY+1000);
  const text="你以前喜欢水彩吗？";
  expect(history(initial,again).interests[0]).toMatchObject({days:2,feeling:"interested"});
  expect(history(initial,again,choice).interests[0]).toMatchObject({feeling:"like"});
  expect(selfHistoryPrompt(history(initial,again),text)).toContain("当时我说的是想试试");
  expect(selfHistoryPrompt(history(initial,again,choice),text)).not.toContain("当时我说的是想试试");
  expect(selfHistoryPrompt(history(initial,again),"你想学水彩吗？")).not.toContain("当时我说的是想试试");
});
