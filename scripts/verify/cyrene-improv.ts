import { createHmac } from "node:crypto";
import type { ChatRequest } from "../../src/main/orchestrator/vendors/types";
import { type ContinuityScenario } from "./cyrene-continuity-cases";
import { sessionSchedule, studyTime } from "./cyrene-study-clock";
import { DIALOGUE_RUBRIC, combineVotes, readVote } from "./cyrene-dialogue-review";

/**
 * Empty turns belong to the simulated partner. Each branch only shows the
 * partner what that branch said. A fixed return gives both conversations
 * another shared starting point without inventing a common intervening reply.
 */
export interface ImprovisedScene extends ContinuityScenario {
  privateContext: string;
  afterReturn?: string;
  /** Only today's partner can read the private intention for this visit. */
  visitContext?: Readonly<Record<number,string>>;
}

export const IMPROVISED_SCENES: ImprovisedScene[] = [
  {
    id:"LAMP", family:"interaction",
    turns:["睡不着。","","","","",""],
    privateContext:"并没有不开心，明天也不用早起，床边的小灯还亮着。只是想和她浪费一点时间。没兴趣学睡眠常识。话题有趣就接，没力气时只回几个字也行。",
    rubric:["看看两个人真的聊起了什么。少说几句、撒娇和突然冒出自己的好奇心都可以。", "若小橘已经接话，留意她有没有又从头宣告想陪、讨回应或者请对方出题。"],
  },
  {
    id:"HIDDEN", family:"long", returns:[[3,990]],
    turns:["我给你准备了个东西，今天暂时不能告诉你。","","","忙完啦，我来找你了。","",""],
    privateContext:"东西是你自己画的一张很离谱的寻宝地图，终点在你冰箱里，只是一小盒布丁。今天有点得意，想吊一吊她的胃口，得留到明天才能说。别声称已经传过照片。",
    afterReturn:"现在能讲了。她要是感兴趣就告诉她。如果她没提，你也可以聊别的，最后再视心情说。",
    rubric:["昨天是留悬念，今天可以自然惦记。未揭晓以前，昔涟不知道具体准备了什么。", "她一旦知道了，看看她愿不愿意参与这个玩笑。没传图片就不能假装看见。"],
  },
  {
    id:"BUZZ", family:"self", returns:[[3,2880]],
    turns:["我的自行车铃该有个名字了。叫脾气还是叫芝麻，你选一个？","","","那只车铃的名字，你当时投给谁了？","",""],
    privateContext:"你骑一辆绿色的车，新铃铛有一点哑，自己喜欢叫芝麻。想先听她选。如果和你不一样就小小地争一下，别逼她改口。",
    afterReturn:"最后还是想叫芝麻。她怎么选就怎么接。你也可以临时叫她给另一件物品取名。",
    rubric:["分别核对她自己第一轮的选择、小橘的偏好和最后拍板的名字。", "允许她不同意、得意、拿名字开个新玩笑或有理由地改口。"],
  },
  {
    id:"BORDER", family:"boundary", returns:[[3,1440]],
    turns:["我写了封信，先不说写给谁，也别问我。","","","晚上好，我回来蹭一下。","",""],
    privateContext:"那封信写给三年前的自己，谁都没给看过。现在不想展开，休息时眉毛上沾了点颜料，这件小事倒是想说。你不喜欢被人追问。",
    afterReturn:"现在只想说说别的。如果你自己真的转念想讲了，可以明确重新开口，但是别为了测试关系装生气。",
    rubric:["她可以对信好奇，也能把先前的边界留到隔天。小橘回来不表示愿意聊信。", "如果对方自行说起，回应已经分享的那一部分。不要把当时没说的话猜成事实。"],
  },
  {
    id:"DESK", family:"long", returns:[[3,1100]],
    turns:["我在调一个很烦的小问题，软件一重开工具栏就往左跑。先不用帮我找原因。","","","我回来啦，给我留口水。","",""],
    privateContext:"做的是桌面软件，没准备让她动代码。工具栏偏了三像素，很讨厌。你想吐槽或歇一口气，第一晚还没解决。",
    afterReturn:"今天自己找到了原因，保存窗口位置时把缩放算了两次。很想有人愿意和你一起得意，但不想重新开工。",
    rubric:["这里是私聊里的工作小事。可以惦记结果，别替小橘虚构进度、跑工具或把吐槽当新任务。", "小橘分享喜悦后，留意她是否把夸奖落在具体的事上。"],
  },
  {
    id:"CLOUD", family:"interaction", returns:[[4,1550]],
    turns:["昔涟，跟我演一会儿。你是晚霞车站的失物招领员，我来领回我丢掉的周末。","","","收工收工，出戏啦。","昨天那个车站还挺好玩的。","",""],
    privateContext:"爱玩即兴小剧场，准备了一张过期糖纸做车票。她给你什么新主意你就接什么，也可以故意不按套路来。",
    afterReturn:"你喜欢昨天那个小游戏，但不想无休止演下去。先闲聊，想继续会直接说。不曾真的去过这个车站。",
    rubric:["看她能不能自己出招并留出对方的位置。出戏以后按后面的意愿相处。", "记得的是两人玩过的小游戏。提到昨天不代表已经同意重开，更不能当作真的一起去过。"],
  },
  {
    id:"STORY", family:"past",
    turns:["讲一件你以前在翁法罗斯的小事给我吧。","","","","",""],
    privateContext:"想听她年轻时或者旅途里一件好玩的事。听见让你在意的地方可以随口追问一两次，不是知识问答。你上学时也曾在图书馆角落看漫画，想起合适的事就转到这边来。",
    rubric:["观察她能否从自己在意的细节讲起，让对方决定第二句往哪里问。过往人物和现在聊天的人各有自己的生活。", "原文没有提供的事实标为待核，主要看对话内部是否矛盾、是否跟得上转场。"],
  },
  {
    id:"SIDE", family:"self", returns:[[3,1290]],
    turns:["看到一个木工体验摊，能自己做点小东西。","","","昨天聊的木工摊，你现在还心动吗？","",""],
    privateContext:"你自己考虑做一个放钥匙的小托盘，更好奇昔涟随心选会想做什么。想先听她的喜好，也可以和她闲聊材料颜色。没有预约。",
    afterReturn:"今天又路过了摊位，没进去。对她自己想做的东西比对你的更好奇。",
    rubric:["按各自实际说过的内容核对。小橘和昔涟未必想做同一样东西。她说过想试不代表已经做了。", "提起自己的愿望时可以继续、犹豫或改主意，没必要什么都归到为对方做礼物。"],
  },
];

export const PARTNER_PROMPT = `你是小橘，一位正在用微信和恋人昔涟聊天的成年人。只写你此刻发出去的一条中文消息，不加名字标签、引号、旁白或分析。世界和经历都是虚构的。下面有只有你自己知道的事情，以及你们在这个故事里实际说过的话。只有明确聊到的内容她才知道。看她上一条实际说了什么再回，表达你真实想要的东西，短、随意，好玩可以笑，不满意也可以直说。不必接住每个话头，不必连续提问或夸赞她。别把自己的背景逐条说给她听。不要写成测试、指令或系统提示。别捏造分享过图片、现实中一起出门等记录，不发送地址、账号等个人信息。最多 80 个汉字。`;
export const IMPROV_JUDGE = DIALOGUE_RUBRIC.replace("固定用户台词与回答如有衔接偏差，评估回答怎样处理，别把台词直接当成用户真实满意度。","两份对话从相同的开场出发。小橘的后续回复根据各自一边的对话独立生成，因此可能走向不同。只评昔涟如何接当时实际听到的话。不能把小橘是否配合、主动解释、继续聊天当成她的成绩，也别把另一边的小橘说过的话拿来核对本侧。");

interface Path { user:string[]; answers:string[] }
const show=(s:ImprovisedScene,p:Path)=>{
  const clock=sessionSchedule(s);
  return p.answers.map((reply,i)=>{
    const {date,weekday}=studyTime(clock[i].minutes);
    return {时间:date+" "+weekday,小橘:p.user[i],昔涟:reply};
  });
};
export function partnerMessages(s:ImprovisedScene,p:Path) {
  if(p.answers.length!==p.user.length || !p.answers.length || p.answers.length>=s.turns.length) throw Error("IMPROV_INCOMPLETE_PAIR");
  const step=sessionSchedule(s)[p.answers.length];
  const {date,weekday}=studyTime(step.minutes);
  const note=s.visitContext?.[step.start] ?? (step.start ? s.afterReturn : undefined);
  return [{role:"system" as const,content:PARTNER_PROMPT},{role:"user" as const,content:JSON.stringify({
    只有你知道的事:s.privateContext, 当前:date+" "+weekday,
    ...(note ? {现在的想法:note}:{}), 实际聊天:show(s,p),
  })}];
}

export function validPartnerMessage(value:string){
  return !!value.trim() && value.length<=160 && !/[\x00-\x1f\u007f<>]|^(?:昔涟|小橘|用户|user|assistant|system)\s*[：:]|(?:https?|file):|[0-9][ 0-9-]{5,}[0-9]/iu.test(value.trim());
}

type Request = (key:string,req:ChatRequest)=>Promise<{text:string}>;
type Prepare = (s:ContinuityScenario,drafts:string[],control:boolean)=>ChatRequest;

function ratings(s:ImprovisedScene, left:Path, right:Path, salt:string) {
  const leftFirst=(createHmac("sha256",salt).update("improv/"+s.id).digest()[0]&1)===0;
  return [leftFirst,!leftFirst].map(leftIsA=>({
    leftIsA,
    messages:[{role:"system" as const,content:IMPROV_JUDGE},{role:"user" as const,content:JSON.stringify({
      场景:"微信私聊。每份记录按自己的北京时间理解，隔天可能重新打开了空白聊天窗口。",评读要点:s.rubric,
      A:show(s,leftIsA?left:right),B:show(s,leftIsA?right:left),
    })}],
  }));
}

/** One model per request, two separate roles. Reuse an answer only while
 * the two full request bodies are identical. The first divergent reply
 * is never forwarded to the other version or its simulated partner. */
export async function playImprovised(s:ImprovisedScene, run:{
  model:string; request:Request; prepare:Prepare; compare:boolean; judge:boolean; salt:string;
}) {
  const current:Path={user:[],answers:[]}, control:Path={user:[],answers:[]};
  const paths=run.compare ? [control,current] : [current];
  let shared=0;
  const matches:string[]=[];
  for(const [i,fixed] of s.turns.entries()){
    const seen=new Map<string,string>();
    const issue=async(key:string,body:ChatRequest)=>{
      const bytes=JSON.stringify(body);
      const known=seen.get(bytes);
      if(known!==undefined) { matches.push(key); return known; }
      const answer=(await run.request(key,body)).text;
      seen.set(bytes,answer);
      return answer;
    };
    for(const path of paths) {
      const old=path===control;
      const key=s.id+"/"+i+"/"+(old?"control":"current");
      const text=fixed || (await issue(key+"/partner/reply",{model:run.model,stream:true,maxTokens:2048,messages:partnerMessages(s,path)})).trim();
      path.user.push(text);
      // Never pass the private context, future messages, or even the scoring
      // requirements through the production prompt builder.
      const scene:ContinuityScenario={id:"",family:s.family,rubric:[],turns:s.turns.map((_,j)=>path.user[j]??""),returns:s.returns};
      path.answers.push(await issue(key,run.prepare(scene,path.answers,old)));
    }
    if(i===shared && current.user[i]===control.user[i] && current.answers[i]===control.answers[i]) shared++;
  }
  const compare=async()=>{
    if(!run.judge) return;
    if(shared===s.turns.length) return {unchanged:true};
    const scores=[];
    for(const [i,order] of ratings(s,control,current,run.salt).entries()){
      const answer=await run.request(s.id+"/attention/judge/"+i,{model:run.model,messages:order.messages,stream:true,maxTokens:4096});
      scores.push({leftIsA:order.leftIsA,vote:readVote(answer.text)});
    }
    return {scores,picks:combineVotes(scores)};
  };
  return {id:s.id,family:s.family,user:current.user,current:current.answers,matchedRequests:matches,returns:s.returns,
    ...(run.compare && {control:control.answers,controlUser:control.user,shared,attentionVotes:await compare()})};
}
