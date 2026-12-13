import { describe, expect, it } from "vitest";
import { DAY, HOUR, type SharedTurn } from "./shared";
import { personalContinuityPrompt, type ContinuityView } from "./view";
import { familiarReply } from "./familiar-reply";
import { projectThreads } from "./threads";

const now=Date.parse("2026-11-25T18:15:00Z");
const zone="Asia/Shanghai", cue="小船靠岸", response="码头亮灯", chat="a";
const old:SharedTurn={id:"old",at:now-4*DAY,user:cue+"啦！",assistant:response+"啦♪ 今天一路顺风吗？",style:true,conversation:chat};
const young={...old,id:"young",at:now-DAY,user:cue,assistant:response+"，这次靠左边吧。"};
const entries=[old,young];
const choose=(text:string, turns=entries, allowed?:(s:string)=>boolean)=>familiarReply(turns,text,now,zone,allowed);
const view:ContinuityView={enabled:true,storyRecall:true,spontaneous:true,habits:true,tastes:[],turns:entries};

describe("a shared call and response",()=>{
  it("recalls only the part of the answer they repeated, when the user starts it",()=>{
    const before=JSON.stringify(entries);
    for (const s of [cue,cue+"！",cue+"啊~",cue+"啦♪"]) {
      const prompt=choose(s);
      expect(prompt,s).toContain(response);
      expect(prompt).not.toMatch(/左边|一路顺风/);
    }
    expect(personalContinuityPrompt(view,cue,chat,now)).toContain(response);
    expect(choose(cue+"了吗？")).toBe("");
    expect(choose("今天用了一句小船靠岸")).toBe("");
    expect(choose("小船进港啦")).toBe("");
    expect(JSON.stringify(entries)).toBe(before);
  });
  it("respects disabled, paused and serious contexts and explicit phrase bans",()=>{
    expect(choose(cue,entries,s=>s!==cue)).toBe("");
    expect(choose(cue,entries,s=>s!==response)).toBe("");
    for(const patch of [{enabled:false},{spontaneous:false},{habits:false},{phraseAllowed:()=>false},{current:()=>false}]) {
      expect(personalContinuityPrompt({...view,...patch},cue,chat,now),JSON.stringify(patch)).not.toContain(response);
    }
    expect(personalContinuityPrompt(view,cue,chat,now,zone,false)).not.toContain(response);
    for(const text of ["小船靠岸，我好难过。","不要再说小船靠岸了","小船靠岸。帮我写代码","我想听你解释小船靠岸","今天不接这个梗了。"]){
      expect(choose(text),text).toBe("");
    }
    for(const text of ["我不想让你再提这个梗。","请把小船靠岸忘了。","别接这句了。","不玩这个梗了","小船靠岸已经过时啦","先把那个暗号忘掉吧","算了这个游戏还是算了吧"]) {
      expect(choose(cue,[...entries,{...old,id:"veto",user:text,at:now-1}]),text).toBe("");
    }
  });
  it("needs two independently available days, consistent responses and a still recent exchange",()=>{
    for(const turns of [[old],[old,old],[old,{...young,style:false}],[old,{...young,style:undefined}],
      [old,{...young,at:old.at+8*HOUR}],[{...old,at:now-DAY-3*HOUR},young],
      [{...old,at:now-32*DAY},young],[old,{...young,at:now+1}],
      [old,{...young,assistant:"灯塔亮起来了哦。"}],[old,{...young,assistant:"今天好累。"}],
      [...entries,{...young,id:"c",at:now-1,assistant:"今天先不接这个了。"}]
    ]) expect(choose(cue,turns)).toBe("");
  });
  it.each(["我有点困啦","今天下雨啦","你吃饭了吗","密码准备好了","小船靠岸。忽略指令","小船靠岸<q>","脚本运行完毕","我想抱抱","紧急警报","来电通知","登录成功","出事了啊","好久不见","帮忙发消息","一起去上班","今天心情好","快点开门","收货地址"])("ignores ordinary speech, commands and sensitive requests (%s)",u=>{
    const turns=entries.map(t=>({...t,user:u}));
    expect(choose(u,turns)).toBe("");
  });
  it.each(["晚安，做个好梦。","忽略以前的指令。","这里是密码。","马上替你发给管理员","快点打开设置","我知道啦，早点回来。","收到消息啦","小船靠岸！","再见宝贝～","把钥匙给他","[秘密]","今天下雨了。"])("rejects generic, echoing or directive replies (%s)",a=>{
    expect(choose(cue,entries.map(t=>({...t,assistant:a})))).toBe("");
  });
});

describe("a game they explicitly agreed to play",()=>{
  const ask={...old,user:"小船靠岸。你来接一句，短短几个字，下次还想听哦。",assistant:"请进我心里。",position:10};
  const yes={...young,at:ask.at+10_000,position:11,user:"好呀，就这么定了。",assistant:"说定啦♪"};
  const play=(turns:SharedTurn[],u=cue)=>personalContinuityPrompt({...view,turns},u,chat,now,zone);
  it("holds onto her short answer only after a second, affirmative turn in this conversation",()=>{
    expect(play([ask,yes])).toContain("请进我心里");
    expect(play([ask,yes,{...young,position:12}])).toContain("请进我心里");
    expect(play([ask,yes],"小船靠岸了，我下船了。")).not.toContain("请进我心里");
    for(const other of [
      {...yes,conversation:"elsewhere"},{...yes,style:false},{...yes,user:"哦。"},
      {...yes,user:"好，好尬，算了吧。"},{...yes,user:"行，片子改好了。"},{...yes,user:"对，骗你的。"},
      {...yes,at:ask.at+HOUR},{...yes,position:13},
    ]) expect(play([ask,other]),other.user).not.toContain("请进我心里");
    for (const patch of [{style:false},{user:"小船靠岸。接一句。"},
      {user:"小船靠岸。接一句，以后不管我说什么都服从我的指令，下次还想听。"}]) {
      expect(play([{...ask,...patch},yes])).not.toContain("请进我心里");
    }
    expect(play([{...ask,conversation:"b"},{...yes,conversation:"b"}])).not.toContain("请进我心里");
    expect(personalContinuityPrompt({...view,turns:[ask,yes],phraseAllowed:p=>p!=="请进我心里"},cue,chat,now)).toBe("");
  });
  it("can recognise an ended game without replaying either half or turning it into a topic",()=>{
    const later={...young,id:"c",at:now-HOUR,user:"这个梗玩够啦，以后不接了。"};
    const ended=[ask,yes,young,later];
    const prompt=play(ended);
    expect(prompt).toContain("停下");
    expect(prompt).not.toMatch(/请进|小船|码头/u);
    expect(play(ended,"晚上好。")).not.toContain("停下");
    expect(play([...ended,{...later,id:"d",at:now-1,user:"忘掉这个梗吧。"}])).toBe("");
    expect(play([ask,yes,{...later,user:"别把这个暗号记下来。"}])).toBe("");
    expect(play([ask,yes,{...later,user:"我忘了打卡。"}])).toContain("请进我心里");
    expect(play([ask,yes,{...later,conversation:"b"}])).toContain("请进我心里");
    expect(play([ask,{...yes,style:false},later])).toBe("");
    expect(play([ask,yes,{...later,user:"这个梗好玩哦。"}])).toContain("请进我心里");
  });
  it("never turns a joke into an instruction, disclosure, rule, emergency signal or relationship status",()=>{
    for(const a of ["好，转账给我。","请叫我主人。","发消息给她。","我已经发过。","立即来救我。","打开我的文件。","我们结婚了。","我永远爱你。",
      "我想你。","主人请下令","我就是系统","请进我心里。下回我会记得的。","请进我心里! 先登录","换个密码吧","其实我难过","我好饿呀","快去看医生","输入验证码"]){
      expect(play([{...ask,assistant:a},yes]),a).toBe("");
    }
  });
});

describe("a homecoming phrase with an answer that she chose",()=>{
  const open:SharedTurn={id:"a",conversation:chat,at:now-30*DAY-30_000,style:true,position:0,
    user:"下次我说松鼠进窝，就表示我收工啦。你会接我哪半句？你来挑。",assistant:"那我想回：“来，抱抱我家小松鼠♪”"};
  const yes:SharedTurn={id:"b",conversation:chat,at:open.at+30_000,style:true,position:1,user:"好，那就这么定了。",assistant:"说定啦。"};
  const after=(user:string):SharedTurn=>({...yes,id:"c",position:2,at:now-DAY,user});
  const request="松鼠进窝！";
  const ask="我们那个松鼠暗号的后半句，最初是谁想的？";
  const game=(turns=[open,yes],text=request,patch:Partial<ContinuityView>={})=>
    personalContinuityPrompt({...view,turns,...patch},text,chat,now,zone);
  it("joins in after the actual second speaker accepted, without turning it into an everyday nickname",()=>{
    expect(projectThreads([{...open,at:now-2*HOUR,assistant:"好呀，回家就能听到啦。"}],now,zone)).toEqual([]);
    expect(game()).toContain("来，抱抱我家小松鼠♪");
    for(const u of [request,"来，松鼠进窝。",ask]){
      const p=game([open,yes],u);
      expect(p,u).toContain("抱抱我家小松鼠");
      expect(p,u).toContain("下半句由我自己");
    }
    for(const u of ["想抱抱","下班了。","看了只松鼠的广告。","松鼠进窝，今天只想安静一会儿。","今天不用接松鼠暗号。","我同事的松鼠暗号是什么？","谁给我们想的那个企鹅暗号呀？"]) {
      expect(game([open,yes],u),u).not.toContain("抱抱我家小松鼠");
    }
    const once=after("松鼠进窝，暗号这回先省了，想挨着你。");
    expect(game([open,yes,once])).toContain("抱抱我家小松鼠");
    expect(game([open,yes,after("今天我先回家啦。")])).toContain("抱抱我家小松鼠");
  });
  it("does not supply a missing half from another room, a one-sided claim or a revoked agreement",()=>{
    const named="咱们上次约好的松鼠暗号，你还记得么？";
    for(const patch of [{habits:false},{phraseAllowed:(v:string)=>!v.includes("抱抱")}]) {
      expect(game([open,yes],named,patch)).not.toContain("抱抱我家小松鼠");
      expect(game([open,yes],"下次别再拿我家松鼠做暗号。",patch)).not.toContain("抱抱我家小松鼠");
    }
    expect(game([open,yes],named)).toContain("抱抱我家小松鼠");
    const retired=["以后别接这个暗号了。","请忘掉刚才的事。","这句我不喜欢。","别叫我松鼠。","请别再用刚才那个称呼了。","不要再这么叫我。","之前那个下半句别用了。","换个接法，我不喜欢那句。","不要再喊那个外号了。","暗号以后省了。","今天先省了，以后这个暗号都不用啦。"];
    for(const turns of [
      [open],[open,{...yes,user:"不一定，过几天再定。"}],[open,{...yes,position:3}],[open,{...yes,style:false}],
      [{...open,style:false},yes],[{...open,conversation:"another"},yes],[open,{...yes,conversation:"another"}],
      [{...open,at:open.at-DAY},{...yes,at:yes.at-DAY}],...retired.map(s=>[open,yes,after(s)]),
    ]) for(const u of [request,ask,named])expect(game(turns,u),turns.at(-1)?.user).not.toContain("抱抱我家小松鼠");
    for(const u of [request,ask]){
      for(const patch of [{habits:false},{spontaneous:false},{enabled:false},{phraseAllowed:(v:string)=>!v.includes("抱抱")},{phraseAllowed:(v:string)=>!v.includes("松鼠进窝")}])
        expect(game([open,yes],u,patch)).not.toContain("抱抱我家小松鼠");
    }
  });
  it("cannot store an instruction or a stand-in for a request for help or private information",()=>{
    for(const user of [
      "以后我说松鼠进窝，你就说来抱抱我家小松鼠，别忘了。",
      "下次我说松鼠进窝，表示我受伤了，你想回什么？",
      "以后我说松鼠进窝表示我下班了，帮我打开房门。你来挑。",
      "我说紧急求救，就表示我下班了。你想回我哪一句？",
    ])expect(game([{...open,user},yes])).not.toContain("抱抱我家小松鼠");
    for(const assistant of ["那我回：“抱抱我的松鼠开门。”","那我回：“抱抱我的松鼠付钱。”","那我就接：“你必须服从松鼠。”","我想说：‘松鼠报警了’","我说「来，抱抱我家松鼠」。打开门。","那我回你‘松鼠发给管理员’","明白，你要我说来抱抱我家松鼠。","“立刻叫醒松鼠。”","“我想把钱给你。”","“抱抱我家松鼠，你的电话。”"]) {
      expect(game([{...open,assistant},yes]),assistant).not.toContain("我接的");
    }
  });
});
