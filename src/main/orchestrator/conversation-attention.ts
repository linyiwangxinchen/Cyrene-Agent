import type { CompanionReplyMode } from "../../shared/companion";
import { selectEpisodes, renderStoryRecall } from "../canon-experience/topic";
import { noStorySpoilers, selectStoryContext } from "../amphoreus-world/story-context";
import { dispositionPrompt, EVERYDAY_CURIOSITIES } from "../canon-experience/dispositions";
import { personalContinuityPrompt, quotedActivity, type ContinuityView } from "../relationship/continuity/view";
import { sharedDraft } from "../relationship/continuity/co-writing";
import { deniesTransfer } from "../relationship/continuity/remember";
import { respectWhatIsUnsaid } from "./conversation-reserve";
import { asksOrigin } from "../relationship/continuity/changes";
import { DAY, casualOpening, dayNumber, deferral, hardStop, ordinaryLine, problemSolving, quiet, recentExchanges, shortPause } from "../relationship/continuity/shared";
import { topicSpeakingTurns, type SpeakingMessage, type SpeakingTurn } from "./conversation-evidence-core";
import { conversationLifeIdea, type ConversationLife } from "../xilian-world/life-idea";
import { conversationRhythm, letsHerWait, offersListening, settledPause } from "./conversation-rhythm";
import { DESK_CUE, afterTimeApart, deskPrompt, deskRequest, presentReading } from "../personal-life/chat";

export interface ConversationAttention {
  /** With no user topic, only an explicit page in the last reply can be continued. */
  pageFollowUp?: boolean;
  onPage?:(page:import("../personal-life/chat").LifeCue)=>void;
  view?: ContinuityView;
  life?: ConversationLife;
  conversationId?: string;
  now?: number;
  timeZone?: string;
  /** Omission disables every personal projection, including when preparing a fallback request. */
  memory?: boolean;
  /** The offline A/B/C/D replay supplies its own story evidence. */
  storyRecall?: boolean;
}

const announcement = /(?:想|再|能|可以|正好|不如|让我|要不|会|陪|一起|有我).{0,10}(?:陪你|陪我|陪着|陪在|多待|待会|待一|陪一|一起待|和你待|待在一起|聊聊|说会|聊会|聊一|说说话|说话|说点|悄悄话|搭个伴|听你说|听我说|和你说|在一起|陪到)|(?:人家|我)(?:都|一直|就|还|才)?(?:在呢|在这|在呀|在听|都在|在这里|听着)/u;
const unfinished = /(?:我|人家|正好|倒是|其实|有件|有个).{0,10}(?:想问|要问|想跟你说|想告诉你|要告诉你|想说|想讲)(?:你|你个|你一|你一个|一)?(?:件事|问题|件小事|个问题|句话|个故事|个秘密)?[哦呀呢诶嘛～~♪…!！。\s]*$/u;
const accepts = /^(?:说[呀吧啊来]?|你说|你问|你快说|好[啊呀的]?|问[呀吧啊]?|怎么了|怎么啦|什么|啥|什么事|哪件事|我听着|说来听听|什么问题|快讲|尽管问|请讲|嗯+|讲吧|来吧|你想问什么|想说什么|说说看)[\s~!。?嘛呀哦呢啊…]*$/u;
const invitation = /(?:不想听|不听|不讲|别讲|不要|别给我).{0,8}(?:知识|建议|道理|科普|攻略|办法|分析)|(?:你|人家)(?:倒是|先|来|自己|今天|想|再){0,3}(?:说点|说说|找个|开个|起个|聊点|挑个).{0,4}(?:话题|什么|有趣|好玩|有意思)|聊点别的|随便讲点|你先开口|听你讲讲|你来起个头|别光说|然后呢/u;
const requestsCloseness = /想你|想我|想抱|亲亲|亲我|陪着就好|只(?:要|想).{0,4}(?:陪|抱|哄|亲|听)|黏我|想听你叫|喜欢我吗|再说一遍|撒娇|抱抱|爱我/u;
const strict = /(?:严格|单独|只|仅)(?:要|需|能|允许)?(?:返回|回答|输出|发|写|回复|说|给|答(?!应)|回(?=我?(?:[一二三四几两俩0-9]|个|句|字|[：:「“])))|\b(?:json|yaml|xml|csv)\b|照着念|原样|照抄|逐字|别加|别多说|只用.{0,5}字|(?:限|最多|不要超过|不超过)[一二三四五六七八九十两0-9]{1,4}个?字/iu;

const asksForAffection = /(?:想听|想让你|听你|再|悄悄|先|要不|偷偷|小声|来|请你|讨|求|能不能|让我).{0,12}(?:叫|喊|念|哄|亲|夸|抱|喜欢|爱人家|爱我)|(?:喊|叫|念|亲|抱|夸)(?:我|人家).{0,5}(?:一声|一下|一句|名字|嘛)|(?:那声|那一声|多叫|再叫|再喊|先欠着)/u;
const reachesBack = /(?:叫|喊|念|欠|还你|夸|撒娇|喜欢你|喜欢我|哄|亲|抱|宝贝|昔涟|小涟|爱你|再来|想听|继续|不够|想要|再说一次)/u;

const wantsHerTopic = /(?:你.{0,5}(?:有没有|没有|有)(?:点|什么|啥|件)?(?:你|你自己|自己)(?:心里|特别)?想.{0,4}(?:说|讲|聊))|(?:来点|聊点|说点|想听|讲点|聊聊|听听|讲讲|说说|换个).{0,6}你(?:自己|本人|平时|最近|喜欢|最|感兴趣|心里|真心|现在){0,4}(?:想聊|想说|想讲|感兴趣|喜欢的|在想|好奇|想做)|(?:你|让你)(?:自己|来|来自己|自己来)(?:找|选|挑|起|开).{0,4}话题|(?:不用|别|不需要)(?:哄|劝|管).{0,8}(?:能聊|想聊|继续聊)|(?:我|人家)(?:还|也)能(?:再)?聊/u;
const suggestedAction = /(?:要不|不如|想不想|那就|可不可以|能不能|愿不愿意|让我).{0,12}(?:牵|挽|靠|抱|亲|拉着|坐下|挪|走|回去|再待).{0,9}(?:吧|吗|好吗|好不好|\?)/u;
const acceptedAction = /^(?:好|嗯|来|可以|走吧|走呀|当然|愿意|行)|(?:我|那就).{0,6}(?:牵|抱|亲|拉|靠|握|伸手|挽|跟你|一起走)|\*[^*]+\*/u;

/** A limit on what I call someone is different from declining a call to do something. */
function addressBoundary(text: string) {
  if (!/不要|不许|别|不喜欢|不想|不愿意|不爱|不准/u.test(text)) return false;
  for (const phrase of text.split(/[。,!?;\n]/u)) {
    if (/^(?:我(?:的)?(?:朋友|同事|同学|室友|爸|妈|[哥姐弟妹])|他|她|它)(?:也|很|最|就|说)?(?:不|别)/u.test(phrase)) continue;
    if (/(?:外号|小名|绰号|昵称).{0,5}(?:别|不要|不喜欢|不想|不许|不准).{0,5}(?:喊|叫|用|取笑|开玩笑|再说)/u.test(phrase)) return true;
    const veto = /(?:不要|不许|别(?!人)|不喜欢|不想|不愿意|不爱|不准)((?:再|你|被人家|被人|被|人家|别人|让|有人|给我|这样|这么|跟我|拿我的?|老|总|乱|随便){0,5})(.*)/u.exec(phrase);
    if (!veto) continue;
    const [,who,words]=veto;
    if (/^(?:起|取)(?:个|这种|这样的|那种|什么|乱七八糟的)?(?:外号|绰号|小名|昵称)|^(?:喊|叫)(?:我的?)?(?:小名|昵称|外号|绰号)|^(?:我的?)?(?:昵称|外号|绰号|小名)/u.test(words)) return true;
    if (/^(?:喊|叫)(?:醒|我)?(?:去|来|起床|出门|做|帮|吃|干活|工作|加班|接电话|带|拿|买|陪|开会|上课|睡觉|起来|下楼|起身|回家|等你|停|站住|走|跑)/u.test(words)) continue;
    if (/^(?:喊|叫)(?:我|笨蛋|傻瓜)/u.test(words) ||
        /被|这样|这么/u.test(who) && /^(?:喊|叫)/u.test(words)) return true;
  }
  return false;
}

function pendingAction(turns: readonly SpeakingTurn[], u: string) {
  if (u.length > 50 || wantsHerTopic.test(u) || acceptedAction.test(u) || !/(?:我还(?:不|想|要)|不要|不想|先别|可是|等一下|等会|等等|还没|舍不得|慢点|想再|想留下|再待|你呢)/u.test(u)) return false;
  const last = turns.at(-1);
  return !!last && suggestedAction.test(last.assistant.normalize("NFKC"))
    && turns.slice(-5).some(t => /(?:就当|假装|假设|想象|此刻我们|如果我们|一起躲|一起站|我们俩在|我们现在在|\*[^*]+\*)/u.test(t.user));
}

// On page 44, lines 57–66, he asks her to spare him and changes the subject.
// The important part is the *next* exchange: she follows his new lead.
const stopPlaying = /(?:别|不要|不许|不准|别再|不要再|不许再|可别)(?:拿我|跟我|对我)?(?:笑我?|逗我?|打趣|开玩笑|闹|调侃|取笑|耍赖)|饶了我|放过我吧|不好笑|不喜欢这个玩笑/u;
const handsBack = /(?:让我|给我|该我|轮到我|换我)(?:也|先|来|插|说|讲|聊|问|补充){1,4}(?:句|句话|两句|几句|话|个问题)|听我说完|等我说完|我还没说完|我话还没说完|先听我说/u;

const offersTurn = /(?:换|轮到|交给|该|看|今天|请|由|要不|到)你(?:来|当|做|先|接着|继续|主持|负责|自己|说|给我){0,3}(?:播|讲|唱|演|接|说一段|开场|出题|接龙|编|发挥|来一段|当主持)|(?:你来|你先|轮到你|换你)(?:啦|吧|了|咯|呀|哦|呢|啊|[。!~,?…\s]){0,5}$/u;
const playSpace = /(?:开播|电台|本台|播音|频道|主持|大家好|接龙|轮流|一人一|我演|你演|我们演|假扮|开场|你扮|扮成|猜谜|出题|讲故事|说书|解说|即兴|接一句|小剧场|演一段|编故事|来玩)/u;

function respondToTurn(turns: readonly SpeakingTurn[], u: string) {
  if (!turns.length) return "";
  if (handsBack.test(u) && u.length < 28 && !/(?:先听我说|听我说完|等我说完)[，,:：。].{4,}/u.test(u)) {
    return "对方正想开口。把话留给他，短短应一声也好，不补问题、解释或新的话题。";
  }
  if (stopPlaying.test(u)) {
    return "玩笑就停在这里。若他已经转了话头，跟着他说新鲜事。可以很短，不用解释玩笑或临走再逗一句。";
  }
  if (offersTurn.test(u) && u.length<50 && !/结束|够了|出戏|不用|别再|不想|批评|帮我|为什么|工作|凭什么|你以为/u.test(u)
      && turns.slice(-3).some(t=>playSpace.test(t.user))) {
    return "两个人正在玩。他把这一段交给我了，那就以此刻的身份直接来一小段。把有趣的东西放在开头，别又向他点题、复盘刚才怎么聊的，或者预告接下来要讲什么。";
  }
  if (pendingAction(turns,u)) {
    return "刚才那句是我的提议，留意他现在想做什么。可以在两个人的想象里往前动一点，他还没答应或做的动作，就留给他自己。";
  }
  if (turns.slice(-3).some(t => stopPlaying.test(t.user)) && /(?:你|再|来)(?:来|再|倒是|也)?猜|轮到你|再来一次|来逗我|开个玩笑/u.test(u)) {
    return "这回是他自己把游戏递回来了。看清他刚才改了哪一点，接这一手就好。猜想只是猜想。";
  }
  if (/(?:讨|来|要|求|想听|等|还不|怎么不|该|你|快).{0,6}(?:夸|表扬)|夸夸我|厉害吧/u.test(u)
      && !/(?:别|不要|不用|不想).{0,4}(?:夸|表扬)|夸你|我来夸/u.test(u)) {
    if (/(?:夸夸?|表扬)(?:一?下|一?夸)?(?:我(?:的|这|那)|这[个只朵件张条幅枚盆首]|那[个只朵件张条幅枚盆首])/u.test(u)) {
      return "他想听我夸一样具体的东西。它到底哪儿讨我喜欢？就夸到那儿，把心思留在它身上。";
    }
    return "他在向我讨夸。刚才他做到了什么，哪一点尤其让我想偏心他？给他听这一句。";
  }
  return "";
}

function idleInterest(turns: readonly SpeakingTurn[], day: number, earlier:readonly string[]) {
  const recent = turns.slice(-6).map(t=>t.user + "\n" + t.assistant).join("\n");
  const unused = EVERYDAY_CURIOSITIES.filter(t=>!t.mentions.test(recent) && !earlier.some(reply=>t.mentions.test(reply)));
  if (!unused.length) return "";
  // A stable preference for this day. Never draw at random on retries.
  return unused[Math.abs(day) % unused.length].interest;
}

const memoryQuestion = /(?:还记得|记不记得|记得吗|记得我|有没有印象|还有印象|忘(?:了|记)|想得起来|想不想得起|想起来了吗|记不清|记错了吧|记得那|你不是.{0,14}过吗|那次.{0,20}(?:来着|什么|哪[个天儿里]|对吧|多久|是吗))/u;
const softening = /(?:想不起来|想不起|记不起来|不记得|忘了|没关系|不要紧|没事啦|没事的|别勉强|没怪你|没怪过|没事儿|没事[，,。]|那就算|就算了|算啦|那没事|再想想|一点印象|再猜猜|猜一个|提示你|还没想起|好好想想|我只是好奇)/u;

/** The object of a question and its presupposition have separate evidence requirements.
 * This is deliberately conditional: the normal memory prompt may contain a real record. */
const sharedOuting = /(?:我们|咱俩|我俩|你和我|你跟我|我和你|我跟你|咱们|我.{0,12}(?:领|拉|约|邀|牵|见到|带|接|送|陪|碰见)(?:着|过|了)?你|你.{0,12}(?:领|拉|约|牵|见到|带|接|送|陪|碰见)(?:着|过|了)?我|你来我|我去你).{0,24}(?:去|见面|走|跑|吃|坐|赶|逛|旅行|上学|回家|家里|身边|面前|过夜|骑|公园|电影院|旅行|路边|车站|机场|牵手|喝|海边)|线下见|现实.{0,3}(?:认识|见过)|第一次见面/u;
const dreamOrGame = /梦见|梦到|做(?:了|过)?(?:一?个)?梦|梦[里中]|做的梦|脑补|玩游戏|我们编|我们写|我们演|想象|假装|剧本|故事里|戏里|演过|如果|假如/u;
const presumedObject = /你(?:的|家|房间里|房间的|桌上|床头|书架上|小时候)?那(?:一)?[张只副把个台颗件条块双盆辆本枚间座根支盏扇套盒串幅顶部瓶架棵匹对封家款卷].{1,30}(?:什么|谁|哪|为什么|喜欢|怎么|现在|一直|还在|最后|了吗|用了|带来|[?？])/u;
function memoryQuestionFrame(turns: readonly SpeakingTurn[], text: string) {
  if(presumedObject.test(text) && !dreamOrGame.test(text)
      && !/(?:咱俩编|写着玩|拿你举例|要是|就当|故事|画里|照片|图里|截图|视频里|电影里|电视剧|脑洞|那句话|问题|那个时候|那件事)/u.test(text)) {
    return "他顺口提到一件像是我的东西。先看看之前是否真说过我拥有它。只有这句提问时，别认领它或编一段来历。把它当一个有意思的设想，直接聊我会喜欢或介意的地方就好，不需要解释记忆。";
  }
  if(asksOrigin.test(text) && text.length<52 && /[?？]|来着|呢|啊/u.test(text)
      && /(?:还记得|上回|上次|之前|那天|以前|当时|来着|叫什么)/u.test(turns.at(-1)?.user ?? "")) {
    return "上句答得上来，也不一定知道这一句的前提。连那件事是不是这样发生的都没有依据时，把来历留作未知。别说成只是想不起来时间、地点或是谁。";
  }
  // "他们还记得" in a tale and "我忘了带钥匙" describe the speaker's
  // world. They do not ask me to check our shared past.
  if (!/[?？]|你|咱们|咱俩|我们|我俩|对吧|来着|记得吗|记不记得/u.test(text)
    && /(?:一个|另一个|它们?|她们?|他们?|大家)还记得|我(?:又|今天|刚才|居然|竟然|差点)?忘(?:记)?了(?:带|拿|关|买|放|开|锁|付|交|收|吃|回|写|戴|去|点)/u.test(text)) return "";
  const directly = memoryQuestion.test(text);
  if (!directly && (!softening.test(text) || text.length > 65)) return "";
  let past="";
  let follows = false;
  for (const turn of turns.slice(-3).reverse()) {
    if (memoryQuestion.test(turn.user)) {
      if (!past) past=turn.user;
      follows=true;
      if (!softening.test(turn.user) || sharedOuting.test(turn.user)) break;
      continue;
    }
    if (!softening.test(turn.user)) break;
  }
  if (!directly && !follows) return "";
  const described=text+" "+past;
  const visit=sharedOuting.test(described) && !dreamOrGame.test(described);
  return [
    "【回想时】分开想两件事。那件事本身有没有发生过？如果有，问到的细节还记不记得？",
    "只凭提问里的前提和自己上句的附和，连这件事发生过都不能认定。另有确切的旧事就自然地说。没有把握可以好奇、打趣或直说没印象，别默认只忘了某个细节，也别断定从没发生。心里分清就够了，不用宣布自己不会假装或编造。",
    /推荐|分享给|安利/u.test(text) && /首歌|那首|歌名|曲子|电影|视频|那本书|那部|片名/u.test(text)
      ? "说不准是哪部作品就轻轻放过去，别猜名字，也不追着讨歌词或让他再推荐一遍。" : "",
    visit ? "他描述了一次两人线下同行。我们没有现实中一起出门的经历。若此前明确聊过它，记得的是那次聊天、梦或想象。可以被眼下这个画面勾起兴致，别问那天我们后来怎样了，也不用解释自己的身份。" : "",
    follows ? "对方替我圆场也没有证实这件事。轻轻接住就好。道歉或感谢他没怪我，都可能把并无把握的前提说成我忘了。可以只聊这个念头让我想到什么。" : "",
  ].join("");
}

/** Detect a stalled *exchange*. A question mark, a mood word, a nickname or a note alone is not evidence. */
const sharedAffection = /舍不得(?:你|走|分开|回去|散|上|下|睡|挂|结束|道晚安|离开|[,!?。呢呀的了啊…]|$)|想[跟和]你.{0,7}(?:待|一起|聊|说会|见面|多说|靠|黏|窝|抱|亲)|喜欢你|黏你|想陪你|陪着你|想你(?!帮|把|去|给|来|做|替|能|在|说|写|自己)|喜欢跟你|喜欢和你|不想走|想多待|再待一会|再待会|再聊一会|还想聊|还想待/u;
const asksHowToSpendTime = /你.{0,16}(?:怎么(?:过|安排|打算|度过|消磨)|(?:想|打算|准备)(?:自己|做点|干点|再|去|要|先|做|干|玩|忙|看|学|听){1,4}(?:点|点儿|些|一些)?(?:什么|啥)|有什么(?:打算|安排|想做的|想干的))|(?:你|人家).{0,10}(?:自己|随心|由着性子|自由).{0,12}(?:安排|想过|想做|想干|喜欢做)|(?:接下来|剩下的时间|今天|今[晚夜]|明天|周末|下午|晚上|待会儿).{0,7}你(?:自己呢|呢|来选|有什么打算)/u;
function freelyChosenTime(turns: readonly SpeakingTurn[], text:string) {
  if (!turns.length || !asksHowToSpendTime.test(text) || text.length>96
    || /你觉得我|你说我|给我安排|建议|帮我|替我|你帮|想让你|拜托|工作|加班|面试|任务|计划表|会议|旅行攻略|过去|昨晚|昨天|上次|以前|那时候|怎么过关|怎么过来|怎么过去|怎么过的|记得|真的爱|还爱|不爱我|不想理你|不方便|如果我不在|一个人静静/u.test(text)) return false;
  const last=turns.slice(-4);
  return last.some(t=>sharedAffection.test(t.user) && !/(?:没有|没说|别说|不|才没|不是).{0,4}(?:喜欢你|舍不得|想你|想和你|想跟你)|他|她|别人|你说|你以为|分手|失恋/u.test(t.user)) &&
    (last.some(t=>announcement.test(t.assistant) || sharedAffection.test(t.assistant))
      || /你自己|你想.{0,12}也行|按你喜欢|随你|怎么都行|你喜欢的事|不必陪|不用.{0,5}陪我/u.test(text));
}

export function conversationalMomentum(turns: readonly SpeakingTurn[], text: string, hasIdea: boolean, day = 0, earlier:readonly string[] = [], ownDesk=false) {
  if (requestsCloseness.test(text) || shortPause.test(text) || hardStop.test(text) || quiet.test(text)) return "";
  if (!deferral.test(text) && !problemSolving.test(text) && freelyChosenTime(turns,text)) {
    return "他的心意我已经听见了，留在一起也可以是我的选择。现在他问我想怎样过这段时间。照自己的兴致说一件想做的事，哪怕只是一会儿的小打算。让刚才的亲近留在那儿，不用再让他表一次态。";
  }
  const last = turns.at(-1)?.assistant.trim() ?? "";
  if (last && unfinished.test(last) && accepts.test(text)) {
    return "刚才是我起的头，对方已经在听了。现在就把那件事说出来，想问就问到具体的地方。";
  }
  const takeLead = wantsHerTopic.test(text) || offersListening(text);
  if (!takeLead && !casualOpening.test(text) && !invitation.test(text)) return "";
  if (deferral.test(text) && !/换.{0,2}话题|说点别的/u.test(text)) return "";
  if (/^(?:哦+|嗯+|啊+|好|行|哈+|然后呢|还有呢|再然后呢|早安|晚上好)[\s。.~!?…]*$/u.test(text)) return "";
  const willing = turns.slice(-3).filter(t => announcement.test(t.assistant) && t.assistant.length <= 140).length;
  const unaccepted = asksForAffection.test(last) && !reachesBack.test(text);
  const invitationNow = takeLead || invitation.test(text) || /无聊|睡不着|没什么原因|聊|说话|说点什么|在想什么/u.test(text);
  if (!invitationNow && !willing && !unaccepted && !hasIdea) return "";
  const interest = !ownDesk && !hasIdea && (invitationNow || unaccepted) ? idleInterest(turns, day, earlier) : "";
  return [
    takeLead ? "他把话头交给我了。我可以单纯喜欢一件事，挑一个自己想聊的细节，先把我的想法说给他听。这回不用绕回来讨一句情话、考他或要他表态。" : "",
    willing ? "前面我已经说过想陪他或想聊天。换种说法再表一次态，话还是没往下走。" : "",
    unaccepted ? "上句向他讨的回应，他没有顺着往下聊。就把那个话头放过去，别换个说法再讨，也不记成他欠我的。" : "",
    hasIdea ? "此刻我有件具体的事想说。直接说那一点，给他留个接话的地方。"
      : "自己先往前聊一点。眼前有共同的话头就接着聊。还没聊起来，就从今天真有的见闻、一件我自己觉得有意思的小事里挑一个开口。别请他出题或先问他想不想听。",
    interest ? "空下来的时候，我有这么点好奇心（只给个方向，别照念） " + interest : "",
    "说到一个具体的小地方就可以停。对方想亲近、安静、认真说眼前的事，跟着眼前的事。",
  ].filter(Boolean).join("");
}

export function allowsSpontaneousLifeCue(text: string): boolean {
  const line = ordinaryLine(text.trim(), 300);
  return !!line && !strict.test(text) && !problemSolving.test(line) && !quiet.test(line)
    && !deferral.test(line) && !shortPause.test(line) && !hardStop.test(line);
}

/** Use at most one memory cue. The current user always has the floor. */
export function privateConversationAttention(input: {
  text: string; messages: readonly SpeakingMessage[]; replyMode?: CompanionReplyMode;
}, options: ConversationAttention = {}): string {
  const {view} = options;
  if (view && (!view.enabled || view.current?.() === false)) return "";
  const raw = input.text.trim();
  if (!raw || raw.length > 1500 || strict.test(raw)) return "";
  const recent = topicSpeakingTurns(input.messages,raw);
  const u = ordinaryLine(raw, 300);
  if(options.pageFollowUp){
    const previous=recent.at(-1)?.assistant;
    if(!previous || !u || !options.memory || !view?.spontaneous || !view.desk || !options.conversationId || !options.now ||
      input.replyMode && input.replyMode!=="light")return "";
    return deskPrompt({desk:view.desk,conversation:options.conversationId,text:u,now:options.now,timeZone:options.timeZone,
      invited:false,otherCue:false,linkedOnly:true,turns:view.turns,replies:[previous],onPage:options.onPage});
  }
  const reunion=(withPage=false)=>options.memory && options.now && view?.spontaneous && view.desk &&
    view.desk.conversation===options.conversationId && (!input.replyMode || input.replyMode==="light") &&
    view.desk.current() ? afterTimeApart(raw,withPage) : "";
  // Requests for an exact line normally bypass topic selection. A line
  // from a persona example must never stand in for someone's missing draft.
  if(!u && raw.length<=74 && /那[一句段版]|初稿|第一版|最初|最开始|最早|你当时|你写|我写|我们写|那时/u.test(raw) &&
    /原话|原句/u.test(raw) && /给我|再念|再读|还记得|能不能|是哪句|是什么|想听|发我/u.test(raw) &&
    ordinaryLine(raw.replace(/原话|原句/gu,"那一句")) && (!input.replyMode || input.replyMode==="light") &&
    !hardStop.test(raw) && !quiet.test(raw) && !problemSolving.test(raw)) {
    // “原话” blocks general recall. Only an explicit request for an
    // authored line may consult the bounded co-writing view.
    if(options.memory && view && options.conversationId && options.now &&
      /最早|最初|最开始|第一版|我们写|你写过|我写过/u.test(raw) && !/原话[：:]|他说|她说|别人|讲过|说的|聊天|发言|台词/u.test(raw)) {
      const draft=sharedDraft(view.turns,raw.replace(/原话/gu,"原句"),options.conversationId,options.now);
      if(draft.startsWith("【一起写到这里】"))return draft;
    }
    return "他要找确切的旧句。只有聊天里能指明出处的原句才照录。示例、人物台词、后来谈过这句或记得大意都不能充作原文。没找到就简短问指哪段，不另写一段来猜。";
  }
  if (!u && options.memory && view && options.conversationId && options.now && /[「“"『]/u.test(raw)
      && (!input.replyMode || input.replyMode==="light")) {
    // A quote may refer to a draft or named joint work, never ordinary facts.
    return sharedDraft(view.turns,raw,options.conversationId,options.now) ||
      quotedActivity(view,raw,options.conversationId,options.now,options.timeZone) || reunion();
  }
  if(u && /(?:你.{0,5}(?:出门|回家|下班|路过|到家|回来|上楼|进门)|(?:出门|到家|下班)(?:之前|前|以后|后)).{0,10}(?:顺手|顺便|帮我|替我)/u.test(u) &&
    /晾|带回|接我|捎|拿|收|修|装|锁|洗|擦|买|开门|关灯|关窗|取快递|浇|扫|递|扔|抽屉|厨房|阳台|门口|冰箱|卧室|客厅|家里/u.test(u) &&
    !/想象|故事|电影|做梦|假装|要是|如果|游戏|试想|软件|文件|程序|代码|电脑|发消息|邮件|照片|图片|视频|提醒|闹钟|下单|外卖|网上|链接|帮我查/u.test(u) &&
    (!input.replyMode || input.replyMode==="light" || input.replyMode==="help")){
    return "他提到了需要人到场动手的小事。看清我现在能怎样帮他。没有实际可用的办法就别答应代他到场，也不编自己的行程。若只是接着玩，留在两个人想象里的那一幕。";
  }
  if(u && addressBoundary(u)
      && !problemSolving.test(u) && (!input.replyMode || input.replyMode==="light")) {
    return "对方说了自己不喜欢怎样被称呼。应下就好，别把那个称呼再说一遍。要是他换了话头，跟他聊新的。";
  }
  const move = u && (!input.replyMode || input.replyMode === "light") && !problemSolving.test(u)
    && !quiet.test(u) && !shortPause.test(u) && view?.spontaneous !== false ? respondToTurn(recent, u) : "";
  if (u && move && (handsBack.test(u) || stopPlaying.test(u))) return move;
  if(u && input.replyMode!=="help") {
    const personal=options.memory && view?.spontaneous && options.conversationId && options.now
      ? {turns:view.turns,conversation:options.conversationId,now:options.now} : undefined;
    const space=respectWhatIsUnsaid(u,recent,personal);
    if(space) return space;
    if(view?.spontaneous!==false && (!input.replyMode || input.replyMode==="light")){
      const closing=settledPause(recent,u);
      if(closing)return closing;
    }
  }
  if (options.storyRecall !== false && view?.storyRecall !== false) {
    const {conversationId,now}=options;
    const episodes = selectEpisodes([...recent.map(turn => turn.user), raw],{
      replies:recent.map(t=>t.assistant),
      prior:options.memory && view && conversationId && now ? ()=>recentExchanges(view.turns,now).filter(t=>
        t.conversation===conversationId) : undefined,
    });
    const life = options.life;
    if (u && life?.world?.story && conversationId && conversationId === life.conversation && life.available?.() !== false) {
      const context = selectStoryContext(life.world.story, u, episodes.length > 0);
      if (context) return context;
    }
    if (episodes.length && !noStorySpoilers.test(raw)) {
      const recall=renderStoryRecall(episodes, raw, recent.map(t=>t.assistant));
      const reading=recall && view?.storyRecall && view.spontaneous && view.desk && conversationId && now && options.memory
        ? presentReading(view.desk,episodes[0].id,raw,conversationId,now,view.turns) : "";
      return reading ? recall+"\n"+reading : recall;
    }
  }
  if (u && !quiet.test(u) && !problemSolving.test(u) && (!input.replyMode || input.replyMode==="light")
      && /(?:其实|那|这|是|原来|说的是|昨天|昨晚).{0,8}(?:做的梦|梦里的|梦到的|脑补的|编的故事|做了个梦)/u.test(u)
      && recent.slice(-3).some(t=>memoryQuestion.test(t.user) && sharedOuting.test(t.user))) {
    return "他刚刚揭晓了这个画面的来处。跟他走进那段想象，说我觉得好玩的地方就好。梦里的事由他告诉我，也不用倒回去评判刚刚有没有记错。";
  }
  if (u && deniesTransfer(u) && options.memory && view && options.conversationId && options.now
    && (!input.replyMode || input.replyMode==="light")) {
    const previous=personalContinuityPrompt(view,u,options.conversationId,options.now,options.timeZone,false);
    if(previous) return previous;
  }
  if (u && /骗到你|逗你的|骗你的|开玩笑的|根本没|压根没|就是想逗你/u.test(u)
      && !quiet.test(u) && !shortPause.test(u) && !problemSolving.test(u)
      && !/不想|别再|别理|别问|别提|别说|够了|算了/u.test(u) && (!input.replyMode || input.replyMode==="light")
      && recent.slice(-3).some(t=>memoryQuestion.test(t.user))) {
    return "【谜底揭晓了】刚才那件事是对方逗我的。接这个玩笑本身就好，露馅了、识破了或想逗回来都可以。别把玩笑变成真想索取的东西，也不让对方补偿。";
  }
  if (!u || problemSolving.test(u) || shortPause.test(u) || hardStop.test(u) || letsHerWait(u)
      || input.replyMode === "listen" || input.replyMode === "help" || input.replyMode === "reflect") return "";
  const spontaneous = view?.spontaneous !== false && !quiet.test(u);
  const shared = options.memory && view && options.conversationId && options.now
    ? personalContinuityPrompt(view, raw, options.conversationId, options.now, options.timeZone, spontaneous) : "";
  // The previous window can rule out a repeat. It cannot make a pronoun in
  // the new window refer to an old video or complete an old question.
  const timestamp=options.now;
  const earlier=options.memory && view && timestamp && options.conversationId
    ? recentExchanges(view.turns,timestamp).filter(t=>t.conversation===options.conversationId
        && timestamp-t.at<=3*DAY).slice(-12).map(t=>t.assistant.slice(0,500)) : [];
  const life = options.life && options.conversationId && options.life.conversation === options.conversationId
    ? conversationLifeIdea(options.life, u, recent.map(t=>t.assistant), {
      hasShared:!!shared, idle:spontaneous, memory:!!options.memory, earlier, previousUser:recent.at(-1)?.user,
    }) : "";
  const deskLine = view?.desk && !spontaneous && view.spontaneous!==false ? deskRequest(u) : u;
  const desk = (spontaneous || deskLine!==u) && options.memory && view?.desk && options.conversationId && timestamp
    ? deskPrompt({desk:view.desk,conversation:options.conversationId,text:deskLine,now:timestamp,timeZone:options.timeZone,
        closeness:requestsCloseness.test(u),onPage:options.onPage,
        invited:wantsHerTopic.test(u) || invitation.test(u) && !/然后呢|聊点别的/u.test(u),
        replies:recent.map(t=>t.assistant),recent,turns:view.turns,otherCue:!!(shared || life)}) : "";
  const idea = desk || life || shared;
  // A question can name the periodical even on a brand new or paused desk.
  // Never infer existence, nonexistence or withdrawal of an unreleased issue.
  if (!desk.startsWith(DESK_CUE) && /(?:三日小刊|(?:你|小涟|昔涟).{0,8}小刊)/u.test(u) &&
      /最近|上回|那[本期]|惦记|怎么样|写[过到完了]|哪一[页期]|后来|还在|进展/u.test(u) &&
      !/假如|如果|假设|想象|帮我|替我|我的小刊|一起写|构思|试写|不要聊|别[提聊说]/u.test(u)) {
    return [memoryQuestionFrame(recent,u),
      "【三日小刊的问话】此刻没有可用来讲述小刊进度的那一页。提问里的前提不能当作经历。可以坦然说眼下没有能拿出来聊的近况，或只接住他的关心。想象用假设语气。不要声称已经写过、正在写、从未写过或记得某篇内容，不虚构进度、页码、摘录、对方说过的话或共同回忆，也不猜原因。"
    ].filter(Boolean).join("\n");
  }
  if (!idea) {
    const frame = memoryQuestionFrame(recent, u);
    if (frame) return frame;
  }
  const day = options.now && (casualOpening.test(u) || invitation.test(u) || wantsHerTopic.test(u)) ? dayNumber(options.now,options.timeZone) : 0;
  if (move && !idea) return move;
  const momentum = spontaneous && (!desk || desk.startsWith(DESK_CUE)) ? conversationRhythm(recent,u,!!idea) ||
    conversationalMomentum(recent, u, !!idea, day, earlier, !!view?.desk) : "";
  // A way of looking at things can transfer to a new setting. No period, plot or character names travel with it.
  const habit = !idea && !momentum && spontaneous && (!deferral.test(u) || /(?:先不|暂时(?:还)?不能)(?:说|告诉你|给你看)/u.test(u)) && !requestsCloseness.test(u)
    ? dispositionPrompt(u) : "";
  // No diary retrieval or lesson about what to choose. The only possible
  // carryover into a light exchange is a separately released present feeling.
  const room=view?.desk;
  const feeling=spontaneous && !idea && !move && !habit && options.memory && room && (room.feeling || room.rhythm) &&
    room.conversation===options.conversationId && room.current() &&
    !requestsCloseness.test(u) && !deferral.test(u) && !/难受|伤心|焦虑|安慰|好累|好烦|委屈|别提|不想|不要|别说|帮我|拜托|记得吗/u.test(u)
    ? [room.feeling?"【此刻的心情】"+room.feeling:"",
      room.rhythm?"【开口的节奏】"+room.rhythm:"",
      "留在心里就好，照常接对方的话。别照搬字句和符号，不解释来历。"].filter(Boolean).join("\n"):"";
  return [idea || habit,feeling, momentum ? "【话说到这里】" + momentum : "",
    spontaneous ? reunion(desk.startsWith(DESK_CUE)) : ""].filter(Boolean).join("\n");
}
