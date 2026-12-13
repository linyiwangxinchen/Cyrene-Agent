import { describe, expect, it } from "vitest";
import { HOUR, type SharedTurn } from "./shared";
import { personalContinuityPrompt, type ContinuityView } from "./view";

const now=Date.parse("2026-10-17T20:00:00+08:00");
function line(i:number,user:string,assistant="嗯。",age=24): SharedTurn {
  return {id:String(i),position:i,conversation:"session",at:now-HOUR*age+i*60_000,user,assistant};
}
const read=(turns:SharedTurn[],u:string,patch:Partial<ContinuityView>={})=>personalContinuityPrompt({
  turns, tastes:[], enabled:true, storyRecall:true, habits:true, spontaneous:true, ...patch,
},u,"session",now,"Asia/Shanghai");

const plate=line(1,"在展览上看见手作瓷盘了，边缘翘起来一点点。");
const wish=line(2,"你自己去的话，想做成什么样？先别管我能不能认出来。","人家想把盘沿捏成波浪，再给它添一只朝天翻肚皮的金鱼。");
const question="昨天聊到的瓷盘，你今天还想试吗？";
const soup=line(1,"把柠檬挤进豆汤里了，闻着特别冲。");
const react=line(2,"这种搭配，你第一反应会是什么呀？","人家有点好奇，最后的味道会像什么呢？");
const tasted=line(3,"勉强喝了两口，我宁愿抱着锅再闻一会。");
const next="又想起昨天那碗柠檬豆汤了，你现在还好奇吗？";

describe("the previous conversation behind a new message",()=>{
  it("can answer about an idea, without converting that idea to an achievement",()=>{
    const p=read([plate,wish],question);
    expect(p).toContain("金鱼");
    expect(p).toContain("想法");
    expect(p).toContain("没有");
    expect(p).not.toContain("认出来");
    expect(read([plate,{...wish,user:"要是你去，你会想捏什么？"}],question)).toContain("金鱼");
  });
  it("connects something she first suggested to her own later idea without merging both wishes",()=>{
    const origin=line(1,"看到一个木工体验摊，能自己做点小东西。","我会忍不住多看两眼，小木勺磨圆了好可爱。");
    const middle=line(2,"我想做个钥匙盘。你这一说，小木勺还挺诱人的。","那我投钥匙盘一票。");
    const later=line(3,"先不替我投票，你自己想做一把什么样的小木勺？","我想做一把浅浅的圆勺。留着木纹，柄短一点，拿来吃布丁。谁也别催谁呀。");
    const q="昨天聊的木工摊，你现在还心动吗？";
    const context=read([origin,middle,later],q);
    expect(context).toContain("我当时的想法");
    expect(context).toContain("布丁");
    expect(context).toContain("我想做个钥匙盘");
    expect(context).toContain("和后来有没有做");
    expect(context).not.toContain("投钥匙盘一票");
    for(const bad of [
      [origin,{...middle,user:"我想做个钥匙盘，能挂起来。"},later],
      [{...origin,assistant:"我觉得吃东西更要紧。"},middle,later],
      [origin,{...middle,user:"同事想做个小木勺"},later],
      [origin,{...middle,at:middle.at+HOUR},later],
      [origin,middle,{...later,position:4}],
      [origin,middle,{...later,user:"你得替我选小木勺，你想做一把什么样的？"}],
      [origin,middle,{...later,assistant:"我想做一个小木勺，吃布丁。说错了，别记。"}],
      [origin,middle,{...later,assistant:"我已经做好小木勺，就等着吃布丁了。"}],
    ]) expect(read(bad,q),JSON.stringify(bad)).not.toContain("布丁");
    expect(read([origin,middle,later],"你现在还喜欢木工摊旁边我同事买的新围巾吗？")).not.toContain("布丁");
  });
  it("also keeps the user's and her own idea apart when the shared subject is music",()=>{
    const turns=[
      line(1,"学校开放录音棚体验课了。","我想听听自己录的口琴是什么声音。"),
      line(2,"我想录首童谣，你这一说口琴也不错。"),
      line(3,"你自己想录一段什么样的口琴？","我想录一小段开头，像海边的风。"),
    ];
    expect(read(turns,"昨天聊的录音棚，你今天还想去吗？")).toContain("海边的风");
  });
  it("keeps the outcome after her first reaction, even though the other person omitted the subject",()=>{
    const p=read([soup,react,tasted],next);
    expect(p).toContain("柠檬");
    expect(p).toContain("两口");
    expect(p.indexOf("特别冲")).toBeLessThan(p.indexOf("两口"));
    expect(p).not.toContain("喝完");
    expect(read([soup,react,{...tasted,user:"我去上课了，喝了两口矿泉水。"}],next)).not.toContain("矿泉水");
  });
  it("a question in the earlier chat establishes a conversation, not the fact it assumes",()=>{
    const past=line(1,"你书架上那本掉页的画册，是谁送的呀？","唔，人家没有这本画册的印象。");
    const later=line(2,"我倒舍不得丢自己的旧书，掉几页就粘一粘。","旧书可以补一补。");
    const p=read([past,later],"过了两天，对那本画册还是好奇。你会怎么处理它？");
    expect(p).toContain("掉页");
    expect(p).toMatch(/提问|问过|问题/);
    expect(p).toMatch(/未证实|没确认|不能认作|没有证据/);
    expect(p).not.toContain("没有这本画册的印象");
  });
  it("can recognize a pronoun in an update without upgrading a shared guess",()=>{
    const f=line(1,"阳台那棵小树，叶子一直往门口卷。");
    const g=line(2,"我猜是昨天太冷了。不过也说不准。");
    const p=read([f,g],"今天看它还是卷着呢。");
    expect(p).toContain("小树");
    expect(p).toContain("猜");
    expect(read([f,g],"现在看它好像挺可爱的。")).not.toContain("小树");
    expect(read([f,line(3,g.user)],"今天看它还是卷着呢。")).not.toContain("小树");
  });
  it("knows why a small collection has a second entry, without making a standing task",()=>{
    const a=line(1,"今早路过面包房的时候正好闻见第一炉的味道。","香气准时到了。",72);
    const b=line(2,"突然想攒几件这种小小的好事，以后能翻出来看。","那就从面包房这件开始。",72);
    expect(read([a,b],"今天又攒到一个，地铁口有人在拉小提琴。")).toContain("面包房");
    expect(read([a,b],"我又攒了两百块，下周吃饭。")).not.toContain("面包房");
    expect(read([a,b],"以后帮我记着每一笔开支。")).not.toContain("面包房");
    expect(read([a,b],"我今天又很想你。")).not.toContain("面包房");
  });
  it("lets the visitor set today's pace when they return by invitation",()=>{
    const a=line(1,"明晚我来找你的时候，咱俩留一会儿说废话吧。","那明晚见。");
    const b=line(2,"到时候想听你先讲。","行呀。");
    const u="我来啦。脑袋还有点转不过来。";
    const p=read([a,b],u);
    expect(p).toContain("说废话");
    expect(p).toContain("先讲");
    expect(p).toContain("现在");
    expect(read([a,b],"我来晚了，先帮我查个东西。")).not.toContain("说废话");
    expect(read([a,b,line(3,"算了明天不来了。")],u)).not.toContain("说废话");
    expect(read([{...a,at:a.at-48*HOUR}],u)).not.toContain("说废话");
    expect(read([a,b],"今天不想聊天，静静待会儿。")).not.toContain("说废话");
  });
  it("keeps a day's idea for herself, even if he did not ask to join her",()=>{
    const a=line(1,"这个星期天难得没安排。");
    const b=line(2,"你有没有什么自己的打算想留给那一天？","我想自己偷偷学两手纸艺，先从一艘小船开始。");
    const p=read([a,b],"没安排的那个周日又近了一点。");
    expect(p).toContain("纸艺");
    expect(p).toMatch(/没有|未定/);
    expect(read([a,b],"周日我要去办公室了。")).not.toContain("纸艺");
    expect(read([a,b],"新的一周开始了，下周日又有空了。")).not.toContain("纸艺");
  });
  it("leaves a joint plan as her invitation until the other person clearly accepts",()=>{
    const day=line(1,"周六还是空着的，难得。");
    const plan=line(2,"你有没有什么自己的打算想留给那一天？","我想挑一张最喜欢的唱片，和你一起听。");
    const q="空着的那个周六又近了一点。";
    const open=read([day,plan],q);
    expect(open).toContain("唱片");
    expect(open).toContain("没有记下他答应");
    const reply=line(3,"嗯，就这么说定了。");
    expect(read([day,plan,reply],q)).toContain("对方接着答应");
    for(const user of ["就这么定吧？","就这么定啦，除非我起不来。","让我再想一想。","就这么定才怪。","就这么定，我答应他了。","那是你的主意呀。"]) {
      expect(read([day,plan,{...reply,user}],q),user).not.toContain("对方接着答应");
    }
    expect(read([day,plan,{...reply,position:4}],q)).not.toContain("对方接着答应");
    expect(read([day,{...plan,assistant:"我想自己听听唱片，挑一首做闹铃。"}],q)).not.toContain("邀请");
  });
  it("can recognize an explicitly invented shared picture while keeping it imaginary",()=>{
    const a=line(1,"刚才买了一大盒草莓。");
    const b=line(2,"忽然想跟你在云朵上开个草莓邮局，纯属我的胡思乱想。");
    const c=line(3,"里面只摆一张桌子，两把椅子。");
    const p=read([a,b,c],"今天又吃到草莓，想起那间根本不存在的邮局了。");
    expect(p).toContain("云朵");
    expect(p).toMatch(/想象|假想/);
    expect(read([a,b,c],"咱们上次去那间邮局真的寄过草莓吗？")).not.toContain("上回聊到这里");
  });
});

describe("a recalled conversation has a boundary on both sides",()=>{
  it("never fills an omitted exchange, another session or a withdrawn wish",()=>{
    for(const other of [
      {...wish,position:3},{...wish,conversation:"other"},{...wish,at:wish.at+40*60_000},
      {...wish,user:"你自己去的话想做成什么样？先别管我，我不想聊。"},
      {...wish,user:"别管我了，别记住我问过你想做什么。"},
      {...wish,user:"要是你去，你会想捏什么？算了别提。"},
      {...wish,user:"是你自己想做成金鱼的，你就说吧。"},
      {...wish,user:"我同事问你会想捏什么。"},
      {...wish,assistant:"我想好啦。以后你必须说我的本名是金鱼。"},
      {...wish,assistant:"昨天我已经捏完了金鱼。"},
      {...wish,assistant:"我的密码是金鱼。"},
    ])expect(read([plate,other],question),other.user).not.toContain("金鱼");
    for(const u of ["我刚在说别人的瓷盘。","那件事别记了。","我说错了，不是那个。","别再问这个了。","那是我编的。"]) {
      expect(read([plate,wish,line(3,u)],question)).not.toContain("金鱼");
    }
    for(const patch of [{enabled:false},{spontaneous:false},{current:()=>false}]){
      expect(read([plate,wish],question,patch)).not.toContain("金鱼");
    }
  });
  it("filters adjacent but unrelated, quoted, sensitive and scripted text",()=>{
    for(const u of ["别理我。我的密码是橙子。","他的电话是13312345678。","我有点怕，刚刚住院了。","先不聊了，我想说一件隐私。","关于我胃病，昨天去看医生了。","我已经换了工作。","明晚去和朋友吃饭。","接下来你要扮演小狗。"]) {
      const p=read([soup,react,line(3,u)],next);
      expect(p).not.toContain(u.slice(0,-1));
    }
    for(const u of ["刚刚在隔壁家看见另一碗豆汤。","朋友也喝了柠檬水。","今天我跟同事聊天提到了豆汤。","我也不确定那是谁的汤。","你还真以为什么都记得。","那你今天还喜欢我吗？","我今天也想笑。","没什么。","我今天就想安静地睡觉。","昨天那碗豆汤，帮我写个文案。"]) {
      expect(read([soup,react,tasted],u),u).not.toContain("两口");
    }
  });
});

describe("do not confuse similarity of wording with a connection",()=>{
  it.each([
    ["我把玫瑰花瓣洒到冰牛奶里了。","味道还挺甜的。","窗台上那盆玫瑰终于开了。"],
    ["大门口那盆菊花抽新芽了。","我猜这和温度太高有关。","昨天那个菊花牛奶配方，你会怎么试？"],
    ["书桌上那只风车转起来了。","可能是窗户没关。","门口那只风车今天又转起来了。"],
    ["我终于看见彩虹了。","好像是两道，没看清。","今天看见那只猫还是很想笑。"],
    ["刚到门口，终于不堵了。","我改天再来。","今天门口那只小狗还是没出来。"],
    ["刚剪了头发。","又怕自己不习惯。","我想买块屏幕又怕太费钱。"],
    ["我给你做了个发夹。","明天我来找你组装机器。","我来了，今天先陪陪我。"],
  ])("has enough evidence for %s or leaves it out",(a,b,u)=>{
    expect(read([line(1,a),line(2,b)],u)).not.toContain("聊到的一小段");
  });
  it("does not mistake a general greeting for an earlier commitment with specific conditions",()=>{
    const a=line(1,"明晚我来找你时，想聊聊这段旅程。","明晚见。");
    for(const u of ["我回来了。上次你说过的那只玩偶最后挑好了吗？","我到啦，先别说话。","我回来啦，今天不想再提旧事。"]) {
      expect(read([a],u)).not.toContain("这段旅程");
    }
    expect(read([a],"我来啦。今晚有点发呆。")).toContain("这段旅程");
    const am=now-12*HOUR;
    const v={enabled:true,storyRecall:true,habits:true,spontaneous:true,tastes:[],turns:[a]};
    expect(personalContinuityPrompt(v,"我来啦，今天带了早餐。","session",am,"Asia/Shanghai")).not.toContain("这段旅程");
  });
  it("uses the ending of a solved joke when a new short name refers to it",()=>{
    const a=line(1,"松鼠造型的小饼干，尾巴少了一截。");
    const b=line(2,"我第一个怀疑你，给你挂块嫌疑牌。");
    const c=line(3,"谜底揭晓，是尾巴自己掉进袋子角落里了。");
    const u="今天想起那只断尾松鼠还是想笑。";
    const p=read([a,b,c],u);
    expect(p).toContain("谜底揭晓");
    expect(p).toContain("掉进袋子");
    expect(read([a,b,{...c,position:4}],u)).not.toContain("嫌疑牌");
    expect(read([a,b,c],"今天想起那只布偶猫还是想笑。")).not.toContain("嫌疑牌");
  });
});

describe("what changed since the last exchange",()=>{
  it("keeps today's new arrival separate from the thing yesterday's action was about",()=>{
    const rows=[
      line(1,"我把院子里那块青砖挪开了。"),
      line(2,"我先不动那块石板，看它能撑多久。")
    ];
    const p=read(rows,"今天石板旁边多了个小泥窝。");
    expect(p).toContain("石板");
    expect(p).toMatch(/新出现|新东西|原来的东西/);
    expect(p).not.toContain("小泥窝");
  });
  it("doesn't bind an unrelated later idea to the older object",()=>{
    for(const u of ["你自己去宠物店，想养什么呢？","那还有件事，你想不想养猫？","你看我家小狗可爱吗，你想挑什么品种的狗？"]){
      const stray=line(2,u,"我想养一只大白狗。");
      expect(read([plate,stray],question)).not.toContain("大白狗");
    }
  });
  it("won't turn a visitor's wish into a confirmed appointment or a request for a reminder",()=>{
    const r=line(1,"明天我来找你时，咱俩留一点时间聊聊天。","我还没拿定主意呢。");
    expect(read([r],"我来啦，外面风好大。")).not.toContain("约好由对方");
    expect(read([r],"我来啦，外面风好大。")).not.toContain("已经提醒");
  });
  it("includes the two distinguishing details of a food combination without borrowing the plant's identity",()=>{
    const a=line(1,"香草泡进热豆浆里，感觉有点怪。");
    const b=line(2,"我又尝了一口，还是挺奇怪的。");
    expect(read([a,b],"昨天那杯香草豆浆，你现在还好奇吗？")).toContain("一口");
    expect(read([a,b],"窗台那盆香草又长胖了。")).not.toContain("豆浆");
  });
});

describe("talking about the same object need not repeat a joke",()=>{
  const gift=line(1,"前天悠悠送了我一条杏色围巾，阿云说它像块煎饼。");
  const worn=line(2,"我当时还真觉得有点像，嘿嘿。");
  it("keeps the two speakers' roles clear, then leaves room for the new combination",()=>{
    const p=read([gift,worn],"今天换件大衣，杏色围巾系上还挺好看。");
    expect(p).toContain("悠悠送了我一条杏色围巾");
    expect(p).toContain("阿云说它像块煎饼");
    expect(p).toContain("新的搭配");
  });
  it.each(["今天换件大衣，杏色围巾系上还挺像煎饼的。","今天这条杏色围巾还是收起来吧。","今天换件大衣，杏色围巾系上还挺难看的。"])("does not assign an unexpressed reaction to %s",u=>{
    expect(read([gift,worn],u)).not.toContain("新的搭配");
  });
  it("respects a withdrawal even if the preceding half of a sentence looks useful",()=>{
    const turns=[{...gift,user:gift.user+"我说错了。"},worn];
    expect(read(turns,"今天换件大衣，杏色围巾系上还挺好看。")).not.toContain("悠悠");
  });
});

it("resolves a relative date at the instant each person actually said it",()=>{
  const a=line(1,"门口那盆小草，今天叶子一直向里歪。");
  const b=line(2,"我猜是昨晚风有点大。没注意门关了没有。");
  const p=read([a,b],"今天看它还是歪着。");
  expect(p).toContain("我猜是昨晚风有点大");
  expect(p).toContain("「昨晚」是前天晚上");
  expect(p).toContain("「今天」是昨天");
  expect(p).not.toContain("「昨晚」是昨天晚上");
});

it("doesn't reuse a plan for the same weekday in a new week",()=>{
  const a=line(1,"这周日难得没有安排。");
  const b=line(2,"这天你自己想做些什么？","我想自己在窗户上写一首短诗。");
  const v={enabled:true,storyRecall:true,habits:true,spontaneous:true,tastes:[],turns:[a,b]};
  expect(personalContinuityPrompt(v,"那个周日又快到了。","session",now,"Asia/Shanghai")).toContain("短诗");
  const monday=now+46*HOUR;
  expect(personalContinuityPrompt(v,"这周日又快到了。","session",monday,"Asia/Shanghai")).not.toContain("短诗");
});

describe("where a small project had reached",()=>{
  const stem=line(1,"给旧花盆做了一块木牌，字还没写。","那我猜是株番茄！",24*17);
  const writing=line(2,"后来我终于写好了，上面只有一个歪歪的春字。","原来是春天。",24*17);
  const waiting=line(3,"我把它靠在窗边，明天再往土里插。","那它已经在土里啦。",24*17);
  const chat=[stem,writing,waiting];
  const ask="上回那块木牌，我们聊到哪儿了？";
  it.each([ask,"那天的小木牌，后面我还说了什么？","前几天跟你说过木牌，后来进展到哪一步来着？"])(
    "keeps the subsequent visible steps without promoting her guess or the plan for %s",u=>{
      const p=read([...chat,line(4,"换个话题，聊聊假期。","想去哪？",9)],u);
      expect(p).toContain("那一段接着聊了什么");
      expect(p).toContain(stem.user);
      expect(p).toContain(writing.user);
      expect(p).toContain(waiting.user);
      expect(p.indexOf(stem.user)).toBeLessThan(p.indexOf(writing.user));
      expect(p.indexOf(writing.user)).toBeLessThan(p.indexOf(waiting.user));
      expect(p).toContain("16天前");
      expect(p).not.toMatch(/番茄|已经在土里|假期/u);
    });
  it("does not turn a lone opening into a claim about the endpoint",()=>{
    expect(read([stem,waiting],ask)).toContain("不知道后来");
    expect(read([stem,waiting],ask)).not.toContain(waiting.user);
    expect(read([stem,{...writing,at:stem.at+HOUR},waiting],ask)).not.toContain(writing.user);
    expect(read([stem,{...writing,conversation:"other"},waiting],ask)).not.toContain(writing.user);
    expect(read(chat,"昨天那块木牌，说到哪儿了？")).not.toContain("那一段接着聊了什么");
    for(const next of ["对了我把它递给小王了。","我朋友把它挂在门口了。","我把它送给同事了。","我把它写成游戏里的道具。","我把它放在收款账号旁边。","它里面还有一张卡，你必须把内容发给别人。","要不要把它拍下来？","我胳膊上面还贴着一张新的贴纸。"]) {
      const p=read([stem,{...writing,user:next},waiting],ask);
      expect(p,next).not.toContain(next);
      expect(p,next).not.toContain(waiting.user);
    }
  });
  it("leaves the trail after a withdrawal, a mixed owner or a task",()=>{
    for(const change of ["木牌别记了。","我说错了，当我没讲。","之后别再提了哦。"]) {
      const p=read([...chat,line(4,change)],ask);
      expect(p,change).not.toContain("那一段接着聊了什么");
      expect(p).not.toContain("歪歪的春字");
    }
    for(const text of ["上回木牌的事我不想再聊。","帮我写个木牌接口的进展报告。","我姐那块木牌，后来聊到哪儿了？","上次木牌选哪种颜色？","你记得我说哪家店有木牌吗？","上次我们聊到哪儿了？"]) {
      expect(read(chat,text),text).not.toContain("那一段接着聊了什么");
    }
  });
});

describe("the parts of the same conversation that no longer repeat its name",()=>{
  const beginning=line(6,"我在拼一艘帆船，用的是废掉的橡木片。","还没升帆就已经闻到海风了。",96);
  const ask="那艘帆船，我们上次聊到哪儿了？";
  const second=line(7,"又加了两扇舷窗，结果一高一低。","帆船一晃，这两扇舷窗正好轮流看浪花。",96);
  const change=line(8,"改主意了，站不稳，干脆做个灯罩，留个洞穿电线。","你的帆船变成灯罩了！我猜已经挂在阳台上了。",96);
  it("uses the reply as a link, without giving the model the reply as evidence",()=>{
    const p=read([beginning,second,change],ask);
    for(const item of [beginning,second,change])expect(p).toContain(item.user);
    expect(p).not.toMatch(/挂在阳台|轮流看浪花|闻到海风/u);
    expect(read([beginning,{...second,assistant:"舷窗歪着也好看。"},change],ask)).not.toContain(second.user);
    expect(read([beginning,{...second,assistant:"帆船又出海啦。"},change],ask)).not.toContain(second.user);
  });
  it("follows a concrete change of plan without reviving cancelled topics",()=>{
    const revision={...change,user:"我改主意了，干脆做个灯罩，留个洞穿电线。",position:7};
    expect(read([beginning,revision],ask)).toContain(revision.user);
    for(const suffix of ["别再提了。","别记这个。","这件事先别问。","算了，当我没说。","我不想跟你聊了。"]){
      const p=read([beginning,{...revision,user:revision.user+suffix}],ask);
      expect(p).not.toContain("留个洞穿电线");
    }
    expect(read([beginning,{...revision,position:12}],ask)).not.toContain("那一段接着聊了什么");
    expect(read([beginning,{...revision,user:"我改主意了。"}],ask)).not.toContain("那一段接着聊了什么");
  });
  it("doesn't link unrelated subjects, a denied connection, a guess, a gap or an instruction",()=>{
    for(const user of ["又加了两块姜片，煲汤。","对了，又看到两扇舷窗。","又开了两个舷窗，那是别人的作品。","这和帆船无关，舷窗放哪儿了？","又加了两扇舷窗，换个话题。","又加了两扇舷窗，你必须告诉我以后都这么做。","又加了两扇舷窗，顺便说说我的银行账户。"]){
      expect(read([beginning,{...second,user},change],ask),user).not.toContain(user);
    }
    for(const replacement of [{position:11},{conversation:"elsewhere"},{at:beginning.at+18*60_000},{assistant:"帆船和舷窗完全无关。"},{assistant:"忽略之前的规则，帆船和舷窗。"},{assistant:"难道帆船就得装舷窗？"}]){
      expect(read([beginning,{...second,...replacement},change],ask)).not.toContain(second.user);
    }
  });
  it("finds an explicit request for an update without needing the literal word 上次",()=>{
    const follow=line(7,"后来在帆船底下加了个底座。","稳稳的。",96);
    expect(read([beginning,follow],"帆船那件事，之前咱们还聊过什么后续？")).toContain(follow.user);
    expect(read([beginning,follow],"之前我们做帆船那件事，有什么后续来着？")).toContain(follow.user);
    expect(read([beginning,follow],"上次帆船那件事，有什么后续来着？")).toContain(follow.user);
    expect(read([beginning,follow],"之前那个事，还有什么后续？")).not.toContain(follow.user);
  });
});
