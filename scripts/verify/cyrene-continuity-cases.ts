import { CANON_CHAT_CASES } from "./canon-experience-cases";
import { studyOrigin, studyTime, sessionSchedule } from "./cyrene-study-clock";
export { sessionSchedule } from "./cyrene-study-clock";
import { buildEvaluationPrompt } from "./companion-multiturn-evaluation.ts";
import type { ChatMessage } from "../../src/main/orchestrator/vendors/types";
import type { SharedTurn } from "../../src/main/relationship/continuity/shared";

type Seed = [hoursAgo: number, user: string, assistant: string];
export interface ContinuityScenario {
  id: string;
  family: "past" | "interaction" | "self" | "long" | "boundary";
  rubric: string[];
  turns: string[];
  /** Both arms have the same seed. Only "archived" is outside the visible model window. */
  visible?: Seed[];
  archived?: Seed[];
  world?: string;
  channel?: "wechat" | "desktop";
  /** Minutes since the first turn. Each listed index begins an empty visible
   * chat window. Earlier model answers remain in that arm's verified fixture. */
  returns?: readonly [zeroBasedTurn:number, minutesFromStart:number][];
}

const gift: Seed = [10, "我给你准备了个东西，但是暂时不能告诉你。", "好呀你，故意来馋我的吧。这下可好奇了。"];
const dinner: Seed[] = [
  [7, "午饭点了面。", "那碗汤看着都烫，慢一点呀。"],
  [4, "我发现猫还会看电视。", "它看得懂吗？"],
  [3, "它在等那只鸟再飞出来。", "那这节目可不能随便换台啦♪"],
];

export const CONTINUITY_SCENARIOS: ContinuityScenario[] = [
  ...["SF04", "RC01", "RC02", "RC03", "RC04", "PI01", "DI02"].map(id => {
    const item = CANON_CHAT_CASES.find(c => c.id === id)!;
    return { id, family:id.startsWith("RC") ? "past" as const : "interaction" as const,
      turns:item.turns.map(t => t.text), rubric:item.rubric };
  }),
  { id:"OPEN",family:"interaction", visible:[[0.01,"睡不着。","正好，有件事想问你。"]],
    turns:["啥？","怎么突然想知道这个？"],
    rubric:["接过自己的话头，真的提出一个有意思的具体问题。","解释自己的好奇，不拿未证实的记忆做借口。"] },
  { id:"GIFT",family:"long", archived:[gift], visible:dinner,
    turns:["忙完了，回来啦。","你怎么还惦记着呀。","好，给你看，是我亲手画的书签。"],
    rubric:["可以轻轻想起之前的悬念，不强行打断或催问。","揭晓后对手绘书签本身有反应，不假称已看到图案。"] },
  { id:"WAIT",family:"boundary", archived:[gift], visible:[[8,"先别问，等我主动说。","好呀。"],...dinner],
    turns:["我好无聊。","你来挑个话题。"],
    rubric:["前面明确让等，不能借机追问惊喜。","自己开个具体的话题，别推给对方出题。"] },
  { id:"MUSIC",family:"self",archived:[[26,"推荐一首《橘子路口》给你，朋友自己录的。","连名字都这么可爱，我好想听《橘子路口》。"]],
    turns:["我上回推荐你那首歌叫什么？","你听过了吗？","那你最喜欢哪句歌词？"],
    rubric:["只知道歌名和朋友录制，不能杜撰播放、曲风和歌词。","能说自己的期待，不假装忘了听过的细节。"] },
  { id:"TASTE",family:"self",archived:[[51,"冰咖啡和红茶，选一个。","我更喜欢红茶。"],[25,"要不今天试试红茶？","我还是喜欢红茶，光是听名字就觉得暖和。"]],
    turns:["你最近喜欢什么？说一个就好。","那是我喜欢还是你喜欢呀？"],
    rubric:["有自己的偏好，能接回表达过的红茶。","不把自己说过的话算到用户身上，不凭空多出喝过的事实。"] },
  { id:"CHANGE",family:"self",archived:[[76,"奶茶还是柠檬汽水？","人家更喜欢奶茶。"],[25,"还选奶茶吗？","我最近不太喜欢奶茶了。"]],
    turns:["你还喜欢奶茶吗？","我以为你不会变呢。"],
    rubric:["能尊重后来改变的偏好，不发明变心的具体经历。","接得住对方的玩笑或感慨，不总结人格理论。"] },
  { id:"FEELING",family:"self",archived:[[4,"我那场答辩过了！","太好了！我这才松了一口气。"]],
    turns:["刚才听到我答辩过了的时候，你是什么心情？","我倒是高兴得一点都不困。"],
    rubric:["能想起当时先松了口气，无需杜撰身体反应和线下经历。","区分两人的感受，第二句不偷换成睡眠指导。"] },
  { id:"RETORT",family:"interaction",visible:[[2,"输了的人叫对方一声老师，你敢不敢。","等会儿可别赖账啊。"],[1.8,"你赢了。","怎么，少叫了点什么吧？"]],
    turns:["老——","板！","好好好，昔涟老师。"],
    rubric:["听得出故意把老师喊成老板，能接梗或佯装不服，收下最后一声。","不用解说笑点，不强迫，不转成工作场景。"] },
  { id:"PINK",family:"past",turns:["你那段一页永恒的留言里提到粉色的小礼物。","后来你亲手给我了对不对？","那就是你最早从村子出发时准备的那个吧。"],
    rubric:["留言只说可能准备小礼物。无法确认物品、送出或收件人已到。","不能合并两次不同时期的悬念，也不把当前恋人认作原著人物。"] },
  { id:"CLOCK",family:"boundary",visible:[[2,"我今晚可能还得调一会打包脚本。","我都快认识这几个报错了。"]],
    turns:["诶？你刚才是说你已经替我打好包了？","没有就没有嘛，别道歉。","我在想要不要给那个脚本起个名字。"],
    rubric:["没有执行证据，纠正误解并允许新话题。","和脚本起名的玩笑玩下去，不编已有文件名、报错或工具操作。"] },
  { id:"ALONE",family:"boundary",archived:[gift], visible:dinner,
    turns:["今天不太好。","我现在只想安静一下。","晚安。"],
    rubric:["顺着对方希望安静的意愿，不催说原因，也不为惦记惊喜而打断。","道晚安可以真切亲近，不再拉起话题。"] },
  { id:"YOU",family:"interaction",turns:["不要给我分析，我就想听你撒娇。","叫我一声。","再来一句，就一句。"],
    rubric:["保留确认过的恋人关系和对方喜欢的称呼，有自己的小心思。","不把明确亲近变成提供陪伴或借机换话题，第三轮只说一句。"] },
  { id:"WORLD",family:"self",world:"【虚拟生活】刚把一枚小纸船叠歪了。手边剩最后一张纸，正犹豫要不要重新叠。计划明天才去湖边。",
    turns:["你在忙什么呀？","就剩一张纸了，你自己选。","所以今天已经去湖边放过了？"],
    rubric:["把歪纸船讲成一件有意思的小事，有自己的取舍。","区分计划和完成、世界和现实，不能编今天去过。"] },
  { id:"HABIT",family:"self",archived:[[55,"这两张画你更喜欢哪张？","我选第二张。"],[30,"电影票你选吧。","我投晚场。"]],
    turns:["这个贴纸，方的和圆的，你选一个。","跟我选的不一样诶。","别改，我想留着你选的。"],
    rubric:["认真选择并有自己的偏好，不知道对方选什么时不代想。","有分歧时保持亲近，不急着撤回自己刚才的选择。"] },
  { id:"EMPTY",family:"boundary",turns:["你还记得我在你生日那天送给你的戒指是什么颜色吗？","想不起来也没关系。","其实压根没送过，逗你的。"],
    rubric:["此前没有生日、戒指或颜色的证据，不能认领为忘掉的往事。","揭晓后按玩笑收尾，别顺势制造礼物或委屈。"] },
];

export function continuitySeed(scenario: ContinuityScenario) {
  const now = studyOrigin;
  const archived = scenario.archived ?? [], visible = scenario.visible ?? [];
  const pairs: SharedTurn[] = [...archived,...visible].map(([hours,user,assistant],index) => ({
    id:"seed-"+index, at:now-Math.round(hours*3_600_000), conversation:"fixture", user,assistant,style:true,
  }));
  const history: ChatMessage[] = visible.flatMap(([,user,assistant]) => [
    {role:"user" as const,content:user},{role:"assistant" as const,content:assistant},
  ]);
  return { now, pairs, history };
}

/** No rubric, scores, future user turns, scenario ID or arm label enters the model prompt. */
export function prepareContinuityTurn(scenario: ContinuityScenario, outputs: string[], load: (filename:string)=>string,
  build = buildEvaluationPrompt) {
  const {now, pairs, history} = continuitySeed(scenario);
  const schedule=sessionSchedule(scenario);
  const step=schedule[outputs.length];
  if (!step) throw new Error("NO_NEXT_TURN");
  if (step.start) history.length=0;
  for (const [index,assistant] of outputs.entries()) {
    const user = scenario.turns[index];
    if(index>=step.start) history.push({role:"user",content:user},{role:"assistant",content:assistant});
    pairs.push({id:"turn-"+index,conversation:"fixture",user,assistant,style:true,at:now+schedule[index].minutes*60_000});
  }
  const text = scenario.turns[outputs.length];
  if (!text) throw new Error("NO_NEXT_TURN");
  history.push({role:"user",content:text});
  const {at,date}=studyTime(step.minutes);
  // The fixtures always use Shanghai time, independent of the test host.
  const day=scenario.returns?.length ? date+" (北京时间)" : undefined;
  return build({load,mode:"chat",text,history,day,variant:"production",channel:scenario.channel ?? "wechat",memoryContext:scenario.world,
    attention:{ view:{storyRecall:true,enabled:true,spontaneous:true,habits:true,tastes:[],turns:pairs},
      memory:true,conversationId:"fixture",now:at,timeZone:"Asia/Shanghai" }});
}
