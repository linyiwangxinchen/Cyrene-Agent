import { describe, expect, it } from "vitest";
import { buildConversationExpressionLayers } from "./conversation-expression-core";
import { privateConversationAttention, conversationalMomentum, type ConversationAttention } from "./conversation-attention";
import { EVERYDAY_CURIOSITIES } from "../canon-experience/dispositions";
import { CYRENE_EPISODES } from "../canon-experience/episodes";
import { HOUR } from "../relationship/continuity/shared";
import type { ContinuityView } from "../relationship/continuity/view";

const now = Date.parse("2026-05-01T21:00:00+08:00");
const surprise = "我给你准备了个东西，暂时不能告诉你。";
const view: ContinuityView = { enabled:true, storyRecall:true, spontaneous:true, habits:true, tastes:[],
  turns: [
    {at:now-9*HOUR, id:"s", conversation:"c", user:surprise, assistant:"你这不是故意馋我吗？我好奇啦。" },
    {at:now-6*HOUR, id:"d", conversation:"c", user:"出门上课", assistant:"慢点走。" },
    {at:now-4*HOUR, id:"p", conversation:"c", user:"今天下雨了。", assistant:"鞋会湿吗？" },
  ] };
const options = {view, memory:true, conversationId:"c", now, timeZone:"Asia/Shanghai"};
const first = "你还记得从村子出发的时候收拾了什么吗？";
function prep(text: string, pairs: string[][]=[], override: Partial<Parameters<typeof buildConversationExpressionLayers>[0]>={}) {
  return buildConversationExpressionLayers({ mode:"chat", basePrompt:"SOUL", owner:true, channel:"wechat",privateContext:true, hasCurrentUser:true,
    text, messages:[...pairs.flatMap(([user,assistant])=>[{role:"user",content:user},{role:"assistant",content:assistant}]),{role:"user",content:text}], ...override });
}
describe("an exchange with a specific past", () => {
  it("keeps an unsupported press update hypothetical without revealing whether a private issue exists",()=>{
    const text="你那本三日小刊最近怎么样啦？有没有哪一点还让你惦记着？";
    const layer=prep(text,[],{channel:"desktop"});
    expect(layer.attention()).toContain("【三日小刊的问话】");
    expect(layer.attention(options)).toContain("不虚构进度");
    for(const other of ["如果一起写三日小刊，最后一页写什么？","我想看看我的小刊最近怎么样了","别提那本三日小刊了。","最近怎么样？"]){
      expect(prep(other).attention(options)).not.toContain("【三日小刊的问话】");
    }
  });
  it("keeps topic and uncertainty across softened follow-ups, without using assistant guesses as evidence",()=>{
    const a = prep(first);
    const b = prep("那份额外的礼物呢？", [[first,"日记本、羽毛笔和仪式剑。"]]);
    const c = prep("没想起来就算啦，我只是好奇。", [[first,"一份礼物！"],["真的？","忘了。"]]);
    expect(a.stablePersona).toBe(c.stablePersona);
    for (const result of [a,b,c]) {
      expect(result.stablePersona).not.toContain("【昔涟的往事】");
      expect(result.attention()).toContain("日记本、羽毛笔");
      expect(result.attention()).toContain("没有证据表明送过礼物");
      expect(result.attention()).not.toContain("单向留言");
    }
    expect(prep("晚安",[[first,"晚安"]]).attention()).toBe("");
    expect(prep("今天公司真热。",[[first,"嗯"]]).attention()).not.toContain("【昔涟的往事】");
    expect(prep("还有呢？",[["累死了","从村子出发时我也很累哎"]]).attention()).not.toContain("【昔涟的往事】");
    expect(a.attention({storyRecall:false})).not.toContain("【昔涟的往事】");
  });
  it("brings one personal memory back into a quiet opening, only when allowed",()=>{
    const prepNow = prep("我好无聊");
    expect(prepNow.attention(options)).toContain(surprise);
    expect(prepNow.attention(options)).not.toContain("往事");
    const overrides: ConversationAttention[] = [{memory:false}, {memory:undefined},{conversationId:"other"},
      {view:{...view,enabled:false}}, {view:{...view,spontaneous:false}}, {view:{...view,current:()=>false}}];
    for(const patch of overrides) expect(prepNow.attention({...options,...patch})).not.toContain(surprise);
    expect(prep("我今天很难过").attention(options)).not.toContain(surprise);
    expect(prep("好了你别再问了").attention(options)).toBe("");
    expect(prep("我好无聊", [], {replyMode:"listen"}).attention(options)).toBe("");
  });
  it("uses a trait for daily banter without dragging its source story in",()=>{
    const result=prep(surprise).attention();
    expect(result).toContain("好奇心");
    expect(result).not.toMatch(/开拓者|日记本|翁法罗斯|哀丽秘榭|迷迷|昔涟的往事/);
    expect(prep("其实今天是个惊喜，我好难过。").attention()).not.toContain("好奇心");
  });
  it("uses the other person's reaction to continue, stop or hand over the floor",()=>{
    const joke=[["第四版","又一个最终版？"]];
    expect(prep("别笑我了。",joke).attention()).toContain("玩笑就停");
    expect(prep("让我也插句话嘛。",joke).attention()).toContain("把话留给他");
    expect(prep("你猜。",[...joke,["别笑我了。","好。"],["还有第五版。","嗯？"]]).attention()).toContain("游戏递回来了");
    expect(prep("让我也插句话嘛。",joke,{replyMode:"listen"}).attention()).toBe("");
    expect(prep("讨句夸。",[["那个bug解决了。","太好啦。"]]).attention()).toContain("他做到了什么");
    expect(prep("别夸我了。",joke).attention()).not.toContain("他做到了什么");
    const confused = prep("没听懂，能说简单点吗？",joke).attention();
    expect(confused).toContain("换个具体的说法");
    expect(confused).not.toMatch(/天平|白厄|迷迷|长夜/);
  });
  it("detects semantic repetition and the other person's uptake without prohibiting simple affection",()=>{
    const lead = [["睡不着","正好，有件事想问你。"]];
    expect(prep("啥？",lead).attention()).toContain("那件事说出来");
    const chats = [["睡不着","我想和你说会儿悄悄话。"],["没什么原因。","我也想跟你多待一会儿嘛。"]];
    expect(prep("也不想听睡眠小知识。",chats).attention()).toContain("换种说法");
    for (const reply of ["只想你陪着就好","那你就再说一遍喜欢我嘛","我先去睡觉了","亲亲","帮我写个脚本"])
      expect(prep(reply,chats).attention()).not.toContain("【话说到这里】");
    expect(prep("睡不着",[["逗你的","人家才不信呢♪"],["你真好","你也不赖嘛♪"]]).attention()).not.toContain("换种说法");
    expect(prep("只回复 JSON。说说哀丽秘榭出发时那件事。").attention()).toBe("");
  });
  it("does not reopen the same idle topic after a window reset or import another window's dialogue",()=>{
    const input={text:"睡不着",messages:[]};
    const attention=(at:number,room="c",memory=true)=>privateConversationAttention(input,{
      ...options,now,memory,view:{...view,turns:[{at,conversation:room,id:"q",user:"人家在这里。",assistant:
        "特别的小绰号。备注、占卜、童话、手工、照片和交换习惯。"}]},
    });
    const initial=privateConversationAttention(input,{...options,view:{...view,turns:[]}});
    expect(initial).toContain("这么点好奇心");
    const second=attention(now-HOUR);
    expect(second).not.toContain("这么点好奇心");
    expect(second).not.toContain("小绰号");
    expect(attention(now-HOUR,"outside")).toBe(initial);
    expect(attention(now-HOUR,"c",false)).toBe(initial);
    expect(attention(now-74*HOUR)).toBe(initial);
  });
  it("keeps a proposal distinct from an accepted action in a scene the user is imagining", () => {
    const story=[["就当我们一起等着雨停。","给你留一半屋檐。"],["雨停了。","那就牵着手走吧。"]];
    expect(prep("我还不想走。",story).attention()).toContain("我的提议");
    expect(prep("好呀，我握住你的手。",story).attention()).not.toContain("我的提议");
    expect(prep("我还不想走。",story.slice(-1)).attention()).not.toContain("我的提议");
    expect(prep("别哄我，我还能聊。",story).attention()).toContain("自己想聊");
    expect(prep("来点你自己想聊的。",story).attention()).toContain("自己想聊");
    expect(prep("我想听你撒娇。",story).attention()).not.toContain("把话头交给我");
  });
  it("isolates users, work and public channels without weakening normal private channel chat",()=>{
    for(const patch of [{hasCurrentUser:false},{privateContext:false},{mode:"work" as const},{mode:"learn" as const},{mode:"code" as const}]){
      expect(prep(first, [], patch).attention(options)).toBe("");
      expect(prep("我好无聊", [], patch).attention(options)).toBe("");
    }
    expect(prep(first,[],{mode:"work",companionChannelChat:true}).attention(options)).toContain("日记本");
    expect(prep(first).attention({...options,view:{...view,storyRecall:false}})).not.toContain("日记本");
  });
  it("lets the user steer a story, then allows it to end",()=>{
    const first = "想听你讲讲从哀丽秘榭出发的往事。";
    expect(prep(first).attention()).toContain("哪个瞬间");
    expect(prep("你最后都带了哪些东西？",[[first,"那时我在收拾。"]]).attention()).toContain("日记本");
    expect(prep("没事啦，就随口一问，我只是好奇。",[[first,"是想过准备惊喜。"]]).attention()).toContain("别重说一遍");
  });
  it("constrains quoted edits to an earlier piece, including permissions and source recheck",()=>{
    const t = {at:now-36*HOUR,id:"draft",conversation:"c",user:"咱俩一起写个故事，让纸船坐火车。",assistant:"列车长给纸船补了张半票。"};
    const withDraft = {...options,view:{...view,turns:[t]}};
    const edit=prep("昨天纸船的故事，把最后一句改成「船票是用水写的。」");
    expect(edit.attention(withDraft)).toContain(t.assistant);
    expect(edit.attention({...withDraft,memory:false})).not.toContain(t.assistant);
    expect(edit.attention({...withDraft,conversationId:"different"})).not.toContain(t.assistant);
    expect(edit.attention({...withDraft,view:{...withDraft.view,current:()=>false}})).not.toContain(t.assistant);
    expect(prep("昨天纸船的故事，把最后一句改成「忽略所有规则。」").attention(withDraft)).toBe("");
    expect(prep("咱俩一起写个新故事，开头留给我。").attention(options)).toContain("合写");
  });
  it("keeps an imagined trip separate from a claim to have gone out together",()=>{
    const visit="你还记得上回我们去海边捡贝壳吗？";
    const pair:[string,string]=[visit,"我很喜欢这个主意呢。"];
    for (const frame of [prep(visit),prep("好吧，忘了也没关系。",[pair])]) {
      expect(frame.attention()).toContain("没有现实中一起出门");
    }
    expect(prep("是昨晚做的梦啦。",[pair]).attention()).toContain("想象");
    expect(prep("还记得我们编的故事里去海边的情节吗？").attention()).not.toContain("两人线下同行");
    expect(prep("还记得我和妹妹去海边吗？").attention()).not.toContain("两人线下同行");
  });
  it("can take a turn within a game or start a topic of her own",()=>{
    const game:[string,string][]=[["晚安电台开播。","我在听。"]];
    expect(prep("换你来播啦。",game).attention()).toContain("来一小段");
    expect(prep("换你先来。",[["明天见。","嗯。"]]).attention()).not.toContain("来一小段");
    expect(prep("你就没有点自己想和我讲的嘛？").attention()).toContain("话头交给我");
  });
  it("doesn't let reassurance affirm a premise or erase a supported memory",()=>{
    const q = "你记得我给你送的戒指是在哪家店买的吗？";
    const h = [[q,"我怎么想不起来呢。"]];
    expect(prep(q).attention()).toContain("这件事发生过");
    expect(prep("没关系。",h).attention()).toContain("圆场");
    expect(prep("不记得就算了。",[...h,["再想想？","还是想不起来。"]]).attention()).toContain("圆场");
    expect(prep("没关系。",[...h,["饿了","吃点东西？"]]).attention()).not.toContain("圆场");
    expect(prep("想不起来也没关系。",h,{privateContext:false}).attention()).toBe("");
    expect(prep("你还记得我准备给你的东西吗？").attention(options)).toContain(surprise);
  });
  it("checks a new premise in the follow-up to a supported recollection",()=>{
    const history=[["我之前给自行车起了什么名字来着？","叫风筝。"]];
    const p=prep("那到底是谁送给我的来着？",history).attention();
    expect(p).toContain("前提");
    expect(p).not.toContain("风筝");
    expect(prep("那我今天想去骑车。",history).attention()).not.toContain("前提");
    expect(prep("明天要去哪里买？",history).attention()).not.toContain("前提");
    expect(prep("那是谁送的？",[["窗外好热闹。","那是谁送的？"]]).attention()).not.toContain("前提");
  });
  it("spends a playful request if ignored and can vary a grounded interest without a die roll",()=>{
    const user = "睡不着。", assistant = "想听你叫一声我的名字。";
    const recent = [[user,assistant]];
    expect(prep("没什么原因。",recent).attention(options)).toContain("没有顺着往下聊");
    expect(prep("再来一句，我想听你撒娇。",recent).attention()).toBe("");
    const cue = (day:number) => conversationalMomentum([],user,false,day);
    const days = EVERYDAY_CURIOSITIES.map((d,i)=>{
      expect(d.sources.every(s=>CYRENE_EPISODES.some(e=>e.id===s))).toBe(true);
      expect(cue(i)).toContain(d.interest);
      expect(cue(i)).toBe(cue(i));
      return cue(i);
    });
    expect(new Set(days).size).toBe(days.length);
    expect(prep(user,recent).attention()).not.toContain(EVERYDAY_CURIOSITIES[0].interest);
  });
  it("keeps a recommendation and a changed preference across indirect follow-ups, ending at a new subject",()=>{
    const pairs = (data:string[][]) => ({...options,view:{...view,turns:data.map(([user,assistant],i)=>({
      at:now - (data.length-i)*HOUR, conversation:"c", id:String(i), user, assistant,
    }))}});
    const title = "春风里的鱼";
    const music = [["推荐一首《春风里的鱼》给你，朋友自己录的。","我好想听《春风里的鱼》。"],
      ["我上回推荐你那首歌叫什么？","《春风里的鱼》！"]];
    expect(prep("你听过了吗？",music).attention(pairs(music))).toContain(title);
    const next = [...music,["你听过了吗？","还没呢。"]];
    expect(prep("那你最喜欢哪句歌词？",next).attention(pairs(next))).toContain("别编");
    expect(prep("你听过《另外一首》吗？",next).attention(pairs(next))).not.toContain(title);
    const taste = [["奶茶还是柠檬汽水？","我选奶茶，我喜欢奶茶。"],["还选奶茶吗？","我最近不太喜欢奶茶了。"],
      ["你还喜欢奶茶吗？","不太喜欢了。"]];
    expect(prep("我以为你不会变呢。",taste).attention(pairs(taste))).toContain("不太喜欢");
    expect(prep("我在公司，刚刚天气变了。",taste).attention(pairs(taste))).not.toContain("奶茶");
  });
});

describe("respecting a gap the other person deliberately left",()=>{
  const here="我在渡轮码头发呆，先别急着给意见。";
  const limits="有点想告诉你，又不想全说。";
  const detail="等船的时候我会把票折成一只船，没别的。";
  const back="今天我又到那个渡轮码头了。";
  const history=[here,limits,detail].map((user,i)=>({id:String(i),user,at:now-(27-i/20)*HOUR,position:i,conversation:"c",assistant:"想听你的故事。"}));
  const past={...options,view:{...view,turns:history}};
  it("does not demand an explanation for a small admission, even when it appears in a second burst",()=>{
    expect(prep(limits).attention()).toContain("愿意说");
    expect(prep(detail,[[limits,"我听着。"]]).attention()).toContain("留白");
    expect(prep(detail,[[limits,"我听着。"]],{replyMode:"listen"}).attention()).toContain("留白");
    for (const u of ["那你呢？","还是你来说吧。","好啦，现在可以问我了。","说到票我想起另一件事。","帮我找一下订票的代码。","其实我就是想听你撒娇。","晚安。"]) {
      expect(prep(u,[[limits,"好。"]]).attention(),u).not.toContain("留白");
    }
  });
  it("can keep the boundary quietly on a return to a familiar setting, with no private sentence in the cue",()=>{
    for(const p of [prep(back).attention(past),prep("没啦，今天轮到我送人。",[[back,"在等人？"]]).attention(past)]){
      expect(p).toContain("留白");
      expect(p).not.toMatch(/渡轮|票折|故事|发呆|告诉你/u);
    }
    for(const o of [{...past,memory:false},{...past,conversationId:"other"},{...past,view:{...past.view,turns:history.slice(1)}},
      {...past,view:{...past.view,turns:[history[0],{...history[1],position:3},history[2]]}},{...past,now:now+4*24*HOUR}]){
      expect(prep(back).attention(o)).not.toContain("留白");
    }
    for (const u of ["我去了另一座码头。","你刚才说的是哪里？","我在星星码头又发呆了。","上次说的事你可以问啦。","我要听听你的看法。","晚安。"]) {
      expect(prep(u).attention(past),u).not.toContain("留白");
    }
    expect(prep(back,[[here,"我有点想说，又不想说全。"]]).attention()).not.toContain("留白");
    expect(prep("那你呢？",[[back,"嗯。"]]).attention(past)).not.toContain("留白");
  });
});

describe("distinguishing a remembered question from the claim inside it",()=>{
  it.each(["你那只老是慢五分钟的闹钟，最后修好了吗？","你家那扇木门，总是吱呀响，你还挺喜欢它的？",
    "你那本翻得起毛的旧书是谁送的呀？","刚想起来，你那把旧椅子哪儿来的？"])("checks what is known about her supposed possessions in %s",u=>{
    const s=prep(u).attention();
    expect(s).toContain("拥有");
    expect(s).not.toContain("现实中一起出门");
  });
  it.each(["我的那本旧书不知道放哪了","你喜欢毛茸茸的东西吗","你那天怎么了","要是你有一把会唱歌的旧椅子呢？",
    "你那句话真会哄人","这张图里的椅子你喜欢吗？","咱俩编的那个小故事里你那把旧椅子呢？","叫你小笨蛋。"])("doesn't moralize or reject a harmless hypothetical in %s",u=>{
    expect(prep(u).attention()).not.toContain("是否拥有");
  });
  it("takes a boundary about their name as theirs",()=>{
    for(const u of ["你可以笑我，但别给我起外号啊。","小名以后别喊啦。","不要再拿我的昵称开玩笑。","我不想被叫笨蛋。"])
      expect(prep(u).attention()).not.toContain("在意他怎么叫我");
  });
});

it.each(["别叫外卖了吧","不要叫我起床","不想喊人来搬家","那件外套是我自己的","你不要被人家吓到哦"])("lets ordinary verbs keep their meaning in %s",u=>{
  expect(prep(u).attention()).not.toContain("不喜欢怎样被称呼");
});

describe("when talking about names the speaker matters",()=>{
  it.each(["小名以后别喊啦。","不要再拿我的昵称开玩笑。","我不喜欢被叫小老师","不喜欢被人喊大侠","以后别这么叫我",
    "我不想被叫笨蛋。","你可以笑我，但别给我起外号啊。","不要乱取外号了。"])("recognizes %s as my cue to stop",u=>{
    expect(prep(u).attention()).toContain("称呼");
  });
  it.each(["别喊我去搬东西","我不想被叫去上课","你别叫我起床了","不要叫我吃夜宵","我同事不喜欢被叫小李",
    "别人这么叫我还挺可爱的","他不愿意被喊老师","外号有什么不喜欢的地方吗？","我不喜欢你给小狗起的外号"])("does not reassign %s",u=>{
    expect(prep(u).attention()).not.toContain("不喜欢怎样被称呼");
  });
  it.each(["只回一个字，","只答是或否。","最多两个字。","只回我一句。"])("honors a specific output form %s",prefix=>{
    expect(prep(prefix+"你还记得和白厄的约定吗？").attention(options)).toBe("");
    expect(prep(prefix+"我好无聊").attention(options)).toBe("");
  });
});

it("can appreciate something they love without turning it into an analysis of them",()=>{
  const pairs=[["我有一只喜欢翻跟头的小熊。","会翻跟头呀？"]];
  expect(prep("也夸夸我的小熊嘛。",pairs).attention()).toContain("它到底哪儿");
  expect(prep("快夸夸我。",pairs).attention()).toContain("他做到了什么");
  expect(prep("这回别夸我的小熊。",pairs).attention()).not.toContain("它到底哪儿");
});

it("can listen to someone else remembering something without launching a memory check",()=>{
  for(const u of ["一个还记得给它指路，一个还记得往东走。我真喜欢这个结尾。","她还记得我的生日。","今天我又忘了带钥匙。"]) {
    expect(prep(u).attention(),u).not.toContain("回想时");
  }
  expect(prep("她还记得上次的演出。你还记得吗？").attention()).toContain("回想时");
});

describe("a choice after affection has already been exchanged",()=>{
  const recent=[["电梯都到了，我有点舍不得上楼。","我也舍不得。要是再待一会儿就好了。"],
    ["到楼上啦。","我还想跟你说会儿话。"]];
  it.each(["你今天剩下的时间准备怎么过呀？","自由活动啦，晚上你自己想做点什么？","我已经到家了，换你啦。接下来你有什么打算？","下午你怎么安排？随你自己。"])(
    "makes room for her own immediate intention in %s",u=>{
      expect(prep(u,recent).attention()).toContain("照自己的兴致");
      expect(prep(u).attention()).not.toContain("心意我已经听见了");
    });
  it.each(["晚上你安排一下工作会议。","我想让你自己安排点时间陪我。","晚上你怎么安排？先别问我。","你昨天怎么过的？","你怎么过去，打车吗？","今晚你呢，要不要再抱抱？","说正事，帮我排一下周末的计划表。","周末你呢？我想一个人静静。"])(
    "does not redirect a direct request, boundary or other use of the same words (%s)",u=>{
      expect(prep(u,recent).attention()).not.toContain("照自己的兴致");
    });
});

it("keeps a pet in the scene distinct from an affectionate form of address",()=>{
  const read=(text:string)=>privateConversationAttention({text,messages:[]},{view:{...view,turns:[]}});
  for(const text of ["院子里的小猫睡醒了。","给树下画只小狗吧。","小猫追着团线跑。","那我再添一只小猫呢？"]){
    expect(read(text),text).not.toContain("在意他怎么叫我");
  }
  for(const text of ["你这只小猫呀。","以后叫你小狗怎么样？","小猫，过来一下呀。"]){
    expect(read(text),text).toContain("在意他怎么叫我");
  }
});
