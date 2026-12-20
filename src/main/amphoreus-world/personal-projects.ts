import type { PersonalAction, ResidentGoal, ResidentMemory } from "../../shared/amphoreus-world";
import { worldClock } from "./clock";

export const projectMilestones: Readonly<Record<string, readonly { artifact: string; outcome: string }[]>> = {
  "cyrene:personal:0": [
    { artifact: "页边的草稿", outcome: "把手记开头改成了一句话，先写了那天出门时听见的声音。" },
    { artifact: "两份开头的草稿", outcome: "把两种开头念了一遍，选了更像自己平时说话的那版。" },
    { artifact: "带删改的手记页", outcome: "划掉了结尾那句解释，读起来顺了些。" },
    { artifact: "写完的一页手记", outcome: "在手记页脚写上日期，把这一页夹回本子里。" },
  ],
  "cyrene:personal:1": [
    { artifact: "标着出门方向的草图", outcome: "在散步用的草图上标了今天出门的方向。" },
    { artifact: "标着折返点的散步路线", outcome: "试走了一段近路，在草图上补了折返的位置。" },
    { artifact: "加了一处停留点的路线图", outcome: "走到一半停下来歇了会儿，回去后顺手把停留的位置画进路线图。" },
    { artifact: "带有长短两条路线的草图", outcome: "把散步路线分成了长、短两条。下回时间少，也知道可以往哪儿走。" },
  ],
  "cyrene:personal:2": [
    { artifact: "按讲述人分好的故事页", outcome: "把几张故事页按讲述人分开，这回能一眼看出每张是谁讲的了。" },
    { artifact: "标着原文的故事稿", outcome: "给故事里两句想保留的原话画了线，省得誊写时顺手改掉。" },
    { artifact: "排好顺序的一叠故事页", outcome: "把同一件事的两份讲述挪到相邻的两页，来回看方便多了。" },
    { artifact: "有目录的一册故事", outcome: "给这叠故事页补上目录，现在找哪一篇都不用从头翻了。" },
  ],
};

// Later pages in the simulation, never canon or real-world activity. A passive day can
// skip a checkpoint, so each page stands alone and does not presume an earlier result.
type Page = readonly [artifact: string, result: string, curiosity: string];
const projects: Record<string, Page[][]> = {
  "cyrene:personal:0": [
    [
      ["写给明天的一行字", "在手记里写了句给明天的自己的话，又拿一张小纸条盖住了它。", "我想试试明天不掀开纸条，能不能先猜中自己写了什么。"],
      ["两种语气的页眉", "把同一句话在页眉写了两遍，只给其中一句添上问号。念着念着，问的那句居然更像我。", "差了一个标点，别人会读出两种语气吗？"],
      ["一页没有落款的短笺", "把今天的手记折成了信，收件人那一栏写了明天的日期。", "我有点想知道，明天的我会挑哪句话回信。"],
    ],
    [
      ["倒过来写的一段手记", "试着从最后一件小事往前写，结果第一行最像个谜语。", "我想把谜底多藏一行，又怕自己先忍不住。"],
      ["画在页角的小表情", "嫌一段话怎么写都显得太正经，就把最后三个字换成一个小小的鬼脸。", "要是只留那个鬼脸，别人还能猜到前面说了什么吗？"],
      ["两张可调换的结尾", "写了两个结尾，都舍不得划掉，索性把它们分开夹在前后两页。", "我偏爱那个短一点的结尾，又不想放弃另一个。"],
    ],
  ],
  "cyrene:personal:1": [
    [
      ["只画拐角的小地图", "把散步的小路画成一连串左转右转的箭头，差点把自己绕晕。", "要不要给最容易走反的那个弯偷偷画个笑脸呢？"],
      ["一张给慢性子用的路线图", "在散步图上把一小段路画得格外长，因为我总想在那里多停一会儿。", "我想知道，别人散步时会把哪一段偷偷画长。"],
      ["带一条岔路的草图", "给草图上两条岔路起了小名，一条叫快到啦，另一条叫再走走。", "要是可以不看路有多远，我今天会偏心哪一条？"],
    ],
    [
      ["猜步数的散步图", "在草图的一小段路边写下了自己猜的步数，没去量。", "我想下回真的数一数，猜错了会差多少。"],
      ["一张反向的散步图", "试着从终点往回画散步图，画到第一个路口就把左右弄反了。", "我有点不服气，想不看原图再画一次。"],
      ["箭头旁的一只小蜗牛", "把路线图上催人往前走的箭头，改成了一只爬得很慢的蜗牛。", "我喜欢这只不着急的小家伙，想给它起个名字。"],
    ],
  ],
  "cyrene:personal:2": [
    [
      ["写着第一句话的纸签", "把几篇故事的第一句话抄在纸签上，打乱后试着认出各是哪一篇。", "我有点想玩猜开头的游戏，也可以临时编个新的谜面。"],
      ["两种次序的故事目录", "试着把几篇故事按结尾重排，排到一半又把最喜欢的那篇偷偷挪到了前面。", "喜欢的故事，该先让人读到，还是留到最后？"],
      ["给故事挑的折角书签", "给最舍不得一口气读完的那篇故事折了枚书签，偏偏夹在最想往下看的地方。", "我倒想知道，换成别人会不会忍住不翻下一页。"],
    ],
    [
      ["没写题目的故事卡", "在一张故事卡上只抄了最后一句，想试试能不能从结尾倒猜出开头。", "我想给同一个结尾试两个完全不一样的开头。"],
      ["一对只差一个字的标题", "试着给一段故事换名字，新旧标题只差一个字，读起来倒像两件事。", "同一个故事换个题目，谁会先认出来呢？"],
      ["把书签藏进封面的故事册", "给故事册的封面折了个小口袋，刚好能藏进两枚书签。", "有点想一枚夹在喜欢的地方，一枚夹在想给别人看的地方。"],
    ],
  ],
};

/** No new artefact for the start of a later cycle. The first pass has its own authored milestones. */
export function laterProjectResult(goal: Pick<ResidentGoal, "id" | "cycle">, checkpoint: number) {
  const cycle = goal.cycle ?? 1;
  const pages = projects[goal.id];
  if (!Array.isArray(pages) || !Number.isSafeInteger(cycle) || cycle < 2 || checkpoint < 2 || checkpoint > 4) return;
  // A topic is only revisited in a later project, in a different order, not on a timer.
  const volume = pages[(cycle-2) % pages.length];
  const page = volume[(checkpoint - 2 + Math.floor((cycle - 2) / pages.length)) % volume.length];
  if (page) return {artifact:page[0],outcome:page[1]};
}

const firstInterests: Record<string,string> = {
  "页边的草稿":"我想知道，拿声音开头，能不能让一个人先听见再看见那天。",
  "两份开头的草稿":"如果不说是哪版，熟悉我的人认得出我偏爱哪一版吗？",
  "带删改的手记页":"我好像喜欢把最后一点意思留给读的人猜。",
  "写完的一页手记":"要是只能留一句给未来的自己，我会留哪一句呢？",
  "标着出门方向的草图":"我有点想试试，光靠这张草图能不能走回原处。",
  "标着折返点的散步路线":"近路和想多走一会儿，有时还真难选。",
  "加了一处停留点的路线图":"我想给这个停下来的地方取个只有自己懂的名字。",
  "带有长短两条路线的草图":"如果有人一起走，我可能会偏爱长的那一条。",
  "按讲述人分好的故事页":"只看第一句话，能猜中是谁讲的故事吗？",
  "标着原文的故事稿":"我喜欢一句话里能听出讲故事的人的那点习惯。",
  "排好顺序的一叠故事页":"同一件事，两个人最先讲的会不会正好不同？",
  "有目录的一册故事":"如果只能挑一篇推荐，我可能会犹豫好一阵。",
};
export function projectInterest(goal: string, artifact: string, outcome: string) {
  if (!Object.hasOwn(projects,goal)) return;
  if (projectMilestones[goal]?.some(m=>m.artifact===artifact && m.outcome===outcome)) return firstInterests[artifact];
  return projects[goal].flat().find(item=>item[0]===artifact && item[1]===outcome)?.[2];
}

/** Retell the original thought without making a fresh promise for tomorrow. */
export function previousInterest(interest: string) {
  return interest.replace("明天", "第二天").replace("今天", "当天");
}

// A page is committed before it is discussed. Its text is original to this simulation,
// never a line from the source story, a user message, a model proposal or a file on disk.
const contents: Readonly<Record<string, string>> = {
  "页边的草稿": "门才推开一条缝，风铃就先替我打了声招呼。",
  "两份开头的草稿": "第一版写的是清晨有风。留下来的那版写的是，今天的风急着出门，差点撞了我一下。",
  "带删改的手记页": "现在停在一句很短的话上，回去的时候，风铃又响了一遍。",
  "写完的一页手记": "最后一行只有五个字，明天还来吗？",
  "标着出门方向的草图": "从门口向左，一支小箭头的尾巴画成了蝴蝶结。",
  "标着折返点的散步路线": "在一段矮墙旁折返，墙边画了一只掉头的小靴子。",
  "加了一处停留点的路线图": "停下来的地方画了一对并排的脚印，两只脚尖都有点向外。",
  "带有长短两条路线的草图": "短路用实线，长路用一串小圆点，两条线在最下面碰头。",
  "按讲述人分好的故事页": "第一叠的页角画着一张说个不停的嘴，第二叠上是一对耳朵。",
  "标着原文的故事稿": "画线的两句分别是，我把影子留在门外了。它还在等我一起回家。",
  "排好顺序的一叠故事页": "同一场雨，前一页先写哪家窗户关得最响，后一页先写一只鞋子进了水。",
  "有目录的一册故事": "目录里第一篇叫借一把雨，最后一篇叫晴天才还。",
  "写给明天的一行字": "要是猜不出来，就算昨天的我赢了一回♪",
  "两种语气的页眉": "一句是今天也去走走。另一句是今天也去走走？",
  "一页没有落款的短笺": "今天的我把最后一行留给你。你那里是个什么样的早晨呀？",
  "倒过来写的一段手记": "回到家时，口袋里多了一片比我还着急回家的叶子。",
  "画在页角的小表情": "一只眼睛眨了起来，嘴角歪向另一边。它替掉的三个字是，才没有。",
  "两张可调换的结尾": "长的那句是，等风把最后一页翻完了，我就回去。短的那句是，再等一下。",
  "只画拐角的小地图": "左，右，右，左。最容易走反的是连着向右的第二个弯。",
  "一张给慢性子用的路线图": "故意画长的是有一小片树荫的那段，旁边还画了三把小伞。",
  "带一条岔路的草图": "细线那条叫快到啦，绕了个小圈的粗线叫再走走。",
  "猜步数的散步图": "在两道横线中间写了四十七步，末尾添了个小问号。",
  "一张反向的散步图": "起点画成空心圆，终点画成实心圆，第一支箭头上有一道擦痕。",
  "箭头旁的一只小蜗牛": "它背上的壳卷了两圈，头顶两根触角，一长一短。",
  "写着第一句话的纸签": "第一张纸签上抄的是，镇上最小的钟，决定晚一分钟再响。",
  "两种次序的故事目录": "偷偷挪到前面的那篇叫迟到一分钟，目录旁画了一只小钟。",
  "给故事挑的折角书签": "书签停在一句话后面，原来门外一直有人替她举着伞。",
  "没写题目的故事卡": "整张卡只有一句，第二天，所有人都把钟拨慢了一分钟。",
  "一对只差一个字的标题": "原来叫回家的人，后来换成离家的人。",
  "把书签藏进封面的故事册": "两枚书签一张裁成月牙，一张裁成一封小小的信。",
};

export function projectContent(goal: string, artifact: string, outcome: string) {
  if (projectInterest(goal, artifact, outcome) && Object.hasOwn(contents, artifact)) return contents[artifact];
}

/** Never backfill details in a saved action. Validate against the exact work it belongs to. */
export function publishedDetail(action: PersonalAction) {
  if (action.origin !== "local" || action.residentId !== "cyrene" || action.conversationId || action.status !== "completed"
    || action.resolvedAt !== action.endsAt || !action.artifact || !action.outcome || !action.artifactDetail) return;
  if (projectContent(action.goalId, action.artifact, action.outcome) === action.artifactDetail) return action.artifactDetail;
}

const returns: Readonly<Record<string, { outcome: string; thought: string }>> = {
  "页边的草稿": {
    outcome: "把手记的开头念给自己听。念到风铃，才发现我脑子里那扇门还没来得及打开。",
    thought: "原来一个声音真能跑在画面前面呀。"
  },
  "标着出门方向的草图": {
    outcome: "用指尖在草图上倒着走了一遍。那支箭头只管出门，往回走到哪里该转弯，我可看不出来。",
    thought: "蝴蝶结倒挺显眼。要是把它画在该转弯的地方呢？"
  },
  "按讲述人分好的故事页": {
    outcome: "遮住页角的小画，只读第一句猜是谁讲的。第一张猜对了，第二张却把爱听故事的那个猜成了最爱讲的。",
    thought: "平时话最少的那个，一开口也能这么热闹呀。"
  },
  "写给明天的一行字": {
    outcome: "先猜纸条下写的是一句早安。掀开才发现，之前的我早就料到会猜错了。",
    thought: "有点不服气，又想给下次的自己留一句更难猜的话。"
  },
  "一页没有落款的短笺": {
    outcome: "给之前那封没落款的信回了最后一行，今天是个想赖一会儿床的早晨。",
    thought: "收到自己的回信也挺高兴。我倒想试试写给更远一点的自己。"
  },
  "两张可调换的结尾": {
    outcome: "把两个结尾都读给自己听了一遍，最后还是挑了短的那句。长的那张没舍得丢。",
    thought: "也许我最舍不得的就是把一个故事讲完。"
  },
  "只画拐角的小地图": {
    outcome: "把小地图翻了出来，给第二个向右的箭头添了张笑脸，这回一眼就能认出来了。",
    thought: "我有点想把别的箭头也画成表情，又怕反而认不出来了。"
  },
  "一张反向的散步图": {
    outcome: "合上旧的散步图，从终点倒着重画一遍。第一处转弯的方向终于画对啦。",
    thought: "我有点得意，不过得再看一眼第二个弯。"
  },
  "箭头旁的一只小蜗牛": {
    outcome: "给地图上的小蜗牛起了个名字，叫马上到。越念越觉得好笑。",
    thought: "它自己要是会说话，会不会不肯认这个名字呀？"
  },
  "写着第一句话的纸签": {
    outcome: "又打乱了一回故事纸签。拿到小钟那一张，倒是第一个就认了出来。",
    thought: "下回只看最后一句，可能要比认第一句难一点。"
  },
  "没写题目的故事卡": {
    outcome: "给那张只写了结尾的故事卡配了两个开头。一个从钟表匠写起，一个从赖床的小猫写起。",
    thought: "我自己更偏心那只小猫。谁能舍得叫它起床嘛。"
  },
  "把书签藏进封面的故事册": {
    outcome: "月牙书签夹在我最爱读的地方，小信封留在最想念给别人听的那一页。",
    thought: "喜欢的和想分享的，偏偏没有落在同一页。"
  },
};
export function projectRevisit(source: PersonalAction) {
  if (!source.revisited && publishedDetail(source) && source.artifact && Object.hasOwn(returns, source.artifact)) return returns[source.artifact];
}

export function matchesProjectMemory(memory: ResidentMemory, action: PersonalAction): boolean {
  return memory.eventId === action.id && !memory.conversationId && memory.kind === "routine"
    && memory.at === action.endsAt && (memory.occurredAt ?? memory.at) === action.endsAt
    && memory.sourceVersion === action.version && memory.text === action.outcome;
}

function linkedRevisit(action: PersonalAction, source: PersonalAction | undefined, timezone: string) {
  if (!source || !action.revisited || source.id !== action.revisited.actionId || source.version !== action.revisited.version
      || action.residentId !== "cyrene" || action.origin !== "local" || action.conversationId || action.artifact || action.artifactDetail
      || source.goalId !== action.goalId || action.id === source.id || source.endsAt > action.startsAt
      || !(source.startsAt < source.endsAt && action.startsAt < action.endsAt) || action.startsAt - source.endsAt > 7 * 86_400_000
      || worldClock(action.startsAt, timezone).date === worldClock(source.endsAt, timezone).date) return;
  return projectRevisit(source);
}

/** The link reserves a specific page. It proves no outcome while the action is pending. */
export function plannedRevisit(action: PersonalAction, source: PersonalAction | undefined, timezone = "UTC"): boolean {
  return (action.status === "planned" || action.status === "active") && action.outcome === undefined && action.resolvedAt === undefined
    && !!linkedRevisit(action, source, timezone);
}

/** Reading a follow-up requires both versions. Never treat a wish as evidence of the next action. */
export function reviewedRevisit(action: PersonalAction, source: PersonalAction | undefined, timezone = "UTC") {
  if (action.status !== "completed" || action.resolvedAt !== action.endsAt) return;
  const review = linkedRevisit(action, source, timezone);
  return review && action.outcome === review.outcome ? review : undefined;
}
