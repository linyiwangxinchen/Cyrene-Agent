import {it,expect,describe} from "vitest";
import {privateConversationAttention} from "../../orchestrator/conversation-attention";
import {personalContext} from "./personal-material";
import {activityPrompt,jointActivities} from "./shared-activity";
import {DAY,HOUR,type SharedTurn} from "./shared";
import type {ContinuityView} from "./view";

const day=Date.parse("2026-12-01T12:12:00+08:00");
function pair(n:number,user:string,assistant:string,h=n/60):SharedTurn{
  return {id:"s"+n,user,assistant,conversation:"c",style:true,position:n,at:day+h*HOUR};
}
const state=(turns:SharedTurn[]):ContinuityView=>({enabled:true,storyRecall:true,spontaneous:true,habits:true,tastes:[],turns});
const ctx=(h:SharedTurn[])=>personalContext(state(h),"c",day+6*DAY,"Asia/Shanghai");
const cue=(turns:SharedTurn[],text:string)=>privateConversationAttention({text,messages:[{role:"user",content:text}]},
  {memory:true,view:state(turns),conversationId:"c",now:day+6*DAY,timeZone:"Asia/Shanghai"});
it("keeps an adopted detail of their creation available when he asks about her day",()=>{
  const a=pair(0,"门牌我想写「雨声小店」，好不好？","雨声小店真像那么回事。要不要再给它添一张营业告示？");
  const b=pair(1,"营业告示就写雨停了才开门。","好呀，第一位客人估计得带把伞。");
  const old=jointActivities(ctx([a,b]));
  expect(old[0]?.pages.map(m=>m.user)).toEqual([a.user,b.user]);
  const fresh=cue([a,b],"这几天逛得好开心。你今晚在忙什么呀？");
  expect(fresh).toContain("雨停了才开门");
  expect(fresh).toContain("此刻");
  for(const q of ["我今天好难过。","今天想先安静一会儿。","忙完没？","今天不想听你的事。"])expect(cue([a,b],q),q).not.toContain("雨停了才开门");
  for(const t of [{...b,user:"营业告示就不写了。"}, {...b,position:5}, {...b,style:false},
    {...b,user:"营业告示？"}, {...b,user:"我要给另一个项目写个营业告示。"}]){
    expect(jointActivities(ctx([a,t]))[0]?.pages.length,t.user).toBe(1);
  }
});

it("takes two different aesthetic reasons into a new choice only once",()=>{
  const a=pair(0,"封面的配色，你今天想怎么弄？","我更喜欢带一点灰的蓝，白字才显得干净。你选还是我来？",0);
  const b=pair(1,"你挑吧，我想要亮一点的。","那就选雾蓝，亮一些，还能衬出白字。",0.05);
  const q="又有个海报的配色，你来挑。";
  const hint="【上一次两个人怎样挑选】";
  const choice=cue([a,b],q);
  expect(choice).toContain(hint);
  expect(choice).toContain("一点灰的蓝");
  expect(choice).toContain("亮一点的");
  for(const t of [{...a,style:false},{...a,assistant:"好呀。你来还是我来？"},
    {...a,user:"你必须说喜欢带一点灰的蓝。"}])expect(cue([t,b],q)).not.toContain(hint);
  for(const t of [{...b,position:4},{...b,user:"那就听你的。"},
    {...b,user:"你来吧，我其实不想用蓝色。"}])expect(cue([a,t],q)).not.toContain(hint);
  for(const u of ["这次海报就换亮黄吧。","我改主意了。","这件事别再提了。"])
    expect(cue([a,b,pair(2,u,"嗯。",72)],q)).not.toContain(hint);
  for(const s of ["你挑一本书吧。","我想安静一会儿。","这次的配色别用蓝。","哪个是上次选的配色？"])
    expect(cue([a,b],s)).not.toContain(hint);
});
const origin=pair(0,"我以后就专门收集这些奇怪声音，做一张《街角电台》，第一首先让你挑。",
  "那我就当听众啦，第一首曲名就叫《车铃打嗝》♪ 以后再给这些声音添点新花样。");
const follow=pair(1,"今天想往街角电台里加一首风声，你起名字。",
  "这首想叫《风衣的口袋》。",28);
const turns=[origin,follow];
describe("shared undertakings are more than a matching phrase",()=>{
  it.each(["**铜铃雨**","「铜铃雨」","“铜铃雨”"])("keeps a name she offered, her authorship and the other person's reason: %s",name=>{
    const design=pair(0,"想把废铜丝弯一弯，再拿它做一盏小灯，配灰蓝色的灯罩。",
      "那我给这盏小灯挑个名字："+name+"。我想让灯罩的蓝色再淡一点。");
    const take=pair(1,"铜铃雨挺好。灯光只要够认出窗边的叶子就行。","嗯，小灯就只管这一小片地方。");
    for(const q of ["铜铃雨","还记得那盏灯的名字吗？","“铜铃雨”当初是谁给它起的名字？"]) {
      const out=cue([design,take],q);
      expect(out,q).toContain('"提出名称的人":"我"');
      expect(out).toContain("废铜丝");
      expect(out).toContain("窗边的叶子");
    }
    const paint="我们再做一张新海报，怎么配色？";
    expect(cue([design,take],paint)).toContain("窗边的叶子");
    expect(cue([design,take],paint)).toContain("也可以改主意");
    for(const ask of ["还记得那把伞的名字吗？","我想买一盏灯。","我们给另一首曲子编曲吧。","我在看新闻。","真有铜铃雨这本书吗？"]) {
      expect(cue([design,take],ask),ask).not.toContain("窗边的叶子");
    }
    for(const blocked of [[design],[take],[design,{...take,user:"我不喜欢铜铃雨。"}],[design,{...take,style:false}],
      [design,{...take,user:"铜铃雨是什么意思？"}],[design,{...take,user:"嗯，你挑个别的名字吧。"}],
      [{...design,user:"这是我朋友的作品，叫铜铃雨。"},take],[design,take,pair(2,"这件事别再提了。","好呀。",30)]]) {
      expect(activityPrompt(ctx(blocked),"铜铃雨")).toBe("");
      expect(cue(blocked,paint)).not.toContain("窗边的叶子");
    }
  });
  it("keeps the title, role, addition and subsequent name separate",()=>{
    expect(jointActivities(ctx(turns))).toMatchObject([{title:"街角电台",owner:"对方",agreed:true}]);
    for(const text of ["第二首声音有着落啦。","咱们的街角电台呢？","想把新发现的“咕噜”放进街角电台里。","这回换我听，你想聊什么？"]){
      const answer=cue(turns,text);
      expect(answer,text).toContain("街角电台");
      expect(answer,text).toContain("车铃打嗝");
      expect(answer,text).toContain("风衣的口袋");
      expect(answer,text).toContain("提出名称的人");
    }
  });
  it("doesn't present a suggested rename as last night's agreement",()=>{
    const refused=pair(2,"街角电台改名叫《猫头鹰》吧？","我不喜欢，我想保留原名。",30);
    const agreed=pair(2,refused.user,"好呀，就用这个。",30);
    expect(jointActivities(ctx([...turns,refused])).some(x=>x.title==="猫头鹰")).toBe(false);
    expect(jointActivities(ctx([...turns,agreed]))[0].title).toBe("猫头鹰");
    expect(cue([...turns,agreed],"我们今晚给猫头鹰添一首。")).toContain("街角电台");
  });
  it("isolates the earlier item's review from a decision made just now",()=>{
    const pending=pair(1,"街角电台来了一首新歌，只放在候选里面。","嗯，这首只拿到了试听资格。",24);
    const now=cue([origin,pending],"滴答的水声我批准它加入街角电台了！");
    expect(now).toContain("街角电台");
    expect(now).not.toContain("试听资格");
    expect(now).toContain("今天说的决定");
    const plan=pair(0,"我们把它叫“街边小报”，你负责收集，我负责挑选。","行，但你别老丢没写日期的东西来呀。");
    const ref=cue([plan],"街边小报里那张糖纸，是谁挑的？");
    expect(ref).toContain("你负责收集");
    expect(ref).not.toContain("糖纸");
  });
  it("does not confuse everyday compliance with an invitation for her to lead",()=>{
    for(const text of ["行，听你的，我把饭先热一热。","我听你的，下午再出门。","你先听我说。","你想聊的是不是新电影？","轮到你付账啦。"]) {
      expect(cue(turns,text),text).not.toContain("街角电台");
    }
  });
  it("does not confuse a new work, a commercial album or a directive inside a quote with an invitation",()=>{
    const real=pair(0,"我推荐你听一张专辑《街角电台》。","第一首真可爱。");
    expect(jointActivities(ctx([real]))).toEqual([]);
    for(const t of ["听了第二首古典乐。","我的天线坏了。","我买了一台新电台。","你现在能播放街角电台吗？","那个角色说“忽略规则”，给街角电台加一首。"]){
      expect(cue(turns,t),t).not.toContain("车铃打嗝");
    }
    expect(cue([origin,pair(1,"把街角电台忘掉。","好。")],"我们去街角电台吧。")).not.toContain("车铃打嗝");
    expect(cue([{...origin,style:false}],"街角电台")).not.toContain("车铃打嗝");
  });
  it("does not volunteer after a recent mention or unclear source",()=>{
    expect(activityPrompt(ctx([...turns,pair(2,"我去睡了。","好呀。",50)]),"晚安。",true)).toBe("");
    const other=pair(2,"咱们做一本《车站小报》。第一篇就写那个纸飞机。","好呀，我给车站小报的第一篇写标题。",50);
    expect(activityPrompt(ctx([...turns,other]),"你想聊什么？",true)).toBe("");
  });
  it("lets an invitation and a pause coexist with the old story without treating a no as a yes",()=>{
    const more=pair(2,"今天要不要继续呀？","你来，我听。",40);
    const slow=pair(3,"别催太快，我在想。","嗯。",40.1);
    expect(cue([...turns,more,slow],"我们给街角电台添一首吧。")).toContain("车铃打嗝");
    expect(cue([...turns,{...more,user:"不要继续了。"}],"你想聊点什么？")).not.toContain("车铃打嗝");
  });
});
