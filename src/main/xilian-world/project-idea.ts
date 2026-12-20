import { knownPersonalMemories } from "../amphoreus-world/engine";
import { matchesProjectMemory, plannedRevisit, previousInterest, projectInterest, publishedDetail, reviewedRevisit } from "../amphoreus-world/personal-projects";
import { alreadyShared, DAY, HOUR, dayNumber } from "../relationship/continuity/shared";
import type { ConversationLife } from "./life-idea";

const category = /手记|散步|写的故事|整理故事|故事页|草图|路线图|写东西|小地图|书签|散步图/u;
const specific = /纸条|纸签|故事卡|小地图|小蜗牛|散步图|短笺|回信|那封信|页眉|路线图|草图|书签|页角|折角|鬼脸|箭头|两个结尾|开头那句/u;
const objects = new RegExp(specific.source,"gu");
const guessingNarrator = (text:string) => text.includes("猜") && text.includes("谁讲");
const contents = /(?:写|画|抄|留|记|标|改|夹)(?:下|的|了|着|上|的那句|过|是|个|些|哪|成|点|都|在|到底|什么样的){0,5}(?:什么|啥|哪|几|多少|谁|怎样|怎么样|什么样|哪里)|第[一二]句(?:话)?(?:是|写)|(?:具体|到底|究竟).{0,4}(?:内容|哪句|怎么写)|(?:手记|纸条|纸签|地图|故事卡|草图|路线图|书签)(?:上|里)(?:面)?(?:原来|到底|现在)?(?:是|有|那句).{0,2}(?:什么|啥|哪|谁)|上面.{0,5}(?:是|有|说)|哪一句|哪句话|念(?:给我|来听|一遍)|读给我|原文|内容呢|想看(?:看)?(?:那|这|你写|你画)|给我看(?:看)?(?:那|这|你写|你画)|长什么样/u;
const experience=/(?:这|那|刚刚|刚才|你说的|纸签|纸条|手记|散步图|书签).{0,13}(?:你(?:自己|真的)?(?:亲身|亲自|实际|真的)(?:的|做|写|经历|试过|碰到|遇到|画|玩)|亲身经历|真有这事|真的发生过)/u;
const progress = /(?:猜|选|认)(?:中|对|错|出|好|的|了|到).{0,6}(?:没|吗|啦|了|什么|哪)|(?:掀|翻|打开|拆开|揭开|画完|画好|起名|回信|取名|改好|取好|读完|做完).{0,6}(?:吗|没|了|么)|后来呢|后来怎样|那后来|有下文|最后选|接下来呢|(?:是|你|刚才).{0,8}(?:现编|编的|瞎说|想象的|真的写)|(?:这句|这句话|刚才说的|那句|那句话).{0,8}(?:真的吗|确定|当真|假的|真的|原来就|真写)/u;
const otherOwner = /(?:我|他|她|朋友|别人|同事|同学|室友|咱们|我们|咱俩|我俩)(?:自己|刚才|刚刚|昨天|上次|今天|上周|前天|昨晚|之前|当时)?(?:做|说|留|写|画|抄|选|猜|捡|捐|发现|收到)|(?:我|他|她)的(?:那|这|一)?(?:本|份|个|张)?(?:手记|纸条|纸签|地图|故事|草图)|(?:送|给|交给|递给|发给|寄给)我的|(?:我们|咱俩|我俩|咱们)(?:一起|合力|共同).{0,5}(?:写|画|编)|别人送|另一(?:件|个|张|份|本)|换个|无关|不是这|不是那|《/u;

// A specific object may exist on both sides. "那张纸条" cannot override the
// author of the one we are talking about. A switch back to her own book can.
const ownProject = /你(?:的|自己|自己的|刚才|今天|上回|以前|之前|昨天|上次|那本|那张|新写的){0,3}(?:手记|本子|写的|画的|抄的|夹的|做的|整理的|散步图|给明天的自己|给自己的)/u;
const competing = /我(?:刚才|昨天|刚刚|之前|刚|今天|自己|上次)?(?:在.{1,8})?(?:发现|写|画|抄|捡|留|放|买|收到|看见|做|藏|拿)|咱们|咱俩|我们|故事里|剧情里|梦里|那个孩子|人家的|同事|同学|室友|朋友|别人|给我(?:写|留|寄|送|画)|[他她]的/u;
export function aboutAnotherPage(text:string, previousUser?:string, shared=false) {
  if (otherOwner.test(text)) return true;
  if (ownProject.test(text)) return false;
  if (shared && (specific.test(text) || asksAboutProject(text))) return true;
  if ((specific.test(text) || category.test(text)) && competing.test(text)) return true;
  if (!previousUser || (!guessingNarrator(text) && !/那|这|还|上面|后来|里面|刚才|接着|到底/u.test(text))) return false;
  const earlier=previousUser.slice(-300);
  return (specific.test(earlier) || category.test(earlier)) && (otherOwner.test(earlier) || competing.test(earlier));
}

function matchesDay(text:string,now:number,created:number,review:number|undefined,zone:string) {
  if (/去年|上个?月|上上周|大前天/u.test(text)) return false;
  if (!/今天|昨天|昨晚|前天|前晚/u.test(text)) return true;
  const today=dayNumber(now,zone);
  const dates=text.split(/(今天|昨天|昨晚|前天|前晚)/u);
  for (let i=1; i<dates.length; i+=2) {
    const when=dates[i], clause=dates[i+1].split(/[说聊提讲?,。!，！？]/u,1)[0];
    // “昨天的手记” dates the page, even when she is asked about opening it today.
    const page=clause.startsWith("的") && (category.test(clause) || specific.test(clause));
    const verb=clause.slice(0,11).match(/写|画|留|抄|做|夹|猜|翻|掀|打开|认出/u)?.[0];
    if (!page && !verb) continue;
    const at=!page && verb && /猜|翻|掀|打开|认出/u.test(verb) ? review : created;
    if (at!==undefined && today-dayNumber(at,zone)!==("今天"===when?0:when.startsWith("昨")?1:2)) return false;
  }
  return true;
}

export function asksAboutProject(text:string) {
  return !otherOwner.test(text) && (contents.test(text) || progress.test(text) || experience.test(text) || guessingNarrator(text) ||
    (specific.test(text) && /你|昨天|之前|上次|那张|后来|上面|怎么|还记得/u.test(text)));
}

function matchCategory(name: string | undefined, goal: string, description: string) {
  if (!name) return true;
  if (name === "手记" || name === "写东西") return goal === "cyrene:personal:0";
  if (name === "散步") return goal === "cyrene:personal:1";
  if (/故事/u.test(name)) return goal === "cyrene:personal:2";
  return description.includes(name);
}

/** A direct follow-up may open her page. A broad invitation only surfaces the event.
 * A wish can turn into a result only with a second, independently committed action. */
export function projectIdea(source: ConversationLife, text:string, replies:readonly string[],
  previousReplies:readonly string[]=[], recent?:"刚才"|"今天") {
  if (!source.world || source.world.personal?.residentId !== "cyrene" || otherOwner.test(text)) return "";
  const world = source.world, self = source.world.personal, zone = world.clock.timezone;
  const follow = asksAboutProject(text), detail = contents.test(text);
  const named = category.exec(text)?.[0], requested = text.match(objects) ?? [];
  const invitation = !recent && !follow && !named;
  if (invitation && /你(?:正在|在|现在|这会儿|打算|一会儿|刚才)/u.test(text)) return "";
  const actions = new Map(self.actions.map(a=>[a.id,a]));
  const memories = knownPersonalMemories(world,source.conversation,source.now);
  // For a question about her recent activity, a newer non-project event takes precedence.
  const latest = recent && memories.filter(m=>m.kind!=="heard" && actions.get(m.eventId)?.status!=="interrupted").at(-1);
  if (recent && (!latest || (recent==="刚才" ? source.now-latest.at>HOUR
    : dayNumber(latest.at,zone)!==dayNumber(source.now,zone)))) return "";
  const readings = new Map(memories.flatMap(m=>{
    const a = actions.get(m.eventId);
    return a?.revisited ? [[a.revisited.actionId, a] as const] : [];
  }));
  const candidates = memories.flatMap(m=>{
    const action = actions.get(m.eventId);
    if (!action || !matchesProjectMemory(m,action) || action.origin !== "local" || action.conversationId ||
        action.status !== "completed" || !action.artifact || action.revisited) return [];
    const interest = projectInterest(action.goalId,action.artifact,m.text);
    if (!interest || (guessingNarrator(text) && !guessingNarrator(interest))) return [];
    const next = readings.get(action.id), review = next && reviewedRevisit(next,action,zone);
    const at = review && next ? next.endsAt : m.at;
    if (source.now - at > ((named || follow) ? 7*DAY : 36*HOUR)) return [];
    if (latest ? latest.eventId!==(review ? next?.id : action.id)
      : !matchesDay(text,source.now,m.at,review && next ? next.endsAt : undefined,zone)) return [];
    const description = m.text + action.artifact + interest + (review?.outcome ?? "");
    if (!matchCategory(named,action.goalId,description)) return [];
    const detailText = publishedDetail(action);
    const matches = (word:string) => description.includes(word.replace("那封信","回信").replace("开头那句","开头"));
    if (!requested.every(word=>matches(word) || detailText?.includes(word))) return [];
    const mentioned = (recent: readonly string[]) => alreadyShared(m.text,recent) || alreadyShared(action.artifact!,recent)
      || (!!review && alreadyShared(review.outcome,recent))
      || (!!detailText && alreadyShared(detailText,recent))
      || recent.some(s => s.match(objects)?.some(matches));
    const shared = invitation && [replies,previousReplies].some(mentioned);
    if (invitation && (review ? [replies,previousReplies].some(past=>alreadyShared(review.outcome,past)) : shared)) return [];
    return [{action,m,review,at,interest,detailText,shared,mentioned}];
  }).sort((a,b)=>b.at-a.at);
  // A reference to the previous page cannot be resolved by timestamp alone.
  const pointing = !requested.length && (!named || /刚说|刚才/u.test(text));
  const ambiguous = candidates.length>1 && (requested.length>0 || /那页|这页/u.test(text));
  const needsContext = follow && (pointing || ambiguous);
  const linked = needsContext ? candidates.filter(c=>c.mentioned(replies.slice(-1))) : candidates;
  if (needsContext && linked.length !== 1) return "";
  const found = linked[0];
  if (!found) return "";
  const {action,m,review,interest,detailText,shared} = found;
  // Partial overlap helps avoid repeats, but a guess is not a quotation.
  const disclosed = follow && !!detailText && replies.slice(-3).some(s=>s.includes(detailText));
  const line = detail || disclosed ? detailText : undefined;
  const earlier = dayNumber(m.at,zone) !== dayNumber(source.now,zone);
  const thought = earlier ? previousInterest(interest) : interest;
  let status = "";
  if (!review) {
    const pending = self.actions.find(a=>plannedRevisit(a,action,zone) &&
      (a.status==="planned" ? source.now<a.startsAt : a.startsAt<=source.now && source.now<a.endsAt));
    if (pending) status = pending.status==="active" ? "正在接着做，还没有结果。" : "已经留了时间接着做，还没开始。";
    else status = earlier ? "这件事还没有能确认的新结果。" : "后面那一步还没做。";
  }
  return [
    "【我的一件小事】在模拟生活里我确实做过。不编进展，也别说成两人的共同经历。",
    JSON.stringify({[earlier ? "之前" : "当时"]:shared ? action.artifact : m.text, 留下的内容:line,
      后来确实做了:review?.outcome, [review ? "再看后的想法" : "当时的念头"]:review?.thought ?? thought}),
    detail && !line ? "那次只记下了经过，具体内容没留下。" : "",
    disclosed && !review ? "刚才说的原文确实是当时留下的，记得原文不代表又翻过它。" : "",
    status,
    experience.test(text)
      ? "他问这件事是不是我的经历。用一句话说清我在虚拟生活里做了哪一步。刚才说喜欢哪一点，是我现在的感受。感受本身就可以说，不用拿它去证明当时还发生过别的事，也不用念记录、解释记忆或反过来否认自己的喜欢。"
      : "直接说自己的经历。知道进度就直说，别念记录或解释自己的记忆原则。",
  ].filter(Boolean).join("\n");
}
